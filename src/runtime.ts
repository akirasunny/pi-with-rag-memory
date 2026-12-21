import { Check } from "typebox/value";
import { validateToolArguments } from "@earendil-works/pi-ai";
import type { Tool, ToolCall } from "@earendil-works/pi-ai";
import type {
  DecisionAction,
  ExecutionContext,
  ManagedTool,
  RegisteredTool,
} from "./domain.js";
import { ToolRuntimeError } from "./domain.js";
import { clipForAudit, DEFAULT_CONTEXT_RULES, type ContextRules } from "./context-budget.js";
import { findContractBreach, describeContractFor } from "./contract.js";
import type { PolicyEngine } from "./policy.js";
import type { ToolRegistry } from "./registry.js";
import { disabledHitlGateway, HitlGatewayError, type HitlGateway, type HitlVerdict } from "./hitl/client.js";
import { approvalDigest, canonicalJson, type PlatformStore } from "./store.js";

/** Poll at 250 ms intervals while waiting for a human decision. */
const HITL_POLL_INTERVAL_MS = 250;

export interface InvokeRequest {
  context: ExecutionContext;
  toolCallId: string;
  modelName: string;
  args: Record<string, unknown>;
}

export interface InvocationResult {
  ok: boolean;
  action: DecisionAction;
  code: string;
  content: unknown;
  attempts: number;
  approvalId?: string;
}

interface PreparedCall extends InvokeRequest {
  tool: RegisteredTool;
  validatedArgs: Record<string, unknown>;
}

const GENERIC_SENSITIVE_KEYS = /(?:token|secret|password|api[_-]?key|authorization)/i;

export class ToolRuntime {
  private readonly prepared = new Map<string, PreparedCall>();
  private readonly auditedCalls = new Set<string>();
  private readonly pendingApprovalByTrace = new Map<string, string>();
  private readonly confirmByToolCall = new Map<string, InvocationResult>();
  private readonly grantedByToolCall = new Map<string, string>();

  constructor(
    private readonly registry: ToolRegistry,
    private readonly policy: PolicyEngine,
    private readonly store: PlatformStore,
    /** Approval backend. The default uses local approvals without HTTP. */
    private readonly hitl: HitlGateway = disabledHitlGateway(),
    private readonly hitlWaitTimeoutMs = 120_000,
    /** Whole-line audit truncation limits. Defaults match config/platform.yaml. */
    private readonly contextRules: ContextRules = DEFAULT_CONTEXT_RULES,
    private readonly workspace?: string,
  ) {}

  async invoke(request: InvokeRequest): Promise<InvocationResult> {
    // Execute graph-approved calls through executeApproval for argument binding, single use, and policy
    // rechecks.
    const grantedId = this.grantFor(request.toolCallId);
    if (grantedId) return this.executeApproval(grantedId);
    const prepared = this.prepare(request);
    if (!("tool" in prepared)) return prepared;
    return this.executePrepared(prepared);
  }

