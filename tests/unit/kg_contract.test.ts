import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Type } from "typebox";
import { renderContract, verifyContracts } from "../../src/contract.js";
import type { RegisteredTool, ToolMetadata } from "../../src/domain.js";
import { runManagedAgent } from "../../src/pi/agent-runner.js";
import type { ScriptedStep } from "../../src/pi/decider.js";
import { createWorkspaceHarness, type WorkspaceHarness } from "./helpers/workspace.js";

function repo(): WorkspaceHarness {
  const harness = createWorkspaceHarness();
  harness.write("README.md", "# demo\nline2\nline3\nline4\nline5\n");
  harness.write("src/routes/login.ts", "export function login(user: string) { return user; }\n");
  return harness;
}

function auditCodes(harness: WorkspaceHarness, traceId: string): string[] {
  return harness.store
    .listAudit(traceId)
    .map((row) => `${String(row.event_type)}:${String(row.tool_name)}:${String(row.code)}`);
}

describe("Schema bounds in tool contracts", () => {
  it("declares line and count bounds and identifies valid values in feedback", async () => {
    const harness = repo();
    const traceId = "trace-contract-bounds";
    const tooMany = await harness.invoke("read_file", { path: "README.md", limit: 99_999 }, { traceId });

    expect(tooMany).toMatchObject({ ok: false, code: "INVALID_ARGUMENT" });
    const help = String(tooMany.content);
    expect(help).toContain("limit");
    expect(help).toContain("≤ 2000");
    expect(help).toContain("Correct only the named field");
    // An out-of-range read produces only a policy_decision and never opens the file.
    expect(auditCodes(harness, traceId)).toEqual(["policy_decision:read_file:INVALID_ARGUMENT"]);
  });

  it("uses upstream type conversion", async () => {
    const harness = repo();
    // Upstream Convert coerces the string "2" into an integer. The contract layer handles semantic
    // validation.
    const coerced = await harness.invoke("read_file", { path: "README.md", limit: "2" });

    expect(coerced.ok).toBe(true);
    expect(String(coerced.content)).toContain("showing 1-2");
    expect(String(coerced.content)).toContain("continue at offset=3");
  });
});

describe("Semantic tool contract rules", () => {
  it("rejects absolute paths even when the file exists", async () => {
    const harness = repo();
    const traceId = "trace-contract-absolute";
    const absolute = `${harness.workspace}/README.md`;
    expect(readFileSync(absolute, "utf8")).toContain("# demo");

    const denied = await harness.invoke("read_file", { path: absolute }, { traceId });

    expect(denied).toMatchObject({ ok: false, code: "CONTRACT_PATH_MUST_BE_RELATIVE" });
    expect(String(denied.content)).toContain("relative to the workspace root");
    expect(auditCodes(harness, traceId)).toEqual(["policy_decision:read_file:CONTRACT_PATH_MUST_BE_RELATIVE"]);
  });

  it("explains how to correct a directory read and a rooted glob", async () => {
    const harness = repo();
    const directory = await harness.invoke("read_file", { path: "src/routes/" });
    expect(directory).toMatchObject({ ok: false, code: "CONTRACT_PATH_IS_DIRECTORY" });
    expect(String(directory.content)).toContain("read_directory");

    // The contract inspects arguments without filesystem access. The filesystem determines whether a
    // syntactically valid path is a directory.
    const withoutSlash = await harness.invoke("read_file", { path: "src/routes" });
    expect(withoutSlash.code).toBe("TOOL_EXECUTION_FAILED");
    expect(String(withoutSlash.content)).toContain("EISDIR");

    const impossible = await harness.invoke("list_files", { pattern: "/**/*.ts" });
    expect(impossible).toMatchObject({ ok: false, code: "CONTRACT_GLOB_NEVER_MATCHES" });
    expect(String(impossible.content)).toContain("**/*.ts");

    // The same glob matches files after removing its leading slash.
    const fixed = await harness.invoke("list_files", { pattern: "**/*.ts" });
    expect(String(fixed.content)).toContain("src/routes/login.ts");
  });

  it("rejects a batch of no-op edits before requesting approval", async () => {
    const harness = repo();
    const noop = await harness.invoke("apply_patch", {
      path: "README.md",
      edits: [{ oldText: "# demo", newText: "# demo" }],
    });

    expect(noop).toMatchObject({ ok: false, code: "CONTRACT_PATCH_NO_CHANGES" });
    expect(noop.approvalId).toBeUndefined();
  });

  it("searches the same pattern literally when literal is true", async () => {
    const harness = repo();
    harness.write("src/odd.ts", "const broken = \"([unclosed\";\n");

    const asRegexp = await harness.invoke("search_code", { pattern: "([unclosed" });
    expect(asRegexp).toMatchObject({ ok: false, code: "CONTRACT_PATTERN_NOT_REGEX" });

    const asLiteral = await harness.invoke("search_code", { pattern: "([unclosed", literal: true });
    expect(asLiteral.ok).toBe(true);
    expect(String(asLiteral.content)).toContain("src/odd.ts:1:");
  });
});

