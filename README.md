# pi-with-rag-memory

A TypeScript codebase agent built on pi. Give it a repository and a goal, and it can inspect files, propose edits, run tests, and report what it found. Each tool call goes through argument validation, role permissions, and the applicable approval policy. SQLite stores the audit trail so you can trace an answer back to the actions that produced it.

The agent has two ways to use knowledge beyond the current conversation:

- **Long-term memory** stores project-specific findings as Open Knowledge Format (OKF v0.2) Markdown. At the start of a run, the agent receives a bounded list of concept summaries. It can fetch a full concept by ID, save an observed fact, update it, or delete it.
- **Retrieval-augmented generation (RAG)** answers questions about an indexed source collection. A Python backend uses LlamaIndex vector search and BM25 keyword search over the same chunks. Hybrid mode combines the rankings with reciprocal rank fusion (RRF) and supplies numbered evidence to the answer model.

## Project structure

| Path | Responsibility |
|---|---|
| [src/cli.ts](src/cli.ts), [src/platform.ts](src/platform.ts) | CLI commands and assembly of the workspace, tools, policy, and storage |
| [src/pi/](src/pi/) | Agent loop, prompt rendering, live and scripted decisions, and the pi extension |
| [src/tools/](src/tools/), [src/runtime.ts](src/runtime.ts) | Repository, memory, and RAG tools and their governed execution |
| [src/memory.ts](src/memory.ts) | Concept storage, index, change log, and pre-run recall |
| [fixtures/](fixtures/) | [Login demo](fixtures/1_login_demo/), [bug-fix app](fixtures/2_bug_fix/demo-app/) and [OKF test bundle](fixtures/memory/okf/) |
| [Project memory demo](demos/project-memory/README.md) and [retrieval demo](demos/rag/README.md) | Run the examples and inspect locally generated results |
| [rag/](rag/) | Python ingestion and query commands, retrieval code, corpus, and tests |
| [config/](config/) | Platform settings, task definitions, prompts, and offline decision scripts |
| [hitl/](hitl/) | Optional HTTP approval service backed by LangGraph |
| [tests/unit/](tests/unit/), [prd/](prd/) | TypeScript tests and feature requirements |

## Base agent workflow

A task can select the workspace, deliverable, tool restrictions, and run budget. The CLI also accepts a workspace directly. The same tool runtime handles calls from the agent and explicit CLI invocations.

```mermaid
flowchart TD
    A[Goal from CLI or pi] --> B[Select workspace and optional task]
    B --> C[Render prompt and expose permitted tools]
    C --> D[Agent decision]
    D -->|Final answer| E[Return answer and trace ID]
    D -->|Tool call| F[Validate arguments and evaluate policy]
    F -->|Allow| G[Execute tool]
    F -->|Confirmation required| H[Local or HTTP approval]
    H -->|Approved and rechecked| G
    F -->|Deny| I[Tool result]
    G --> I
    I -->|Budget permits| D
    F -.-> J[(SQLite audit and trace)]
    G -.-> J
```

## How memory and RAG connect

A fresh checkout starts with empty memory. The first approved write creates a local bundle under the Git-ignored `memory/` directory. The configured default workspace uses `memory/okf`. Other workspaces, including this checkout when you use `--dir .`, get a sibling bundle keyed by canonical workspace path. Tests copy the [sample bundle](fixtures/memory/okf/) into temporary directories. The agent never loads that fixture automatically.

If you have local memories in the previously tracked `memory/okf/` files, back them up before updating and restore them there afterward.

RAG uses the corpus and active index generation configured for the backend. An operator publishes indexes, and the agent queries them read-only.

```mermaid
flowchart LR
    M[(Project OKF bundle)] -->|Bounded digest| P[System prompt]
    P --> A[pi agent]
    A --> R[Governed tool runtime]
    R -->|Recall, remember, delete| M
    M -->|Concept or write receipt| R
    R -->|rag_query| Q[Python query process]
    S[Source corpus] --> I[Chunk once and build both indexes]
    I --> G[(Published vector and BM25 indexes)]
    G --> Q
    Q -->|Ranked passages| L[Optional answer model]
    L -->|Cited answer| Q
    Q -->|Evidence and optional answer| R
    R -->|Tool result| A
```

## Run the agent

Run these commands from the checkout root with Node.js 22.19 or newer. The offline script exercises the agent loop without a model key. The `--dir .` option selects this checkout as the workspace.

```bash
npm ci
npm run cli -- --dir . tools
npm run cli -- --dir . agent "Inspect repository status" \
  --no-route --decider mock --script config/scripts/status-only.yaml
```

For a live run, export `DEEPSEEK_API_KEY` in the shell that starts the CLI:

```bash
npm run cli -- --dir . agent "Read package.json and identify the test command" \
  --no-route --decider real
```

### Run the bundled login tasks

The [login fixture](fixtures/1_login_demo/src/) is the default CLI workspace. It contains in-process TypeScript handlers and synthetic users for source inspection. It does not start a server. The password comparison is deliberately a teaching example. The separate `fix_tests` task still uses the bug-fix app.

Run from the checkout root after `npm ci`. Omit `--dir` so the scripts read the files they describe.

```bash
npm run cli -- agent "Audit technical debt" --task debt_audit --decider mock
npm run cli -- agent "Explain the login flow" --task understand --decider mock
```

