import { canonicalJson } from "./store.js";

export interface LoopBudgetConfig {
  maxTurns: number;
  maxToolCalls: number;
  maxRepeatedCall: number;
  maxTotalTokens: number;
  maxCostUsd: number;
  maxDurationMs: number;
}

export interface GuardDecision {
  allow: boolean;
  code: string;
  reason: string;
}

export interface StopDecision {
  stop: boolean;
  code: string;  reason: string;
}

export class LoopGuard {
  private turns = 0;
  private toolCalls = 0;
  private totalTokens = 0;
  private costUsd = 0;
  private readonly startedAt = Date.now();
  private readonly repeatedCalls = new Map<string, number>();

  constructor(private readonly budget: LoopBudgetConfig) {}

  beforeToolCall(toolName: string, args: Record<string, unknown>): GuardDecision {
    if (Date.now() - this.startedAt >= this.budget.maxDurationMs) {
      return deny("MAX_DURATION", "Run duration limit exceeded");
    }
    if (this.toolCalls >= this.budget.maxToolCalls) {
      return deny("MAX_TOOL_CALLS", "Tool call budget exhausted");
    }
    const signature = `${toolName}:${canonicalJson(args)}`;
    const count = (this.repeatedCalls.get(signature) ?? 0) + 1;
    if (count > this.budget.maxRepeatedCall) {
      return deny("REPEATED_TOOL_CALL", "Repeated call with identical tool and arguments");
    }
    this.repeatedCalls.set(signature, count);
    this.toolCalls += 1;
    return { allow: true, code: "OK", reason: "Tool call is within budget" };
  }

  observeAssistantUsage(input: { totalTokens: number; costUsd: number }): void {
    this.totalTokens += input.totalTokens;
    this.costUsd += input.costUsd;
  }

  observeTurn(): void {
    this.turns += 1;
  }

  shouldStop(pendingApprovalId?: string): StopDecision {
    if (pendingApprovalId) return stop("AWAITING_APPROVAL", "Tool call is awaiting approval");
    if (this.turns >= this.budget.maxTurns) return stop("MAX_TURNS", "Turn limit reached");
    if (this.toolCalls >= this.budget.maxToolCalls) return stop("MAX_TOOL_CALLS", "Tool call budget exhausted");
    if (this.totalTokens >= this.budget.maxTotalTokens) return stop("MAX_TOKENS", "Token budget exhausted");
    if (this.costUsd >= this.budget.maxCostUsd) return stop("MAX_COST", "Cost budget exhausted");
    if (Date.now() - this.startedAt >= this.budget.maxDurationMs) return stop("MAX_DURATION", "Run duration limit exceeded");
    return { stop: false, code: "CONTINUE", reason: "Within budget" };
  }

  snapshot(): Record<string, number> {
    return {
      turns: this.turns,
      tool_calls: this.toolCalls,
      total_tokens: this.totalTokens,
      cost_usd: this.costUsd,
      elapsed_ms: Date.now() - this.startedAt,
    };
  }
}

/** Per-million-token prices from the model configuration. */
export interface TokenPrices {
  inputPerMillion: number;
  outputPerMillion: number;
  cacheReadPerMillion: number;
}

export interface UsageWithCost {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: { total: number };
}

/**
 * Count newly processed prompt and completion tokens toward the token budget.
 *
 * pi's totalTokens includes input, output, cacheRead, and cacheWrite. Using that total can double-count
 * cached prompt tokens and exhaust max_total_tokens prematurely.
 */
export function freshTokensOf(usage: { input: number; output: number }): number {
  return usage.input + usage.output;
}

/**
 * Use the model's reported cost when available. The offline faux decider reports zero, so calculate its
 * cost from configured prices to exercise MAX_COST in demos and CI.
 */
export function costUsdOf(usage: UsageWithCost, prices: TokenPrices): number {
  if (usage.cost.total > 0) return usage.cost.total;
  return (
    (usage.input * prices.inputPerMillion +
      usage.output * prices.outputPerMillion +
      usage.cacheRead * prices.cacheReadPerMillion +
      usage.cacheWrite * prices.inputPerMillion) /
    1_000_000
  );
}

function deny(code: string, reason: string): GuardDecision {
  return { allow: false, code, reason };
}

function stop(code: string, reason: string): StopDecision {
  return { stop: true, code, reason };
}
