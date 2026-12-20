import type { ExecutionContext, RegisteredTool } from "./domain.js";

/**
 * Tool contracts have two layers.
 *
 * TypeBox parameters declare bounds such as minimum, maximum, minLength, and minItems. The model reads
 * the same schema used for upstream validation.
 *
 * Centralize semantic rules here for arguments that pass schema and sandbox checks but cannot work, such
 * as absolute paths, rooted globs, invalid regexes, or no-op patches. Check the rules at startup.
 */

export interface ContractRule {
  /** The CONTRACT_ prefix identifies contract rejections in audit records and model feedback. */
  code: string;
  /** Fields read by the rule. Startup checks detect misspelled names. */
  fields: string[];
  /** Human-readable rationale printed by the contract CLI. */
  why: string;
  violated(args: Record<string, unknown>, context: ExecutionContext): boolean;
  /** Feedback names the offending field and explains how the model can correct it. */
  message(args: Record<string, unknown>, context: ExecutionContext): string;
}

/** Require paths relative to the workspace root. */
function pathMustBeRelative(field: string): ContractRule {
  return {
    code: "CONTRACT_PATH_MUST_BE_RELATIVE",
    fields: [field],
    why: "Workspace-relative paths keep machine-specific directories out of audits and approval fingerprints.",
    violated: (args) => isAbsoluteInput(args[field]),
    message: (args, context) =>
      `${field} 收到 ${String(args[field])}，这是绝对路径。${field} 要相对工作区根目录` +
      `（${context.workspace ?? "本次未声明"}）书写，请去掉前缀改成相对路径重发，其余字段保持原样。`,
  };
}

/** Reject directory paths for file-reading tools. */
function pathMustNotBeDirectory(field: string, alternative: string): ContractRule {
  return {
    code: "CONTRACT_PATH_IS_DIRECTORY",
    fields: [field],
    why: `A trailing slash denotes a directory. Use ${alternative} to inspect it.`,
    violated: (args) => typeof args[field] === "string" && String(args[field]).endsWith("/"),
    message: (args) =>
      `${field}=${String(args[field])} 以 / 结尾，这是目录。看目录内容用 ${alternative}，` +
      `要读文件请把 ${field} 写成具体文件名后重发。`,
  };
}

/** A glob starting with / cannot match a workspace-relative path. */
function globMustMatchRelativePaths(field: string): ContractRule {
  return {
    code: "CONTRACT_GLOB_NEVER_MATCHES",
    fields: [field],
    why: "Patterns and globs match workspace-relative paths. A leading slash cannot match a file.",
    violated: (args) => typeof args[field] === "string" && String(args[field]).startsWith("/"),
    message: (args) =>
      `${field}=${String(args[field])} 以 / 开头，永远匹配不到文件：比对用的是相对路径。` +
      `去掉开头的 / 再发一次，**/*.ts 这类写法才能命中。`,
  };
}

/** When literal is false, pattern must compile as a regular expression. */
function searchPatternMustCompile(): ContractRule {
  return {
    code: "CONTRACT_PATTERN_NOT_REGEX",
    fields: ["pattern", "literal"],
    why: "search_code uses regular expressions by default. Invalid expressions fail before the search begins.",
    violated: (args) => {
      if (args.literal === true || typeof args.pattern !== "string") return false;
      return !compiles(args.pattern);
    },
    message: (args) =>
      `pattern=${JSON.stringify(String(args.pattern ?? ""))} 编译不成正则（多半是括号没配对）。` +
      `要么补全正则，要么加 literal: true 按字面量搜。这次调用没有扫任何文件。`,
  };
}

/** Reject a batch consisting entirely of no-op edits. */
function patchMustChangeSomething(): ContractRule {
  return {
    code: "CONTRACT_PATCH_NO_CHANGES",
    fields: ["edits"],
    why: "A batch where every oldText equals newText would request write approval without changing the file.",
    violated: (args) => {
      const items = editList(args);
      return items.length > 0 && items.every((item) => item.oldText === item.newText);
    },
    message: () =>
      `这一批 edits 每段的 oldText 与 newText 都相同，落盘后文件不会有任何变化。` +
      `要么给出真正要改的内容，要么这个文件这次就别动。`,
  };
}

/** Reject whitespace-only run_command input. */
function commandMustNotBeBlank(): ContractRule {
  return {
    code: "CONTRACT_COMMAND_BLANK",
    fields: ["command"],
    why: "A whitespace-only command could consume an approval and exit successfully without doing any work.",
    violated: (args) => typeof args.command === "string" && args.command.trim() === "",
    message: () => `command 里只有空白字符，没有可执行的命令。给出要执行的那条命令再发一次。`,
  };
}