The audit writes `fixtures/1_login_demo/docs/tech-debt-audit.md` immediately. Expect one `Demo-only` marker. The login report waits for local approval. Review the proposed write and use the second command's `pending_approval_id` to approve it.

```bash
id='<pending_approval_id>'
npm run cli -- approvals decide "$id" --task understand --decision approve --actor operator --roles maintainer
npm run cli -- approvals execute "$id" --task understand
```

The approved report appears at `fixtures/1_login_demo/artifacts/login-flow.md`. Git ignores both reports. The default bundle remains `memory/okf`, so any memories saved for the former external login sample are still available. Review those facts before relying on them for the new fixture. To keep using the old sample with its original bundle, set `sandbox.root` in [platform.yaml](config/platform.yaml) and both login task workspaces in [tasks.yaml](config/tasks.yaml) to its path. The bundled mock reports describe only the local fixture.

### Save and recall a project fact

Read the source, then propose a concept with a stable ID. The default policy requires approval for a durable write.

```bash
npm run cli -- --dir . invoke read_file '{"path":"package.json"}'
npm run cli -- --dir . invoke memory_remember \
  '{"id":"concepts/unit-tests","type":"Playbook","title":"Unit tests","description":"How to run the TypeScript unit suite.","body":"Run npm test from the project root. Source: package.json, scripts.test."}'
```

Copy the approval ID printed by the write command. Use the same workspace to approve and execute the request. Each recall command below starts a fresh process.

```bash
approval_id='<approval ID from memory_remember>'
npm run cli -- --dir . approvals decide "$approval_id" --decision approve --actor operator --roles maintainer
npm run cli -- --dir . approvals execute "$approval_id"
npm run cli -- --dir . invoke memory_recall '{"query":"unit tests"}'
npm run cli -- --dir . invoke memory_recall '{"id":"concepts/unit-tests"}'
```

To update the record, invoke `memory_remember` with the same ID and revised content. To remove it, invoke `memory_delete '{"id":"concepts/unit-tests"}'`. Complete the approval flow using the new request ID for each operation.

### Build and query the RAG indexes

The RAG backend has its own Python environment. Python 3.13 was used for the verified setup. Initial ingestion downloads embedding assets and publishes the paired indexes under `rag/storage/`.

```bash
python3 -m venv rag/.venv
rag/.venv/bin/python -m pip install -r rag/requirements.txt
rag/.venv/bin/python rag/ingest.py
npm run cli -- --dir . invoke rag_query \
  '{"question":"What is the validity period of a login session in minutes?","mode":"hybrid","top_k":5,"no_llm":true}'
```

Remove `"no_llm":true` and its preceding comma to request a cited answer. The backend reads `MINIMAX_CN_API_KEY` from `~/.hermes/.env`. Embedding and generation models can be selected independently. After changing the corpus or embedding model, publish a new generation with `rag/.venv/bin/python rag/ingest.py --overwrite`. See the [RAG guide](rag/README.md) for configuration details.

### English and Chinese support

You can ask the same policy question in English (“How many minutes is a login session valid for?”) or Chinese (“登录会话的有效期是多少分钟？”). With answer generation enabled, `rag_query` answers in the language of the question and cites the original passages, even when the evidence is in the other language.

After setting up the RAG environment above, run these commands from the checkout root to build a separate multilingual index. Keep both variables exported in the shell that starts the agent so it queries the same store with the same embedding model.

```bash
export RAG_EMBED_MODEL=sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2
export RAG_STORE_DIR="$PWD/rag/.cache/multilingual-index"
rag/.venv/bin/python rag/ingest.py --overwrite
npm run cli -- --dir . invoke rag_query '{"question":"登录会话的有效期是多少分钟？"}'
```

The example uses the MiniMax credential described above. For retrieval only, add `"no_llm":true` to the query arguments. Run `unset RAG_EMBED_MODEL RAG_STORE_DIR` to return to the default index. [Bilingual retrieval guide](rag/README.md#english-and-chinese-retrieval)

## Tests and scripts

The table records the most recent full regression run. To set up the separate approval-service test environment:

```bash
python3 -m venv .venv
.venv/bin/python -m pip install -r hitl/requirements.txt pytest
```

| Command | Coverage | Last verified result |
|---|---|---|
| `npm test` | Agent loop, contracts, policies, approvals, sandbox, memory, task routing, and evaluation | 153 passed |
| `npm run check` | TypeScript static checking | Passed |
| `PYTHONPATH=rag rag/.venv/bin/python -m unittest discover -s rag/tests` | Paired-index reload and rollback, filter ordering, citation support, and bilingual tokenization | 5 passed |
| `.venv/bin/python -m pytest -q hitl` | Approval graph and HTTP service | 25 passed, one dependency deprecation warning |

**Evaluation fixture.** The `fix_tests` task and its evaluation regression use the [local bug-fix app](fixtures/2_bug_fix/demo-app). The [task configuration](config/tasks.yaml) resolves its workspace relative to `config/`. Run the full suite with `npm test`, or the individual evaluation with `npm run cli -- eval --case fix_tests`.

The Node approval tests also require loopback access. To compile the TypeScript project, run `npm run build`.

## Contributing and reporting issues

See [Contributing](CONTRIBUTING.md) for local checks and pull requests. Report vulnerabilities through the [private security contact](SECURITY.md). The project uses the [MIT license](LICENSE). See [Attribution](ATTRIBUTION.md) for included examples, dependencies and model sources.
