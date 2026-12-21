import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { parse } from "yaml";
import type { PlatformConfig } from "../config.js";
import type { ExecutionContext } from "../domain.js";
import type { OkfMemory } from "../memory.js";

export interface PromptBundle {
  prompt: string;
  version: string;
  contentHash: string;
  source: "gateway" | "local";
  /** Amount of memory injected for this run. Undefined when memory is disabled or empty. */
  memory?: { concepts: number; chars: number };
}

interface PromptTemplate {
  required_variables?: string[];
  template: string;
}

function variablesFor(config: PlatformConfig, context: ExecutionContext): Record<string, string> {
  const task = config.task;
  return {
    tenant_id: context.tenantId,
    user_id: context.userId,
    agent_name: context.agentName,
    // Use the selected task's brief and deliverable. Without a task, defer to the goal.
    task_name: task ? `${task.id} (${task.displayName})` : "unspecified",
    task_brief: task
      ? task.brief.trimEnd()
      : "Follow the output path and structure specified in the goal.",
    deliverable: task?.deliverable ?? "Use the path specified in the goal.",
  };
}

/**
 * Both prompt sources return {prompt, version, contentHash}. gateway uses the Phase 1 Prompt Registry.
 * local reads prompts.yaml for offline evaluations and CI.
 */
export async function renderSystemPrompt(
  config: PlatformConfig,
  context: ExecutionContext,
  memory?: OkfMemory,
): Promise<PromptBundle> {
  const variables = variablesFor(config, context);
  const base =
    config.prompt.source === "gateway"
      ? await renderViaGateway(config, variables)
      : renderLocally(config, variables);
  return withMemoryDigest(config, base, memory);
}

/**
 * Append the concept digest to the system prompt at startup. The model can fetch a full concept through
 * memory_recall.
 */
function withMemoryDigest(config: PlatformConfig, base: PromptBundle, memory?: OkfMemory): PromptBundle {
  if (!memory || !config.memory.enabled) return base;
  const digest = memory.digest(config.memory.recallLimit, config.memory.recallChars);
  if (digest.text === "") return { ...base, memory: { concepts: 0, chars: 0 } };
  const prompt =
    `${base.prompt}\n\n## Long-term memory index (OKF)\n\n` +
    `Review these concepts from previous runs before starting. If the current code contradicts an entry, follow the code and update the concept.\n\n` +
    digest.text;
  return { ...base, prompt, contentHash: sha256(prompt), memory: { concepts: digest.concepts, chars: digest.chars } };
}

function renderLocally(config: PlatformConfig, variables: Record<string, string>): PromptBundle {
  const raw = parse(readFileSync(config.prompt.file, "utf8")) as {
    prompts?: Record<string, { versions: Record<string, PromptTemplate> }>;
  };
  const entry = raw.prompts?.[config.gateway.promptName];
  if (!entry) throw new Error(`Prompt ${config.gateway.promptName} not found in prompts.yaml`);
  const template = entry.versions[config.gateway.promptVersion];
  if (!template) {
    throw new Error(`Prompt ${config.gateway.promptName} has no version ${config.gateway.promptVersion}`);
  }
  for (const name of template.required_variables ?? []) {
    if (!variables[name]) throw new Error(`Missing required prompt variable: ${name}`);
  }
  const prompt = fillTemplate(template.template, variables);
  return { prompt, version: config.gateway.promptVersion, contentHash: sha256(prompt), source: "local" };
}

async function renderViaGateway(config: PlatformConfig, variables: Record<string, string>): Promise<PromptBundle> {
  const apiKey = process.env[config.gateway.apiKeyEnv];
  if (!apiKey) throw new Error(`Missing ${config.gateway.apiKeyEnv}`);
  const base = config.gateway.baseUrl.replace(/\/$/, "").replace(/\/v1$/, "");
  const response = await fetch(`${base}/v1/prompts/${encodeURIComponent(config.gateway.promptName)}/render`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ version: config.gateway.promptVersion, variables }),
  });
  if (!response.ok) throw new Error(`Prompt Registry returned ${response.status}: ${await response.text()}`);
  const payload = (await response.json()) as any;
  return { prompt: payload.prompt, version: payload.version, contentHash: payload.content_hash, source: "gateway" };
}

function fillTemplate(template: string, variables: Record<string, string>): string {
  return template.replace(/\{\{\s*(\w+)\s*\}\}/g, (match, name: string) => variables[name] ?? match);
}

export function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}
