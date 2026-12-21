#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { Command } from "commander";
import { buildPlatform, executionContext, type Platform } from "./platform.js";
import { renderContract } from "./contract.js";
import type { InvocationResult } from "./runtime.js";
import { runManagedAgent } from "./pi/agent-runner.js";
import { runEval } from "./eval.js";
import { createHitlGateway } from "./hitl/client.js";
import { loadTasks } from "./tasks.js";

const program = new Command();
program.name("codebase-agent").description("pi 0.87.1 codebase agent tool runtime").version("2.0.0");
program.option("--config <path>", "Platform configuration file", process.env.PLATFORM_CONFIG ?? "config/platform.yaml");
program.option("--dir <path>", "Workspace directory (overrides the task workspace and sandbox.root)");

program
  .command("tools")
  .description("List tools visible to the current agent")
  .action(async () => {
    await withPlatform(async (platform) => {
      const context = defaultContext(platform);
      print(platform.registry.snapshot(context, platform.policy).map((tool) => ({
        internal_name: tool.metadata.internalName,
        model_name: tool.modelName,
        risk: tool.metadata.risk,
        source: tool.metadata.source,
        requires_confirmation: tool.metadata.requiresConfirmation,
      })));
    });
  });

program
  .command("contract")
  .description("Show tool fields, argument bounds, and semantic rules")
  .option("--model-name <name>", "Show one tool, for example read_file")
  .action(async (options) => {
    await withPlatform(async (platform) => {
      const context = defaultContext(platform);
      const visible = platform.registry.snapshot(context, platform.policy);
      const picked = options.modelName
        ? visible.filter((tool) => tool.metadata.internalName === options.modelName)
        : visible;
      if (picked.length === 0) throw new Error(`No visible tool named ${options.modelName}. Run tools to list available tools.`);
      print(renderContract(picked));
      process.stdout.write(`Showing model-visible contracts for ${picked.length} tool(s).\n`);
    });
  });

program
  .command("tasks")
  .description("List configured task types and their workspaces")
  .action(async () => {
    await withPlatform(async (platform) => {
      print(loadTasks(platform.config.tasks.file).map((task) => ({
        id: task.id,
        display_name: task.displayName,
        match: task.match,
        workspace: task.workspace,
        script: task.script,
        deliverable: task.deliverable,
        test_command: task.testCommand ?? [],
        budget: task.budget,
        deny_write_extra: task.denyWriteExtra,
        allow_write_extra: task.allowWriteExtra,
        approval: {
          // Show which tools need approval, where decisions are made, and which roles qualify.
          gate: task.approval.gate ?? platform.config.hitl.gate,
          via: task.approval.via ?? (platform.config.hitl.mode === "http" ? "http" : "local"),
          approvers: task.approval.approvers ?? platform.config.hitl.approvers,
        },
      })));
    });
  });

program
  .command("agent")
  .description("Run the governed pi agent loop")
  .argument("<prompt>", "Goal to route using keywords from config/tasks.yaml")
  .option("--task <id>", "Select a task by ID and skip keyword routing")
  .option("--no-route", "Use the platform workspace and test command without selecting a task")
  .option("--user-id <id>", "User ID", "trainer-1")
  .option("--tenant-id <id>", "Tenant ID", "tenant_a")
  .option("--roles <roles>", "Comma-separated roles", "maintainer")
  .option("--mode <mode>", "plan or execute", "execute")
  .option("--script <path>", "Offline decision script in YAML (overrides the task script in scripted modes)")
  .option("--decider <mode>", "Decider mode: real uses DeepSeek with a reported task-script fallback if DEEPSEEK_API_KEY is missing; auto prefers a script; mock requires a script", "real")
  .action(async (prompt, options) => {
    await withPlatform(
      async (platform) => {
        const routing = describeRouting(platform);
        if (routing) process.stdout.write(`${routing}\n`);
        const result = await runManagedAgent(platform, {
          prompt,
          userId: options.userId,
          tenantId: options.tenantId,
          roles: splitList(options.roles),
          mode: options.mode,
          scriptPath: options.script,
          decider: options.decider,
          onText: (delta) => process.stdout.write(delta),
          onDeciderSelected: (line) => process.stdout.write(`${line}\n`),
          onDeciderStep: (line) => process.stdout.write(`\n${line}\n`),
          onDeliverable: (line) => process.stdout.write(`\n${line}\n`),
        });
        process.stdout.write("\n");
        print(result);
      },
      { task: options.task, goal: options.route === false || options.task ? undefined : prompt },
    );
  });

const approvals = program.command("approvals").description("Review and manage saved approvals");

/**
 * Approval commands need the same task as the waiting run so both use the same eligible roles and
 * backend.
 */
const taskOption = (command: Command) =>
  command.option("--task <id>", "Use the selected task's approval gate, backend, and eligible roles");

