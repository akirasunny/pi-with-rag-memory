import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { buildPlatform, executionContext, type Platform } from "../../src/platform.js";
import { parseFrontmatter } from "../../src/memory.js";
import { renderSystemPrompt } from "../../src/pi/prompt-client.js";
import { createWorkspaceHarness } from "./helpers/workspace.js";

/** A reusable concept records the login flow and one production caveat. */
const LOGIN_CONCEPT = {
  id: "concepts/login-flow",
  type: "Code Concept",
  title: "登录调用链",
  description: "从路由到假数据库的登录主链",
  tags: ["auth", "login"],
  body:
    "# 调用链\n\n" +
    "请求经 `src/routes/login.ts` 进入中间件，再交给 Service 与仓储层，底层是内存假数据库。\n\n" +
    "# 不能照搬到生产\n\n" +
    "仓储用的是内存假库，没有真实持久化；生产接入时要替换这一层。",
};

describe("Long-term memory (OKF)", () => {
  it.each([
    { name: "the memory configuration is omitted", memory: undefined, enabled: false },
    { name: "memory is explicitly disabled", memory: { enabled: false, bundle: "../memory/okf" }, enabled: false },
    { name: "the memory bundle is empty", memory: { bundle: "../memory/okf" }, enabled: true },
  ])("starts the platform when $name", async ({ memory, enabled }) => {
    const root = mkdtempSync(join(tmpdir(), "pi-memory-config-"));
    const workspace = join(root, "repo");
    const bundle = join(root, "memory", "okf");
    mkdirSync(workspace);
    if (enabled) mkdirSync(bundle, { recursive: true });
    cpSync("config", join(root, "config"), { recursive: true });
    const configPath = join(root, "config", "platform.yaml");
    const raw = parse(readFileSync(configPath, "utf8"));
    raw.memory = memory;
    writeFileSync(configPath, stringify(raw));
    const platform = await buildPlatform({ configPath, workspace });
    try {
      expect(platform.config.memory).toEqual({
        enabled, bundle, recallLimit: 20, recallChars: 4000, requireConfirmation: true,
      });
      expect(platform.memory.digest()).toEqual({ concepts: 0, chars: 0, text: "" });
    } finally {
      await platform.close();
    }
  });

  it("writes a valid OKF concept and updates index.md and log.md", async () => {
    const harness = createWorkspaceHarness();
    const result = await harness.approveAndRun("memory_remember", LOGIN_CONCEPT);
    expect(result.ok).toBe(true);

    const file = join(harness.config.memory.bundle, "concepts/login-flow.md");
    expect(existsSync(file)).toBe(true);
    const parsed = parseFrontmatter(readFileSync(file, "utf8"));
    // OKF requires parseable front matter with a nonempty type.
    expect(parsed.frontmatter?.type).toBe("Code Concept");
    expect(parsed.frontmatter?.generated).toMatchObject({ by: "codebase-agent/2.0.0" });
    expect(parsed.body).toContain("不能照搬到生产");

    const index = readFileSync(join(harness.config.memory.bundle, "index.md"), "utf8");
    expect(index).toContain("okf_version");
    expect(index).toContain("# Codebase knowledge bundle");
    expect(index).toContain("(/concepts/login-flow.md)");

    const log = readFileSync(join(harness.config.memory.bundle, "log.md"), "utf8");
    expect(log.startsWith("# Change log\n")).toBe(true);
    expect(log).toMatch(/^##\s+\d{4}-\d{2}-\d{2}\s*$/m);
    expect(log).toContain("**Creation**");

    expect(harness.platform.memory.validate().ok).toBe(true);
  });

  it("indexes an updated concept once and logs both creation and update", () => {
    const { memory } = createWorkspaceHarness().platform;
    const input = { ...LOGIN_CONCEPT, generatedBy: "codebase-agent/2.0.0" };
    expect(memory.remember(input).created).toBe(true);
    const logPath = join(memory.bundle, "log.md");
    const original = readFileSync(logPath, "utf8");
    writeFileSync(logPath, original.replace(/^## /m, "## 9999-01-01\n* 未来的记录\n\n## "));
    expect(memory.remember({ ...input, title: "新标题", type: "Architecture" }).created).toBe(false);
    const index = readFileSync(join(memory.bundle, "index.md"), "utf8");
    expect(index.match(/\(\/concepts\/login-flow\.md\)/g)).toHaveLength(1);
    expect(index).toContain("# Architecture\n\n* [新标题]");
    const log = readFileSync(join(memory.bundle, "log.md"), "utf8");
    expect(log).toMatch(/9999-01-01[\s\S]+\*\*Update\*\*[\s\S]+\*\*Creation\*\*/);
    expect(memory.read(input.id).generatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(memory.validate().errors).toEqual([]);
  });

  it.each([true, false])("preserves copied log history across writes (has title: %s)", (hasTitle) => {
    const { memory } = createWorkspaceHarness().platform;
    cpSync("fixtures/memory/okf", memory.bundle, { recursive: true });
    const logPath = join(memory.bundle, "log.md");
    const log = readFileSync(logPath, "utf8");
    const [title, ...history] = log.trimEnd().split("\n");
    if (!hasTitle) writeFileSync(logPath, history.join("\n"));
    const input = { ...LOGIN_CONCEPT, generatedBy: "codebase-agent/2.0.0" };
    expect(memory.remember(input).created).toBe(false);
    memory.delete(input.id);

    const reopened = createWorkspaceHarness({ memoryBundle: memory.bundle }).platform.memory;
    const updatedLog = readFileSync(logPath, "utf8");
    expect(updatedLog.startsWith((hasTitle ? title : "# Change log") + "\n")).toBe(true);
    expect(updatedLog).toContain(history.slice(history.findIndex(line => line.startsWith("* "))).join("\n"));
    expect(updatedLog).toContain("**Deletion**");
    expect(readFileSync(join(memory.bundle, "index.md"), "utf8")).toContain("[Change log](/log.md)");
    expect(reopened.digest().concepts).toBe(0);
    expect(reopened.validate().ok).toBe(true);
  });

  it("rejects invalid concept paths without reading or creating a bundle", () => {
    const { memory } = createWorkspaceHarness().platform;
    for (const id of ["/concept", "C:/concept", "concepts/../demo", "concepts/..", "index", "docs/LOG.md"]) {
      expect(() => memory.read(id)).toThrow();
      expect(() => memory.remember({ ...LOGIN_CONCEPT, id, generatedBy: "codebase-agent/2.0.0" })).toThrow();
    }
    expect(existsSync(memory.bundle)).toBe(false);
  });

  it.each(["index.md", "log.md", "concepts"])("rejects a symlink at %s before writing", (name) => {
    const harness = createWorkspaceHarness();
    const { memory } = harness.platform;
    mkdirSync(memory.bundle, { recursive: true });
    symlinkSync(harness.workspace, join(memory.bundle, name));
    expect(() => memory.remember({ ...LOGIN_CONCEPT, generatedBy: "codebase-agent/2.0.0" })).toThrow(/symlink/i);
    expect(existsSync(join(memory.bundle, LOGIN_CONCEPT.id + ".md"))).toBe(false);
    expect(memory.validate().ok).toBe(false);
    if (name === "concepts") expect(() => memory.read(LOGIN_CONCEPT.id)).toThrow(/symlink/i);
  });

  it("collects errors for corrupt concepts, versions, and date groups", () => {
    const { memory } = createWorkspaceHarness().platform;
    mkdirSync(memory.bundle, { recursive: true });
    writeFileSync(join(memory.bundle, "broken.md"), "---\ntype: [\n---");
    writeFileSync(join(memory.bundle, "blank.md"), '---\ntype: "  "\n---');
    writeFileSync(join(memory.bundle, "index.md"), '---\nokf_version: "0.1"\n---');
    writeFileSync(join(memory.bundle, "log.md"), "## 2026-01-01\n* old\n## 2026-02-30\n");
    const report = memory.validate();
    expect(report.ok).toBe(false);
    expect(report.concepts).toBe(2);
    const details = report.errors.join("\n");
    for (const problem of ["broken.md", "blank", "okf_version", "Invalid log.md date", "newest first", "Empty date group"]) {
      expect(details).toContain(problem);
    }
  });

  it("supports keyword recall and full concept reads by ID", async () => {
    const harness = createWorkspaceHarness();
    await harness.approveAndRun("memory_remember", LOGIN_CONCEPT);

    const byQuery = await harness.invoke("memory_recall", { query: "登录" });
    expect(byQuery.ok).toBe(true);
    expect(String(byQuery.content)).toContain("concepts/login-flow");
    expect(String(byQuery.content)).toContain("登录调用链");

    const byId = await harness.invoke("memory_recall", { id: "concepts/login-flow" });
    expect(String(byId.content)).toContain("不能照搬到生产");
    expect(String(byId.content)).toContain("Code Concept");
  });

  it("rejects traversal at the contract layer and an empty type in memory", async () => {
    const harness = createWorkspaceHarness();

    const escape = await harness.invoke("memory_recall", { id: "../../etc/passwd" });
    expect(escape.ok).toBe(false);
    expect(escape.code).toBe("CONTRACT_MEMORY_ID_ESCAPE");

    const blankType = await harness.approveAndRun("memory_remember", {
      ...LOGIN_CONCEPT,
      id: "concepts/blank",
      type: "   ",
    });
    expect(blankType.ok).toBe(false);
    expect(blankType.code).toBe("MEMORY_INVALID");
  });

  it("includes the concept digest in the initial system prompt", async () => {
    const harness = createWorkspaceHarness();
    await harness.approveAndRun("memory_remember", LOGIN_CONCEPT);

    const bundle = await renderSystemPrompt(harness.config, harness.context(), harness.platform.memory);
    expect(bundle.prompt).toContain("## Long-term memory index (OKF)");
    expect(bundle.prompt).toContain("登录调用链");
    expect(bundle.prompt).toContain("/concepts/login-flow.md");
    const digest = harness.platform.memory.digest();
    expect(bundle.prompt.endsWith(digest.text)).toBe(true);
    expect(bundle.prompt).not.toContain(LOGIN_CONCEPT.body);
    expect(bundle.memory).toEqual({ concepts: 1, chars: digest.text.length });
  });

  it.each(["concepts/login-flow", "concepts/登录调用链"])("recalls %s after an English update across sessions", async (id) => {
    const first = createWorkspaceHarness();
    const bundle = first.config.memory.bundle;
    cpSync("fixtures/memory/okf", bundle, { recursive: true });
    const original = first.platform.memory.read("concepts/login-flow");
    expect((await first.invoke("memory_recall", { query: "假数据库" })).content).toContain(original.id);
    expect(first.platform.memory.digest().text).toContain(`[${original.title}](/${original.id}.md)`);

    // The checked-in entry has an ASCII ID. Exercise a Han ID alongside it in the copy.
    const entry = { id, type: original.type, title: original.title, tags: original.tags, body: original.body };
    if (id !== original.id) {
      expect((await first.approveAndRun("memory_remember", entry)).ok).toBe(true);
    }
    const second = createWorkspaceHarness({ memoryBundle: bundle });
    expect((await second.invoke("memory_recall", { id })).content).toContain(original.body.trim());
    const description = "Login flow through the in-memory repository.";
    const update = await second.approveAndRun("memory_remember", { ...entry, description });
    expect(update.content).toContain(`Updated concept ${id}`);

    const third = createWorkspaceHarness({ memoryBundle: bundle });
    expect((await third.invoke("memory_recall", { query: "in-memory repository" })).content).toContain(id);
    expect((await third.invoke("memory_recall", { query: "调用链" })).content).toContain(id);
    expect((await third.invoke("memory_recall", { id })).content).toContain(original.body.trim());
    const prompt = await renderSystemPrompt(third.config, third.context(), third.platform.memory);
    expect(prompt.prompt).toContain(`[${original.title}](/${id}.md) · ${description}`);
    expect(third.platform.memory.list().map((concept) => concept.id).sort()).toEqual([...new Set([original.id, id])]);
  });

  it("counts only complete digest entries and skips oversized entries", () => {
    const { memory } = createWorkspaceHarness().platform;
    const input = { ...LOGIN_CONCEPT, generatedBy: "codebase-agent/2.0.0" };
    memory.remember({ ...input, id: "a", title: "很长".repeat(100) });
    memory.remember({ ...input, id: "b", title: "短", description: "第一句。第二句。" });
    memory.remember({ ...input, id: "c", title: "短", description: "第一句。第二句。" });
    const line = "- [短](/b.md) · 第一句。";
    const both = line + "\n" + line.replace("/b.md", "/c.md");
    expect(memory.digest(2, both.length)).toEqual({ concepts: 2, chars: both.length, text: both });
    expect(memory.digest(2, both.length - 1).text).toBe(line);
    expect(memory.digest(1, both.length).text).toBe(line);
    for (const digest of [memory.digest(2, line.length - 1), memory.digest(0, 1000)]) {
      expect(digest).toEqual({ concepts: 0, chars: 0, text: "" });
    }
  });

  it("recalls a concept in a later run without rereading the code", async () => {
    const sharedBundle = mkdtempSync(join(tmpdir(), "okf-memory-"));
    const runA = createWorkspaceHarness({ memoryBundle: sharedBundle });
    const written = await runA.approveAndRun("memory_remember", LOGIN_CONCEPT);
    expect(written.ok).toBe(true);

    // A fresh platform instance starts a new run. Only the shared OKF bundle carries knowledge across
    // runs.
    const runB = createWorkspaceHarness({ memoryBundle: sharedBundle });
    expect(runB.platform.memory.digest().text).toContain("登录调用链");

    const recall = await runB.invoke("memory_recall", { query: "登录" });
    expect(recall.ok).toBe(true);
    expect(String(recall.content)).toContain("concepts/login-flow");
  });
});

it("isolates queries, digests, updates, approved writes, and deletions by project", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-projects-"));
  const original = join(root, "original");
  const other = join(root, "other");
  mkdirSync(original);
  mkdirSync(other);
  cpSync("config", join(root, "config"), { recursive: true });
  const configPath = join(root, "config", "platform.yaml");
  const raw = parse(readFileSync(configPath, "utf8"));
  raw.sandbox.root = original;
  writeFileSync(configPath, stringify(raw));
  const a = await buildPlatform({ configPath });
  const b = await buildPlatform({ configPath, workspace: other });
  const invoke = (platform: Platform, modelName: string, args: Record<string, unknown>, role = "maintainer") =>
    platform.runtime.invoke({ modelName, args, toolCallId: randomUUID(), context: executionContext({
      userId: "author", tenantId: "tenant", roles: [role], traceId: randomUUID(),
      requestId: randomUUID(), workspace: platform.sandbox.root,
    }) });
  async function approved(platform: Platform, name: string, args: Record<string, unknown>) {
    const pending = await invoke(platform, name, args);
    expect(pending.approvalId).toBeTruthy();
    platform.store.decideApproval(pending.approvalId!, "approve", "operator");
    expect((await platform.runtime.executeApproval(pending.approvalId!)).ok).toBe(true);
  }
  const { id } = LOGIN_CONCEPT;
  await approved(a, "memory_remember", LOGIN_CONCEPT);
  expect(b.memory.list()).toEqual([]);
  await approved(b, "memory_remember", { ...LOGIN_CONCEPT, title: "第二项目" });
  await approved(b, "memory_remember", { ...LOGIN_CONCEPT, title: "更新标题" });
  expect(a.memory.read(id).title).toBe(LOGIN_CONCEPT.title);
  expect(b.memory.digest().text).toContain("更新标题");
  expect((await invoke(b, "memory_recall", { query: "更新标题" }, "reviewer")).content).toContain(id);
  expect((await invoke(b, "memory_delete", { id }, "reviewer")).ok).toBe(false);
  const rejected = await invoke(b, "memory_delete", { id });
  b.store.decideApproval(rejected.approvalId!, "reject", "operator");
  expect((await b.runtime.executeApproval(rejected.approvalId!)).ok).toBe(false);
  const pending = await invoke(b, "memory_delete", { id });
  expect(b.memory.read(id).title).toBe("更新标题");
  b.store.decideApproval(pending.approvalId!, "approve", "operator");
  expect((await a.runtime.executeApproval(pending.approvalId!)).code).toBe("APPROVAL_BINDING_MISMATCH");
  const reopened = await buildPlatform({ configPath, workspace: other });
  expect((await reopened.runtime.executeApproval(pending.approvalId!)).ok).toBe(true);
  expect(reopened.memory.digest().concepts).toBe(0);
  expect((await invoke(reopened, "memory_recall", { id })).code).toBe("MEMORY_NOT_FOUND");
  expect(readFileSync(join(b.memory.bundle, "log.md"), "utf8")).toContain("**Deletion**");
  const emptyIndex = readFileSync(join(b.memory.bundle, "index.md"), "utf8");
  expect(emptyIndex).not.toContain(id);
  expect(emptyIndex).toContain("[Change log](/log.md)");
  expect(reopened.store.listAudit()).toContainEqual(expect.objectContaining({
    tool_name: "memory_delete", status: "success",
  }));
  const cli = (workspace: string, args: string[]) => execFileSync(process.execPath, [
    "--import", "tsx", "src/cli.ts", "--config", configPath, "--dir", workspace, ...args,
  ], { encoding: "utf8" });
  expect(cli(other, ["invoke", "memory_recall", "{}"])).not.toContain(id);
  expect(cli(original, ["invoke", "memory_recall", JSON.stringify({ id })])).toContain(LOGIN_CONCEPT.title);
  expect(a.memory.read(id).title).toBe(LOGIN_CONCEPT.title);
}, 60_000);
