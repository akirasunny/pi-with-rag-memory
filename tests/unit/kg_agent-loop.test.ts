import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runManagedAgent } from "../../src/pi/agent-runner.js";
import type { ScriptedStep } from "../../src/pi/decider.js";
import { createWorkspaceHarness, type WorkspaceHarness } from "./helpers/workspace.js";

function harnessWithLogin(): WorkspaceHarness {
  const harness = createWorkspaceHarness();
  harness.write("src/login.ts", "export function login(email: string) { return email.length > 0; }\n");
  harness.write("src/server.ts", "import { login } from './login';\nconsole.log(login);\n");
  harness.write(".env", "DEEPSEEK_API_KEY=should-never-be-read\n");
  return harness;
}

function run(harness: WorkspaceHarness, script: ScriptedStep[]) {
  return runManagedAgent(harness.platform, {
    prompt: "把登录逻辑整理清楚",
    userId: "trainer-1",
    tenantId: "tenant_a",
    roles: ["maintainer"],
    script,
  });
}

function auditCodes(harness: WorkspaceHarness, traceId: string): string[] {
  return harness.store
    .listAudit(traceId)
    .map((row) => `${String(row.event_type)}:${String(row.tool_name)}:${String(row.code)}`);
}

describe("Offline agent loop with scripted decisions and governed repository tools", () => {
  it("records the injected digest length before the first model request", async () => {
    const harness = createWorkspaceHarness();
    await harness.approveAndRun("memory_remember", { id: "entry", title: "入口", type: "Code", body: "详细说明" });
    const expected = "- [入口](/entry.md)";
    for (const budget of [expected.length, expected.length - 1]) {
      harness.config.memory.recallChars = budget;
      const result = await run(harness, [{ text: "完成。" }]);
      const rows = harness.store.getTrace(result.trace_id);
      const recalled = rows.findIndex((row) => row.event_type === "memory.recalled");
      expect(recalled).toBeGreaterThanOrEqual(0);
      expect(recalled).toBeLessThan(rows.findIndex((row) => row.event_type === "context.rendered"));
      const fits = budget === expected.length;
      expect(JSON.parse(String(rows[recalled].payload_json))).toEqual({
        source: "cli", concepts: fits ? 1 : 0, chars: fits ? expected.length : 0,
      });
    }
  });

  it("reads code and finishes offline according to the script", async () => {
    const harness = harnessWithLogin();
    const result = await run(harness, [
      { text: "先定位登录入口。", tool_calls: [{ name: "search_code", args: { pattern: "login", path: "src" } }] },
      { tool_calls: [{ name: "read_file", args: { path: "src/login.ts" } }] },
      { text: "login.ts 里只是一个长度判断，没有真正的鉴权。" },
    ]);

    expect(result.decider.kind).toBe("scripted");
    expect(result.decider.requested).toBe("auto");
    expect(result.decider.degraded).toBe(false);
    expect(result.decider.steps).toBe(3);
    expect(result.prompt_source).toBe("local");
    expect(result.final_answer).toContain("没有真正的鉴权");
    expect(result.stop.code).toBe("COMPLETED");
    expect(result.budget.turns).toBe(3);
    expect(result.budget.tool_calls).toBe(2);
    expect(auditCodes(harness, result.trace_id)).toEqual(
      expect.arrayContaining(["tool_execution:search_code:OK", "tool_execution:read_file:OK"]),
    );
  });

  it("enforces the token budget for the faux provider without a gateway", async () => {
    const harness = harnessWithLogin();
    const small = await run(harness, [{ text: "结束。" }]);
    expect(small.budget.total_tokens).toBeGreaterThan(0);

    const big = await run(harness, [
      { tool_calls: [{ name: "read_file", args: { path: "src/login.ts" } }] },
      { tool_calls: [{ name: "read_file", args: { path: "src/server.ts" } }] },
      { text: "读完了。" },
    ]);
    expect(big.budget.total_tokens).toBeGreaterThan(small.budget.total_tokens);
    expect(big.budget.cost_usd).toBeGreaterThanOrEqual(0);
  });

  it("pauses for approval before writing the file", async () => {
    const harness = harnessWithLogin();
    const target = join(harness.workspace, "artifacts", "login-flow.md");
    const result = await run(harness, [
      { text: "直接产出文档。", tool_calls: [{ name: "write_file", args: { path: "artifacts/login-flow.md", content: "# 登录调用链\n" } }] },
    ]);

    expect(result.stop.code).toBe("AWAITING_APPROVAL");
    expect(result.pending_approval_id).toBeTruthy();
    expect(existsSync(target)).toBe(false);

    harness.store.decideApproval(result.pending_approval_id as string, "approve", "trainer-1");
    const executed = await harness.runtime.executeApproval(result.pending_approval_id as string);
    expect(executed.code).toBe("OK");
    expect(harness.read("artifacts/login-flow.md")).toBe("# 登录调用链\n");
  });

  it("blocks access to .env and keeps secrets out of tool feedback and audit records", async () => {
    const harness = harnessWithLogin();
    const result = await run(harness, [
      { text: "看看环境变量文件。", tool_calls: [{ name: "read_file", args: { path: ".env" } }] },
      { text: "这条路被拒了，改读源码。" },
    ]);

    expect(auditCodes(harness, result.trace_id)).toContain("policy_decision:read_file:PATH_DENY_READ");
    expect(JSON.stringify(harness.store.listAudit(result.trace_id))).not.toContain("should-never-be-read");
    expect(result.final_answer).toContain("被拒");
  });

  it("blocks the third repeated call after executing the first two", async () => {
    const harness = harnessWithLogin();
    const repeat = { name: "list_files", args: { pattern: "**/*.ts", path: "src" } };
    const result = await run(harness, [
      { tool_calls: [repeat] },
      { tool_calls: [repeat] },
      { tool_calls: [repeat] },
      { text: "别再重复了。" },
    ]);

    expect(result.budget.tool_calls).toBe(2);
    expect(auditCodes(harness, result.trace_id)).toContain("policy_decision:list_files:REPEATED_TOOL_CALL");
  });

  it("audits and traces pi schema rejections with the reason", async () => {
    const harness = harnessWithLogin();
    const result = await run(harness, [
      { tool_calls: [{ name: "list_files", args: { path: "src" } }] },
      { text: "少给了 pattern，补上再试。" },
    ]);

    expect(result.budget.tool_calls).toBe(0);
    expect(auditCodes(harness, result.trace_id)).toContain("policy_decision:list_files:PI_TOOL_ERROR");
    const denied = harness.store
      .getTrace(result.trace_id)
      .find((row) => row.event_type === "tool.denied");
    expect(String(denied?.payload_json)).toContain("pattern");
  });

  it("blocks writes from the same script in plan mode", async () => {
    const harness = harnessWithLogin();
    const result = await runManagedAgent(harness.platform, {
      prompt: "整理登录逻辑",
      userId: "trainer-1",
      tenantId: "tenant_a",
      roles: ["maintainer"],
      mode: "plan",
      script: [
        { tool_calls: [{ name: "write_file", args: { path: "artifacts/plan.md", content: "x\n" } }] },
        { text: "只出方案，不改代码。" },
      ],
    });

    expect(result.budget.tool_calls).toBe(1);
    expect(auditCodes(harness, result.trace_id)).toContain("policy_decision:write_file:PLAN_MODE_DENIED");
    expect(existsSync(join(harness.workspace, "artifacts", "plan.md"))).toBe(false);
  });

  it("denies writes through RBAC for a reviewer-only caller", async () => {
    const harness = harnessWithLogin();
    const result = await runManagedAgent(harness.platform, {
      prompt: "整理登录逻辑",
      userId: "reviewer-1",
      tenantId: "tenant_a",
      roles: ["reviewer"],
      mode: "execute",
      script: [
        { tool_calls: [{ name: "write_file", args: { path: "artifacts/plan.md", content: "x\n" } }] },
        { text: "我没有写权限。" },
      ],
    });

    expect(auditCodes(harness, result.trace_id)).toContain("policy_decision:write_file:RBAC_DENIED");
    expect(existsSync(join(harness.workspace, "artifacts", "plan.md"))).toBe(false);
  });

  it("traces the rendered prompt version and hash", async () => {
    const harness = harnessWithLogin();
    const result = await run(harness, [{ text: "结束。" }]);
    const rows = harness.store.getTrace(result.trace_id);
    const rendered = rows.find((row) => row.event_type === "prompt_rendered");
    expect(rendered).toBeDefined();
    const payload = JSON.parse(String(rendered?.payload_json));
    expect(payload).toMatchObject({ prompt_name: "codebase.agent", source: "local", version: "v1" });
    expect(readFileSync("config/prompts.yaml", "utf8")).toContain("codebase.agent");
  });
});
