# Open-source scope for Pi memory and retrieval

Repository assessment · 2026-12-28 · Proposed scope for review

## Recommendation

Ship **one npm package with a standalone TypeScript API and a Pi extension**, then add **one optional Python distribution** for local retrieval. Keep both in this repository alongside the existing application. A Pi user should be able to install the extension, save an approved project fact and recall it in a later session while keeping their own model and tools. A Node developer should be able to use the same memory store without running Pi.

Budget **8–13 engineering days for a memory-only preview** and **18–30 days total for a preview with both features**. If both capabilities are required at launch, use the memory milestone as an internal checkpoint. These are planning estimates for one engineer familiar with this code, assuming local single-user use, one supported Pi version, Node 22.19+ and Python 3.13 on macOS and Linux. They exclude external review time, ongoing maintenance and guarantees of stable 1.0 compatibility.

The main work is separating the host application from the library and making storage and installation predictable. The existing algorithms can stay. Publishing the root package would expose a training application that makes decisions about the user's workspace, model and permissions.

## What can be reused

| Area | Evidence in the checkout | Extraction work |
|---|---|---|
| Project memory | [OkfMemory](../src/memory.ts) implements OKF v0.2 Markdown, keyword search, digest limits, path checks, CRUD, index, log and validation. | Move its configuration and errors into the library. Keep the existing file layout. Separate public results from absolute filesystem paths. |
| Workspace identity | [buildPlatform](../src/platform.ts) uses a special default bundle and hashes the canonical root for other workspaces. It also constructs the sandbox, SQLite store, task policy, approval gateway and repository tools. | Extract bundle resolution. Allow an explicit existing bundle and a user-owned data directory. Avoid starting the application on import. |
| Tool behavior | [Memory tools](../src/tools/memory.ts) and [rag_query](../src/tools/rag.ts) use managed tool metadata. [Contract verification](../src/contract.ts) rejects missing tools referenced by its global rule table. | Reuse schemas and semantic checks per tool. Keep full registry verification in the application. Preserve confirmation for writes and deletions in the new adapter. |
| Pi integration | [Current extension](../src/pi/coding-agent-extension.ts) calls buildPlatform, selects a decider, calls pi.setModel and appends a governed prompt. | Add a small extension that registers enabled knowledge tools and appends a bounded digest. Leave model selection, other tools and the agent loop to Pi. |
| Retrieval | [Ingestion](../rag/ingest.py) already accepts corpus and store paths. [Storage](../rag/rag/store.py) validates paired generations. [Hybrid search](../rag/rag/hybrid.py) combines BM25 and vector results. | Package these functions with installable ingest and query commands. Preserve model mismatch detection and publication rollback. |
| Node/Python boundary | [Query CLI](../rag/query.py) emits JSON. [Node handler](../src/tools/rag.ts) checks request fields and citation consistency, handles timeout and generation failure, then formats text. | Return typed data to callers before presentation. Version the protocol and test actual installed artifacts together. |
| Distribution | [package.json](../package.json) is private and pins Pi 0.87.1. [tsconfig.json](../tsconfig.json) includes tests and emits no declarations. [Python requirements](../rag/requirements.txt) pin dependencies without package metadata. | Use a separate publishable npm manifest and build, plus Python packaging metadata. Keep the application private. |

## Proposed public contract

Names below are illustrative. Reserve package names only after checking availability.

- **Root npm export** offers an `openMemory({ workspace, dataDir, bundle? })` factory and typed `list`, `search`, `read`, `digest`, `remember`, `delete` and `validate` operations. Expose stable error codes for invalid IDs, missing concepts and storage failures. Document synchronous filesystem work and the single-writer limit. Direct API callers control writes.
- **Pi entry point** exposes `memory_recall`, `memory_remember` and `memory_delete`. Show the workspace, concept ID and proposed change before mutation. Denial or unavailable approval UI leaves files untouched. Keep read-only use available without any approval service. Provide an option to disable prompt recall. Treat recalled text as reference material.
- **Optional RAG export** accepts a configured backend executable, store, embedding model and timeout. Query inputs retain question, mode, top_k and doc_type. Return citations with file, heading, score and snippet, plus nullable answer and generation error. Keep cancellation and distinguish missing backend, timeout, incompatible index and malformed response. Register `rag_query` only when configured.
- **Python commands** let the operator ingest a chosen corpus and query an explicit store. Keep ingestion outside the agent's tool set. Support Markdown, Python, HTML, CSV and PDF as implemented in [docload.py](../rag/rag/docload.py). Document that TypeScript source ingestion would be additional work.

Memory and retrieval have different scopes. A workspace selects one memory bundle. A corpus is selected independently and may be shared only by explicit configuration. Saving a concept does not refresh a retrieval index. Include a two-project example showing how to share a documentation corpus while keeping memories separate.

## Release blockers and decisions

### Before making the repository public

