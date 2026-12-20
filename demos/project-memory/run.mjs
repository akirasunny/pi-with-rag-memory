// Run from the repository root. Each agent call starts a fresh CLI process.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { parse, stringify } from "yaml";

const root = mkdtempSync(join(tmpdir(), "pi-memory-demo-"));
const project = join(root, "project");
const other = join(root, "second-project");
const bundle = join(root, "memory/okf");
const config = join(root, "config/platform.yaml");
const id = "concepts/session-tests";
const concept = join(bundle, id + ".md");
const read = path => readFileSync(path, "utf8");
const oldPath = "tests/test_session.py";
const newPath = "tests/auth/test_session.py";
const command = path => "python3 " + path;
console.log("Demo directory:", root);
cpSync("config", join(root, "config"), { recursive: true });
mkdirSync(join(project, "tests/auth"), { recursive: true });
mkdirSync(other);
const settings = parse(read(config));
settings.sandbox.root = project;
settings.tools.test_command = ["python3", newPath];
writeFileSync(config, stringify(settings));
writeFileSync(join(project, oldPath), `import unittest
from datetime import datetime, timedelta

def session_active(now, expires):
    return now < expires

class SessionTest(unittest.TestCase):
    def test_expiry_boundary(self):
        expiry = datetime(2026, 1, 1)
        self.assertTrue(session_active(expiry - timedelta(seconds=1), expiry))
        self.assertFalse(session_active(expiry, expiry))

if __name__ == "__main__":
    unittest.main()
`);
function instructions(path) {
  writeFileSync(join(project, "TESTING.md"), "# Session test\nRun from the project root: " + command(path) + "\n");
}
instructions(oldPath);
function cli(workspace, ...args) {
  return execFileSync(process.execPath, ["--import", "tsx", "src/cli.ts", "--config", config, "--dir", workspace, ...args],
    { encoding: "utf8", env: { ...process.env, HITL_MODE: "disabled", NODE_NO_WARNINGS: "1" } });
}
const call = (name, args) => ({ tool_calls: [{ name, args }] });
function agent(name, steps, workspace = project) {
  const script = join(root, name + ".yaml");
  writeFileSync(script, stringify({ steps }));
  const output = cli(workspace, "agent", name, "--no-route", "--decider", "mock", "--script", script);
  const result = JSON.parse(output.slice(output.lastIndexOf('\n{\n  "trace_id"')));
  console.log(name, result.trace_id, result.stop.code);
  return result;
}
function approve(result, workspace = project) {
  assert.equal(result.stop.code, "AWAITING_APPROVAL");
  const ticket = result.pending_approval_id;
  cli(workspace, "approvals", "decide", ticket, "--decision", "approve", "--actor", "demo-maintainer");
  const output = cli(workspace, "approvals", "execute", ticket);
  assert.match(output, /^OK /);
  return output.trim();
}
function entry(path, outcome = "") {
  return { id, type: "Playbook", tags: ["session", "testing"], title: "Session test entry", description: "Where to run the session expiry test.",
    body: [`Test: ${path}`, `Command: ${command(path)}`, `Sources: TESTING.md:2 and ${path}:7-11`, outcome].filter(Boolean).join("\n") };
}
const readSources = path => [call("read_file", { path }), call("read_file", { path: "TESTING.md" })];
const create = agent("create", [...readSources(oldPath), call("memory_remember", entry(oldPath))]);
assert.equal(existsSync(concept), false);
const writeReceipt = approve(create);
assert.ok(read(concept).includes(entry(oldPath).body));

