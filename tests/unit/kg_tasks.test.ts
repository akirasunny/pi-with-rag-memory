import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { renderSystemPrompt } from "../../src/pi/prompt-client.js";
import { runManagedAgent } from "../../src/pi/agent-runner.js";
import { loadConfig } from "../../src/config.js";
import { applyTask, loadTasks, matchTask, resolveTask, taskById } from "../../src/tasks.js";
import { createWorkspaceHarness } from "./helpers/workspace.js";

const TASKS_FILE = "config/tasks.yaml";
const CONFIG_FILE = "config/platform.yaml";

function tasks() {
  return loadTasks(TASKS_FILE);
}

function auditCodes(harness: ReturnType<typeof createWorkspaceHarness>, traceId: string): string[] {
  return harness.store
    .listAudit(traceId)
    .map((row) => `${String(row.event_type)}:${String(row.tool_name)}:${String(row.code)}`);
}

describe("P1 task configuration", () => {
  it("AC-1 routes a goal to a task and applies its overrides", () => {
    const config = loadConfig(CONFIG_FILE);
    const goal = "帮我找出该项目的登录逻辑，并生成 Markdown 说明文档";

    const task = resolveTask(config, { goal })!;
    expect(task.id).toBe("understand");

    const merged = applyTask(config, task);
    // One entry selects the workspace, budget, test command, and approval settings.
    expect(merged.sandbox.root).toBe(resolve("fixtures/1_login_demo"));
    expect(merged.sandbox.root).toBe(config.sandbox.root);
    expect(merged.runtime.maxTurns).toBe(task.budget.maxTurns);
    expect(merged.tools.testCommand).toEqual([]);
    expect(merged.hitl.approvers).toEqual(task.approval.approvers);
    expect(merged.hitl.gate).toEqual({ mode: "auto", tools: [] });
    expect(merged.task?.id).toBe("understand");

    // An explicit CLI directory overrides the task workspace so the evaluator can switch samples.
    expect(applyTask(config, task, "/tmp/other-repo").sandbox.root).toBe("/tmp/other-repo");
  });

  it("reads the bundled login sources before requesting approval for the report", async () => {
    const harness = createWorkspaceHarness({ task: "understand" });
    const workspace = taskById(tasks(), "understand").workspace!;
    cpSync(join(workspace, "src"), join(harness.workspace, "src"), { recursive: true });
    const result = await runManagedAgent(harness.platform, {
      prompt: "Explain the login flow",
      userId: "trainer-1",
      tenantId: "tenant_a",
      roles: ["maintainer"],
      decider: "mock",
    });

    expect(auditCodes(harness, result.trace_id).filter(code => code === "tool_execution:read_file:OK")).toHaveLength(8);
    expect(result.stop.code).toBe("AWAITING_APPROVAL");
    expect(existsSync(join(harness.workspace, "artifacts/login-flow.md"))).toBe(false);
    const id = result.pending_approval_id!;
    harness.store.decideApproval(id, "approve", "reviewer");
    expect((await harness.runtime.executeApproval(id)).ok).toBe(true);
    expect(harness.read("artifacts/login-flow.md")).toContain("POST /api/login");
  });

  it.each([
    ["understand", "Explain the Login Flow", "梳理登录逻辑"],
    ["fix_tests", "Repair the failing tests", "修复失败用例"],
    ["debt_audit", "Audit technical debt", "技术债巡检"],
  ])("applies the same %s settings for English and Chinese goals", (id, english, chinese) => {
    const config = loadConfig(CONFIG_FILE);
    const expected = applyTask(config, taskById(tasks(), id));
    for (const goal of [english, chinese]) {
      const selected = resolveTask(config, { goal })!;
      expect(selected.id).toBe(id);
      expect(applyTask(config, selected)).toEqual(expected);
    }
  });

  it("uses declaration order for overlaps and honors an explicit task ID", () => {
    const config = loadConfig(CONFIG_FILE);
    const goal = "Audit technical debt in the login flow";
    expect(resolveTask(config, { goal })?.id).toBe("understand");
    expect(resolveTask(config, { goal, taskId: "debt_audit" })?.id).toBe("debt_audit");
    expect(() => resolveTask(config, { goal: "Check repository status" })).toThrow(/TASK_TYPE_UNMATCHED/);
  });

  it("applies task-specific deny_write_extra and allow_write_extra paths", () => {
    const config = loadConfig(CONFIG_FILE);
    const merged = applyTask(config, taskById(tasks(), "fix_tests"));
    // The platform has no default write exceptions for runs without a task.
    expect(config.sandbox.allowWrite).toEqual([]);
    expect(merged.sandbox.denyWrite).toEqual(expect.arrayContaining(["tests/**"]));
    expect(merged.sandbox.allowWrite).toEqual(["tests/generated/**"]);
  });

  it("AC-2 reports unmatched goals and unknown task types", () => {
    const loaded = tasks();
    expect(() => matchTask(loaded, "帮我做一件配置里没有的事")).toThrow(/TASK_TYPE_UNMATCHED/);
    expect(() => taskById(loaded, "no_such_task")).toThrow(/TASK_TYPE_UNKNOWN/);
    // List available task types in the error so callers can correct their selection.
    expect(() => matchTask(loaded, "帮我做一件配置里没有的事")).toThrow(/understand/);
    expect(() => taskById(loaded, "no_such_task")).toThrow(/debt_audit/);
  });

  it("AC-3 runs the configuration-only debt_audit task with its own script", async () => {
    const sourceFiles: string[] = [];
    const walk = (directory: string): void => {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (path.endsWith(".ts")) sourceFiles.push(readFileSync(path, "utf8"));
      }
    };
    walk("src");
    const allSource = sourceFiles.join("\n");
    // The new task requires one tasks.yaml entry and one decision script.
    for (const id of ["understand", "fix_tests", "debt_audit"]) expect(allSource).not.toContain(id);

    const harness = createWorkspaceHarness({ task: "debt_audit" });
    const workspace = taskById(tasks(), "debt_audit").workspace!;
    expect(workspace).toBe(loadConfig(CONFIG_FILE).sandbox.root);
    cpSync(join(workspace, "src"), join(harness.workspace, "src"), { recursive: true });
    const report = join(harness.workspace, "docs", "tech-debt-audit.md");

    const result = await runManagedAgent(harness.platform, {
      prompt: "给这个仓库做一次技术债巡检",
      userId: "trainer-1",
      tenantId: "tenant_a",
      roles: ["maintainer"],
    });

    // Without --script, the decider uses the task's configured script.
    expect(result.task).toBe("debt_audit");
    expect(result.decider.kind).toBe("scripted");
    // Record the basename for consistent audit output across machines.
    expect(result.decider.label).toBe("mock:debt-audit.yaml");
    expect(result.stop.code).toBe("COMPLETED");
    // With gate set to none, the report is written during the run without waiting for approval.
    expect(existsSync(report)).toBe(true);
    expect(harness.read("docs/tech-debt-audit.md")).toContain(harness.read("src/utils/password.ts").split("\n")[0]);
    expect(auditCodes(harness, result.trace_id)).toEqual(
      expect.arrayContaining([
        "tool_execution:search_code:OK",
        "tool_execution:read_file:OK",
        // Record the skipped review as a separate policy_decision.
        "policy_decision:write_file:APPROVAL_GATE_OFF",
        "tool_execution:write_file:OK",
      ]),
    );
    expect(result.pending_approval_id).toBeUndefined();
    expect(harness.store.listApprovals("pending")).toHaveLength(0);
  });

  it("AC-4 rejects run_test when the task omits test_command", async () => {
    const harness = createWorkspaceHarness({ task: "understand", testCommand: ["node", "-e", "process.exit(0)"] });
    expect(harness.config.tools.testCommand).toEqual([]);

    const result = await harness.invoke("run_test", {});
    expect(result.ok).toBe(false);
    expect(result.code).toBe("TEST_COMMAND_MISSING");
    expect(String(result.content)).toContain("Task understand has no test_command configured");
  });

  it("AC-5 enforces task write restrictions and renders the delivery requirements", async () => {
    const harness = createWorkspaceHarness({ task: "fix_tests" });
    // The command comes from the fix_tests entry's test_command.
    expect(harness.config.tools.testCommand).toEqual(["npm", "test", "--"]);
    expect(harness.config.sandbox.denyWrite).toContain("tests/**");

    const denied = await harness.invoke("write_file", { path: "tests/session-boundary.test.ts", content: "改松断言\n" });
    expect(denied.ok).toBe(false);
    expect(denied.code).toBe("PATH_DENY_WRITE");

    const allowed = await harness.invoke("write_file", { path: "src/auth/note.md", content: "# 说明\n" });
    expect(allowed.code).toBe("APPROVAL_REQUIRED");

    const bundle = await renderSystemPrompt(harness.config, harness.context());
    expect(bundle.prompt).toContain("Task type: fix_tests");
    expect(bundle.prompt).toContain("src/auth/session-policy.ts");
    expect(bundle.prompt).toContain("Use the run_test exit code as the sole acceptance criterion");

    // Without a task, this section uses the generic prompt text.
    const plain = createWorkspaceHarness();
    expect(plain.config.task).toBeUndefined();
    const plainBundle = await renderSystemPrompt(plain.config, plain.context());
    expect(plainBundle.prompt).toContain("Task type: unspecified");
    expect(plainBundle.prompt).toContain("output path and structure specified in the goal");
  });
});

