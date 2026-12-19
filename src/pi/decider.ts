import { readFileSync } from "node:fs";
import { basename } from "node:path";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  type JsonObject,
} from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { parse } from "yaml";
import type { PlatformConfig } from "../config.js";
import { createGatewayProvider } from "./provider.js";

export const SCRIPTED_PROVIDER = "managed-script";
export const SCRIPTED_MODEL_ID = "decider";
/** pi dispatches by built-in API name. The scripted provider registers under one and supplies its own streamSimple. */
export const SCRIPTED_API = "openai-completions";

export interface ScriptedToolCall {
  name: string;
  args?: JsonObject;
}

export interface ScriptedStep {
  text?: string;
  tool_calls?: ScriptedToolCall[];
}

export function loadDeciderScript(path: string): ScriptedStep[] {
  const raw = parse(readFileSync(path, "utf8")) as { steps?: ScriptedStep[] };
  if (!Array.isArray(raw.steps) || raw.steps.length === 0) {
    throw new Error(`决策脚本里没有非空的 steps: ${path}`);
  }
  return raw.steps;
}

/**
 * createDecider uses a script when supplied and otherwise connects to the gateway. Both return { kind,
 * models, model, registerTo }. The custom loop uses models.streamSimple and the pi extension calls
 * registerTo(pi).
 */
export function createDecider(config: PlatformConfig, script?: ScriptedStep[]) {
  const models = createModels();
  const cost = {
    input: config.model.inputPerMillion,
    output: config.model.outputPerMillion,
    cacheRead: config.model.cacheReadPerMillion,
    cacheWrite: config.model.inputPerMillion,
  };
  if (!script) {
    const provider = createGatewayProvider(config);
    models.setProvider(provider);
    const model = models.getModel(config.model.providerId, config.model.id);
    if (!model) throw new Error(`Gateway model not found: ${config.model.id}`);
    return { kind: "gateway" as const, models, model, registerTo: (pi: ExtensionAPI) => pi.registerProvider(provider) };
  }

  const faux = fauxProvider({
    provider: SCRIPTED_PROVIDER,
    // Register under the built-in openai-completions API name so pi dispatches to our streamSimple
    // implementation.
    api: SCRIPTED_API,
    models: [
      {
        id: SCRIPTED_MODEL_ID,
        name: "离线脚本决策器",
        reasoning: false,
        input: ["text"],
        cost,
        contextWindow: config.model.contextWindow,
        maxTokens: config.model.maxTokens,
      },
    ],
  });
  faux.setResponses(script.map(toAssistantMessage));
  models.setProvider(faux.provider);
  const model = models.getModel(SCRIPTED_PROVIDER, SCRIPTED_MODEL_ID);
  if (!model) throw new Error("Scripted decider model not found");
  return {
    kind: "scripted" as const,
    models,
    model,
    registerTo: (pi: ExtensionAPI) =>
      pi.registerProvider(SCRIPTED_PROVIDER, {
        name: "离线脚本决策器",
        // baseUrl and apiKey satisfy pi's authentication checks. streamSimple takes responses from the
        // script queue without network requests.
        baseUrl: "http://127.0.0.1:1",
        apiKey: "managed-script-offline",
        api: SCRIPTED_API,
        models: [
          {
            id: SCRIPTED_MODEL_ID,
            name: "离线脚本决策器",
            reasoning: false,
            input: ["text"],
            cost,
            contextWindow: config.model.contextWindow,
            maxTokens: config.model.maxTokens,
          },
        ],
        streamSimple: (requested, context, options) => faux.provider.streamSimple(requested, context, options),
      }),
  };
}

export type Decider = ReturnType<typeof createDecider>;

/** auto prefers offline scripts, mock requires an offline script, and real requests the live model. */
export type DeciderRequest = "auto" | "mock" | "real";

export interface DeciderSelection {
  requested: DeciderRequest;
  kind: Decider["kind"];
  /** Explain the selected decider and reason in both startup output and the trace. */
  reason: string;
  /** Offline script used for this run, or null for the gateway. */
  script: string | null;
  modelId: string;
  /** Set when a live request falls back to a script. Announce the fallback in the output. */
  degraded: boolean;
}

export interface SelectDeciderOptions {
  requested?: DeciderRequest;
  /** Caller-supplied script path takes precedence over the task script where overrides are allowed. */
  scriptPath?: string;
  /** Inline script steps for tests. Supplying them skips the file read. */
  inlineScript?: ScriptedStep[];
  /** Inject environment values for tests and CI. */
  hasApiKey?: boolean;
}