  prepare(request: InvokeRequest): PreparedCall | InvocationResult {
    let tool: RegisteredTool;
    try {
      tool = this.registry.getByModelName(request.modelName);
    } catch {
      return this.reject(request, "TOOL_NOT_FOUND", "Tool is not registered");
    }

    let validatedArgs: Record<string, unknown>;
    try {
      validatedArgs = validateArgs(tool, request.toolCallId, request.args);
    } catch (error) {
      // Check field names, types, and bounds. Include the expected contract so the model can correct the
      // rejected field.
      const detail = error instanceof Error ? error.message : "Argument validation failed";
      return this.reject(
        request,
        "INVALID_ARGUMENT",
        `${detail}\n${describeContractFor(tool)}\nCorrect only the named field and leave the others unchanged. Resending identical arguments counts toward REPEATED_TOOL_CALL.`,
      );
    }

    // Reject semantically invalid arguments before policy or execution can touch the filesystem.
    const breach = findContractBreach(tool, validatedArgs, request.context);
    if (breach) return this.reject(request, breach.code, breach.reason, validatedArgs);

    const decision = this.policy.evaluate(request.context, tool, validatedArgs);
    if (decision.action === "deny") return this.reject(request, decision.code, decision.reason, validatedArgs);
    if (decision.action === "confirm") return this.openApproval(request, tool, validatedArgs, decision);
    if (decision.code === "APPROVAL_GATE_OFF") {
      // Record a skipped approval as a separate policy_decision so the audit identifies writes that went
      // ahead without human review.
      this.store.addAudit({
        eventType: "policy_decision",
        context: request.context,
        toolCallId: request.toolCallId,
        toolName: tool.metadata.internalName,
        status: "allow",
        code: "APPROVAL_GATE_OFF",
        input: redact(validatedArgs, tool.metadata.sensitiveFields),
      });
    }

    const prepared: PreparedCall = { ...request, tool, validatedArgs };
    this.prepared.set(request.toolCallId, prepared);
    return prepared;
  }

  /**
   * Create the local authorization record synchronously. Reuse the first result for repeat checks on the
   * same tool call.
   */
  private openApproval(
    request: InvokeRequest,
    tool: RegisteredTool,
    validatedArgs: Record<string, unknown>,
    decision: { code: string; reason: string },
  ): InvocationResult {
    const cached = this.confirmByToolCall.get(request.toolCallId);
    if (cached) return cached;
    const approval = this.store.createApproval({
      context: request.context,
      toolCallId: request.toolCallId,
      toolName: request.modelName,
      args: validatedArgs,
    });
    this.pendingApprovalByTrace.set(request.context.traceId, approval.id);
    this.store.addAudit({
      eventType: "policy_decision",
      context: request.context,
      toolCallId: request.toolCallId,
      toolName: tool.metadata.internalName,
      status: "confirm",
      code: decision.code,
      input: redact(validatedArgs, tool.metadata.sensitiveFields),
    });
    this.auditedCalls.add(request.toolCallId);
    this.store.addTrace({
      traceId: request.context.traceId,
      eventType: "tool.approval_requested",
      payload: {
        tool_call_id: request.toolCallId,
        tool_name: request.modelName,
        approval_id: approval.id,
        workflow: this.hitl.enabled ? "langgraph" : "local",
      },
    });
    const result: InvocationResult = {
      ok: false,
      action: "confirm",
      code: decision.code,
      content: decision.reason,
      attempts: 0,
      approvalId: approval.id,
    };
    this.confirmByToolCall.set(request.toolCallId, result);
    return result;
  }