describe("P5 task-specific approval settings", () => {
  const byId = (id: string) => taskById(tasks(), id);
  const base = () => loadConfig(CONFIG_FILE);

  it("AC-6 loads each task's gate, backend, and approvers from configuration", () => {
    const understand = applyTask(base(), byId("understand"));
    const fix = applyTask(base(), byId("fix_tests"));
    const debt = applyTask(base(), byId("debt_audit"));

    // The three tasks use auto, an additional tool list, and none.
    expect(understand.hitl.gate).toEqual({ mode: "auto", tools: [] });
    expect(fix.hitl.gate).toEqual({ mode: "auto", tools: ["run_test"] });
    expect(debt.hitl.gate).toEqual({ mode: "none", tools: [] });

    // The bug-fix task uses the LangGraph backend. The other two use local approvals.
    expect(understand.hitl.mode).toBe("disabled");
    expect(fix.hitl.mode).toBe("http");
    expect(debt.hitl.mode).toBe("disabled");

    // The runtime attaches the roles to the ticket and the graph checks eligibility.
    expect(understand.hitl.approvers).toEqual(["maintainer"]);
    expect(fix.hitl.approvers).toEqual(["maintainer", "tech_lead"]);
  });

  it("AC-7 writes without waiting under gate=none and separately audits skipped review", async () => {
    const harness = createWorkspaceHarness({ task: "debt_audit" });
    const traceId = "trace-gate-off";
    const result = await harness.invoke(
      "write_file",
      { path: "docs/tech-debt-audit.md", content: "# 巡检\n" },
      { traceId },
    );

    expect(result.ok).toBe(true);
    expect(harness.read("docs/tech-debt-audit.md")).toContain("# 巡检");
    // The audit must show that this task disabled the approval gate.
    expect(auditCodes(harness, traceId)).toEqual(
      expect.arrayContaining(["policy_decision:write_file:APPROVAL_GATE_OFF"]),
    );
    expect(harness.store.listApprovals("pending")).toHaveLength(0);
  });

  it("AC-8 requires approval for run_test when the task names it in the gate", async () => {
    const harness = createWorkspaceHarness({ task: "fix_tests", testCommand: ["node", "-e", "process.exit(0)"] });
    const gated = await harness.invoke("run_test", {});
    expect(gated.code).toBe("APPROVAL_REQUIRED");
    // The reason should identify the task override so an operator knows which setting to change.
    expect(String(gated.content)).toContain("The task's approval gate explicitly lists this tool");

    // With another task configuration, the same run_test executes directly.
    const plain = createWorkspaceHarness({ testCommand: ["node", "-e", "process.exit(0)"] });
    const open = await plain.invoke("run_test", {});
    expect(open.ok).toBe(true);
    expect(open.code).toBe("OK");
  });

  it("AC-9 configures the gate and backend independently and honors environment overrides", () => {
    const config = base();
    const fix = byId("fix_tests");

    // Overriding only via preserves the platform gate and eligible roles.
    const viaOnly = applyTask(config, { ...fix, approval: { via: "http" } });
    expect(viaOnly.hitl.mode).toBe("http");
    expect(viaOnly.hitl.gate).toEqual(config.hitl.gate);
    expect(viaOnly.hitl.approvers).toEqual(config.hitl.approvers);

    // Overriding only gate preserves the platform backend.
    const gateOnly = applyTask(config, { ...fix, approval: { gate: { mode: "none", tools: [] } } });
    expect(gateOnly.hitl.mode).toBe(config.hitl.mode);
    expect(gateOnly.hitl.gate).toEqual({ mode: "none", tools: [] });

    // HITL_MODE can switch to local decisions while preserving the task's gate and role list.
    process.env.HITL_MODE = "disabled";
    try {
      const escaped = applyTask(config, fix);
      expect(escaped.hitl.mode).toBe("disabled");
      expect(escaped.hitl.gate).toEqual({ mode: "auto", tools: ["run_test"] });
    } finally {
      delete process.env.HITL_MODE;
    }
  });

  it("AC-10 rejects invalid approval settings during assembly", () => {
    const root = mkdtempSync(join(tmpdir(), "kg-approval-"));
    const file = join(root, "tasks.yaml");
    const write = (approval: string) =>
      writeFileSync(file, `tasks:\n  fix_tests:\n    display_name: T\n    brief: B\n    match: [x]\n${approval}`, "utf8");

    write("    approval:\n      gate: sometimes");
    expect(() => loadTasks(file)).toThrow(/APPROVAL_GATE/);
    write("    approval:\n      via: carrier-pigeon");
    expect(() => loadTasks(file)).toThrow(/APPROVAL_VIA/);
    write("    approval:\n      approvers: maintainer");
    expect(() => loadTasks(file)).toThrow(/APPROVAL_ROSTER/);

    // Omitting approvers leaves the list empty and denies approval.
    write("    approval:\n      gate: none");
    const task = loadTasks(file)[0]!;
    expect(task.approval.approvers).toBeUndefined();
    expect(applyTask(base(), task).hitl.approvers).toEqual(base().hitl.approvers);
    expect(applyTask(base(), { ...task, approval: { ...task.approval, approvers: [] } }).hitl.approvers).toEqual([]);
  });
});
