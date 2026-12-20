import { describe, expect, it } from "vitest";
import type { WorkspaceHarness } from "./helpers/workspace.js";
import { createWorkspaceHarness } from "./helpers/workspace.js";

const PASS_COMMAND = ["node", "-e", "console.log('2 tests passed')"];

function opened(): WorkspaceHarness {
  const harness = createWorkspaceHarness({ testCommand: PASS_COMMAND });
  harness.write("src/routes/login.ts", "export function login(user: string) {\n  return user.length > 0;\n}\n");
  harness.write("src/routes/profile.ts", "export const profile = () => null;\n");
  harness.write("src/utils/token.ts", "const SECRET = 'abc';\nexport const sign = () => SECRET;\n");
  harness.write("node_modules/left-pad/index.js", "export const padded = true;\n");
  harness.write("dist/routes/login.js", "export function login(user) { return !!user; }\n");
  harness.write("README.md", "# demo\n\nlogin flow here\n");
  return harness;
}

describe("Repository read tools", () => {
  it("matches list_files globs recursively while skipping node_modules and dist", async () => {
    const result = await opened().invoke("list_files", { pattern: "**/*.ts" });

    expect(result.code).toBe("OK");
    expect(String(result.content)).toContain("3 matching files");
    expect(String(result.content)).toContain("src/routes/login.ts");
    expect(String(result.content)).not.toContain("node_modules");
    expect(String(result.content)).not.toContain("dist/");
  });

  it("returns path, line number, and content with literal and case options in search_code", async () => {
    const harness = opened();
    const regexp = await harness.invoke("search_code", { pattern: "export function login" });
    expect(String(regexp.content)).toContain("src/routes/login.ts:1: export function login(user: string) {");

    const literal = await harness.invoke("search_code", { pattern: "login(user: string)", literal: true });
    expect(String(literal.content)).toContain("matches: 1");

    const caseInsensitive = await harness.invoke("search_code", { pattern: "PROFILE", ignoreCase: true });
    expect(String(caseInsensitive.content)).toContain("src/routes/profile.ts:1:");

    const scoped = await harness.invoke("search_code", { pattern: "login", path: "src/routes" });
    expect(String(scoped.content)).toContain("src/routes/login.ts");
    expect(String(scoped.content)).not.toContain("README.md");
  });

  // The runtime contract rejects an invalid regex before the handler. Expect CONTRACT_PATTERN_NOT_REGEX
  // rather than the handler's INVALID_PATTERN, with only a policy_decision in the audit.
  it("rejects an invalid search_code regex and suggests two corrections", async () => {
    const harness = opened();
    const traceId = "trace-contract-regex";
    const result = await harness.invoke("search_code", { pattern: "([unclosed" }, { traceId });
    expect(result).toMatchObject({ ok: false, code: "CONTRACT_PATTERN_NOT_REGEX" });
    expect(String(result.content)).toContain("literal: true");
    expect(
      harness.store.listAudit(traceId).map((row) => `${String(row.event_type)}:${String(row.code)}`),
    ).toEqual(["policy_decision:CONTRACT_PATTERN_NOT_REGEX"]);
  });

  it("returns line numbers and a continuation offset for a clipped read_file", async () => {
    const harness = opened();
    const whole = await harness.invoke("read_file", { path: "src/routes/login.ts" });
    expect(String(whole.content)).toContain("1| export function login(user: string) {");
    expect(String(whole.content)).toContain("end of file");

    const binary = harness.write("assets/logo.bin", "PK\u0000\u0000binary");
    const rejected = await harness.invoke("read_file", { path: harness.sandbox.relativeOf(binary) });
    expect(rejected.code).toBe("BINARY_FILE");

    const long = harness.write("src/long.ts", `${"x".repeat(400)}\n`.repeat(200));
    const relativeLong = harness.sandbox.relativeOf(long);
    const clipped = await harness.invoke("read_file", { path: relativeLong });
    const header = String(clipped.content).split("\n")[0];
    expect(header).toContain("continue at offset=");

    const next = Number(header.match(/offset=(\d+)/)?.[1]);
    const resumed = await harness.invoke("read_file", { path: relativeLong, offset: next });
    expect(String(resumed.content)).toContain(`\n${next}| ${"x".repeat(400)}`);

    const oneLiner = harness.write("vendor/min.js", `${"z".repeat(30_000)}`);
    const atLeastOneLine = await harness.invoke("read_file", { path: harness.sandbox.relativeOf(oneLiner) });
    expect(String(atLeastOneLine.content)).toContain("showing 1-1 · end of file");
  });

  it("lists directories first with a trailing slash in read_directory", async () => {
    const harness = opened();
    const result = await harness.invoke("read_directory", {});
    const lines = String(result.content).split("\n");

    expect(lines[0]).toBe(". · 4 entries");
    expect(lines.slice(1, 4)).toEqual(["dist/", "node_modules/", "src/"]);
    expect(lines[4]).toMatch(/^README\.md {2}\d+ B$/);

    const limited = await harness.invoke("read_directory", { limit: 2 });
    expect(String(limited.content)).toContain("· showing first 2");
  });

  it("rejects unknown arguments and unauthorized reads before filesystem access", async () => {
    const harness = opened();
    const invalid = await harness.invoke("read_file", { path: "README.md", encoding: "utf8" });
    expect(invalid).toMatchObject({ ok: false, code: "INVALID_ARGUMENT" });

    const outside = await harness.invoke("read_file", { path: "../README.md" });
    expect(outside).toMatchObject({ ok: false, code: "PATH_OUT_OF_WORKSPACE" });
  });
});

