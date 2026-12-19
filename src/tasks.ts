import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "yaml";
import type { ApprovalGate, PlatformConfig } from "./config.js";
import { hitlModeFromEnv, parseApprovers, parseGate } from "./config.js";
import type { LoopBudgetConfig } from "./loop-guard.js";

/**
 * Task approval overrides inherit omitted fields from platform.yaml. gate controls which tools need
 * confirmation (auto, none, or additional names). via selects local SQLite or the HTTP graph. approvers
 * lists eligible roles. Gate and backend are independent.
 */
export interface TaskApproval {
  gate?: ApprovalGate;
  via?: "local" | "http";
  approvers?: string[];
}

/**
 * Task definitions mirror config/tasks.yaml. This module loads them so other TypeScript modules need no
 * task-specific names or YAML parsing.
 */
export interface TaskConfig {
  id: string;
  displayName: string;
  /** Route a goal here if it contains any listed keyword. */
  match: string[];
  /** Task workspace resolved against the configuration directory. */
  workspace?: string;
  /** Offline decision script path. May be omitted for live runs. */
  script?: string;
  brief: string;
  deliverable?: string;
  /** Omitting test_command disables run_test for this task. */
  testCommand?: string[];
  budget: Partial<LoopBudgetConfig>;
  denyWriteExtra: string[];
  /** Exceptions to deny_write, such as a designated directory for newly generated tests. */
  allowWriteExtra: string[];
  approval: TaskApproval;
}

interface RawTask {
  display_name?: string;
  match?: string[];
  workspace?: string;
  script?: string;
  brief?: string;
  deliverable?: string;
  test_command?: string[];
  budget?: Record<string, number>;
  deny_write_extra?: string[];
  allow_write_extra?: string[];
  approval?: { gate?: unknown; via?: string; approvers?: string[] };
}

export function loadTasks(tasksFile: string): TaskConfig[] {
  if (!existsSync(tasksFile)) return [];
  const raw = parse(readFileSync(tasksFile, "utf8")) as { tasks?: Record<string, RawTask> };
  return Object.entries(raw.tasks ?? {}).map(([id, task]) => toTask(tasksFile, id, task));
}

function toTask(tasksFile: string, id: string, raw: RawTask): TaskConfig {
  if (!raw.display_name) throw new Error(`TASK_FIELD_MISSING: ${id} 缺 display_name（${tasksFile}）`);
  if (!raw.brief) throw new Error(`TASK_FIELD_MISSING: ${id} 缺 brief（${tasksFile}）`);
  if (!Array.isArray(raw.match) || raw.match.length === 0) {
    throw new Error(`TASK_FIELD_MISSING: ${id} 缺非空的 match 关键词表（${tasksFile}）`);
  }
  const directory = resolve(tasksFile, "..");
  return {
    id,
    displayName: raw.display_name,
    match: raw.match,
    workspace: raw.workspace ? resolve(directory, raw.workspace) : undefined,
    script: raw.script ? resolve(directory, raw.script) : undefined,
    brief: raw.brief,
    deliverable: raw.deliverable,
    testCommand: raw.test_command,
    budget: toBudget(id, raw.budget ?? {}),
    denyWriteExtra: raw.deny_write_extra ?? [],
    allowWriteExtra: raw.allow_write_extra ?? [],
    approval: toApproval(id, tasksFile, raw.approval),
  };
}

/** Leave omitted approval fields undefined to inherit platform defaults. */
function toApproval(id: string, tasksFile: string, raw?: RawTask["approval"]): TaskApproval {
  if (!raw) return {};
  if (raw.via !== undefined && raw.via !== "local" && raw.via !== "http") {
    throw new Error(`APPROVAL_VIA: ${id} 的 approval.via 只能是 local / http，收到 ${JSON.stringify(raw.via)}（${tasksFile}）`);
  }
  return {
    gate: raw.gate === undefined ? undefined : parseGate(raw.gate),
    via: raw.via,
    approvers: raw.approvers === undefined ? undefined : parseApprovers(raw.approvers),
  };
}

