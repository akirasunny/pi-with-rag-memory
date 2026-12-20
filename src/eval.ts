import { copyFileSync, cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parse, stringify } from "yaml";
import type { DeciderRequest } from "./pi/decider.js";
import { runManagedAgent } from "./pi/agent-runner.js";
import { buildPlatform } from "./platform.js";
import { loadTasks, type TaskConfig } from "./tasks.js";

/**
 * Run each task and report execution status separately from acceptance in both report formats.
 *
 * Use a fresh working copy and database for every evaluation. Pending approval leaves delivery
 * unverified. Derive output paths, approval counts, and usage from audit and trace records.
 */

/** Skip dependencies and historical artifacts when copying the workspace. */
const SKIP_COPY = /(^|[\\/])(node_modules|\.git|dist|artifacts)([\\/]|$)/;

export interface EvalCase {
  /** Task type ID matching a config/tasks.yaml key. */
  task: string;
  /** Goal passed to the agent. Defaults to the task display name. */
  prompt?: string;
}

/** Normalized case with a prompt ready for runCase. */
interface ResolvedEvalCase {
  task: string;
  prompt: string;
}

export interface EvalOutcome {
  task: string;
  display_name: string;
  run_id: string;
  decider: string;
  /** Execution state (completed, awaiting_approval, or stopped), independent of acceptance. */
  status: string;
  stop_code: string;
  stop_reason: string;
  /** Delivery verdict derived from the audit. */
  accepted: boolean;
  deliverable_path: string | null;
  delivered: boolean;
  claim_without_evidence: boolean;
  tool_calls: number;
  approvals: number;
  tokens: number;
  cost_usd: number;
  elapsed_ms: number;
  /** Database and working copy for reviewing this run. */
  evidence: { workspace: string; database: string; trace_id: string };
  uncovered: string[];
}

export interface EvalReport {
  generated_at: string;
  decider: string;
  outcomes: EvalOutcome[];
  uncovered: string[];
}

export interface EvalOptions {
  configPath?: string;
  /** Default to the offline mock decider for reproducible evaluations. */
  decider?: DeciderRequest;
  /** Markdown report path. Defaults to artifacts/eval_report.md with a JSON report alongside it. */
  outFile?: string;
  /** Working copy root. Defaults to .eval-runs in the parent directory. */
  workRoot?: string;
  /** Optional subset of tasks. Defaults to every entry in tasks.yaml. */
  cases?: EvalCase[];
}

export async function runEval(options: EvalOptions = {}): Promise<EvalReport> {
  const configPath = resolve(options.configPath ?? "config/platform.yaml");
  const configDir = dirname(configPath);
  const rawPlatform = parse(readFileSync(configPath, "utf8")) as Record<string, any>;
  const tasksFile = resolve(configDir, rawPlatform.tasks?.file ?? "tasks.yaml");
  const tasks = loadTasks(tasksFile);
  if (tasks.length === 0) throw new Error(`TASKS_FILE_EMPTY: no task types to evaluate in ${tasksFile}`);

  const requested: EvalCase[] = options.cases ?? tasks.map((task) => ({ task: task.id }));
  const cases: ResolvedEvalCase[] = requested.map((entry) => ({
    task: entry.task,
    prompt: entry.prompt ?? tasks.find((task) => task.id === entry.task)?.displayName ?? entry.task,
  }));
  const decider: DeciderRequest = options.decider ?? "mock";
  const workRoot = options.workRoot ?? resolve(configDir, "..", "..", ".eval-runs");
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  mkdirSync(workRoot, { recursive: true });

  // Set HITL_MODE before buildPlatform creates the client. Evaluation uses local approvals and leaves
  // requests pending for a human decision.
  const previousHitlMode = process.env.HITL_MODE;
  process.env.HITL_MODE = "disabled";
  const outcomes: EvalOutcome[] = [];
  try {
    for (const entry of cases) {
      outcomes.push(await runCase({ entry, tasks, rawPlatform, configPath, workRoot, stamp, decider }));
    }
  } finally {
    if (previousHitlMode === undefined) delete process.env.HITL_MODE;
    else process.env.HITL_MODE = previousHitlMode;
  }

  const report: EvalReport = {
    generated_at: new Date().toISOString(),
    decider,
    outcomes,
    // Summarize shared findings here and keep task-specific review items with their cases.
    uncovered: ["Generating new tests needs separate evaluation. This report covers repairs driven by existing failing tests."],
  };
  writeReports(report, options.outFile ?? resolve("artifacts/eval_report.md"));
  return report;
}

