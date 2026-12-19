import { randomUUID } from "node:crypto";
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse, stringify } from "yaml";
import { loadConfig, type PlatformConfig } from "../../../src/config.js";
import type { ExecutionContext } from "../../../src/domain.js";
import { OkfMemory } from "../../../src/memory.js";
import type { Platform } from "../../../src/platform.js";
import { PolicyEngine } from "../../../src/policy.js";
import { ToolRegistry } from "../../../src/registry.js";
import { applyTask, resolveTask } from "../../../src/tasks.js";
import { createRepoTools } from "../../../src/tools/index.js";
import { createMemoryTools } from "../../../src/tools/memory.js";
import { createRagTools } from "../../../src/tools/rag.js";
import { ToolRuntime, type InvocationResult } from "../../../src/runtime.js";
import { Sandbox } from "../../../src/sandbox.js";
import { PlatformStore } from "../../../src/store.js";

const BASE_CONFIG_PATH = "config/platform.yaml";

export interface WorkspaceHarness {
  config: PlatformConfig;
  platform: Platform;
  workspace: string;
  sandbox: Sandbox;
  store: PlatformStore;
  registry: ToolRegistry;
  policy: PolicyEngine;
  runtime: ToolRuntime;
  root: string;
  write(relativePath: string, content: string): string;
  read(relativePath: string): string;
  context(overrides?: Partial<ExecutionContext>): ExecutionContext;
  invoke(modelName: string, args: Record<string, unknown>, overrides?: Partial<ExecutionContext>): Promise<InvocationResult>;
  approveAndRun(modelName: string, args: Record<string, unknown>): Promise<InvocationResult>;
}

/**
 * Use production policy, roles, and tool allowlists with a temporary workspace and SQLite database.
 */
export interface HarnessOptions {
  testCommand?: string[];
  maxCaptureBytes?: number;
  commandTimeoutMs?: number;
  /**
   * Copy the real task definitions and apply their overrides. Pin the workspace to the temporary
   * directory so tests cannot write to the sample repository.
   */
  task?: string;
  goal?: string;
  /** Number of recent steps to retain verbatim. Lower values exercise compression with short scripts. */
  keepRecentTurns?: number;
  /** Write exceptions for tests involving otherwise denied paths. */
  allowWrite?: string[];
  /** OKF bundle directory. Each harness defaults to its own temporary bundle. */
  memoryBundle?: string;
  /** Whether memory_remember requires confirmation. Defaults to the true setting in platform.yaml. */
  memoryRequireConfirmation?: boolean;
}

export function createWorkspaceHarness(options: HarnessOptions = {}): WorkspaceHarness {
  const root = mkdtempSync(join(tmpdir(), "pi-codebase-"));
  mkdirSync(join(root, "repo"), { recursive: true });
  // Resolve the macOS /var symlink so assertions and Sandbox.root use the same path.
  const workspace = realpathSync(join(root, "repo"));

  const raw = parse(readFileSync(join(process.cwd(), BASE_CONFIG_PATH), "utf8")) as any;
  raw.sandbox.root = workspace;
  if (options.maxCaptureBytes !== undefined) raw.sandbox.max_capture_bytes = options.maxCaptureBytes;
  if (options.commandTimeoutMs !== undefined) raw.sandbox.command_timeout_ms = options.commandTimeoutMs;
  if (options.testCommand) raw.tools.test_command = options.testCommand;
  if (options.allowWrite) raw.sandbox.allow_write = options.allowWrite;
  if (options.keepRecentTurns !== undefined) {
    raw.runtime.context = { ...(raw.runtime.context ?? {}), keep_recent_turns: options.keepRecentTurns };
  }
  // Isolate each bundle so cross-session tests control which facts can be recalled.
  raw.memory = { ...(raw.memory ?? {}), bundle: options.memoryBundle ?? join(root, "memory", "okf") };
  if (options.memoryRequireConfirmation !== undefined) {
    raw.memory.require_confirmation = options.memoryRequireConfirmation;
  }
  const configPath = join(root, "config", "platform.yaml");
  mkdirSync(join(root, "config"), { recursive: true });
  writeFileSync(configPath, stringify(raw), "utf8");
  // Copy the real prompts, tasks, and scripts alongside the temporary config so their relative paths
  // resolve.
  copyFileSync(join(process.cwd(), "config", "prompts.yaml"), join(root, "config", "prompts.yaml"));
  copyFileSync(join(process.cwd(), "config", "tasks.yaml"), join(root, "config", "tasks.yaml"));
  cpSync(join(process.cwd(), "config", "scripts"), join(root, "config", "scripts"), { recursive: true });

  const loaded = loadConfig(configPath);
  const selected = resolveTask(loaded, { taskId: options.task, goal: options.goal });
  const config = selected ? applyTask(loaded, selected, workspace) : loaded;
  const sandbox = new Sandbox(config.sandbox);
  const store = new PlatformStore(config.runtime.database);
  const policy = new PolicyEngine(config.policy, sandbox, config.hitl.gate);
  const registry = new ToolRegistry();
  for (const tool of createRepoTools(config, sandbox)) registry.register(tool);
  const memory = new OkfMemory(config.memory);
  for (const tool of createMemoryTools(memory, { requireConfirmation: config.memory.requireConfirmation })) {
    registry.register(tool);
  }
  // Match platform registration so every contract rule maps to a registered tool, including rag_query.
  for (const tool of createRagTools(config.rag, sandbox)) registry.register(tool);
  const runtime = new ToolRuntime(registry, policy, store);

  const context = (overrides: Partial<ExecutionContext> = {}): ExecutionContext => ({
    traceId: randomUUID(),
    requestId: randomUUID(),
    userId: "trainer-1",
    tenantId: "tenant_a",
    roles: ["maintainer"],
    agentName: "codebase-agent",
    mode: "execute",
    ...overrides,
  });

  const invoke = (
    modelName: string,
    args: Record<string, unknown>,
    overrides: Partial<ExecutionContext> = {},
  ): Promise<InvocationResult> =>
    runtime.invoke({ context: context(overrides), toolCallId: randomUUID(), modelName, args });

  const write = (relativePath: string, content: string): string => {
    const absolutePath = join(workspace, relativePath);
    mkdirSync(join(absolutePath, ".."), { recursive: true });
    writeFileSync(absolutePath, content, "utf8");
    return absolutePath;
  };

  return {
    config,
    platform: { config, sandbox, store, registry, policy, runtime, memory, async close() {} },
    workspace,
    sandbox,
    store,
    registry,
    policy,
    runtime,
    root,
    write,
    read: (relativePath) => readFileSync(join(workspace, relativePath), "utf8"),
    context,
    invoke,
    async approveAndRun(modelName, args) {
      const toolCallId = randomUUID();
      const pending = await runtime.invoke({ context: context(), toolCallId, modelName, args });
      if (!pending.approvalId) return pending;
      store.decideApproval(pending.approvalId, "approve", "manager-1");
      return await runtime.executeApproval(pending.approvalId, args);
    },
  };
}