  /**
   * At pi's tool_call hook, wait for the graph when policy requires confirmation. On approval, bind the
   * ticket to this call and defer execution to executeApproval, which verifies the fingerprint, claims
   * the ticket once, and rechecks policy for both entry points.
   *
   * Both loops use reason as plain-text tool feedback. message preserves the operator-facing explanation
   * and code supports audit filtering.
   */
  async gateForPi(request: InvokeRequest): Promise<{
    block: boolean;
    code?: string;
    reason?: string;
    message?: string;
    terminate?: boolean;
  }> {
    const prepared = this.prepare(request);
    if ("tool" in prepared) return { block: false };
    const approvalId = prepared.approvalId;
    if (prepared.action !== "confirm" || !this.hitl.enabled || !approvalId) {
      return {
        block: true,
        code: prepared.code,
        message: String(prepared.content),
        reason: `${prepared.code}: ${prepared.content}`,
      };
    }

    const block = (code: string, message: string, terminate = true) => {
      // An ineligible requester, an unreachable graph, and a human rejection all resolve the request.
      // Clear its pending status.
      this.settleApproval(request.context.traceId, approvalId);
      return {
        block: true as const,
        code,
        message,
        reason: `${code}: ${message}${approvalId ? ` (approval ${approvalId})` : ""}`,
        ...(terminate ? { terminate: true } : {}),
      };
    };

    const ticket = await this.openGraphTicket(request, approvalId);
    if ("error" in ticket) {
      // Close the local ticket if submission fails. Leaving it pending would imply a reviewer could
      // receive it.
      this.store.closeApproval(approvalId, ticket.error.code);
      return block(ticket.error.code, ticket.error.message);
    }
    if (ticket.status === "rejected") {
      // Reject immediately when the graph finds no eligible requester role.
      this.store.closeApproval(approvalId, ticket.code);
      return block(ticket.code, ticket.feedback ?? "No eligible reviewer");
    }

    // Print the ticket ID to stderr so the reviewer can respond from a second terminal.
    process.stderr.write(
      `Awaiting approval ${approvalId} · tool ${request.modelName} · workspace ${request.context.workspace ?? "unknown"}\n` +
      `  In another terminal, list tickets with approvals tickets\n` +
      `  Respond with approvals decide ${approvalId} --decision approve --actor <reviewer> --roles <roles>\n`,
    );

    const verdict = await this.waitForVerdict(approvalId);
    if ("error" in verdict) {
      // Invalidate the ticket if polling fails or times out.
      this.store.closeApproval(approvalId, verdict.error.code);
      return block(verdict.error.code, verdict.error.message);
    }
    if (verdict.status !== "approved") {
      this.store.decideQuietly(approvalId, "reject", verdict.decidedBy ?? "langgraph");
      return block(verdict.code, verdict.feedback ?? "Reviewer rejected the write");
    }
    this.store.decideQuietly(approvalId, "approve", verdict.decidedBy ?? "langgraph");
    this.settleApproval(request.context.traceId, approvalId);
    this.grantedByToolCall.set(request.toolCallId, approvalId);
    this.store.addTrace({
      traceId: request.context.traceId,
      eventType: "hitl.approved",
      payload: { approval_id: approvalId, decided_by: verdict.decidedBy, feedback: verdict.feedback ?? "" },
    });
    return { block: false };
  }

  /**
   * Clear the pending marker when the graph returns a final decision. The loop checks pendingApproval at
   * the end of each turn and would otherwise pause for a later local approval.
   */
  private settleApproval(traceId: string, approvalId: string): void {
    if (this.pendingApprovalByTrace.get(traceId) === approvalId) {
      this.pendingApprovalByTrace.delete(traceId);
    }
  }

  /** Submit the ticket to the graph. An unavailable graph cannot grant approval. */
  private async openGraphTicket(
    request: InvokeRequest,
    approvalId: string,
  ): Promise<HitlVerdict | { error: { code: string; message: string } }> {
    const approval = this.store.getApproval(approvalId);
    const tool = this.registry.getByModelName(request.modelName);
    if (!approval || !tool) return { error: { code: "APPROVAL_NOT_FOUND", message: "Local approval or tool definition is missing" } };
    try {
      const verdict = await this.hitl.openTicket({
        ticketId: approval.id,
        traceId: request.context.traceId,
        tenantId: request.context.tenantId,
        userId: request.context.userId,
        roles: request.context.roles,
        toolName: request.modelName,
        argsDigest: approval.args_digest,
        workspace: request.context.workspace ?? "unknown",
        risk: tool.metadata.risk,
        reason: "Human confirmation is required for these arguments",
      });
      this.store.addTrace({
        traceId: request.context.traceId,
        eventType: "hitl.ticket_opened",
        payload: { ticket_id: verdict.ticketId, status: verdict.status, code: verdict.code },
      });
      return verdict;
    } catch (error) {
      const code = error instanceof HitlGatewayError ? error.code : "HITL_UNREACHABLE";
      return { error: { code, message: error instanceof Error ? error.message : "Approval service is unreachable" } };
    }
  }

