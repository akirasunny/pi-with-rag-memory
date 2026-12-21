import { createHash } from "node:crypto";
import { estimateTokens } from "@earendil-works/pi-agent-core";

/**
 * renderContext bounds the conversation deterministically. summarizeStep reduces older steps to a line
 * each. clipForAudit stores whole leading lines and a hash of the complete output.
 *
 * pi's compact() asks a model to summarize. Rule-based compression works with the offline decider and
 * reproduces the same output for evaluation.
 */
export interface ContextRules {
  keepRecentTurns: number;
  auditMaxLines: number;
  auditMaxChars: number;
}

/** Fallback limits match config/platform.yaml. */
export const DEFAULT_CONTEXT_RULES: ContextRules = {
  keepRecentTurns: 2,
  auditMaxLines: 30,
  auditMaxChars: 4_000,
};

export interface RenderableMessage {
  role: string;
  content: unknown;
  [key: string]: unknown;
}

export interface ContextStats {
  /** Whether rendering replaced any context. Keep the original when the summary would be longer. */
  applied: boolean;
  steps_total: number;
  steps_summarized: number;
  chars_before: number;
  chars_after: number;
  tokens_before: number;
  tokens_after: number;
  rendered_hash: string;
}

export interface RenderedContext {
  messages: RenderableMessage[];
  stats: ContextStats;
}

export function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        const item = part as Record<string, unknown>;
        if (typeof item?.text === "string") return item.text;
        if (item?.type === "toolCall") {
          return `${String(item.name)}(${canonicalArgs(item.arguments ?? item.args)})`;
        }
        return "";
      })
      .filter(Boolean)
      .join(" ");
  }
  return "";
}

function canonicalArgs(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const entries = Object.entries(value as Record<string, unknown>).sort(([left], [right]) =>
    left.localeCompare(right),
  );
  return entries.map(([key, item]) => `${key}=${typeof item === "string" ? item : JSON.stringify(item)}`).join(", ");
}

/** An assistant message and its following toolResult messages form one step. Preserve other messages verbatim. */
function splitSteps(messages: RenderableMessage[]): { pinned: RenderableMessage[]; steps: RenderableMessage[][] } {
  const pinned: RenderableMessage[] = [];
  const steps: RenderableMessage[][] = [];
  for (const message of messages) {
    if (message.role === "assistant") {
      steps.push([message]);
      continue;
    }
    if (message.role === "toolResult" && steps.length > 0) {
      steps[steps.length - 1].push(message);
      continue;
    }
    pinned.push(message);
  }
  return { pinned, steps };
}

/**
 * Summarize the action and result, including exact arguments for replay. Omit the result body to keep the
 * summary small.
 */
export function summarizeStep(index: number, step: RenderableMessage[]): string {
  const assistant = step.find((message) => message.role === "assistant");
  const calls = ((assistant?.content ?? []) as unknown[]).filter(
    (part) => (part as Record<string, unknown>)?.type === "toolCall",
  ) as Array<Record<string, unknown>>;
  const results = step.filter((message) => message.role === "toolResult");

  const label = (call: Record<string, unknown> | undefined, result: RenderableMessage | undefined): string => {
    const name = String(call?.name ?? result?.toolName ?? "unknown");
    const args = canonicalArgs(call?.arguments ?? call?.args);
    const text = textOf(result?.content);
    const code = resultError(result) ? String(result?.code ?? "ERROR") : "OK";
    return `${name}(${args}) → ${code} · ${lineCount(text)} lines / ${text.length} chars`;
  };

  const head = calls.length > 0 ? calls : results.map(() => undefined);
  const parts = head.map((call, position) => label(call, results[position]));
  const lines = step.reduce((total, message) => total + lineCount(textOf(message.content)), 0);
  return `Step ${index}: ${parts.join("; ") || "no tool calls"} · ${lines} lines omitted`;
}

function resultError(result: RenderableMessage | undefined): boolean {
  return Boolean((result as Record<string, unknown> | undefined)?.isError);
}

