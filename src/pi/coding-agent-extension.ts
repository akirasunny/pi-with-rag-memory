import { randomUUID } from "node:crypto";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { ExecutionContext } from "../domain.js";
import { costUsdOf, freshTokensOf, LoopGuard } from "../loop-guard.js";
import { renderContext, textOf, type RenderableMessage } from "../context-budget.js";
import { deliverableLine, verifyDeliverable } from "../deliverable.js";
import { buildPlatform, executionContext, type Platform } from "../platform.js";
import { deciderLabel, selectDecider, type DeciderRequest, type DeciderSelection } from "./decider.js";
import { renderSystemPrompt, sha256 } from "./prompt-client.js";

/**
 * Load with pi --extension src/pi/coding-agent-extension.ts. The ten repository tools register in-process
 * as ManagedTools and each call goes through the runtime.
 */
export default function managedRuntimeExtension(pi: ExtensionAPI): void {
  pi.registerFlag("managed-config", { description: "Platform configuration file", type: "string" });
  pi.registerFlag("managed-dir", { description: "Workspace directory", type: "string" });
  pi.registerFlag("managed-task", { description: "Task ID selecting workspace, script, budget, and approval policy from config/tasks.yaml", type: "string" });
  pi.registerFlag("managed-script", { description: "Offline decision script in YAML for demos and CI", type: "string" });
  pi.registerFlag("managed-decider", { description: "Decider mode: real uses DeepSeek with a reported task-script fallback if DEEPSEEK_API_KEY is missing; auto prefers a script; mock requires a script", type: "string", default: "real" });
  pi.registerFlag("managed-roles", { description: "Comma-separated roles", type: "string", default: "maintainer" });
  pi.registerFlag("managed-user-id", { description: "User ID", type: "string", default: "trainer-1" });
  pi.registerFlag("managed-tenant-id", { description: "Tenant ID", type: "string", default: "tenant_a" });
  pi.registerFlag("managed-mode", { description: "plan or execute", type: "string", default: "execute" });

  let platform: Platform | undefined;
  let context: ExecutionContext | undefined;
  let guard: LoopGuard | undefined;
  let managedToolNames = new Set<string>();
  const traceId = randomUUID();
  let contextRenders = 0;
  let deciderSelection: DeciderSelection | undefined;
  let deciderSteps = 0;
  const flag = (name: string): string | undefined => {
    const value = pi.getFlag(name);
    return value === undefined ? undefined : String(value);
  };

  pi.on("session_start", async (_event, ctx) => {
    platform = await buildPlatform({
      configPath: flag("managed-config") ?? process.env.PLATFORM_CONFIG,
      workspace: flag("managed-dir") ?? process.env.PLATFORM_WORKSPACE ?? (flag("managed-task") ? undefined : ctx.cwd),
      // session_start lacks the user's goal, so select a task by ID to load its workspace, script,
      // budget, and approval settings.
      task: flag("managed-task"),
    });
    // Use the same selectDecider rules as the CLI.
    const { decider, selection } = selectDecider(platform.config, {
      requested: flag("managed-decider") as DeciderRequest | undefined,
      scriptPath: flag("managed-script"),
    });
    deciderSelection = selection;
    platform.store.addTrace({
      traceId,
      eventType: "decider.selected",
      payload: { label: deciderLabel(selection), ...selection },
    });
    console.log(`[Decider] ${deciderLabel(selection)} · ${selection.reason}`);
    decider.registerTo(pi);
    if (!(await pi.setModel(decider.model))) {
      throw new Error(
        decider.kind === "gateway"
          ? `MODEL_UNAVAILABLE: set ${platform.config.gateway.apiKeyEnv} for DeepSeek or supply --managed-script for offline decisions`
          : "MODEL_UNAVAILABLE: failed to register the scripted decider",
      );
    }
    const runContext = executionContext({
      traceId,
      requestId: randomUUID(),
      userId: flag("managed-user-id") ?? "trainer-1",
      tenantId: flag("managed-tenant-id") ?? "tenant_a",
      roles: (flag("managed-roles") ?? "maintainer").split(",").map((item) => item.trim()).filter(Boolean),
      mode: flag("managed-mode") === "plan" ? "plan" : "execute",
      workspace: platform.config.sandbox.root,
    });
    context = runContext;
    const runtime = platform.runtime;

    const visible = platform.registry.snapshot(runContext, platform.policy);
    guard = new LoopGuard(platform.config.runtime);
    managedToolNames = new Set(visible.map((tool) => tool.modelName));
    for (const tool of visible) {
      pi.registerTool({
        name: tool.modelName,
        label: tool.metadata.internalName,
        description: tool.metadata.description,
        promptSnippet: `${tool.metadata.internalName}（${tool.metadata.risk}）`,
        promptGuidelines: [`Respect runtime permission, approval, and budget decisions when calling ${tool.modelName}.`],
        parameters: tool.metadata.parameters,
        executionMode: tool.metadata.executionMode,
        async execute(toolCallId, params) {
          const result = await runtime.invoke({
            context: runContext,
            toolCallId,
            modelName: tool.modelName,
            args: params as Record<string, unknown>,
          });
          return {
            content: [{ type: "text", text: typeof result.content === "string" ? result.content : JSON.stringify(result.content) }],
            details: { governed: true, trace_id: traceId, code: result.code, approval_id: result.approvalId },
            isError: !result.ok,
          };
        },
      });
    }
    ctx.ui.notify(
      `Registered ${visible.length} governed tools (decider: ${decider.kind})` +
        ` · task=${platform.config.task?.id ?? "unspecified"} · workspace=${platform.config.sandbox.root} · trace=${traceId}`,
      "info",
    );

  });

  pi.on("before_agent_start", async (event) => {
    if (!platform || !context) return undefined;
    const bundle = await renderSystemPrompt(platform.config, context, platform.memory);
    platform.store.addTrace({
      traceId,
      eventType: "prompt_rendered",
      payload: {
        prompt_name: platform.config.gateway.promptName,
        source: bundle.source,
        version: bundle.version,
        content_hash: bundle.contentHash,
        task_id: platform.config.task?.id ?? null,
        memory: bundle.memory ?? null,
      },
    });
    if (bundle.memory) {
      platform.store.addTrace({
        traceId,
        eventType: "memory.recalled",
        payload: { source: "pi", concepts: bundle.memory.concepts, chars: bundle.memory.chars },
      });
    }
    // Append governance rules to pi's coding prompt and record which version was supplied.
    const assembled = `${event.systemPrompt}\n\n${bundle.prompt}`;
    platform.store.addTrace({
      traceId,
      eventType: "prompt_delivered",
      payload: {
        pi_chars: event.systemPrompt.length,
        governed_chars: bundle.prompt.length,
        delivered_hash: sha256(assembled),
        governed_hash: bundle.contentHash,
      },
    });
    return { systemPrompt: assembled };
  });

  /**
   * This hook and the CLI's transformContext use the same renderer before each model request. The
   * returned messages form the outgoing conversation.
   */
  pi.on("context_with_system", (event) => {
    if (!platform) return undefined;
    const messages = event.messages as unknown as RenderableMessage[];
    try {
      const rendered = renderContext(messages, platform.config.context);
      // In pi 0.87.1 this hook sees an empty system message. pi adds the real system prompt afterward, so
      // compress only the conversation. Trace every context_with_system call, including calls without
      // compression, using the same counting convention as the CLI.
      platform.store.addTrace({
        traceId,
        eventType: "context.rendered",
        payload: { source: "pi", seq: (contextRenders += 1), ...rendered.stats },
      });
      if (rendered.stats.steps_summarized === 0) return undefined;
      return { messages: rendered.messages as never };
    } catch {
      // Return the original conversation on rendering errors as required by the pi hook.
      return undefined;
    }
  });

  pi.on("tool_call", async (event) => {
    // pi owns its loop and exposes no turn-continuation hook. Check LoopGuard at tool_call so exhausted
    // turn, token, cost, or time budgets and pending approvals block the next call.
    if (!platform || !guard || !context) return undefined;
    const exhausted = guard.shouldStop(platform.runtime.pendingApproval(traceId));
    const budget = exhausted.stop
      ? { allow: false as const, code: exhausted.code, reason: exhausted.reason }
      : guard.beforeToolCall(event.toolName, event.input);
    if (!budget.allow) {
      if (managedToolNames.has(event.toolName)) {
        platform.runtime.recordPiImmediateFailure({
          context,
          toolCallId: event.toolCallId,
          modelName: event.toolName,
          args: event.input,
          code: budget.code,
          message: budget.reason,
        });
      }
      return { block: true, reason: `${budget.code}: ${budget.reason}`, terminate: true };
    }
    // After checking the budget, apply policy and wait for a decision if approvals use LangGraph.
    if (!managedToolNames.has(event.toolName)) return undefined;
    const gate = await platform.runtime.gateForPi({
      context,
      toolCallId: event.toolCallId,
      modelName: event.toolName,
      args: event.input,
    });
    if (!gate.block) return undefined;
    // The runtime decides whether to terminate. Contract and permission rejections return feedback so the
    // model can correct its call. A final approval rejection, an unavailable graph, or an ineligible
    // requester ends the run.
    return { block: true, reason: gate.reason, ...(gate.terminate ? { terminate: true } : {}) };
  });

  pi.on("turn_end", (event) => {
    if (!guard || !platform) return;
    guard.observeTurn();
    if (event.message.role === "assistant") {
      guard.observeAssistantUsage({
        totalTokens: freshTokensOf(event.message.usage),
        costUsd: costUsdOf(event.message.usage, platform.config.model),
      });
      // Print each step's decider identity in the same format as the CLI.
      if (deciderSelection) {
        deciderSteps += 1;
        const label = deciderLabel(deciderSelection);
        platform.store.addTrace({
          traceId,
          eventType: "decider.step",
          payload: { step: deciderSteps, label, source: "pi" },
        });
        console.log(`[Decider · step ${deciderSteps}] ${label}`);
      }
    }
  });

  pi.on("agent_end", (event) => {
    if (!platform || !guard) return;
    platform.store.addTrace({ traceId, eventType: "loop.budget", payload: guard.snapshot() });
    const task = platform.config.task;
    if (!deciderSelection || !task) return;
    // Verify delivery using the successful write recorded in the audit.
    const finalAnswer = textOf(
      [...(event.messages as unknown as RenderableMessage[])].reverse().find((message) => message.role === "assistant")?.content,
    );
    const verification = verifyDeliverable(platform.store, {
      traceId,
      task: { id: task.id, label: task.displayName, deliverable: task.deliverable, approvers: platform.config.hitl.approvers },
      decider: {
        kind: deciderSelection.kind,
        label: deciderLabel(deciderSelection),
        script: deciderSelection.script,
        degraded: deciderSelection.degraded,
      },
      finalAnswer,
    });
    platform.store.addTrace({ traceId, eventType: "deliverable.verified", payload: verification as unknown as Record<string, unknown> });
    console.log(deliverableLine(verification));
  });

  pi.on("tool_result", (event) => {
    if (!platform || platform.runtime.wasAudited(event.toolCallId)) return;
    platform.store.addTrace({
      traceId,
      eventType: "pi.tool_result",
      payload: { tool_call_id: event.toolCallId, tool_name: event.toolName, is_error: event.isError },
    });
  });

  pi.on("session_shutdown", async () => {
    await platform?.close();
    platform = undefined;
  });
}