  /**
   * Poll for a final decision. The checkpointed interrupt survives service restarts and allows review
   * from another terminal.
   */
  private async waitForVerdict(approvalId: string): Promise<HitlVerdict | { error: { code: string; message: string } }> {
    const deadline = Date.now() + this.hitlWaitTimeoutMs;
    for (;;) {
      try {
        const verdict = await this.hitl.getTicket(approvalId);
        if (verdict.status !== "awaiting_human") return verdict;
      } catch (error) {
        const code = error instanceof HitlGatewayError ? error.code : "HITL_UNREACHABLE";
        return { error: { code, message: error instanceof Error ? error.message : "Approval service is unreachable" } };
      }
      if (Date.now() >= deadline) {
        return {
          error: { code: "APPROVAL_TIMEOUT", message: `Approval timed out after ${this.hitlWaitTimeoutMs} ms. This call has expired.` },
        };
      }
      await new Promise((resolve) => setTimeout(resolve, HITL_POLL_INTERVAL_MS));
    }
  }

  /** Consume the authorization once before passing it to executeApproval. */
  grantFor(toolCallId: string): string | undefined {
    const id = this.grantedByToolCall.get(toolCallId);
    this.grantedByToolCall.delete(toolCallId);
    return id;
  }

  async executePreparedById(
    context: ExecutionContext,
    toolCallId: string,
    modelName: string,
    args: Record<string, unknown>,
  ): Promise<InvocationResult> {
    const grantedId = this.grantFor(toolCallId);
    if (grantedId) return this.executeApproval(grantedId);
    const prepared = this.prepared.get(toolCallId);
    if (!prepared) return this.invoke({ context, toolCallId, modelName, args });
    this.prepared.delete(toolCallId);
    return this.executePrepared(prepared);
  }

  async executeApproval(id: string, suppliedArgs?: Record<string, unknown>): Promise<InvocationResult> {
    const approval = this.store.getApproval(id);
    if (!approval || approval.status !== "approved") {
      return failure("APPROVAL_NOT_EXECUTABLE", "Approval is missing, expired, or already consumed");
    }
    const context = JSON.parse(approval.context_json) as ExecutionContext;
    if (this.workspace && context.workspace !== this.workspace) {
      return failure("APPROVAL_BINDING_MISMATCH", "Execute in the workspace where approval was requested");
    }
    const storedArgs = JSON.parse(approval.args_json) as Record<string, unknown>;
    const args = suppliedArgs ?? storedArgs;
    const expected = approvalDigest({
      traceId: approval.trace_id,
      toolCallId: approval.tool_call_id,
      toolName: approval.tool_name,
      context,
      args,
    });
    if (expected !== approval.args_digest || canonicalJson(args) !== canonicalJson(storedArgs)) {
      return failure("APPROVAL_BINDING_MISMATCH", "Tool arguments changed after approval");
    }
    if (!this.store.claimApproval(id)) return failure("APPROVAL_NOT_EXECUTABLE", "Another executor has already claimed this approval");

    let tool: RegisteredTool;
    let validatedArgs: Record<string, unknown>;
    try {
      tool = this.registry.getByModelName(approval.tool_name);
      validatedArgs = validateArgs(tool, approval.tool_call_id, args);
    } catch (error) {
      this.store.finishApproval(id, "failed", "INVALID_ARGUMENT");
      return failure("INVALID_ARGUMENT", error instanceof Error ? error.message : "Argument validation failed");
    }
    // Validate arguments loaded from the approval database and recheck policy. Approval applies only to
    // the specified operation and path.
    const breach = findContractBreach(tool, validatedArgs, context);
    if (breach) {
      this.store.finishApproval(id, "failed", breach.code);
      return failure(breach.code, breach.reason);
    }
    const policy = this.policy.evaluate(context, tool, validatedArgs, { approvalSatisfied: true });
    if (policy.action !== "allow") {
      this.store.finishApproval(id, "failed", policy.code);
      return failure(policy.code, policy.reason);
    }

    const result = await this.executePrepared({
      context,
      toolCallId: approval.tool_call_id,
      modelName: approval.tool_name,
      args,
      tool,
      validatedArgs,
    });
    this.store.finishApproval(id, result.ok ? "consumed" : "failed", result.ok ? undefined : result.code);
    return result;
  }