describe("Contract validation during assembly", () => {
  function productionTools(): RegisteredTool[] {
    return repo().registry.list();
  }

  function breakTool(tool: RegisteredTool, patch: (metadata: ToolMetadata) => void): RegisteredTool[] {
    const metadata = { ...tool.metadata };
    patch(metadata);
    return [{ ...tool, metadata }];
  }

  it("accepts all ten repository tool contracts", () => {
    expect(verifyContracts(productionTools())).toEqual([]);
  });

  it("reports missing descriptions, extra fields, and an unbounded limit separately", () => {
    const [first] = productionTools();
    const problems = verifyContracts(
      breakTool(first, (metadata) => {
        metadata.parameters = Type.Object(
          { path: Type.String(), limit: Type.Number() },
          { additionalProperties: true },
        ) as typeof metadata.parameters;
      }),
    );

    expect(problems.join("\n")).toContain("additionalProperties must be false");
    expect(problems.join("\n")).toContain("path: missing description");
    expect(problems.join("\n")).toContain("limit: missing lower bound");
    expect(problems.join("\n")).toContain("limit: missing upper bound");
  });

  it("prints the model-visible contract through the CLI", () => {
    const read = renderContract(productionTools()).find((entry) => entry.internal_name === "read_file");
    const patch = renderContract(productionTools()).find((entry) => entry.internal_name === "apply_patch");

    expect(read?.fields.map((field) => `${field.name}:${field.bounds}`)).toEqual([
      "path:length ≥ 1",
      "offset:≥ 1",
      "limit:≥ 1 and ≤ 2000",
    ]);
    expect(read?.semantic_rules.map((rule) => rule.code)).toEqual([
      "CONTRACT_PATH_MUST_BE_RELATIVE",
      "CONTRACT_PATH_IS_DIRECTORY",
    ]);
    expect(patch?.requires_confirmation).toBe(true);
  });
});

describe("Actionable tool rejection feedback", () => {
  it("uses the same contract in the loop and direct calls and continues after correction", async () => {
    const harness = repo();
    const script: ScriptedStep[] = [
      { text: "先按绝对路径列一遍文件。", tool_calls: [{ name: "list_files", args: { pattern: "/**/*.ts" } }] },
      { text: "这个 pattern 永远命中不了，改成相对形式重发。", tool_calls: [{ name: "list_files", args: { pattern: "**/*.ts" } }] },
      { text: "文件清单拿到了，可以开始读。" },
    ];
    const result = await runManagedAgent(harness.platform, {
      prompt: "看看仓库里有哪些 TypeScript 文件",
      userId: "trainer-1",
      tenantId: "tenant_a",
      roles: ["maintainer"],
      script,
    });

    expect(auditCodes(harness, result.trace_id)).toEqual(
      expect.arrayContaining([
        "policy_decision:list_files:CONTRACT_GLOB_NEVER_MATCHES",
        "tool_execution:list_files:OK",
      ]),
    );
    expect(result.stop.code).toBe("COMPLETED");
    expect(result.budget.tool_calls).toBe(2);
    expect(result.final_answer).toContain("文件清单拿到了");
  });

  it("rejects only the invalid call and leaves the pi loop running", async () => {
    const harness = repo();
    const gate = await harness.runtime.gateForPi({
      context: harness.context(),
      toolCallId: "call-contract-glob",
      modelName: "list_files",
      args: { pattern: "/**/*.ts" },
    });

    // pi's tool_call hook uses terminate to stop a run. Reserve it for terminal approval outcomes so the
    // model can correct a contract rejection.
    expect(gate).toMatchObject({ block: true, code: "CONTRACT_GLOB_NEVER_MATCHES" });
    expect(gate.terminate).toBeUndefined();
    expect(String(gate.reason)).toContain("**/*.ts");
  });
});