async function runCase(input: {
  entry: ResolvedEvalCase;
  tasks: TaskConfig[];
  rawPlatform: Record<string, any>;
  configPath: string;
  workRoot: string;
  stamp: string;
  decider: DeciderRequest;
}): Promise<EvalOutcome> {
  const task = input.tasks.find((item) => item.id === input.entry.task);
  if (!task) throw new Error(`TASK_TYPE_UNKNOWN: no task configured with ID ${input.entry.task}`);
  if (!task.workspace) throw new Error(`TASK_FIELD_MISSING: ${task.id} requires a workspace to copy for evaluation`);

  const runRoot = join(input.workRoot, `${input.stamp}-${task.id}`);
  const repo = join(runRoot, "repo");
  const database = join(runRoot, "eval.db");
  cpSync(task.workspace, repo, { recursive: true, filter: (source) => !SKIP_COPY.test(source) });

  // Give the evaluation its own workspace and database while preserving production settings.
  const configDir = dirname(input.configPath);
  const tmpConfigDir = join(runRoot, "config");
  mkdirSync(tmpConfigDir, { recursive: true });
  const raw = {
    ...input.rawPlatform,
    sandbox: { ...input.rawPlatform.sandbox, root: repo },
    runtime: { ...input.rawPlatform.runtime, database },
  };
  const tmpConfig = join(tmpConfigDir, "platform.yaml");
  writeFileSync(tmpConfig, stringify(raw), "utf8");
  copyFileSync(resolve(configDir, input.rawPlatform.prompt?.file ?? "prompts.yaml"), join(tmpConfigDir, "prompts.yaml"));
  copyFileSync(resolve(configDir, input.rawPlatform.tasks?.file ?? "tasks.yaml"), join(tmpConfigDir, "tasks.yaml"));
  cpSync(resolve(configDir, "scripts"), join(tmpConfigDir, "scripts"), { recursive: true });

  const platform = await buildPlatform({ configPath: tmpConfig, workspace: repo, task: task.id });
  // runEval sets HITL_MODE=disabled. Report pending local approvals as pending.
  const result = await runManagedAgent(platform, {
    prompt: input.entry.prompt,
    userId: "eval-runner",
    tenantId: "eval",
    roles: ["maintainer"],
    mode: "execute",
    decider: input.decider,
  });

  const approvals = platform.store
    .getTrace(result.trace_id)
    .filter((event) => String(event.event_type) === "tool.approval_requested").length;
  const awaiting = Boolean(result.pending_approval_id);
  const status = awaiting ? "awaiting_approval" : result.stop.code === "COMPLETED" ? "completed" : "stopped";
  const uncovered = awaiting
    ? ["Awaiting approval. Execute the approved operation before verifying delivery."]
    : result.deliverable.delivered
      ? []
      : ["The audit contains no successful write for the deliverable."];

  return {
    task: task.id,
    display_name: task.displayName,
    run_id: result.trace_id,
    decider: result.decider.label,
    status,
    stop_code: result.stop.code,
    stop_reason: result.stop.reason,
    accepted: result.deliverable.delivered,
    deliverable_path: result.deliverable.expected_path,
    delivered: result.deliverable.delivered,
    claim_without_evidence: result.deliverable.claim_without_evidence,
    tool_calls: result.budget.tool_calls,
    approvals,
    tokens: result.budget.total_tokens,
    cost_usd: result.budget.cost_usd,
    elapsed_ms: result.budget.elapsed_ms,
    evidence: { workspace: repo, database, trace_id: result.trace_id },
    uncovered,
  };
}

function writeReports(report: EvalReport, mdPath: string): void {
  mkdirSync(dirname(mdPath), { recursive: true });
  const jsonPath = mdPath.replace(/\.md$/, "") + ".json";
  writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  writeFileSync(mdPath, renderMarkdown(report), "utf8");
}

export function renderMarkdown(report: EvalReport): string {
  const header =
    "| Task | Run ID | Decider | Execution status | Stop reason | Acceptance | Tool calls | Approvals | Duration (ms) | Tokens | Cost ($) | Deliverable |";
  const divider = "|---|---|---|---|---|---|---|---|---|---|---|---|";
  const rows = report.outcomes.map((outcome) =>
    [
      outcome.display_name,
      outcome.run_id,
      outcome.decider,
      statusText(outcome.status),
      `${outcome.stop_code}: ${outcome.stop_reason}`,
      outcome.accepted ? "Verified write" : "Unverified",
      String(outcome.tool_calls),
      String(outcome.approvals),
      String(outcome.elapsed_ms),
      String(outcome.tokens),
      outcome.cost_usd.toFixed(6),
      outcome.deliverable_path ?? "(unspecified)",
    ]
      .map(escapeCell)
      .join(" | "),
  );
  return [
    "# Task evaluation report",
    "",
    `Generated: ${report.generated_at} · Decider: ${report.decider}`,
    "",
    "Execution status describes how the run ended. Acceptance requires an audited write of the expected deliverable.",
    "",
    header,
    divider,
    ...rows.map((row) => `| ${row} |`),
    "",
    "## Coverage gaps and pending review",
    "",
    ...report.uncovered.map((item) => `- ${item}`),
    ...report.outcomes.flatMap((outcome) => outcome.uncovered.map((item) => `- ${outcome.display_name}: ${item}`)),
    "",
    "## Evidence locations",
    "",
    ...report.outcomes.map(
      (outcome) =>
        `- ${outcome.display_name}: workspace \`${outcome.evidence.workspace}\`, database \`${outcome.evidence.database}\`, ` +
        `Trace \`${outcome.evidence.trace_id}\``,
    ),
    "",
  ].join("\n");
}

function statusText(status: string): string {
  if (status === "completed") return "Completed";
  if (status === "awaiting_approval") return "Awaiting approval";
  return "Stopped";
}

function escapeCell(value: string): string {
  return value.replace(/\|/g, "\\|").replace(/\n/g, " ");
}