const db = new DatabaseSync(join(root, "data/platform.db"), { readOnly: true });
function executions(run) {
  return db.prepare("SELECT tool_name,output_json FROM audit_records WHERE trace_id=? AND event_type='tool_execution' AND status='success' ORDER BY rowid")
    .all(run.trace_id).map(row => ({ name: row.tool_name, text: JSON.parse(row.output_json).text }));
}
function evidence(name, title, run, details) {
  const text = "Trace " + run.trace_id + "\n\n" + details;
  console.log(title + "\n" + text);
  const escape = s => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  writeFileSync(join(root, name + ".html"), '<meta charset="utf-8"><style>body{margin:42px;color:#182639;font:20px system-ui}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#eef3f6;padding:24px;font:18px/1.55 monospace}</style><h1>' + title + '</h1><pre>' + escape(text) + '</pre>');
  if (process.env.CHROME_BIN) {
    execFileSync(process.env.CHROME_BIN, ["--headless", "--disable-gpu", "--disable-background-networking",
      "--no-first-run", "--user-data-dir=" + join(root, "browser"), "--window-size=1250,1080",
      "--screenshot=" + join(root, name + ".png"), pathToFileURL(join(root, name + ".html")).href]);
  }
}
evidence("01-create", "Persisted project memory", create, writeReceipt + "\n\n" + parseConceptBody());
function parseConceptBody() { return read(concept).split("\n---\n")[1].trim(); }

const verify = agent("verify", [call("memory_recall", { query: "Session" }), call("memory_recall", { id }),
  call("read_file", { path: oldPath, limit: 1 }), { text: "Verified the remembered session test entry against the current file." }]);
const rows = executions(verify);
assert.deepEqual(rows.map(row => row.name), ["memory_recall", "memory_recall", "read_file"]);
assert.ok(rows[1].text.includes(entry(oldPath).body) && rows[2].text.includes(oldPath));
evidence("02-verify", "Fresh session verification", verify, rows.map(row => row.name + "\n" + row.text).join("\n\n") + "\n\n" + verify.final_answer);

renameSync(join(project, oldPath), join(project, newPath));
instructions(newPath);
const migrated = agent("test-migration", [...readSources(newPath), call("run_test", {}), { text: "Test run complete." }]);
const test = executions(migrated).find(row => row.name === "run_test").text;
assert.ok(test.includes(command(newPath)) && test.includes("exit code 0") && test.includes("Ran 1 test"));
const updated = entry(newPath, "Result: " + test.split("\n")[0] + " | Ran 1 test, OK");
const update = agent("update", [call("memory_remember", updated)]);
approve(update);
const answer = agent("updated-answer", [call("memory_recall", { id }), { text: updated.body }]);
assert.ok(executions(answer)[0].text.includes(updated.body));
assert.equal(read(join(bundle, "index.md")).split("/" + id + ".md").length - 1, 1);
evidence("03-update", "Updated session test entry", answer, "Test trace " + migrated.trace_id + "\nUpdate trace " + update.trace_id + "\n\n" + test + "\n\n" + answer.final_answer);

function validateBundle() {
  if (!process.env.PI_OKF_CLI) return;
  const result = spawnSync(process.execPath, [process.env.PI_OKF_CLI, "validate", bundle], { stdio: "inherit" });
  if (result.error) throw result.error;
  // pi-okf 0.4.0 uses exit code 2 for soft warnings.
  assert.ok(result.status === 0 || result.status === 2, "Bundle validation failed");
}
validateBundle();
const second = agent("second-project", [call("memory_remember", { ...entry(newPath), title: "Other project marker", body: "Project used for the isolation check." })], other);
approve(second, other);
const deletion = agent("delete", [call("memory_delete", { id })]);
approve(deletion);
assert.ok(executions(deletion).some(row => row.name === "memory_delete"));
assert.ok(read(join(bundle, "log.md")).includes("**Deletion**"));
assert.ok(!existsSync(concept) && !read(join(bundle, "index.md")).includes(id));
const after = agent("after-delete", [call("memory_recall", {}), call("memory_recall", { query: "Session" }), { text: "Lookup complete." }]);
assert.ok(executions(after).every(row => !row.text.includes(id)));
const event = db.prepare("SELECT payload_json FROM trace_events WHERE trace_id=? AND event_type='memory.recalled'").get(after.trace_id);
assert.equal(JSON.parse(event.payload_json).concepts, 0);
assert.match(cli(project, "invoke", "memory_recall", JSON.stringify({ id })), /MEMORY_NOT_FOUND/);
assert.match(cli(other, "invoke", "memory_recall", JSON.stringify({ id })), /Other project marker/);
validateBundle();
db.close();
console.log("PASS: approved deletion, empty recall and digest, second project preserved.");
