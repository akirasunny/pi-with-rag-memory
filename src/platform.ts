import type { ExecutionContext } from "./domain.js";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { verifyContracts } from "./contract.js";
import { loadConfig, type PlatformConfig } from "./config.js";
import { PolicyEngine } from "./policy.js";
import { ToolRegistry } from "./registry.js";
import { Sandbox } from "./sandbox.js";
import { ToolRuntime } from "./runtime.js";
import { createHitlGateway } from "./hitl/client.js";
import { OkfMemory } from "./memory.js";
import { PlatformStore } from "./store.js";
import { createRepoTools } from "./tools/index.js";
import { createMemoryTools } from "./tools/memory.js";
import { createRagTools } from "./tools/rag.js";
import { applyTask, resolveTask } from "./tasks.js";

export interface Platform {
  config: PlatformConfig;
  sandbox: Sandbox;
  store: PlatformStore;
  registry: ToolRegistry;
  policy: PolicyEngine;
  runtime: ToolRuntime;
  /** Pre-run recall and memory tools share this OKF bundle instance. */
  memory: OkfMemory;
  close(): Promise<void>;
}

export interface BuildPlatformOptions {
  configPath?: string;
  workspace?: string;
  /** Select a task by ID or, if omitted, by goal keywords. Omitting both uses platform defaults. */
  task?: string;
  goal?: string;
}

export async function buildPlatform(options: BuildPlatformOptions = {}): Promise<Platform> {
  const loaded = loadConfig(options.configPath);
  const selected = resolveTask(loaded, { taskId: options.task, goal: options.goal });
  // Task settings override platform.yaml and --dir takes precedence over both.
  const config = selected
    ? applyTask(loaded, selected, options.workspace ? resolve(options.workspace) : undefined)
    : { ...loaded, sandbox: { ...loaded.sandbox, root: options.workspace ? resolve(options.workspace) : loaded.sandbox.root } };
  const sandbox = new Sandbox(config.sandbox);
  const store = new PlatformStore(config.runtime.database);
  const policy = new PolicyEngine(config.policy, sandbox, config.hitl.gate);
  const registry = new ToolRegistry();
  for (const tool of createRepoTools(config, sandbox)) registry.register(tool);
  // The configured default workspace owns the original bundle. Other workspaces use sibling bundles to
  // isolate project indexes.
  const original = new Sandbox(loaded.sandbox).root;
  const projectId = createHash("sha256").update(sandbox.root).digest("hex");
  const bundle = sandbox.root === original ? config.memory.bundle : `${config.memory.bundle}-${projectId}`;
  const memory = new OkfMemory({ ...config.memory, bundle });
  config.sandbox.root = sandbox.root;
  for (const tool of createMemoryTools(memory, { requireConfirmation: config.memory.requireConfirmation })) {
    registry.register(tool);
  }
  // Register rag_query even when disabled so every RULES entry maps to a tool. The handler reports
  // disabled queries and the allowlist controls model visibility.
  for (const tool of createRagTools(config.rag, sandbox)) registry.register(tool);
  // Check descriptions, bounds, and rule field references during assembly so invalid contracts fail at
  // startup.
  const problems = verifyContracts(registry.list());
  if (problems.length > 0) {
    throw new Error(
      `CONTRACT_SELF_CHECK_FAILED: invalid tool contracts\n${problems.map((item) => `  - ${item}`).join("\n")}`,
    );
  }
  const runtime = new ToolRuntime(
    registry,
    policy,
    store,
    createHitlGateway(config.hitl),
    config.hitl.waitTimeoutMs,
    config.context,
    sandbox.root,
  );
  return {
    config,
    sandbox,
    store,
    registry,
    policy,
    runtime,
    memory,
    async close() {},
  };
}

export function executionContext(input: {
  userId: string;
  tenantId: string;
  roles: string[];
  agentName?: string;
  mode?: "plan" | "execute";
  traceId: string;
  requestId: string;
  workspace?: string;
}): ExecutionContext {
  return {
    traceId: input.traceId,
    requestId: input.requestId,
    userId: input.userId,
    tenantId: input.tenantId,
    roles: input.roles,
    agentName: input.agentName ?? "codebase-agent",
    mode: input.mode ?? "execute",
    workspace: input.workspace,
  };
}
