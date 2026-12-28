# Project memory acceptance demo

From the checkout root, use Node 22.19+ and Python 3. The runner creates a disposable Python project, its test instructions, two isolated project workspaces, and an SQLite audit database. Each agent session launches a separate CLI process with a local scripted decider. Approvals are submitted and executed through the CLI. The script checks actual tool outputs and stored files and exits on a failed assertion.

```sh
npm ci
node demos/project-memory/run.mjs
```

For full submission verification on macOS, run the following from the same directory. On another platform set `CHROME_BIN` to the local Chrome or Chromium executable.

```sh
validator_dir=$(mktemp -d)
npm install --prefix "$validator_dir" --ignore-scripts --no-audit pi-okf@0.4.0
PI_OKF_CLI="$validator_dir/node_modules/pi-okf/bin/pi-okf.js" \
CHROME_BIN="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
node demos/project-memory/run.mjs
```

The first output line gives the demo directory. It holds the SQLite traces, HTML evidence pages and, when Chrome is enabled, their PNG screenshots. The pages display the actual approval receipt, audit outputs and scripted answers. The runner validates the populated bundle before deleting the record. It then checks the deletion audit and log, confirms absence in a fresh session, and reads the same ID from the second project. Re-running creates a separate directory and preserves earlier evidence.

## Submission

1. [Persisted record and actual path](../../fixtures/demos/project-memory/01-create.png)
2. [Fresh-session lookup, file check and answer](../../fixtures/demos/project-memory/02-verify.png)
3. [Migrated test command, result and updated answer](../../fixtures/demos/project-memory/03-update.png)