/** Reject blank rag_query questions before starting a subprocess and retrieving irrelevant evidence. */
function ragQuestionMustNotBeBlank(): ContractRule {
  return {
    code: "CONTRACT_RAG_QUESTION_BLANK",
    fields: ["question"],
    why: "An empty question could start query.py and consume a model call without retrieving useful evidence.",
    violated: (args) => typeof args.question === "string" && args.question.trim() === "",
    message: () => `question 里只有空白字符，没有可查询的问题。给出自然语言问题再发一次。`,
  };
}

/** Require a concept ID relative to the memory bundle. */
function memoryIdMustStayInsideBundle(): ContractRule {
  return {
    code: "CONTRACT_MEMORY_ID_ESCAPE",
    fields: ["id"],
    why: "Concept IDs are relative to the memory bundle. Absolute paths and parent traversal are invalid.",
    violated: (args) =>
      typeof args.id === "string" && (isAbsoluteInput(args.id) || args.id.split(/[\\/]/).includes("..")),
    message: (args) =>
      `id=${String(args.id)} 不是 bundle 内的相对概念 ID。写成 concepts/xxx 这种相对形式` +
      `（不要前导 /，不要 ..）后重发，其余字段保持原样。`,
  };
}

const RULES: Record<string, ContractRule[]> = {
  read_file: [pathMustBeRelative("path"), pathMustNotBeDirectory("path", "read_directory")],
  read_directory: [pathMustBeRelative("path")],
  list_files: [pathMustBeRelative("path"), globMustMatchRelativePaths("pattern")],
  search_code: [
    pathMustBeRelative("path"),
    globMustMatchRelativePaths("glob"),
    searchPatternMustCompile(),
  ],
  write_file: [pathMustBeRelative("path"), pathMustNotBeDirectory("path", "read_directory")],
  apply_patch: [pathMustBeRelative("path"), patchMustChangeSomething()],
  run_test: [pathMustBeRelative("test_file")],
  run_command: [commandMustNotBeBlank()],
  git_diff: [pathMustBeRelative("path")],
  git_status: [],
  memory_recall: [memoryIdMustStayInsideBundle()],
  memory_delete: [memoryIdMustStayInsideBundle()],
  memory_remember: [memoryIdMustStayInsideBundle()],
  rag_query: [ragQuestionMustNotBeBlank()],
};

/** Select shared path rules by tool name. Each rule declares the fields it checks. */
export function contractRulesFor(internalName: string): ContractRule[] {
  return RULES[internalName] ?? [];
}

/**
 * Return undefined for valid arguments. Otherwise record { code, reason } in the audit and return the
 * same rejection to the model.
 */
export function findContractBreach(
  tool: RegisteredTool,
  args: Record<string, unknown>,
  context: ExecutionContext,
): { code: string; reason: string } | undefined {
  for (const rule of contractRulesFor(tool.metadata.internalName)) {
    if (rule.violated(args, context)) return { code: rule.code, reason: rule.message(args, context) };
  }
  return undefined;
}

/**
 * Detect invalid or ineffective contracts during platform assembly.
 */
export function verifyContracts(tools: RegisteredTool[]): string[] {
  return [...verifyToolSchemas(tools), ...verifyContractRules(tools)];
}

/** Check that model-visible parameter definitions declare their bounds. */
export function verifyToolSchemas(tools: RegisteredTool[]): string[] {
  const problems: string[] = [];
  for (const tool of tools) {
    const name = tool.metadata.internalName;
    const schema = tool.metadata.parameters as any;
    const label = (field: string): string => `${name}.${field}`;
    if (!schema || typeof schema !== "object" || schema.type !== "object") {
      problems.push(`${name}: parameters must use an object schema`);
      continue;
    }
    if (schema.additionalProperties !== false) {
      problems.push(`${name}: additionalProperties must be false to reject extra fields`);
    }
    for (const [field, raw] of Object.entries<unknown>((schema.properties ?? {}) as Record<string, unknown>)) {
      const rule = raw as any;
      if (!rule?.description) {
        problems.push(`${label(field)}: missing description in the model-visible schema`);
      }
      if (field === "limit") {
        if (rule?.minimum === undefined) problems.push(`${label(field)}: missing lower bound on the result count`);
        if (rule?.maximum === undefined) problems.push(`${label(field)}: missing upper bound on the result count`);
      }
      if (field === "offset" && rule?.minimum === undefined) {
        problems.push(`${label(field)}: missing lower bound on the starting line`);
      }
    }
  }
  return problems;
}

