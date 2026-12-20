import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parse } from "yaml";
import type { ContextRules } from "./context-budget.js";
import type { LoopBudgetConfig } from "./loop-guard.js";
import type { PolicyConfig } from "./domain.js";
import type { SandboxConfig } from "./sandbox.js";
import type { TaskConfig } from "./tasks.js";

export interface PlatformConfig {
  gateway: {
    baseUrl: string;
    apiKeyEnv: string;
    promptName: string;
    promptVersion: string;
  };
  /** source=gateway uses the Prompt Registry. source=local reads prompts.yaml directly. */
  prompt: { source: "gateway" | "local"; file: string };
  model: {
    providerId: string;
    id: string;
    name: string;
    contextWindow: number;
    maxTokens: number;
    inputPerMillion: number;
    outputPerMillion: number;
    cacheReadPerMillion: number;
  };
  runtime: LoopBudgetConfig & { database: string };
  /** src/context-budget.ts enforces separate conversation and audit limits. */
  context: ContextRules;
  /**
   * HTTP delegates approvals to the graph in hitl/service.py, including eligibility and self-approval
   * checks. In disabled mode the CLI records decisions in local SQLite.
   */
  hitl: HitlConfig;
  policy: PolicyConfig;
  sandbox: SandboxConfig;
  tools: { testCommand: string[] };
  /** src/tasks.ts loads the task definitions from this file. */
  tasks: { file: string };
  /** OKF bundle location and recall budget used by src/memory.ts. */
  memory: MemoryConfig;
  /** External Python backend settings for rag_query. */
  rag: RagConfig;
  /** Selected task. Runs without a task use the workspace and test command from platform.yaml. */
  task?: TaskConfig;
}

/**
 * auto honors each tool's requiresConfirmation flag. none skips confirmation and records
 * APPROVAL_GATE_OFF. A tool list adds confirmation requirements for the named tools.
 */
export interface ApprovalGate {
  mode: "auto" | "none";
  tools: string[];
}

/**
 * OKF concepts persist across runs outside the workspace. The next run loads their index into its system
 * prompt.
 */
export interface MemoryConfig {
  enabled: boolean;
  /** Absolute OKF bundle path resolved relative to the configuration directory. */
  bundle: string;
  /** Maximum number of concepts in the system prompt. */
  recallLimit: number;
  /** Maximum characters in the concept digest injected into the system prompt. */
  recallChars: number;
  /** Require human confirmation for durable memory_remember writes. Defaults to true. */
  requireConfirmation: boolean;
}

export interface HitlConfig {
  /** disabled uses local approvals. http delegates decisions to LangGraph. */
  mode: "http" | "disabled";
  baseUrl: string;
  apiKeyEnv: string;
  /** The runtime attaches these eligible roles to the ticket. The graph checks the requester and reviewer. */
  approvers: string[];
  gate: ApprovalGate;
  /** Timeout for one HTTP request. */
  timeoutMs: number;
  /** Maximum wait at pi's tool_call hook. On timeout the call expires and the ticket remains in the graph. */
  waitTimeoutMs: number;
}

/**
 * rag_query runs query.py --json with this interpreter. Resolve dir against config/ so the script outside
 * the workspace can locate storage via __file__ regardless of the subprocess working directory.
 */
export interface RagConfig {
  enabled: boolean;
  /** Absolute backend directory containing query.py and storage/. */
  dir: string;
  /** Python interpreter with the query backend dependencies installed. */
  python: string;
  /** Subprocess timeout in milliseconds, including answer generation. */
  timeoutMs: number;
  /** Default evidence count when the caller omits top_k. */
  defaultTopK: number;
}