taskOption(
  approvals
    .command("list")
    .option("--status <status>", "Filter by status", "pending"),
).action(async (options) => {
  await withPlatform(async (platform) => print(platform.store.listApprovals(options.status)), { task: options.task });
});
taskOption(
  approvals
    .command("tickets")
    .description("List approval graph tickets (requires hitl.mode=http)"),
).action(async (options) => {
  await withPlatform(async (platform) => {
    if (!platform.config.hitl.mode.startsWith("http")) {
      process.stdout.write("Local approval mode is active. Use approvals list to view local tickets.\n");
      return;
    }
    print(await createHitlGateway(platform.config.hitl).listTickets());
  }, { task: options.task });
});
taskOption(
  approvals
    .command("decide")
    .argument("<approval-id>")
    .requiredOption("--decision <decision>", "approve or reject")
    .option("--actor <actor>", "Reviewer", process.env.USER ?? "operator")
    .option("--roles <roles>", "Comma-separated reviewer roles", "maintainer")
    .option("--feedback <text>", "Reviewer's comment", ""),
).action(async (id, options) => {
  if (options.decision !== "approve" && options.decision !== "reject") {
    throw new Error("--decision must be approve or reject");
  }
  await withPlatform(async (platform) => {
    if (!platform.config.hitl.mode.startsWith("http")) {
      print(platform.store.decideApproval(id, options.decision, options.actor));
      return;
    }
    // The graph decides eligibility. Copy its verdict to the local execution authorization.
    const verdict = await createHitlGateway(platform.config.hitl).decide(id, {
      action: options.decision,
      actor: options.actor,
      roles: splitList(options.roles),
      feedback: options.feedback,
    });
    print(verdict);
    if (verdict.status === "approved") {
      process.stdout.write(`Approved by the graph. Execute locally with approvals execute ${id}\n`);
    }
  }, { task: options.task });
});
taskOption(
  approvals
    .command("execute")
    .argument("<approval-id>"),
).action(async (id, options) => {
  await withPlatform(async (platform) => printInvocation(await platform.runtime.executeApproval(id)), { task: options.task });
});

program
  .command("audit")
  .description("View audit records")
  .option("--trace-id <id>")
  .action(async (options) => {
    await withPlatform(async (platform) => print(platform.store.listAudit(options.traceId)));
  });

program
  .command("trace")
  .description("View the trace for an agent run")
  .argument("<trace-id>")
  .action(async (traceId) => {
    await withPlatform(async (platform) => print(platform.store.getTrace(traceId)));
  });

program
  .command("eval")
  .description("Evaluate tasks and report delivery evidence (offline by default)")
  .option("--case <task...>", "Evaluate only the listed task types")
  .option("--decider <mode>", "Decider mode: mock (offline default), auto, or real", "mock")
  .option("--out <path>", "Markdown report path (also writes JSON alongside it)", "artifacts/eval_report.md")
  .action(async (options) => {
    const report = await runEval({
      decider: options.decider,
      outFile: options.out,
      cases: options.case?.length ? options.case.map((task: string) => ({ task })) : undefined,
    });
    print(report);
  });

program
  .command("invoke")
  .description("Invoke a tool directly through the governed runtime")
  .argument("<model-tool-name>")
  .argument("<json-args>")
  .option("--task <id>", "Use the task's workspace, test command, and write restrictions")
  .action(async (modelName, rawArgs, options) => {
    await withPlatform(async (platform) => {
      const routing = describeRouting(platform);
      if (routing) process.stdout.write(`${routing}\n`);
      const context = defaultContext(platform);
      const result = await platform.runtime.invoke({
        context,
        toolCallId: randomUUID(),
        modelName,
        args: parseObject(rawArgs),
      });
      printInvocation(result, context.traceId);
      process.stdout.write(`Inspect this call with audit --trace-id ${context.traceId}\n`);
    }, { task: options.task });
  });

// Report configuration and task selection errors with an actionable first line.
await program.parseAsync().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});

function defaultContext(platform?: Platform) {
  return executionContext({
    traceId: randomUUID(),
    requestId: randomUUID(),
    userId: "trainer-1",
    tenantId: "tenant_a",
    roles: ["maintainer"],
    workspace: platform?.config.sandbox.root,
  });
}

async function withPlatform(
  work: (platform: Platform) => Promise<void>,
  taskSelector: { task?: string; goal?: string } = {},
) {
  const { config, dir } = program.opts();
  const platform = await buildPlatform({ configPath: config, workspace: dir, ...taskSelector });
  try {
    await work(platform);
  } finally {
    await platform.close();
  }
}

/** Show the selected task's workspace, deliverable, approval gate, backend, and eligible roles. */
function describeRouting(platform: Platform): string | undefined {
  const task = platform.config.task;
  if (!task) return undefined;
  const hitl = platform.config.hitl;
  const gate = hitl.gate.mode === "none" ? "none" : hitl.gate.tools.length > 0 ? `[${hitl.gate.tools.join(", ")}]` : "auto";
  return (
    `Task=${task.id} (${task.displayName}) · workspace=${platform.config.sandbox.root}` +
    ` · deliverable=${task.deliverable ?? "unspecified"}` +
    ` · approval gate=${gate} · backend=${hitl.mode === "http" ? "LangGraph" : "local"}` +
    ` · approvers=${hitl.approvers.join(", ") || "(none)"}`
  );
}

function splitList(value: string): string[] {
  return value.split(",").map((item) => item.trim()).filter(Boolean);
}

function parseObject(value: string): Record<string, unknown> {
  const parsed = JSON.parse(value);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Arguments must be a JSON object");
  return parsed;
}

function print(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function printInvocation(result: InvocationResult, traceId?: string): void {
  const approval = result.approvalId ? ` · approval=${result.approvalId}` : "";
  const header = `${result.ok ? "OK" : result.action} · ${result.code}${approval}${traceId ? ` · trace=${traceId}` : ""}`;
  const body = typeof result.content === "string" ? result.content : JSON.stringify(result.content, null, 2);
  process.stdout.write(`${header}\n${body}\n`);
}
