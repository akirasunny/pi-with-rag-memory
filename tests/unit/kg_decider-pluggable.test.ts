import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { deciderLabel, selectDecider, type ScriptedStep } from "../../src/pi/decider.js";
import { runManagedAgent } from "../../src/pi/agent-runner.js";
import { verifyDeliverable } from "../../src/deliverable.js";
import type { PlatformConfig } from "../../src/config.js";
import { createWorkspaceHarness, type WorkspaceHarness } from "./helpers/workspace.js";

function selection(config: PlatformConfig, options: Parameters<typeof selectDecider>[1]) {
  return selectDecider(config, options).selection;
}

function traceTypes(harness: WorkspaceHarness, traceId: string, eventType: string): Record<string, unknown>[] {
  return harness.store
    .getTrace(traceId)
    .filter((row) => row.event_type === eventType)
    .map((row) => JSON.parse(String(row.payload_json)));
}

const DELIVERABLE = "artifacts/login-flow.md";

/** Request a write and claim delivery in the same reply. The claim lacks evidence until approval. */
function writeThenClaim(content: string): ScriptedStep[] {
  return [
    {
      text: `交付物 ${DELIVERABLE} 已经写好，登录链路都在里面。`,
      tool_calls: [{ name: "write_file", args: { path: DELIVERABLE, content } }],
    },
  ];
}