const BUDGET_KEYS: Record<string, keyof LoopBudgetConfig> = {
  max_turns: "maxTurns",
  max_tool_calls: "maxToolCalls",
  max_repeated_call: "maxRepeatedCall",
  max_total_tokens: "maxTotalTokens",
  max_cost_usd: "maxCostUsd",
  max_duration_ms: "maxDurationMs",
};

function toBudget(id: string, raw: Record<string, number>): Partial<LoopBudgetConfig> {
  const budget: Record<string, number> = {};
  for (const [key, value] of Object.entries(raw)) {
    const target = BUDGET_KEYS[key];
    if (!target) throw new Error(`TASK_BUDGET_UNKNOWN: ${id} 的 budget 里有不认识的键 ${key}`);
    budget[target] = value;
  }
  return budget as Partial<LoopBudgetConfig>;
}

export function taskById(tasks: TaskConfig[], id: string): TaskConfig {
  const task = tasks.find((item) => item.id === id);
  if (!task) {
    throw new Error(`TASK_TYPE_UNKNOWN: 配置里没有任务类型 ${id}；已有 ${describeIds(tasks)}`);
  }
  return task;
}

/** The first matching task wins in declaration order. */
export function matchTask(tasks: TaskConfig[], goal: string): TaskConfig {
  const task = tasks.find((item) => item.match.some((keyword) => goal.includes(keyword)));
  if (!task) {
    throw new Error(
      `TASK_TYPE_UNMATCHED: 这句话没命中任何任务类型的关键词；已有 ${describeIds(tasks)}。` +
        `要接这类活儿，在 config/tasks.yaml 给对应条目加关键词，或者加一个新条目。`,
    );
  }
  return task;
}

/**
 * An explicit task ID takes precedence over keyword routing. Without either, return undefined to use the
 * default workspace and test command.
 */
export function resolveTask(
  config: PlatformConfig,
  selector: { taskId?: string; goal?: string },
): TaskConfig | undefined {
  if (!selector.taskId && !selector.goal) return undefined;
  const tasks = loadTasks(config.tasks.file);
  if (tasks.length === 0) throw new Error(`TASKS_FILE_EMPTY: ${config.tasks.file} 里没有可用的任务类型`);
  return selector.taskId ? taskById(tasks, selector.taskId) : matchTask(tasks, selector.goal as string);
}

/**
 * Apply task workspace, budget, test command, and approvals over platform defaults. Extend denied paths
 * and allowed exceptions. An explicit CLI --dir overrides the resulting workspace.
 */
export function applyTask(config: PlatformConfig, task: TaskConfig, workspaceOverride?: string): PlatformConfig {
  return {
    ...config,
    task,
    sandbox: {
      ...config.sandbox,
      root: workspaceOverride ?? task.workspace ?? config.sandbox.root,
      denyWrite: [...config.sandbox.denyWrite, ...task.denyWriteExtra],
      allowWrite: [...(config.sandbox.allowWrite ?? []), ...task.allowWriteExtra],
    },
    runtime: { ...config.runtime, ...task.budget },
    tools: { testCommand: task.testCommand ?? [] },
    hitl: {
      ...config.hitl,
      gate: task.approval.gate ?? config.hitl.gate,
      approvers: task.approval.approvers ?? config.hitl.approvers,
      // The environment override takes precedence over the task's approval backend so demos and CI can
      // use local approvals.
      mode: hitlModeFromEnv() ?? (task.approval.via === undefined ? config.hitl.mode : task.approval.via === "http" ? "http" : "disabled"),
    },
  };
}

function describeIds(tasks: TaskConfig[]): string {
  return tasks.length === 0 ? "（一份配置都没读到）" : tasks.map((task) => task.id).join(" / ");
}
