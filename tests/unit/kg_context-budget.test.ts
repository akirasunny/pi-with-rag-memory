import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  clipForAudit,
  renderContext,
  summarizeStep,
  DEFAULT_CONTEXT_RULES,
  type RenderableMessage,
} from "../../src/context-budget.js";
import { runManagedAgent } from "../../src/pi/agent-runner.js";
import type { ScriptedStep } from "../../src/pi/decider.js";
import { createWorkspaceHarness, type WorkspaceHarness } from "./helpers/workspace.js";

const rules = { ...DEFAULT_CONTEXT_RULES, keepRecentTurns: 2 };

/** A step pairs an assistant tool call with its following toolResult. */
function step(index: number, body: string): RenderableMessage[] {
  return [
    {
      role: "assistant",
      content: [
        { type: "text", text: `第${index}步要做的事` },
        { type: "toolCall", id: `call-${index}`, name: "read_file", arguments: { path: `src/f${index}.ts` } },
      ],
    },
    {
      role: "toolResult",
      toolCallId: `call-${index}`,
      toolName: "read_file",
      isError: false,
      content: [{ type: "text", text: body }],
    },
  ];
}

function conversation(steps: number, bodyLines: number): RenderableMessage[] {
  const body = Array.from({ length: bodyLines }, (_, index) => `  ${index + 1}| 这是一行代码`).join("\n");
  return [
    { role: "system", content: "你是 Codebase Agent，规则全文在此。" },
    { role: "user", content: "把登录逻辑整理清楚" },
    ...Array.from({ length: steps }, (_, index) => step(index + 1, body)).flat(),
  ];
}

function auditOutputs(harness: WorkspaceHarness, traceId: string): any[] {
  return harness.store
    .listAudit(traceId)
    .filter((row) => row.event_type === "tool_execution")
    .map((row) => JSON.parse(String(row.output_json)));
}

describe("Context rendering and retention of recent steps", () => {
  it("summarizes three of five steps with a two-step window", () => {
    const rendered = renderContext(conversation(5, 40), rules);
    const roles = rendered.messages.map((message) => message.role);

    expect(rendered.stats.applied).toBe(true);
    expect(rendered.stats.steps_total).toBe(5);
    expect(rendered.stats.steps_summarized).toBe(3);
    // System, user, one summary, then the assistant and toolResult for each of the two recent steps.
    expect(roles).toEqual(["system", "user", "user", "assistant", "toolResult", "assistant", "toolResult"]);
    const summary = String(rendered.messages[2].content);
    expect(summary).toMatch(/^\[Context compressed\]/);
    expect(summary.split("\n").filter((line) => line.trim().startsWith("Step "))).toHaveLength(3);
    expect(rendered.stats.chars_after).toBeLessThan(rendered.stats.chars_before);
  });

  it("Include tool name, arguments, result code, line count, and character count for replay.", () => {
    const line = summarizeStep(3, step(3, "1| a\n2| b\n3| c"));

    expect(line).toBe("Step 3: read_file(path=src/f3.ts) → OK · 3 lines / 14 chars · 4 lines omitted");
    const summary = String(renderContext(conversation(5, 40), rules).messages[2].content);
    expect(summary).toContain("Repeat the recorded tool call with the same arguments");
    expect(summary).toContain("Base implementation claims on the original text");
  });

  it("preserves the system prompt and user goal verbatim", () => {
    const source = conversation(6, 40);
    const rendered = renderContext(source, rules);

    expect(rendered.messages[0].content).toBe(source[0].content);
    expect(rendered.messages[1].content).toBe(source[1].content);
    expect(String(rendered.messages[2].content)).not.toContain("规则全文在此");
  });

  it("returns the original message array when all steps fit", () => {
    const source = conversation(2, 40);
    const rendered = renderContext(source, rules);

    expect(rendered.messages).toBe(source);
    expect(rendered.stats.applied).toBe(false);
    expect(rendered.stats.steps_summarized).toBe(0);
    expect(rendered.stats.chars_after).toBe(rendered.stats.chars_before);
  });

  it("keeps the original text when a summary would be longer", () => {
    // Each read returns only three lines. Summarizing such short steps would increase their size.
    const source = conversation(5, 3);
    const rendered = renderContext(source, rules);

    expect(rendered.messages).toBe(source);
    expect(rendered.stats.applied).toBe(false);
    expect(rendered.stats.steps_summarized).toBe(0);
  });

  it("renders identical output for identical input", () => {
    const first = renderContext(conversation(6, 40), rules);
    const second = renderContext(conversation(6, 40), rules);

    // Model-generated compaction needs a live model and may vary across runs. Deterministic rendering
    // supports hash assertions offline.
    expect(first.stats.rendered_hash).toBe(second.stats.rendered_hash);
    expect(first.messages).toEqual(second.messages);
  });

  it("reports lower token estimates after compression even with provider usage available", () => {
    // pi's estimateContextTokens reuses assistant usage. One run reported 1957 tokens before and after
    // compression despite saving 445 characters. Measuring each message with estimateTokens captures that
    // change even for the faux provider.
    const messages = conversation(6, 40).map((message) =>
      message.role === "assistant"
        ? { ...message, usage: { input: 50_000, output: 50_000, cacheRead: 0, cacheWrite: 0, totalTokens: 100_000 } }
        : message,
    );
    const rendered = renderContext(messages, rules);

    expect(rendered.stats.applied).toBe(true);
    expect(rendered.stats.tokens_after).toBeLessThan(rendered.stats.tokens_before);
  });
});