1. The owner confirmed the [MIT notice](../LICENSE) during the [Phase 1 review](phase-1-release-review.md). Inventory code, dependencies, model assets, course materials, fixtures, screenshots and the sample PDF. Record attribution and redistribution decisions. Replace unclear examples with original synthetic data. Keep model weights out of distributions.
2. Review the intended public history as well as the current tree for credentials, private paths and project data. Historical evaluation reports contain absolute home paths. Review the tracked [sample memory](../fixtures/memory/okf/) and [demo inputs](../demos/). An npm file allowlist alone cannot remove these from a public Git repository. Consider a reviewed source snapshot if history cannot be released.
3. Add installation, contribution, support and vulnerability reporting instructions, a changelog and a release owner. Document what is stored, what enters the host prompt, what can leave the machine and how to remove local state.

### Before the memory preview

- **Preserve existing data.** New installations should use a user data directory keyed by canonical workspace path. Offer the current default bundle and hashed sibling paths via explicit configuration. Document relocation when a workspace moves. Verify old bundles without rewriting them on open. Keep the application on its current path rules.
- **Handle interrupted writes.** Today the concept, index and log change in separate steps. Use atomic replacement per file and serialize mutations within a process. Test an interruption and document how to rebuild the index and report incomplete history. Do not promise multi-process consistency.
- **Keep the Pi adapter independent.** Declare a Pi extension entry, use host-supplied Pi dependencies as peers, and ship ESM plus declarations with an explicit file allowlist. Test the root import without Pi installed. Avoid loading [platform.yaml](../config/platform.yaml), task scripts, SQLite, Python or model credentials for memory use. Preserve the application's existing policy and audit path when it calls the extracted code.

### Before the retrieval preview

- **Remove checkout assumptions.** [Platform settings](../config/platform.yaml) point at rag/.venv/bin/python. [Backend config](../rag/rag/config.py) and [embedding cache](../rag/rag/local_embed.py) default to paths under the source tree. Use explicit store and writable cache locations outside installed code. Document first-run downloads. Even BM25 mode currently calls load_pair, so do not promise an embedding-free install.
- **Make generation opt-in.** The current backend reads a MiniMax key from ~/.hermes/.env and uses a fixed endpoint. Default the library to evidence only. Require explicit provider settings before sending questions and passages. Preserve evidence on provider failure. Explain that Pi may still forward returned text to its own model. Keep legacy CLI behavior separate.
- **Define the index trust boundary.** [BM25 persistence](../rag/rag/hybrid.py) calls pickle.loads. Replace it with data-only storage and rebuild the retriever from validated data. Reject old formats with instructions to re-ingest from source. Keep old stores intact during migration. Restrict ingestion to the selected corpus, including file symlink checks and exclusions for hidden or generated directories.
- **Test version skew.** Add a protocol version distinct from the index format version. Fail clearly on unsupported versions. Verify request limits, citation references, empty results and backend errors across the process boundary. Record cold and warm query times before deciding whether a persistent service is warranted.

## Delivery plan and acceptance tests

| Milestone | Effort | Exit criteria |
|---|---:|---|
| 1. Public source review and package boundary | 2–3 days | Reviewed file inventory, license decision, package allowlist and a clean build separate from the application. |
| 2. Memory API and compatibility | 3–5 days | A clean Node consumer imports the packed package, opens an existing OKF bundle, completes CRUD across restarts, validates the index and log, and passes isolation, interruption and path checks. |
| 3. Pi memory preview | 3–5 days | Install the tarball in Pi 0.87.1 outside this checkout. Verify bounded recall, approval, denial and no-UI behavior, unchanged host model and tools, and no Python or application configuration dependency. |
| 4. Python backend distribution | 5–8 days | Install a wheel in a fresh environment, ingest a synthetic corpus, reload all three modes, reject incompatible stores, and retain the previous generation after a failed rebuild. |
| 5. Integrated retrieval preview | 5–9 days | A packed Node client queries the installed wheel from another directory. Verify English and Chinese evidence with a suitable model, filters, citation mappings, missing credentials, cancellation, version mismatch and a working memory-only install after backend removal. |

Run package smoke tests in CI alongside the existing README regression commands. Reuse [memory tests](../tests/unit/kg_memory.test.ts) for workspace and approval behavior and [Python tests](../rag/tests/) for retrieval. The [Node RAG tests](../tests/unit/kg_rag.test.ts) mock subprocess execution, so they cannot establish installation compatibility. Inspect both distribution archives and test with the installation directory read-only. This assessment is based on source inspection. The milestones above describe future verification.

## Scope limits

Keep the CLI, task routing, repository editing, evaluation harness, scripted deciders, SQLite traces and LangGraph approval server as application examples or internal consumers. Defer hosted services, multi-tenant access control, automatic memory extraction, background indexing, additional vector databases, Windows support and a general provider framework. Publishing the complete governed agent would require a separate support and compatibility plan.

The first implementation step is a clean-consumer test that opens an existing bundle from outside the checkout. Use it to establish the smallest dependency boundary before moving code.
