import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { once } from "node:events";
import { afterAll, describe, expect, it } from "vitest";
import type { HitlConfig } from "../../src/config.js";
import { disabledHitlGateway, createHitlGateway, HitlGatewayError } from "../../src/hitl/client.js";
import { ToolRuntime } from "../../src/runtime.js";
import { createWorkspaceHarness } from "./helpers/workspace.js";

/**
 * This stub mirrors hitl/service.py with snake_case fields, awaiting_human / approved / rejected states,
 * and errors in code. Python tests cover graph policy. These tests verify requests and responses at the
 * runtime boundary.
 */
interface StubCall {
  method: string;
  path: string;
  body: Record<string, unknown>;
}

const calls: StubCall[] = [];
let nextStatus = "awaiting_human";
let nextCode = "AWAITING_HUMAN";
let failWith: { status: number; code: string } | undefined;

const server = createServer(async (request: IncomingMessage, response: ServerResponse) => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  const body = chunks.length ? (JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>) : {};
  calls.push({ method: request.method ?? "", path: request.url ?? "", body });
  if (failWith) {
    response.writeHead(failWith.status, { "content-type": "application/json" });
    response.end(JSON.stringify({ code: failWith.code, message: "桩决定的失败" }));
    return;
  }
  response.writeHead(200, { "content-type": "application/json" });
  response.end(
    JSON.stringify({
      ticket_id: body.ticket_id ?? "ticket-1",
      status: nextStatus,
      code: nextCode,
      decided_by: body.actor ?? "",
      feedback: body.feedback ?? "",
    }),
  );
});

beforeAllServer();
function beforeAllServer() {
  // Listen on an ephemeral port before running the tests.
}