/** Offline steps can come from a named file or from memory. */
interface OfflineSource {
  scriptPath?: string;
  inlineSteps?: ScriptedStep[];
}

/**
 * The CLI and pi extension share selection, fallback, and failure handling. Fail explicitly if selection
 * fails so pi cannot substitute its own model.
 */
export function selectDecider(
  config: PlatformConfig,
  options: SelectDeciderOptions = {},
): { decider: Decider; selection: DeciderSelection } {
  const requested = options.requested ?? "auto";
  // Validate raw CLI mode strings here so typos cannot silently select auto.
  if (requested !== "auto" && requested !== "mock" && requested !== "real") {
    throw new Error(`DECIDER_MODE: 口径只能是 auto / mock / real，收到 ${String(requested)}`);
  }
  const apiKeyEnv = config.gateway.apiKeyEnv;
  const hasApiKey = options.hasApiKey ?? Boolean(process.env[apiKeyEnv]);
  const gatewayModel = `${config.model.providerId}/${config.model.id}`;
  const scriptedModel = `${SCRIPTED_PROVIDER}/${SCRIPTED_MODEL_ID}`;
  // Record the source of the script actually used.
  const callerScript = { scriptPath: options.scriptPath ?? config.task?.script, inlineSteps: options.inlineScript };

  const offlineName = (source: OfflineSource) =>
    source.inlineSteps ? "(内联步骤)" : source.scriptPath ? basename(source.scriptPath) : "(没有可用脚本)";
  const buildOffline = (reason: string, degraded: boolean, source: OfflineSource = callerScript) => {
    const steps = source.inlineSteps ?? (source.scriptPath ? loadDeciderScript(source.scriptPath) : undefined);
    if (!steps) throw new Error(`SCRIPT_REQUIRED: ${reason}`);
    const decider = createDecider(config, steps);
    return {
      decider,
      selection: {
        requested,
        kind: "scripted" as const,
        reason,
        // Store the basename so transcripts compare consistently across machines.
        script: offlineName(source),
        modelId: scriptedModel,
        degraded,
      },
    };
  };

  const buildGateway = () => {
    const decider = createDecider(config, undefined);
    return {
      decider,
      selection: {
        requested,
        kind: "gateway" as const,
        reason: `${apiKeyEnv} 已设置，连接 ${config.gateway.baseUrl}`,
        script: null,
        modelId: gatewayModel,
        degraded: false,
      },
    };
  };

  if (requested === "real") {
    if (hasApiKey) return buildGateway();
    // When real lacks credentials, only the task's configured procedure qualifies as a fallback. Ignore
    // caller script overrides.
    if (config.task?.script) {
      return buildOffline(
        `${apiKeyEnv} 未设置，降级为离线脚本决策器（${basename(config.task.script)}）`,
        true,
        { scriptPath: config.task.script },
      );
    }
    throw new Error(`MODEL_UNAVAILABLE: ${apiKeyEnv} 未设置，而任务 ${config.task?.id ?? "(未领任务)"} 也没有配离线脚本可以降级`);
  }

  if (requested === "mock") {
    return buildOffline(`离线脚本决策器（${offlineName(callerScript)}）`, false);
  }

  if (callerScript.scriptPath || callerScript.inlineSteps) {
    return buildOffline(`离线脚本决策器（${offlineName(callerScript)}）`, false);
  }
  if (hasApiKey) return buildGateway();
  throw new Error(
    `MODEL_UNAVAILABLE: ${apiKeyEnv} 未设置，且这次运行没有可用的离线脚本。` +
      `加 --script <yaml>、在任务条目里配 script，或设置 ${apiKeyEnv} 连网关。`,
  );
}

/** Format the active decider identity for each step. */
export function deciderLabel(selection: DeciderSelection): string {
  return selection.kind === "gateway" ? `real:${selection.modelId}` : `mock:${selection.script ?? "inline"}`;
}

function toAssistantMessage(step: ScriptedStep) {
  const parts = [
    ...(step.text ? [fauxText(step.text)] : []),
    ...(step.tool_calls ?? []).map((call) => fauxToolCall(call.name, call.args ?? {})),
  ];
  if (parts.length === 0) throw new Error("脚本的每一步至少要有文本或一次工具调用");
  return fauxAssistantMessage(parts);
}
