import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { renderMarkdown, runEval, type EvalReport } from "../../src/eval.js";

describe("Evaluation runner", () => {
  it("records execution and acceptance separately when approval is pending", async () => {
    // Keep the working copy and database in a temporary directory outside .eval-runs.
    const root = mkdtempSync(join(tmpdir(), "pi-eval-"));
    const outFile = join(root, "eval_report.md");
    const report = await runEval({ cases: [{ task: "fix_tests" }], outFile, workRoot: root });

    expect(report.outcomes).toHaveLength(1);
    const outcome = report.outcomes[0];
    // The first run_test requires approval, leaving the run pending.
    expect(outcome.status).toBe("awaiting_approval");
    expect(outcome.stop_code).toBe("AWAITING_APPROVAL");
    // Acceptance requires an audited write even when the model claims completion.
    expect(outcome.accepted).toBe(false);
    expect(outcome.delivered).toBe(false);
    expect(outcome.deliverable_path).toBe("src/auth/session-policy.ts");
    expect(outcome.approvals).toBeGreaterThan(0);
    expect(outcome.uncovered.join()).toContain("Awaiting approval");

    // The working copy contains the sample and the database resides outside that workspace.
    expect(existsSync(join(outcome.evidence.workspace, "src", "auth", "session-policy.ts"))).toBe(true);
    expect(outcome.evidence.database.startsWith(root)).toBe(true);

    // Both Markdown and JSON reports should reflect the in-memory results.
    expect(existsSync(outFile)).toBe(true);
    const json = JSON.parse(readFileSync(outFile.replace(/\.md$/, ".json"), "utf8")) as EvalReport;
    expect(json.outcomes[0].run_id).toBe(outcome.run_id);
    expect(readFileSync(outFile, "utf8")).toContain("Execution status describes");
  }, 60_000);

  it("renders English status labels and escapes table cell pipes", () => {
    const markdown = renderMarkdown({
      generated_at: "2026-01-01T00:00:00.000Z",
      decider: "mock",
      uncovered: ["整体未覆盖项"],
      outcomes: [
        {
          task: "demo",
          display_name: "演示 | 任务",
          run_id: "run-1",
          decider: "mock:demo.yaml",
          status: "awaiting_approval",
          stop_code: "AWAITING_APPROVAL",
          stop_reason: "工具调用正在等待人工审批",
          accepted: false,
          deliverable_path: null,
          delivered: false,
          claim_without_evidence: false,
          tool_calls: 1,
          approvals: 1,
          tokens: 10,
          cost_usd: 0.001,
          elapsed_ms: 5,
          evidence: { workspace: "/w", database: "/d", trace_id: "t" },
          uncovered: ["单任务未覆盖项"],
        },
      ],
    });
    expect(markdown).toContain("Awaiting approval");
    expect(markdown).toContain("演示 \\| 任务");
    expect(markdown).toContain("(unspecified)");
    expect(markdown).toContain("整体未覆盖项");
    expect(markdown).toContain("单任务未覆盖项");
  });
});
