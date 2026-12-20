import { randomUUID } from "node:crypto";
import { runAgentLoop, type AgentEvent, type AgentTool } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, Message, SystemMessage, UserMessage } from "@earendil-works/pi-ai";
import { costUsdOf, freshTokensOf, LoopGuard } from "../loop-guard.js";
import { renderContext, type ContextStats, type RenderableMessage } from "../context-budget.js";
import type { PlatformConfig } from "../config.js";
import type { Platform } from "../platform.js";
import { executionContext } from "../platform.js";
import { deciderLabel, selectDecider, type DeciderRequest, type ScriptedStep } from "./decider.js";
import { deliverableLine, verifyDeliverable } from "../deliverable.js";
import { renderSystemPrompt } from "./prompt-client.js";

export interface RunAgentInput {
  prompt: string;
  userId: string;
  tenantId: string;
  roles: string[];
  agentName?: string;
  mode?: "plan" | "execute";
  onText?: (delta: string) => void;
  /** Supply a script for offline decisions in tests and CI. */
  script?: ScriptedStep[];
  /** Explicit offline script path. Defaults to the selected task's script. */
  scriptPath?: string;
  /**
   * Report the active decider after each step so the caller can observe which provider made each
   * decision.
   */
  onDeciderStep?: (line: string) => void;
  /** Print and trace the same initial decider selection and fallback reason. */
  onDeciderSelected?: (line: string) => void;
  /** deliverableLine formats the final delivery verdict for both entry points. */
  onDeliverable?: (line: string) => void;
  /** auto prefers an available script, mock requires one, and real requests a live model with an announced fallback when credentials are missing. */
  decider?: DeciderRequest;
}