/** Check that every semantic rule refers to a registered tool and existing fields. */
export function verifyContractRules(tools: RegisteredTool[]): string[] {
  const problems: string[] = [];
  const byName = new Map(tools.map((tool) => [tool.metadata.internalName, tool]));
  for (const [name, rules] of Object.entries(RULES)) {
    const tool = byName.get(name);
    if (!tool) {
      problems.push(`${name}: contract rule references an unregistered tool`);
      continue;
    }
    const properties = ((tool.metadata.parameters as any).properties ?? {}) as Record<string, unknown>;
    for (const rule of rules) {
      if (!/^CONTRACT_[A-Z_]+$/.test(rule.code)) {
        problems.push(`${name}: rule code ${rule.code} must start with CONTRACT_`);
      }
      for (const field of rule.fields) {
        if (!(field in properties)) {
          problems.push(`${name}.${field}: rule references a field missing from the parameter schema`);
        }
      }
    }
  }
  for (const tool of tools) {
    if (!RULES[tool.metadata.internalName]) {
      problems.push(`${tool.metadata.internalName}: no semantic rules; check whether this tool needs one`);
    }
  }
  return problems;
}

/**
 * Render the model-visible contract for the CLI and its documentation.
 */
export interface ContractFieldView {
  name: string;
  type: string;
  required: boolean;
  bounds: string;
  description: string;
}

export interface ContractView {
  internal_name: string;
  model_name: string;
  risk: string;
  requires_confirmation: boolean;
  fields: ContractFieldView[];
  semantic_rules: Array<{ code: string; fields: string[]; why: string }>;
}

export function renderContract(tools: RegisteredTool[]): ContractView[] {
  return tools.map((tool) => {
    const schema = tool.metadata.parameters as any;
    const required = new Set<string>((schema.required ?? []) as string[]);
    return {
      internal_name: tool.metadata.internalName,
      model_name: tool.modelName,
      risk: tool.metadata.risk,
      requires_confirmation: tool.metadata.requiresConfirmation,
      fields: Object.entries((schema.properties ?? {}) as Record<string, any>).map(([field, raw]) => ({
        name: field,
        type: String(raw.type ?? "any"),
        required: required.has(field),
        bounds: boundsOf(raw),
        description: String(raw.description ?? ""),
      })),
      semantic_rules: contractRulesFor(tool.metadata.internalName).map((rule) => ({
        code: rule.code,
        fields: rule.fields,
        why: rule.why,
      })),
    };
  });
}

/**
 * Describe the expected arguments in INVALID_ARGUMENT feedback alongside the validator's error.
 */
export function describeContractFor(tool: RegisteredTool): string {
  const fields = renderContract([tool])[0].fields;
  if (fields.length === 0) return `${tool.metadata.internalName} 不接受任何参数`;
  const shape = fields
    .map((field) => `${field.name}${field.required ? "" : "?"}(${field.type}${field.bounds ? `，${field.bounds}` : ""})`)
    .join("、");
  const rules = contractRulesFor(tool.metadata.internalName).map((rule) => rule.code);
  return `契约：${shape}${rules.length ? `；另需满足 ${rules.join("、")}` : ""}`;
}

function boundsOf(raw: any): string {
  const items: string[] = [];
  if (raw?.minimum !== undefined) items.push(`≥ ${raw.minimum}`);
  if (raw?.maximum !== undefined) items.push(`≤ ${raw.maximum}`);
  if (raw?.minLength !== undefined) items.push(`length ≥ ${raw.minLength}`);
  if (raw?.minItems !== undefined) items.push(`items ≥ ${raw.minItems}`);
  return items.join(" and ");
}

function isAbsoluteInput(value: unknown): boolean {
  if (typeof value !== "string" || value.length === 0) return false;
  return value.startsWith("/") || /^[A-Za-z]:[\\/]/.test(value) || value.startsWith("~/");
}

function compiles(pattern: string): boolean {
  try {
    new RegExp(pattern);
    return true;
  } catch {
    return false;
  }
}

function editList(args: Record<string, unknown>): Array<{ oldText: string; newText: string }> {
  return Array.isArray(args.edits) ? (args.edits as Array<{ oldText: string; newText: string }>) : [];
}