export function loadConfig(
  path = process.env.PLATFORM_CONFIG ?? "config/platform.yaml",
  workspace?: string,
): PlatformConfig {
  const absolutePath = resolve(path);
  const directory = dirname(absolutePath);
  const raw = parse(readFileSync(absolutePath, "utf8")) as any;
  return {
    gateway: {
      baseUrl: process.env.GATEWAY_BASE_URL ?? raw.gateway.base_url,
      apiKeyEnv: raw.gateway.api_key_env,
      promptName: raw.gateway.prompt_name,
      promptVersion: raw.gateway.prompt_version,
    },
    prompt: {
      source: raw.prompt?.source === "gateway" ? "gateway" : "local",
      file: resolve(directory, raw.prompt?.file ?? "prompts.yaml"),
    },
    model: {
      providerId: raw.model.provider_id,
      // Allow a model override alongside GATEWAY_BASE_URL so switching endpoints can select the vendor's
      // model name.
      id: process.env.GATEWAY_MODEL_ID ?? raw.model.id,
      name: raw.model.name,
      contextWindow: raw.model.context_window,
      maxTokens: raw.model.max_tokens,
      inputPerMillion: raw.model.input_per_million,
      outputPerMillion: raw.model.output_per_million,
      cacheReadPerMillion: raw.model.cache_read_per_million,
    },
    runtime: {
      database: resolve(directory, raw.runtime.database),
      maxTurns: raw.runtime.max_turns,
      maxToolCalls: raw.runtime.max_tool_calls,
      maxRepeatedCall: raw.runtime.max_repeated_call,
      maxTotalTokens: raw.runtime.max_total_tokens,
      maxCostUsd: raw.runtime.max_cost_usd,
      maxDurationMs: raw.runtime.max_duration_ms,
    },
    context: {
      // Keep recent steps verbatim, summarize older steps, and truncate audit output at line boundaries.
      keepRecentTurns: raw.runtime.context?.keep_recent_turns ?? 2,
      auditMaxLines: raw.runtime.context?.audit_max_lines ?? 40,
      auditMaxChars: raw.runtime.context?.audit_max_chars ?? 4_000,
    },
    hitl: {
      mode: hitlModeFromEnv() ?? (raw.hitl?.mode === "http" ? "http" : "disabled"),
      baseUrl: process.env.HITL_BASE_URL ?? raw.hitl?.base_url ?? "http://127.0.0.1:8383",
      apiKeyEnv: raw.hitl?.api_key_env ?? "HITL_API_KEY",
      approvers: parseApprovers(raw.hitl?.approvers),
      gate: parseGate(raw.hitl?.gate),
      timeoutMs: raw.hitl?.timeout_ms ?? 5000,
      waitTimeoutMs: raw.hitl?.wait_timeout_ms ?? 120_000,
    },
    policy: {
      rolePermissions: raw.policy.role_permissions,
      agentToolAllowlist: raw.policy.agent_tool_allowlist,
    },
    sandbox: {
      // Resolve the configured root against the config file and --dir against the current directory.
      root: workspace ? resolve(workspace) : resolve(directory, raw.sandbox.root),
      denyRead: raw.sandbox.deny_read ?? [],
      denyWrite: raw.sandbox.deny_write ?? [],
      // Permit listed exceptions to deny_write, such as the directory for newly generated tests.
      allowWrite: raw.sandbox.allow_write ?? [],
      maxReadChars: raw.sandbox.max_read_chars ?? 12_000,
      maxOutputChars: raw.sandbox.max_output_chars ?? 12_000,
      maxCaptureBytes: raw.sandbox.max_capture_bytes ?? 4_194_304,
      commandTimeoutMs: raw.sandbox.command_timeout_ms ?? 20_000,
      killGraceMs: raw.sandbox.kill_grace_ms ?? 2_000,
      secretEnvPattern: raw.sandbox.secret_env_pattern ?? "(KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)$",
    },
    tools: {
      // Use the platform test command as the fallback for runs without a task.
      testCommand: raw.tools?.test_command ?? [],
    },
    tasks: { file: resolve(directory, raw.tasks?.file ?? "tasks.yaml") },
    memory: {
      // An omitted memory section keeps memory disabled. Supplying a bundle enables it by default.
      enabled: raw.memory?.enabled ?? raw.memory?.bundle !== undefined,
      bundle: resolve(directory, raw.memory?.bundle ?? "../memory/okf"),
      recallLimit: raw.memory?.recall_limit ?? 20,
      recallChars: raw.memory?.recall_chars ?? 4_000,
      requireConfirmation: raw.memory?.require_confirmation ?? true,
    },
    rag: {
      // RAG stays disabled unless explicitly enabled.
      enabled: raw.rag?.enabled === true,
      dir: resolve(directory, raw.rag?.dir ?? "../rag"),
      python: raw.rag?.python?.includes("/") ? resolve(directory, raw.rag.python) : raw.rag?.python ?? "python",
      timeoutMs: raw.rag?.timeout_ms ?? 90_000,
      defaultTopK: raw.rag?.top_k ?? 5,
    },
  };
}

/**
 * Demos and CI can use HITL_MODE to select graph or local decisions. Apply it again after task overrides
 * so it takes precedence over tasks.yaml.
 */
export function hitlModeFromEnv(): HitlConfig["mode"] | undefined {
  if (process.env.HITL_MODE === "disabled") return "disabled";
  if (process.env.HITL_MODE === "http") return "http";
  return undefined;
}

/**
 * Accept auto, none, or a list of additional tools requiring confirmation. Reject invalid settings during
 * assembly to avoid silently bypassing approval.
 */
export function parseGate(value: unknown): ApprovalGate {
  if (value === undefined || value === null || value === "auto") return { mode: "auto", tools: [] };
  if (value === "none") return { mode: "none", tools: [] };
  if (Array.isArray(value) && value.every((item) => typeof item === "string")) {
    return { mode: "auto", tools: value as string[] };
  }
  throw new Error(`APPROVAL_GATE: expected auto, none, or a list of tools; received ${JSON.stringify(value)}`);
}

/** An omitted list leaves nobody eligible. The graph rejects the ticket at the first gate. */
export function parseApprovers(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (Array.isArray(value) && value.every((item) => typeof item === "string")) return value as string[];
  throw new Error(`APPROVAL_ROSTER: expected a list of roles for approvers; received ${JSON.stringify(value)}`);
}