export async function runManagedAgent(platform: Platform, input: RunAgentInput) {
  const traceId = randomUUID();
  const context = executionContext({
    traceId,
    requestId: randomUUID(),
    userId: input.userId,
    tenantId: input.tenantId,
    roles: input.roles,
    agentName: input.agentName,
    mode: input.mode,
    workspace: platform.config.sandbox.root,
  });
  const promptBundle = await renderSystemPrompt(platform.config, context, platform.memory);
  platform.store.addTrace({
    traceId,
    eventType: "prompt_rendered",
    payload: {
      prompt_name: platform.config.gateway.promptName,
      source: promptBundle.source,
      version: promptBundle.version,
      content_hash: promptBundle.contentHash,
      task_id: platform.config.task?.id ?? null,
      memory: promptBundle.memory ?? null,
    },
  });
  if (promptBundle.memory) {
    platform.store.addTrace({
      traceId,
      eventType: "memory.recalled",
      payload: { source: "cli", concepts: promptBundle.memory.concepts, chars: promptBundle.memory.chars },
    });
  }
  const { decider, selection } = selectDecider(platform.config, {
    requested: input.decider,
    scriptPath: input.scriptPath,
    inlineScript: input.script,
  });
  const { models, model } = decider;
  const selectionLine = `[Decider] ${deciderLabel(selection)} · ${selection.reason}`;
  platform.store.addTrace({
    traceId,
    eventType: "decider.selected",
    payload: { label: deciderLabel(selection), ...selection },
  });
  input.onDeciderSelected?.(selectionLine);  const guard = new LoopGuard(platform.config.runtime);
  /**
   * Capture context statistics before each model request to report the number of steps compressed and
   * characters retained per turn.
   */
  const contextRenders: ContextStats[] = [];
  const tools = platform.registry.snapshot(context, platform.policy).map<AgentTool>((tool) => ({
    name: tool.modelName,
    label: tool.metadata.internalName,
    description: tool.metadata.description,
    parameters: tool.metadata.parameters,
    executionMode: tool.metadata.executionMode,
    async execute(toolCallId, args) {
      const result = await platform.runtime.executePreparedById(
        context,
        toolCallId,
        tool.modelName,
        args as Record<string, unknown>,
      );
      if (!result.ok) throw new Error(`${result.code}: ${asText(result.content)}`);
      return {
        content: [{ type: "text", text: asText(result.content) }],
        details: { code: result.code, attempts: result.attempts, governed: true },
      };
    },
  }));
  const systemMessage: SystemMessage = { role: "system", content: promptBundle.prompt, timestamp: Date.now() };
  const userMessage: UserMessage = { role: "user", content: input.prompt, timestamp: Date.now() };
  let stop = { stop: false, code: "CONTINUE", reason: "Within budget" };
  let blockedByGate = false;
  /**
   * Save original arguments by toolCallId. pi can reject a call before prepare() sees it, so capture the
   * input here for the audit.
   */
  const rawArgsByToolCall = new Map<string, Record<string, unknown>>();
  /** Each assistant message advances the step count used for the decider label. */
  const stepIdentity = { label: deciderLabel(selection), steps: 0 };

  const messages = await runAgentLoop(
    [systemMessage, userMessage],
    { messages: [], tools },
    {
      model,
      convertToLlm: (items) => items.filter(isLlmMessage),
      transformContext: async (messages) => {
        // pi requires this hook to return normally. Keep the original context if rendering fails.
        try {
          const rendered = renderContext(messages as unknown as RenderableMessage[], platform.config.context);
          contextRenders.push(rendered.stats);
          platform.store.addTrace({
            traceId,
            eventType: "context.rendered",
            payload: { source: "cli", seq: contextRenders.length, ...rendered.stats },
          });
          return rendered.messages as unknown as typeof messages;
        } catch {
          return messages;
        }
      },
      reasoning: undefined,
      maxTokens: platform.config.model.maxTokens,
      beforeToolCall: async ({ toolCall, args }) => {
        const guardDecision = guard.beforeToolCall(toolCall.name, args as Record<string, unknown>);
        if (!guardDecision.allow) {
          platform.runtime.recordPiImmediateFailure({
            context,
            toolCallId: toolCall.id,
            modelName: toolCall.name,
            args: args as Record<string, unknown>,
            code: guardDecision.code,
            message: guardDecision.reason,
          });
          return { block: true, reason: `${guardDecision.code}: ${guardDecision.reason}` };
        }
        const decision = await platform.runtime.gateForPi({
          context,
          toolCallId: toolCall.id,
          modelName: toolCall.name,
          args: args as Record<string, unknown>,
        });
        if (!decision.block) return undefined;
        // Terminate after the tool results when a human denies approval, the graph is unavailable, or
        // nobody is eligible. A subsequent model reply could misrepresent that outcome.
        if (decision.terminate) {
          blockedByGate = true;
          stop = { stop: true, code: decision.code ?? "GATE_BLOCKED", reason: decision.message ?? "The runtime blocked this call" };
          return { block: true, reason: decision.reason, terminate: true };
        }
        return { block: true, reason: decision.reason };
      },
      afterToolCall: async ({ result, isError }) => ({
        details: { ...(asRecord(result.details)), governed: true, trace_id: traceId },
        isError,
      }),
      finishTurn: async (turn) => {
        // Preserve the terminal gate decision for this turn.
        if (blockedByGate) return { action: "end" as const };
        const budgetStop = guard.shouldStop(platform.runtime.pendingApproval(traceId));
        if (budgetStop.stop) {
          stop = budgetStop;
          return { action: "end" as const };
        }
        // An assistant reply without tool calls ends the loop.
        const askedForWork = turn.message.content.some((part) => part.type === "toolCall");
        stop = askedForWork
          ? { stop: false, code: "CONTINUE", reason: "Within budget" }
          : { stop: true, code: "COMPLETED", reason: "The model returned a final answer" };
        return { action: askedForWork ? "continue" : "end" };
      },
    },
    async (event) => observeEvent(platform, context, guard, event, rawArgsByToolCall, input, stepIdentity),
    undefined,
    models.streamSimple.bind(models),
  );

  const lastAssistant = [...messages].reverse().find((message): message is AssistantMessage => message.role === "assistant");
  const finalAnswer = lastAssistant?.content
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("") ?? "";
  const task = platform.config.task;
  const verification = verifyDeliverable(platform.store, {
    traceId,
    // Record the effective approvers from platform.config.hitl after command-line overrides.
    task: task ? { id: task.id, label: task.displayName, deliverable: task.deliverable, approvers: platform.config.hitl.approvers } : undefined,
    decider: { kind: selection.kind, label: deciderLabel(selection), script: selection.script, degraded: selection.degraded },
    finalAnswer,
  });
  // Record the same event type at both entry points so their traces are comparable.
  platform.store.addTrace({ traceId, eventType: "deliverable.verified", payload: verification as unknown as Record<string, unknown> });
  input.onDeliverable?.(deliverableLine(verification));
  return {
    trace_id: traceId,
    task: task?.id ?? null,
    decider: {
      kind: selection.kind,
      requested: selection.requested,
      label: deciderLabel(selection),
      script: selection.script,
      model_id: selection.modelId,
      reason: selection.reason,
      degraded: selection.degraded,
      steps: stepIdentity.steps,
    },
    /** Verify delivery against audited successful writes independently of the final reply. */
    deliverable: verification,
    prompt_source: promptBundle.source,
    prompt_version: promptBundle.version,
    prompt_hash: promptBundle.contentHash,
    final_answer: finalAnswer,
    stop,
    pending_approval_id: platform.runtime.pendingApproval(traceId),
    budget: guard.snapshot(),
    context: {
      renders: contextRenders.length,
      rules: platform.config.context,
      last: contextRenders[contextRenders.length - 1] ?? null,
    },
    message_count: messages.length,
  };
}