describe("Repository write tools", () => {
  it("writes only after approval and leaves the file untouched after rejection", async () => {
    const harness = opened();
    const executed = await harness.approveAndRun("write_file", {
      path: "docs/notes.md",
      content: "# notes\n",
    });

    expect(executed.code).toBe("OK");
    expect(harness.read("docs/notes.md")).toBe("# notes\n");

    const denied = await harness.invoke("write_file", { path: "docs/x.md", content: "x" });
    harness.store.decideApproval(denied.approvalId!, "reject", "manager-1");
    const rejected = await harness.runtime.executeApproval(denied.approvalId!);
    expect(rejected.code).toBe("APPROVAL_NOT_EXECUTABLE");
    expect(harness.read("docs/notes.md")).toBe("# notes\n");
  });

  it("blocks writes for a reviewer without repo:write and in plan mode", async () => {
    const harness = opened();
    const readOnly = await harness.invoke(
      "write_file",
      { path: "a.md", content: "a" },
      { roles: ["reviewer"] },
    );
    expect(readOnly).toMatchObject({ ok: false, action: "deny", code: "RBAC_DENIED" });

    const planned = await harness.invoke(
      "write_file",
      { path: "a.md", content: "a" },
      { mode: "plan" },
    );
    expect(planned).toMatchObject({ ok: false, code: "PLAN_MODE_DENIED" });
  });

  it("applies edits in order and returns a unified diff", async () => {
    const harness = opened();
    const executed = await harness.approveAndRun("apply_patch", {
      path: "src/routes/login.ts",
      edits: [
        { oldText: "user.length > 0", newText: "user.length >= 3" },
        { oldText: "export function login", newText: "export async function login" },
      ],
    });

    expect(String(executed.content)).toContain("Applied 2 edits to src/routes/login.ts");
    expect(String(executed.content)).toContain("--- src/routes/login.ts");
    expect(harness.read("src/routes/login.ts")).toContain("export async function login(user: string)");
    expect(harness.read("src/routes/login.ts")).toContain("user.length >= 3");
  });

  it("rejects an entire patch when any edit matches zero or multiple times", async () => {
    const harness = opened();
    const missing = await harness.approveAndRun("apply_patch", {
      path: "src/routes/login.ts",
      edits: [
        { oldText: "export function login", newText: "export async function login" },
        { oldText: "不存在的文本", newText: "x" },
      ],
    });
    expect(missing.code).toBe("PATCH_CONTEXT_NOT_FOUND");
    expect(harness.read("src/routes/login.ts")).toContain("export function login");

    const ambiguous = await harness.approveAndRun("apply_patch", {
      path: "src/utils/token.ts",
      edits: [{ oldText: "SECRET", newText: "TOKEN" }],
    });
    expect(ambiguous.code).toBe("PATCH_AMBIGUOUS");
    expect(harness.read("src/utils/token.ts")).toContain("SECRET");
  });

  it("treats $& in newText as literal text", async () => {
    const harness = opened();
    await harness.approveAndRun("apply_patch", {
      path: "README.md",
      edits: [{ oldText: "# demo", newText: "# demo $& $1" }],
    });
    expect(harness.read("README.md").startsWith("# demo $& $1")).toBe(true);
  });
});