describe("Audit truncation, full line counts, and content hashes", () => {
  it("truncates on line boundaries and retains a hash of the full text", () => {
    const text = Array.from({ length: 60 }, (_, index) => `line-${index + 1}`).join("\n");
    const clip = clipForAudit(text, rules);

    expect(clip.truncated).toBe(true);
    expect(clip.total_lines).toBe(60);
    expect(clip.kept_lines).toBe(30);
    expect(clip.text).toContain("line-30");
    expect(clip.text).not.toContain("line-31");
    expect(clip.full_sha256).toBe(createHash("sha256").update(text).digest("hex"));
  });

  it("preserves output within the 40-line limit", () => {
    const text = Array.from({ length: 5 }, (_, index) => `line-${index + 1}`).join("\n");
    const clip = clipForAudit(text, rules);

    expect(clip).toMatchObject({ truncated: false, text, kept_lines: 5, total_lines: 5 });
  });

  it("gives the model the full result and stores the clipped audit preview", async () => {
    const harness = createWorkspaceHarness();
    harness.write("src/big.ts", Array.from({ length: 60 }, (_, index) => `export const v${index} = ${index};`).join("\n"));
    const traceId = "trace-context-audit";

    const result = await harness.invoke("read_file", { path: "src/big.ts" }, { traceId });

    expect(String(result.content).split("\n")).toHaveLength(61);
    const [clip] = auditOutputs(harness, traceId);
    expect(clip.kept_lines).toBe(30);
    expect(clip.total_lines).toBe(61);
    expect(clip.text).toContain("[31 lines omitted from the audit. See full_sha256 for the full-text hash.]");
    expect(clip.full_sha256).toBe(createHash("sha256").update(String(result.content)).digest("hex"));
  });
});

describe("Agent loop context rendering and traces", () => {
  it("traces each render and starts summarizing on step three with a one-step window", async () => {
    const harness = createWorkspaceHarness({ keepRecentTurns: 1 });
    for (const name of ["a", "b", "c"]) {
      harness.write(`src/${name}.ts`, Array.from({ length: 50 }, (_, index) => `export const x${index} = 1;`).join("\n"));
    }
    const script: ScriptedStep[] = [
      { tool_calls: [{ name: "read_file", args: { path: "src/a.ts" } }] },
      { tool_calls: [{ name: "read_file", args: { path: "src/b.ts" } }] },
      { tool_calls: [{ name: "read_file", args: { path: "src/c.ts" } }] },
      { text: "三个文件都读过了，内容一致。" },
    ];

    const result = await runManagedAgent(harness.platform, {
      prompt: "读三个文件",
      userId: "trainer-1",
      tenantId: "tenant_a",
      roles: ["maintainer"],
      script,
    });

    // Expect one render per request. The four-step script requests tools three times and then finishes.
    const view = result.context;
    expect(view.renders).toBe(4);
    expect(view.rules.keepRecentTurns).toBe(1);
    const last = view.last;
    expect(last?.applied).toBe(true);
    expect(last?.steps_summarized).toBe(2);
    expect(result.stop.code).toBe("COMPLETED");

    const rendered = harness.store
      .getTrace(result.trace_id)
      .filter((row) => row.event_type === "context.rendered");
    expect(rendered).toHaveLength(view.renders);
    expect(JSON.parse(String(rendered[rendered.length - 1].payload_json)).steps_total).toBe(3);
  });
});