/** Record each pi event as a trace entry. */
async function observeEvent(
  platform: Platform,
  context: ReturnType<typeof executionContext>,
  guard: LoopGuard,
  event: AgentEvent,
  rawArgsByToolCall: Map<string, Record<string, unknown>>,
  input: RunAgentInput,
  stepIdentity: { label: string; steps: number },
): Promise<void> {
  if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
    input.onText?.(event.assistantMessageEvent.delta);
  }
  if (event.type === "message_end" && event.message.role === "assistant") {
    // Report the active decider for each step, including offline runs.
    stepIdentity.steps += 1;
    platform.store.addTrace({
      traceId: context.traceId,
      eventType: "decider.step",
      payload: { step: stepIdentity.steps, label: stepIdentity.label },
    });
    input.onDeciderStep?.(`[Decider · step ${stepIdentity.steps}] ${stepIdentity.label}`);
    for (const part of event.message.content) {
      if (part.type === "toolCall") {
        rawArgsByToolCall.set(part.id, part.arguments as Record<string, unknown>);
      }
    }
    guard.observeAssistantUsage({
      totalTokens: freshTokensOf(event.message.usage),
      costUsd: costUsdOf(event.message.usage, platform.config.model),
    });
  }
  if (event.type === "turn_end") guard.observeTurn();
  if (event.type === "tool_execution_end" && event.isError && !platform.runtime.wasAudited(event.toolCallId)) {
    platform.runtime.recordPiImmediateFailure({
      context,
      toolCallId: event.toolCallId,
      modelName: event.toolName,
      args: rawArgsByToolCall.get(event.toolCallId) ?? {},
      message: event.result.content
        .map((part: { type: string; text?: string }) => (part.type === "text" ? part.text ?? "" : "[image]"))
        .join("\n"),
    });
  }
  platform.store.addTrace({
    traceId: context.traceId,
    eventType: `pi.${event.type}`,
    payload: summarizeEvent(event),
  });
}

function summarizeEvent(event: AgentEvent): Record<string, unknown> {
  if (event.type === "tool_execution_start" || event.type === "tool_execution_end") {
    return { tool_call_id: event.toolCallId, tool_name: event.toolName, is_error: "isError" in event ? event.isError : false };
  }
  if (event.type === "turn_end") return { tool_result_count: event.toolResults.length };
  if (event.type === "message_end") return { role: event.message.role };
  return { type: event.type };
}

function isLlmMessage(message: any): message is Message {
  return message.role === "system" || message.role === "user" || message.role === "assistant" || message.role === "toolResult";
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function asText(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value, null, 2);
}