  pendingApproval(traceId: string): string | undefined {
    return this.pendingApprovalByTrace.get(traceId);
  }

  wasAudited(toolCallId: string): boolean {
    return this.auditedCalls.has(toolCallId);
  }

  recordPiImmediateFailure(input: {
    context: ExecutionContext;
    toolCallId: string;
    modelName: string;
    args: Record<string, unknown>;
    code?: string;
    message: string;
  }): void {
    if (this.wasAudited(input.toolCallId)) return;
    this.reject(
      {
        context: input.context,
        toolCallId: input.toolCallId,
        modelName: input.modelName,
        args: input.args,
      },
      input.code ?? "PI_TOOL_ERROR",
      input.message,
    );
  }

  private reject(
    request: InvokeRequest,
    code: string,
    reason: string,
    validatedArgs: Record<string, unknown> = request.args,
  ): InvocationResult {
    let internalName = request.modelName;
    let sensitiveFields: string[] | undefined;
    try {
      const tool = this.registry.getByModelName(request.modelName);
      internalName = tool.metadata.internalName;
      sensitiveFields = tool.metadata.sensitiveFields;
    } catch {
      // Unknown calls still need an audit record.
    }
    this.store.addAudit({
      eventType: "policy_decision",
      context: request.context,
      toolCallId: request.toolCallId,
      toolName: internalName,
      status: "deny",
      code,
      input: redact(validatedArgs, sensitiveFields),
    });
    this.auditedCalls.add(request.toolCallId);
    this.store.addTrace({
      traceId: request.context.traceId,
      eventType: "tool.denied",
      payload: { tool_call_id: request.toolCallId, tool_name: request.modelName, code, reason },
    });
    return { ok: false, action: "deny", code, content: reason, attempts: 0 };
  }

  private async executePrepared(prepared: PreparedCall): Promise<InvocationResult> {
    const startedAt = Date.now();
    const { tool } = prepared;
    const maxAttempts = tool.metadata.idempotent ? tool.metadata.maxRetries + 1 : 1;
    let lastError: unknown;
    let attemptsUsed = 0;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      attemptsUsed = attempt;
      const timeoutController = new AbortController();
      try {
        const output = await runWithDeadline(
          () => tool.handler({
            toolCallId: prepared.toolCallId,
            args: prepared.validatedArgs,
            context: prepared.context,
            signal: timeoutController.signal,
          }),
          tool.metadata.timeoutMs,
          timeoutController,
          // Require read risk as well as idempotence before retrying a timeout. A misconfigured
          // idempotent flag must never cause a second write.
          tool.metadata.risk === "read",
        );
        return this.success(prepared, output, attempt, Date.now() - startedAt);
      } catch (error) {
        lastError = error;
        const retryable = lastError instanceof ToolRuntimeError && lastError.retryable;
        if (!retryable || attempt >= maxAttempts) break;
        await new Promise((resolve) => setTimeout(resolve, Math.min(25 * 2 ** (attempt - 1), 100)));
      }
    }

    if (tool.fallbackHandler && lastError instanceof ToolRuntimeError && lastError.retryable) {
      try {
        const fallbackController = new AbortController();
        const output = await runWithDeadline(
          () => tool.fallbackHandler!({
            toolCallId: prepared.toolCallId,
            args: prepared.validatedArgs,
            context: prepared.context,
            signal: fallbackController.signal,
          }),
          tool.metadata.timeoutMs,
          fallbackController,
          false, // The fallback is the last attempt. A fallback timeout ends execution.
        );
        return this.success(prepared, output, attemptsUsed, Date.now() - startedAt, "FALLBACK_OK");
      } catch (fallbackError) {
        lastError = fallbackError;
      }
    }

