import type { PlatformStore } from "./store.js";

/** Only these two tools write files that count toward delivery. */
const WRITE_TOOLS = new Set(["write_file", "apply_patch"]);

/** Columns read from audit_records. */
interface AuditRow {
  id: string;
  event_type: string;
  tool_call_id: string;
  tool_name: string;
  code: string;
  input_json: string | null;
}

/** Columns read from trace_events. */
interface TraceRow {
  event_type: string;
  payload_json: string;
}

export interface DeliverableEvidence {
  tool_call_id: string;
  tool_name: string;
  path: string;
  code: string;
  /** True for a write superseded by a later successful write to the same path. */
  superseded: boolean;
  /** Upstream rejection code joined by toolCallId. Usually absent for successful writes. */
  upstream_reject: string | null;
  approval_id: string | null;
  approved_by: string | null;
  evidence: string;
}

export interface DeliverableVerification {
  /** Task type for this run, or null when none was selected. */
  task: string | null;
  task_label: string | null;
  /** Expected output path from the task's deliverable field in config/tasks.yaml. */
  expected_path: string | null;
  /** Eligible approval roles from the task's approval.approvers. */
  approvers: string[];
  /** Selected decider (mock or real) and its script, if any. */
  decider: { kind: string; label: string; script: string | null; degraded: boolean };
  /** Whether the audit records a successful write of the deliverable. */
  delivered: boolean;
  /** Track claims in the final answer separately from verified delivery. */
  model_claims: boolean;
  /** Flag a delivery claim without a matching audited write. */
  claim_without_evidence: boolean;
  attempts: DeliverableEvidence[];
}

/**
 * Match the task's declared output path against successful audited writes.
 *
 * A model can report passing tests even after PATCH_CONTEXT_NOT_FOUND. The runtime owns the audit that
 * establishes whether the write succeeded.
 */
export function verifyDeliverable(
  store: PlatformStore,
  input: {
    traceId: string;
    task?: { id: string; label: string; deliverable?: string; approvers?: string[] };
    decider: { kind: string; label: string; script: string | null; degraded: boolean };
    finalAnswer: string;
  },
): DeliverableVerification {
  const audit = store.listAudit(input.traceId) as unknown as AuditRow[];
  const trace = store.getTrace(input.traceId) as unknown as TraceRow[];
  const rejectByToolCall = new Map<string, string>();
  for (const row of audit) {
    if (row.event_type !== "tool.denied" && row.event_type !== "tool.failed") continue;
    if (row.code === "OK") continue;
    rejectByToolCall.set(row.tool_call_id, `${row.event_type}:${row.code}`);
  }
  const approvalByToolCall = new Map<string, string>();
  const approverById = new Map<string, string>();
  for (const event of trace) {
    const payload = JSON.parse(event.payload_json) as Record<string, unknown>;
    if (event.event_type === "tool.approval_requested" && payload.approval_id) {
      approvalByToolCall.set(String(payload.tool_call_id), String(payload.approval_id));
    }
    if (event.event_type === "hitl.approved" && payload.approval_id) {
      approverById.set(String(payload.approval_id), String(payload.decided_by ?? "unknown"));
    }
  }

  const expectedPath = input.task?.deliverable;
  const claimsPath = Boolean(expectedPath) && input.finalAnswer.includes(String(expectedPath));
  /**
   * Collect executed writes from tool_execution and blocked attempts from policy_decision. The evaluator
   * needs each attempt, including approvals and contract rejections.
   */
  const writes = audit
    .filter((row) => (row.event_type === "tool_execution" || row.event_type === "policy_decision") && WRITE_TOOLS.has(row.tool_name))
    .filter((row) => !expectedPath || pathOf(row) === expectedPath);
  const successes = writes.filter((row) => row.event_type === "tool_execution" && row.code === "OK");
  const lastSuccess = successes[successes.length - 1];

  const attempts: DeliverableEvidence[] = writes.map((row) => {
    const approvalId = approvalByToolCall.get(row.tool_call_id) ?? null;
    return {
      tool_call_id: row.tool_call_id,
      tool_name: row.tool_name,
      path: pathOf(row),
      code: row.code,
      superseded: lastSuccess !== undefined && row.id !== lastSuccess.id,
      upstream_reject: rejectByToolCall.get(row.tool_call_id) ?? null,
      approval_id: approvalId,
      approved_by: approvalId ? approverById.get(approvalId) ?? null : null,
      evidence: `audit:${row.id}`,
    };
  });

  return {
    task: input.task?.id ?? null,
    task_label: input.task?.label ?? null,
    expected_path: expectedPath ?? null,
    approvers: input.task?.approvers ?? [],
    decider: input.decider,
    delivered: lastSuccess !== undefined,
    model_claims: claimsPath,
    claim_without_evidence: claimsPath && lastSuccess === undefined,
    attempts,
  };
}

function pathOf(row: AuditRow): string {
  try {
    const args = JSON.parse(String(row.input_json)) as Record<string, unknown>;
    return typeof args.path === "string" ? args.path : "";
  } catch {
    return "";
  }
}

/**
 * The CLI and pi extension use the same delivery verdict and display format.
 */
export function deliverableLine(v: DeliverableVerification): string {
  return (
    `[Deliverable] ${v.expected_path ?? "(unspecified)"} · audited write: ${v.delivered ? "yes" : "no"}` +
    ` · mentioned by model: ${v.model_claims ? "yes" : "no"} · unsupported claim: ${v.claim_without_evidence ? "yes" : "no"}`
  );
}