async function startStub(): Promise<string> {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  return `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
}

const baseUrl = await startStub();
process.env.UNIT_HITL_KEY = "unit-key";

function hitlConfig(overrides: Partial<HitlConfig> = {}): HitlConfig {
  return {
    mode: "http",
    baseUrl,
    apiKeyEnv: "UNIT_HITL_KEY",
    approvers: ["maintainer"],
    gate: { mode: "auto", tools: [] },
    timeoutMs: 2000,
    waitTimeoutMs: 2000,
    ...overrides,
  };
}

describe("HitlGateway HTTP contract", () => {
  it("sends no requests in disabled mode", async () => {
    const gateway = disabledHitlGateway();
    expect(gateway.enabled).toBe(false);
    await expect(gateway.getTicket("x")).rejects.toThrowError(/HITL_DISABLED|Graph approvals are disabled/);
  });

  it("submits eligible roles with snake_case ticket fields", async () => {
    calls.length = 0;
    const gateway = createHitlGateway(hitlConfig());
    const verdict = await gateway.openTicket({
      ticketId: "approval-1",
      traceId: "trace-1",
      tenantId: "tenant_a",
      userId: "trainer-1",
      roles: ["maintainer"],
      toolName: "write_file",
      argsDigest: "digest-1",
      workspace: "/tmp/repo",
      risk: "write",
      reason: "该动作必须绑定参数后由人确认",
    });
    expect(verdict).toMatchObject({ ticketId: "approval-1", status: "awaiting_human" });
    expect(calls[0]).toMatchObject({ method: "POST", path: "/tickets" });
    expect(calls[0]?.body).toMatchObject({
      ticket_id: "approval-1",
      args_digest: "digest-1",
      workspace: "/tmp/repo",
      approvers: ["maintainer"],
      roles: ["maintainer"],
    });
    expect(calls[0]?.body).not.toHaveProperty("camelCaseKeys");
  });

  it("forwards an empty role list unchanged", async () => {
    calls.length = 0;
    await createHitlGateway(hitlConfig({ approvers: [] })).openTicket({
      ticketId: "approval-empty",
      traceId: "trace-empty",
      tenantId: "tenant_a",
      userId: "trainer-1",
      roles: ["maintainer"],
      toolName: "write_file",
      argsDigest: "digest-2",
      workspace: "/tmp/repo",
      risk: "write",
      reason: "该动作必须绑定参数后由人确认",
    });
    // The graph must report an empty allowlist. Adding a default maintainer here would conceal a
    // configuration error.
    expect(calls[0]?.body).toMatchObject({ approvers: [] });
  });

  it("sends the reviewer's roles with a decision", async () => {
    calls.length = 0;
    nextStatus = "approved";
    nextCode = "APPROVED";
    const verdict = await createHitlGateway(hitlConfig()).decide("approval-1", {
      action: "approve",
      actor: "trainer-2",
      roles: ["maintainer"],
      feedback: "可以",
    });
    expect(calls[0]).toMatchObject({ method: "POST", path: "/tickets/approval-1/resume" });
    expect(calls[0]?.body).toMatchObject({ action: "approve", actor: "trainer-2", roles: ["maintainer"] });
    expect(verdict.status).toBe("approved");
  });

  it("propagates graph error codes through HitlGatewayError", async () => {
    failWith = { status: 409, code: "TICKET_NOT_AWAITING_HUMAN" };
    await expect(createHitlGateway(hitlConfig()).getTicket("gone")).rejects.toBeInstanceOf(HitlGatewayError);
    await expect(createHitlGateway(hitlConfig()).getTicket("gone")).rejects.toMatchObject({ code: "TICKET_NOT_AWAITING_HUMAN" });
    failWith = undefined;
  });

  it("rejects a missing key before contacting the graph", async () => {
    const saved = process.env.UNIT_HITL_KEY;
    delete process.env.UNIT_HITL_KEY;
    await expect(createHitlGateway(hitlConfig()).getTicket("x")).rejects.toMatchObject({ code: "HITL_KEY_MISSING" });
    process.env.UNIT_HITL_KEY = saved;
  });

  it("reports HITL_UNREACHABLE so callers can deny execution", async () => {
    const gateway = createHitlGateway(hitlConfig({ baseUrl: "http://127.0.0.1:1" }));
    await expect(gateway.getTicket("x")).rejects.toMatchObject({ code: "HITL_UNREACHABLE" });
  });

  it("reads ticket listings from the tickets array", async () => {
    const listServer = createServer((_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ tickets: [{ ticket_id: "a", status: "awaiting_human", code: "AWAITING_HUMAN" }], total: 1 }));
    });
    listServer.listen(0, "127.0.0.1");
    await once(listServer, "listening");
    const address = listServer.address();
    const url = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
    const tickets = await createHitlGateway(hitlConfig({ baseUrl: url })).listTickets();
    expect(tickets).toEqual([{ ticketId: "a", status: "awaiting_human", code: "AWAITING_HUMAN", decidedBy: undefined, feedback: undefined }]);
    listServer.close();
  });
});

describe("Runtime with graph-backed approvals", () => {
  it("writes the file in the same run after graph approval", async () => {
    const harness = createWorkspaceHarness();
    nextStatus = "awaiting_human";
    nextCode = "AWAITING_HUMAN";
    const runtime = new ToolRuntime(harness.registry, harness.policy, harness.store, createHitlGateway(hitlConfig()), 2000);
    const context = harness.context();
    calls.length = 0;

    // The stub defaults to awaiting_human. Start a background reviewer to approve the incoming ticket.
    const gate = runtime.gateForPi({
      context,
      toolCallId: "call-approve",
      modelName: "write_file",
      args: { path: "docs/login.md", content: "# 登录\n" },
    });
    await expect.poll(() => calls.length).toBeGreaterThan(1);
    const approvalId = harness.store.listApprovals("pending")[0]!.id;
    harness.store.decideApproval(approvalId, "approve", "trainer-2");
    nextStatus = "approved";
    nextCode = "APPROVED";
    expect(await gate).toEqual({ block: false });

    const executed = await runtime.invoke({
      context,
      toolCallId: "call-approve",
      modelName: "write_file",
      args: { path: "docs/login.md", content: "# 登录\n" },
    });
    expect(executed.ok).toBe(true);
    expect(harness.read("docs/login.md")).toContain("# 登录");
    expect(harness.store.getApproval(approvalId)?.status).toBe("consumed");
    // Clear the pending marker after the decision so the loop can reach delivery instead of stopping with
    // AWAITING_APPROVAL.
    expect(runtime.pendingApproval(context.traceId)).toBeUndefined();
    nextStatus = "awaiting_human";
    nextCode = "AWAITING_HUMAN";
  });

  it("blocks the call and marks the local ticket rejected after human denial", async () => {
    const harness = createWorkspaceHarness();
    const runtime = new ToolRuntime(harness.registry, harness.policy, harness.store, createHitlGateway(hitlConfig()), 2000);
    nextStatus = "rejected";
    nextCode = "HUMAN_REJECTED";
    const context = harness.context();
    const gate = await runtime.gateForPi({
      context,
      toolCallId: "call-reject",
      modelName: "write_file",
      args: { path: "docs/nope.md", content: "x" },
    });
    expect(gate.block).toBe(true);
    expect(String(gate.reason)).toContain("HUMAN_REJECTED");
    // A human rejection terminates the run before the model can issue a contradictory final reply.
    expect(gate.terminate).toBe(true);
    expect(harness.store.listApprovals("approved")).toHaveLength(0);
    expect(runtime.pendingApproval(context.traceId)).toBeUndefined();
    nextStatus = "awaiting_human";
    nextCode = "AWAITING_HUMAN";
  });

  it("closes the ticket without executing when the graph is unreachable", async () => {
    const harness = createWorkspaceHarness();
    const offline = createHitlGateway(hitlConfig({ baseUrl: "http://127.0.0.1:1" }));
    const runtime = new ToolRuntime(harness.registry, harness.policy, harness.store, offline, 1000);
    const context = harness.context();
    const gate = await runtime.gateForPi({
      context,
      toolCallId: "call-offline",
      modelName: "write_file",
      args: { path: "docs/offline.md", content: "x" },
    });
    expect(String(gate.reason)).toContain("HITL_UNREACHABLE");
    expect(harness.store.listApprovals("pending")).toHaveLength(0);
    expect(runtime.pendingApproval(context.traceId)).toBeUndefined();
    expect(harness.registry.getByModelName("write_file")).toBeTruthy();
  });

  it("binds the approved repository to the ticket workspace", async () => {
    const harness = createWorkspaceHarness();
    const runtime = new ToolRuntime(harness.registry, harness.policy, harness.store, createHitlGateway(hitlConfig()), 2000);
    calls.length = 0;
    nextStatus = "rejected";
    nextCode = "HUMAN_REJECTED";
    await runtime.gateForPi({
      context: harness.context({ workspace: harness.workspace }),
      toolCallId: "call-workspace",
      modelName: "run_command",
      args: { command: "echo hi" },
    });
    const opened = calls.find((call) => call.path === "/tickets");
    expect(opened?.body).toMatchObject({ workspace: harness.workspace, tool_name: "run_command", risk: "high" });
    nextStatus = "awaiting_human";
    nextCode = "AWAITING_HUMAN";
  });

  it("blocks the current call for local approval without terminating the run", async () => {
    const harness = createWorkspaceHarness();
    const context = harness.context();
    const gate = await harness.runtime.gateForPi({
      context,
      toolCallId: "call-local",
      modelName: "write_file",
      args: { path: "docs/late.md", content: "x" },
    });
    // Local approval can arrive in a later run. Block the call and let pendingApproval pause the loop
    // until a CLI decision.
    expect(gate.block).toBe(true);
    expect(gate.terminate).toBeUndefined();
    expect(gate.code).toBe("APPROVAL_REQUIRED");
    expect(harness.runtime.pendingApproval(context.traceId)).toBe(harness.store.listApprovals("pending")[0]!.id);
  });
});

afterAll(async () => {
  server.close();
  await once(server, "close");
});