function lineCount(text: string): number {
  return text.length === 0 ? 0 : text.split("\n").length;
}

function summaryMessage(summaries: string[]): RenderableMessage {
  return {
    role: "user",
    content:
      `[Context compressed] Summaries of ${summaries.length} earlier steps:\n` +
      summaries.map((line) => `  ${line}`).join("\n") +
      `\nRepeat the recorded tool call with the same arguments to read its output. Base implementation claims on the original text.`,
    timestamp: 0,
  };
}

/**
 * Use pi's per-message estimateTokens heuristic (roughly one token per four characters) before and after
 * rendering. estimateContextTokens may reuse the same provider usage in both cases and hide savings.
 * Exclude system messages from both counts.
 */
function tokenSum(messages: RenderableMessage[]): number {
  return messages.reduce((total, message) => total + estimateTokens(message as never), 0);
}

export function renderContext(
  messages: RenderableMessage[],
  rules: ContextRules,
): RenderedContext {
  const charsBefore = messages.reduce((total, message) => total + textOf(message.content).length, 0);
  const tokensBefore = tokenSum(messages);
  const { pinned, steps } = splitSteps(messages);

  if (steps.length <= rules.keepRecentTurns) {
    return { messages, stats: statsOf(messages, steps.length, 0, false, charsBefore, tokensBefore) };
  }

  const summarized = steps.slice(0, steps.length - rules.keepRecentTurns);
  const kept = steps.slice(steps.length - rules.keepRecentTurns);
  const summaries = summarized.map((step, index) => summarizeStep(index + 1, step));
  const rendered = [...pinned, summaryMessage(summaries), ...kept.flat()];
  const charsAfter = rendered.reduce((total, message) => total + textOf(message.content).length, 0);

  // Keep short steps verbatim when a summary would take more space.
  if (charsAfter >= charsBefore) {
    return { messages, stats: statsOf(messages, steps.length, 0, false, charsBefore, tokensBefore) };
  }
  return {
    messages: rendered,
    stats: statsOf(rendered, steps.length, summarized.length, true, charsBefore, tokensBefore),
  };
}

function statsOf(
  rendered: RenderableMessage[],
  stepsTotal: number,
  stepsSummarized: number,
  applied: boolean,
  charsBefore: number,
  tokensBefore: number,
): ContextStats {
  const charsAfter = rendered.reduce((total, message) => total + textOf(message.content).length, 0);
  return {
    applied,
    steps_total: stepsTotal,
    steps_summarized: stepsSummarized,
    chars_before: charsBefore,
    chars_after: charsAfter,
    tokens_before: tokensBefore,
    tokens_after: tokenSum(rendered),
    rendered_hash: sha256(rendered.map((message) => `${message.role}:${textOf(message.content)}`).join("\n")),
  };
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/**
 * Keep a whole-line preview, total line count, and full-text hash so an audit can verify the original
 * without storing the entire tool result.
 */
export interface AuditClip {
  text: string;
  truncated: boolean;
  total_lines: number;
  total_chars: number;
  kept_lines: number;
  full_sha256: string;
}

export function clipForAudit(value: unknown, rules: ContextRules): AuditClip {
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2) ?? "";
  const lines = text.length === 0 ? [] : text.split("\n");
  const kept: string[] = [];
  let chars = 0;
  for (const line of lines) {
    if (kept.length >= rules.auditMaxLines) break;
    if (chars + line.length + 1 > rules.auditMaxChars) break;
    kept.push(line);
    chars += line.length + 1;
  }
  const truncated = kept.length < lines.length;
  return {
    text: truncated ? `${kept.join("\n")}\n[${lines.length - kept.length} lines omitted from the audit. See full_sha256 for the full-text hash.]` : text,
    truncated,
    total_lines: lines.length,
    total_chars: text.length,
    kept_lines: kept.length,
    full_sha256: sha256(text),
  };
}