    const code = lastError instanceof ToolRuntimeError ? lastError.code : "TOOL_EXECUTION_FAILED";
    const message = lastError instanceof Error ? lastError.message : "Tool execution failed";
    this.store.addAudit({
      eventType: "tool_execution",
      context: prepared.context,
      toolCallId: prepared.toolCallId,
      toolName: tool.metadata.internalName,
      status: "error",
      code,
      input: redact(prepared.validatedArgs, tool.metadata.sensitiveFields),
      output: clipForAudit(message, this.contextRules),
      latencyMs: Date.now() - startedAt,
    });
    this.auditedCalls.add(prepared.toolCallId);
    this.store.addTrace({
      traceId: prepared.context.traceId,
      eventType: "tool.failed",
      payload: { tool_call_id: prepared.toolCallId, tool_name: tool.modelName, code },
    });
    return { ok: false, action: "deny", code, content: message, attempts: attemptsUsed };
  }

  private success(
    prepared: PreparedCall,
    rawOutput: unknown,
    attempts: number,
    latencyMs: number,
    code = "OK",
  ): InvocationResult {
    const output = redact(rawOutput, prepared.tool.metadata.sensitiveFields);
    this.store.addAudit({
      eventType: "tool_execution",
      context: prepared.context,
      toolCallId: prepared.toolCallId,
      toolName: prepared.tool.metadata.internalName,
      status: "success",
      code,
      input: redact(prepared.validatedArgs, prepared.tool.metadata.sensitiveFields),
      // The model receives the full result. Store a whole-line preview and the full-text hash in the
      // audit so later comparisons can account for truncation.
      output: clipForAudit(output, this.contextRules),
      latencyMs,
    });
    this.auditedCalls.add(prepared.toolCallId);
    this.store.addTrace({
      traceId: prepared.context.traceId,
      eventType: "tool.completed",
      payload: {
        tool_call_id: prepared.toolCallId,
        tool_name: prepared.modelName,
        attempts,
        latency_ms: latencyMs,
        code,
      },
    });
    return { ok: true, action: "allow", code, content: output, attempts };
  }
}

async function runWithDeadline<T>(
  work: () => Promise<T>,
  timeoutMs: number,
  controller: AbortController,
  retryOnTimeout = true,
): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timeout = setTimeout(() => {
      controller.abort();
      // A timeout leaves the outcome unknown. executePrepared decides whether idempotence permits a retry
      // to avoid repeating side effects.
      reject(new ToolRuntimeError("TOOL_TIMEOUT", "Tool execution timed out", retryOnTimeout));
    }, timeoutMs);
  });
  try {
    return await Promise.race([work(), deadline]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

function toolToPi(tool: RegisteredTool): Tool {
  return {
    name: tool.modelName,
    description: tool.metadata.description,
    parameters: tool.metadata.parameters,
  };
}

function callToPi(id: string, name: string, args: Record<string, unknown>): ToolCall {
  return { type: "toolCall", id, name, arguments: structuredClone(args) as ToolCall["arguments"] };
}

function failure(code: string, message: string): InvocationResult {
  return { ok: false, action: "deny", code, content: message, attempts: 0 };
}

export function redact(value: unknown, configured: string[] = []): unknown {
  const sensitive = new Set(configured.map((item) => item.toLowerCase()));
  if (Array.isArray(value)) return value.map((item) => redact(item, configured));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, item]) => [
        key,
        sensitive.has(key.toLowerCase()) || GENERIC_SENSITIVE_KEYS.test(key) ? "***" : redact(item, configured),
      ]),
    );
  }
  return value;
}

function validateArgs(tool: RegisteredTool, id: string, args: Record<string, unknown>): Record<string, unknown> {
  if (tool.metadata.strictArguments && !Check(tool.metadata.parameters, args)) {
    throw new Error("Arguments violate the tool's JSON types or bounds");
  }
  return validateToolArguments(toolToPi(tool), callToPi(id, tool.modelName, args)) as Record<string, unknown>;
}
