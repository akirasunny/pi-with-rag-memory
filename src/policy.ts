import type { ApprovalGate } from "./config.js";
import type {
  ExecutionContext,
  PolicyConfig,
  PolicyDecision,
  RegisteredTool,
} from "./domain.js";
import type { Sandbox } from "./sandbox.js";

/** Path argument names checked by policy for the ten repository tools. */
const PATH_ARGUMENTS = ["path", "file_path", "test_file"];

export class PolicyEngine {
  constructor(
    private readonly config: PolicyConfig,
    private readonly sandbox?: Sandbox,
    /** The approval gate is a constructor argument because it varies by task. */
    private readonly gate: ApprovalGate = { mode: "auto", tools: [] },
  ) {}

  permissionsFor(context: ExecutionContext): Set<string> {
    return new Set(context.roles.flatMap((role) => this.config.rolePermissions[role] ?? []));
  }

  isVisible(context: ExecutionContext, internalName: string): boolean {
    return (this.config.agentToolAllowlist[context.agentName] ?? []).some((pattern) =>
      pattern.endsWith("*") ? internalName.startsWith(pattern.slice(0, -1)) : internalName === pattern,
    );
  }

  evaluate(
    context: ExecutionContext,
    tool: RegisteredTool,
    args: Record<string, unknown>,
    options: { approvalSatisfied?: boolean } = {},
  ): PolicyDecision {
    if (!this.isVisible(context, tool.metadata.internalName)) {
      return { action: "deny", code: "TOOL_NOT_VISIBLE", reason: "Tool is outside the agent's allowlist" };
    }

    const permissions = this.permissionsFor(context);
    const missing = tool.metadata.permissions.filter((permission) => !permissions.has(permission));
    if (missing.length > 0) {
      return { action: "deny", code: "RBAC_DENIED", reason: `Missing permissions: ${missing.join(", ")}` };
    }

    if (context.mode === "plan" && tool.metadata.risk !== "read") {
      return { action: "deny", code: "PLAN_MODE_DENIED", reason: "Writes are disabled in plan mode" };
    }

    if (this.sandbox) {
      const write = tool.metadata.risk !== "read";
      for (const key of PATH_ARGUMENTS) {
        const value = args[key];
        if (typeof value !== "string") continue;
        const violation = this.sandbox.inspect(value, { write });
        if (violation) {
          return { action: "deny", code: violation.code, reason: violation.reason };
        }
      }
    }

    // Apply the task's gate here so the same write_file tool can require different approvals across
    // tasks.
    if (this.gate.mode === "none" && tool.metadata.requiresConfirmation) {
      // Record skipped review in its own audit event.
      return { action: "allow", code: "APPROVAL_GATE_OFF", reason: "This task uses approval.gate=none. The tool can run without human confirmation." };
    }
    const listedByTask = this.gate.tools.includes(tool.modelName);
    if ((tool.metadata.requiresConfirmation || listedByTask) && !options.approvalSatisfied) {
      return {
        action: "confirm",
        code: "APPROVAL_REQUIRED",
        reason: listedByTask && !tool.metadata.requiresConfirmation ? "The task's approval gate explicitly lists this tool" : "Human confirmation is required for these arguments",
      };
    }

    return { action: "allow", code: "OK", reason: "Policy checks passed" };
  }
}