describe("Command and Git tools", () => {
  it("runs the configured test command directly without default approval", async () => {
    const result = await opened().invoke("run_test", {});

    expect(result.ok).toBe(true);
    expect(String(result.content)).toContain("exit code 0");
    expect(String(result.content)).toContain("2 tests passed");
  });

  // Use a normalized relative test path so the echoed command is reproducible across machines.
  it("appends a validated relative test_file to the test command", async () => {
    const harness = opened();
    const command = harness.config.tools.testCommand.join(" ");
    const result = await harness.invoke("run_test", { test_file: "src/routes/login.ts" });

    expect(String(result.content)).toContain(`$ ${command} src/routes/login.ts`);
    expect(String(result.content)).not.toContain(harness.workspace);
  });

  it("reports TEST_COMMAND_MISSING when no command is configured", async () => {
    const harness = createWorkspaceHarness({ testCommand: [] });
    const result = await harness.invoke("run_test", {});
    expect(result).toMatchObject({ ok: false, code: "TEST_COMMAND_MISSING" });
  });

  it("returns OK for an executed failing test and exposes its exit code", async () => {
    const harness = createWorkspaceHarness({
      testCommand: ["node", "-e", "console.error('expected true');process.exit(1)"],
    });
    const result = await harness.invoke("run_test", {});

    expect(result.ok).toBe(true);
    expect(String(result.content)).toContain("exit code 1");
    expect(String(result.content)).toContain("--- stderr ---");
  });

  it("requires approval for run_command and denies execution to reviewers", async () => {
    const harness = opened();
    const pending = await harness.invoke("run_command", { command: "echo hi" });
    expect(pending).toMatchObject({ ok: false, action: "confirm", code: "APPROVAL_REQUIRED" });

    const executed = await harness.approveAndRun("run_command", { command: "echo hi" });
    expect(String(executed.content)).toContain("$ /bin/sh -c echo hi · exit code 0");
    expect(String(executed.content)).toContain("hi");

    const denied = await harness.invoke("run_command", { command: "echo hi" }, { roles: ["reviewer"] });
    expect(denied.code).toBe("RBAC_DENIED");
  });

  it("reports workspace changes in git_status and git_diff", async () => {
    const harness = opened();
    await initGit(harness);

    expect(String((await harness.invoke("git_status", {})).content)).toBe("Working tree clean");

    harness.write("src/routes/profile.ts", "export const profile = () => ({ name: 'x' });\n");
    const status = await harness.invoke("git_status", {});
    expect(String(status.content)).toContain("M src/routes/profile.ts");

    const diff = await harness.invoke("git_diff", { path: "src/routes/profile.ts" });
    expect(String(diff.content)).toContain("+export const profile = () => ({ name: 'x' });");

    const untracked = await harness.invoke("git_diff", { path: "README.md" });
    expect(String(untracked.content)).toBe("No differences");
  });
});

async function initGit(harness: WorkspaceHarness): Promise<void> {
  await harness.sandbox.exec({ argv: ["git", "init", "-q"] });
  await harness.sandbox.exec({ argv: ["git", "add", "-A"] });
  await harness.sandbox.exec({
    argv: ["git", "-c", "user.email=trainer@example.com", "-c", "user.name=trainer", "commit", "-qm", "baseline"],
  });
}
