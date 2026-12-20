import type { HitlConfig } from "../config.js";
/**
 * Runtime client for the approval graph. hitl/graph.py owns eligibility, self-approval checks, and
 * decisions.
 */

export interface HitlTicketRequest {
  /** Use the local approval record ID as the graph ticket ID. */
  ticketId: string;
  traceId: string;
  tenantId: string;
  userId: string;
  roles: string[];
  toolName: string;
  argsDigest: string;
  workspace: string;
  risk: string;
  reason: string;
}

export interface HitlVerdict {
  ticketId: string;
  status: string;
  code: string;
  decidedBy?: string;
  feedback?: string;
}

export interface HitlDecision {
  action: "approve" | "reject";
  actor: string;
  roles: string[];
  feedback?: string;
}

export class HitlGatewayError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "HitlGatewayError";
  }
}

export interface HitlGateway {
  /** False uses local SQLite approvals without an HTTP request. */
  readonly enabled: boolean;
  openTicket(request: HitlTicketRequest): Promise<HitlVerdict>;
  decide(ticketId: string, decision: HitlDecision): Promise<HitlVerdict>;
  getTicket(ticketId: string): Promise<HitlVerdict>;
  listTickets(): Promise<HitlVerdict[]>;
}

const LOCAL_ONLY: HitlGateway = {
  enabled: false,
  async openTicket() {
    throw new HitlGatewayError("HITL_DISABLED", "Graph approvals are disabled. Tickets are managed locally.");
  },
  async decide() {
    throw new HitlGatewayError("HITL_DISABLED", "Graph approvals are disabled. Record decisions in the local store.");
  },
  async getTicket() {
    throw new HitlGatewayError("HITL_DISABLED", "Graph approvals are disabled. No remote tickets are available.");
  },
  async listTickets() {
    throw new HitlGatewayError("HITL_DISABLED", "Graph approvals are disabled. No remote tickets are available.");
  },
};

/** Use the local approvals table for unit tests and offline runs. */
export function disabledHitlGateway(): HitlGateway {
  return LOCAL_ONLY;
}

export function createHitlGateway(config: HitlConfig): HitlGateway {
  return config.mode === "http" ? new HttpHitlGateway(config) : disabledHitlGateway();
}

class HttpHitlGateway implements HitlGateway {
  readonly enabled = true;

  constructor(private readonly config: HitlConfig) {}

  openTicket(request: HitlTicketRequest): Promise<HitlVerdict> {
    return this.call("POST", "/tickets", {
      ticket_id: request.ticketId,
      trace_id: request.traceId,
      tenant_id: request.tenantId,
      user_id: request.userId,
      roles: request.roles,
      tool_name: request.toolName,
      args_digest: request.argsDigest,
      workspace: request.workspace,
      risk: request.risk,
      reason: request.reason,
      approvers: this.config.approvers,
    });
  }

  decide(ticketId: string, decision: HitlDecision): Promise<HitlVerdict> {
    return this.call("POST", `/tickets/${encodeURIComponent(ticketId)}/resume`, {
      action: decision.action,
      actor: decision.actor,
      roles: decision.roles,
      feedback: decision.feedback ?? "",
    });
  }

  getTicket(ticketId: string): Promise<HitlVerdict> {
    return this.call("GET", `/tickets/${encodeURIComponent(ticketId)}`);
  }

  async listTickets(): Promise<HitlVerdict[]> {
    const body = await this.raw("GET", "/tickets");
    const tickets = Array.isArray((body as { tickets?: unknown }).tickets)
      ? ((body as { tickets: Record<string, unknown>[] }).tickets ?? [])
      : [];
    return tickets.map(toVerdict);
  }

  private async call(method: string, path: string, body?: unknown): Promise<HitlVerdict> {
    return toVerdict(await this.raw(method, path, body));
  }

  private async raw(method: string, path: string, body?: unknown): Promise<unknown> {
    const apiKey = process.env[this.config.apiKeyEnv];
    if (!apiKey) {
      throw new HitlGatewayError("HITL_KEY_MISSING", `Approval service requires environment variable ${this.config.apiKeyEnv}`);
    }
    let response: Response;
    try {
      response = await fetch(new URL(path, this.config.baseUrl), {
        method,
        headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.config.timeoutMs),
      });
    } catch (error) {
      // Report connectivity failures explicitly. Only the graph can grant approval in HTTP mode.
      throw new HitlGatewayError(
        "HITL_UNREACHABLE",
        `Cannot reach approval service at ${this.config.baseUrl}. Start hitl/service.py (${error instanceof Error ? error.message : String(error)})`,
      );
    }
    const text = await response.text();
    const parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    if (!response.ok) {
      throw new HitlGatewayError(
        String(parsed.code ?? `HTTP_${response.status}`),
        String(parsed.message ?? `Approval service returned HTTP ${response.status}`),
      );
    }
    return parsed;
  }
}

function toVerdict(body: unknown): HitlVerdict {
  const record = (body ?? {}) as Record<string, unknown>;
  return {
    ticketId: String(record.ticket_id ?? ""),
    status: String(record.status ?? "unknown"),
    code: String(record.code ?? ""),
    decidedBy: record.decided_by ? String(record.decided_by) : undefined,
    feedback: record.feedback ? String(record.feedback) : undefined,
  };
}