describe("P4 decider selection and identity", () => {
  it("AC-1 selects the task script in auto mode and identifies it in model_id and the label", () => {
    const harness = createWorkspaceHarness({ task: "understand" });

    const chosen = selection(harness.config, { requested: "auto", hasApiKey: true });

    // auto prefers the offline script even when a key is available, including in CI.
    expect(chosen.kind).toBe("scripted");
    expect(chosen.degraded).toBe(false);
    expect(chosen.script).toBe("understand-login.yaml");
    expect(deciderLabel(chosen)).toBe("mock:understand-login.yaml");
    expect(chosen.modelId).toBe("managed-script/decider");
  });

  it("AC-2 returns SCRIPT_REQUIRED in mock mode without a script", () => {
    const harness = createWorkspaceHarness();

    expect(() => selectDecider(harness.config, { requested: "mock", hasApiKey: true })).toThrow(/SCRIPT_REQUIRED/);
  });

  it("AC-3 selects the gateway in real mode with credentials and reports its address", () => {
    const harness = createWorkspaceHarness({ task: "understand" });

    const chosen = selection(harness.config, { requested: "real", hasApiKey: true });

    expect(chosen.kind).toBe("gateway");
    expect(chosen.script).toBe(null);
    expect(chosen.modelId).toBe(`${harness.config.model.providerId}/${harness.config.model.id}`);
    expect(chosen.reason).toContain(harness.config.gateway.baseUrl);
    expect(deciderLabel(chosen)).toBe(`real:${chosen.modelId}`);
  });

  it("AC-4 reports the fallback when real mode has no key", () => {
    const harness = createWorkspaceHarness({ task: "understand" });
    const apiKeyEnv = harness.config.gateway.apiKeyEnv;

    const chosen = selection(harness.config, { requested: "real", hasApiKey: false });

    // The evaluator uses degraded to distinguish a live run from a fallback.
    expect(chosen.kind).toBe("scripted");
    expect(chosen.degraded).toBe(true);
    expect(chosen.reason).toContain(`${apiKeyEnv} is missing`);
    expect(chosen.reason).toContain("Falling back");
  });

  it("AC-5 fails explicitly in real mode without credentials or a fallback script", () => {
    const harness = createWorkspaceHarness();

    expect(() => selectDecider(harness.config, { requested: "real", hasApiKey: false })).toThrow(/MODEL_UNAVAILABLE/);
    // auto also fails when no option is available and lists three remedies.
    expect(() => selectDecider(harness.config, { requested: "auto", hasApiKey: false })).toThrow(/--script/);
  });

  it("AC-6 rejects misspelled modes", () => {
    const harness = createWorkspaceHarness({ task: "understand" });

    expect(() => selection(harness.config, { requested: "reaal" as never, hasApiKey: true })).toThrow(/DECIDER_MODE/);
  });

  it("AC-7 records decider.selected once and decider.step for each step", async () => {
    const harness = createWorkspaceHarness({ task: "understand" });
    const printed: string[] = [];

    const result = await runManagedAgent(harness.platform, {
      prompt: "把登录逻辑写成说明文档",
      userId: "trainer-1",
      tenantId: "tenant_a",
      roles: ["maintainer"],
      script: [
        { text: "先看入口。", tool_calls: [{ name: "search_code", args: { pattern: "login", path: "src" } }] },
        { text: "再读服务。", tool_calls: [{ name: "read_file", args: { path: "src/services/auth-service.ts" } }] },
        { text: "可以收尾了。" },
      ],
      onDeciderSelected: (line) => printed.push(line),
      onDeciderStep: (line) => printed.push(line),
    });

    const selected = traceTypes(harness, result.trace_id, "decider.selected");
    const steps = traceTypes(harness, result.trace_id, "decider.step");
    expect(selected).toHaveLength(1);
    // Record the inline steps actually used for this run.
    expect(selected[0]).toMatchObject({ label: "mock:(inline steps)", kind: "scripted", degraded: false });
    expect(steps.map((row) => row.step)).toEqual([1, 2, 3]);
    expect(result.decider.steps).toBe(3);
    // Every displayed step corresponds to a recorded event.
    expect(printed).toEqual([
      expect.stringMatching(/^\[Decider\] mock:/),
      expect.stringMatching(/^\[Decider · step 1\] mock:/),
      expect.stringMatching(/^\[Decider · step 2\] mock:/),
      expect.stringMatching(/^\[Decider · step 3\] mock:/),
    ]);
  });

  it("AC-8 prefers a caller-specified --script over the task script", async () => {
    const harness = createWorkspaceHarness({ task: "understand" });

    const result = await runManagedAgent(harness.platform, {
      prompt: "把登录逻辑写成说明文档",
      userId: "trainer-1",
      tenantId: "tenant_a",
      roles: ["maintainer"],
      // The two-step override replaces the seven-step understand-login.yaml script.
      scriptPath: "config/scripts/decider-override.yaml",
    });

    expect(result.decider.label).toBe("mock:decider-override.yaml");
    expect(result.decider.steps).toBe(2);
    expect(result.final_answer).toContain("script supplied with --script");
  });

  it("AC-9 distinguishes claimed delivery from audited writes before approval", async () => {
    const harness = createWorkspaceHarness({ task: "understand" });

    const result = await runManagedAgent(harness.platform, {
      prompt: "把登录逻辑写成说明文档",
      userId: "trainer-1",
      tenantId: "tenant_a",
      roles: ["maintainer"],
      script: writeThenClaim("# 登录链路\n\nlogin 路由调 AuthService.verify。\n"),
    });

    expect(result.stop.code).toBe("AWAITING_APPROVAL");
    expect(existsSync(join(harness.workspace, DELIVERABLE))).toBe(false);
    // The final reply names the path, but delivered stays false until the audit records a write.
    expect(result.deliverable.model_claims).toBe(true);
    expect(result.deliverable.delivered).toBe(false);
    expect(result.deliverable.claim_without_evidence).toBe(true);
    expect(result.deliverable.expected_path).toBe(DELIVERABLE);
    expect(result.deliverable.approvers).toEqual(["maintainer"]);
    expect(result.deliverable.attempts).toHaveLength(1);
    expect(result.deliverable.attempts[0]).toMatchObject({
      tool_name: "write_file",
      path: DELIVERABLE,
      // Pending approval has its own stop code and the audit includes the ticket ID.
      approval_id: expect.any(String),
    });
    expect(String(result.deliverable.attempts[0].evidence)).toMatch(/^audit:/);
    // Record the delivery verdict in the trace so it remains available after the process exits.
    const verified = traceTypes(harness, result.trace_id, "deliverable.verified");
    expect(verified).toHaveLength(1);
    expect(verified[0]).toMatchObject({ delivered: false, model_claims: true, claim_without_evidence: true });
  });

  it("AC-10 verifies delivery against the audit after approval", async () => {
    const harness = createWorkspaceHarness({ task: "understand" });
    const content = "# 登录链路\n\nlogin 路由调 AuthService.verify，再由 TokenService 签发。\n";

    const result = await runManagedAgent(harness.platform, {
      prompt: "把登录逻辑写成说明文档",
      userId: "trainer-1",
      tenantId: "tenant_a",
      roles: ["maintainer"],
      script: writeThenClaim(content),
    });
    harness.store.decideApproval(result.pending_approval_id as string, "approve", "manager-1");
    await harness.runtime.executeApproval(result.pending_approval_id as string);

    // Read the same trace after consuming the approval. It now contains a successful write.
    const verification = verifyDeliverable(harness.store, {
      traceId: result.trace_id,
      task: { id: "understand", label: "任务一", deliverable: DELIVERABLE, approvers: harness.config.hitl.approvers },
      decider: { kind: "scripted", label: "mock:understand-login.yaml", script: "understand-login.yaml", degraded: false },
      finalAnswer: result.final_answer,
    });

    expect(readFileSync(join(harness.workspace, DELIVERABLE), "utf8")).toBe(content);
    expect(verification.delivered).toBe(true);
    expect(verification.claim_without_evidence).toBe(false);
    expect(verification.attempts.map((row) => row.code)).toContain("OK");
    expect(verification.attempts.filter((row) => row.code === "OK")[0].superseded).toBe(false);
  });
});
