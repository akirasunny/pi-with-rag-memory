# Phased implementation plan for Pi memory and retrieval

Reviewed against `8d37b66` on `feature/open-source`. This plan updates the release priorities in the [original scope](open-source-library-scope.md). Phase 1 passed the [source release review](phase-1-release-review.md). Phases 2–5 remain proposed work.

## Release sequence

Keep the existing agent private as an npm package. Publish a separate npm package with a standalone memory API and a Pi extension. Add retrieval through an optional Python distribution. A user who needs only memory should never have to install Python, download an embedding model or configure a provider.

| Phase | Deliverable | Engineering days | Cumulative days |
|---|---|---:|---:|
| 1 | Reproducible checkout and public source review | 2–3 | 2–3 |
| 2 | Standalone memory package | 3–5 | 5–8 |
| 3 | Pi extension and memory preview | 3–5 | 8–13 |
| 4 | Installable local retrieval backend | 5–8 | 13–21 |
| 5 | Integrated retrieval preview | 5–9 | 18–30 |

Estimates assume one engineer familiar with the repository, local single-user storage, Node 22.19+, Pi 0.87.1 and Python 3.13 on macOS and Linux. They exclude time waiting for rights review and registry access. Revisit the estimate after Phase 1 if examples need substantial replacement. Phase 3 is the first useful public package. If both features must launch together, keep that build internal until Phase 5.

## Phase 1 — Make a fresh clone reproducible

**Complete for a clean source snapshot.** The original full history remains outside the release. See the [review evidence and limitations](phase-1-release-review.md).

1. **Separate fixtures from live memory.** Tests copy the tracked [OKF example](../fixtures/memory/okf/). New memory stays local. The [README](../README.md#how-memory-and-rag-connect) covers the upgrade.
2. **Keep durable demo inputs.** The [memory demo](../demos/project-memory/README.md) and [retrieval demo](../demos/rag/README.md) explain how to reproduce outputs. The [English policy](../demos/rag/bilingual/session-policy.html) remains tracked. Recordings are excluded.
3. **Remove external sample assumptions.** The default CLI, login walkthrough and debt audit use the [local login fixture](../fixtures/1_login_demo/). The [bug-fix fixture](../fixtures/2_bug_fix/) remains separate.
4. **Review the public source.** The owner confirmed the 2027 MIT notice and redistribution permissions. See [attribution](../ATTRIBUTION.md), [contributing](../CONTRIBUTING.md) and [private reporting](../SECURITY.md).

**Exit criteria.** From a fresh clone without sibling samples or existing memory, run the regression commands below and the README offline walkthrough. Confirm new memory and evaluation reports leave Git clean. Check that the demo guides resolve, the bilingual input exists, and no tracked files match ignore rules. Record the source review outcome before making the repository public.

## Phase 2 — Extract the memory API

- Create a publishable package under `packages/pi-memory/` with its own manifest, ESM build, declarations, exports and distribution allowlist. Keep the [root application](../package.json) private. Exclude tests, local data and application configuration from the tarball.
- Start with a consumer test outside the repository. Extract [OkfMemory](../src/memory.ts), its configuration, stable errors and the workspace mapping from [buildPlatform](../src/platform.ts). Expose `openMemory({ workspace, dataDir, bundle? })` with list, search, read, remember, delete, digest and validate operations. Use a canonical workspace key by default and support explicit legacy paths. Opening a bundle must leave existing files unchanged.
- Keep application approvals, audit and task selection in the host. Exercise the extracted library through that host to avoid maintaining a second implementation. Preserve path and symlink checks. Serialize in-process writes, replace individual files atomically and document recovery from partial concept, index or log updates. Limit support to one writer per bundle.

**Exit criteria.** Install the packed tarball in an empty Node project without Pi or Python. Compile a TypeScript consumer. Read an existing fixture, create and update a concept, restart, recall and delete it. Verify digest limits, workspace isolation, interruption recovery and unchanged legacy application behavior.

## Phase 3 — Release the Pi memory preview

- Add a Pi extension entry point and optional host peer dependencies. Use the [existing extension](../src/pi/coding-agent-extension.ts) as a reference for lifecycle hooks. Leave Pi's selected model, prompt and unrelated tools intact. Append bounded memory summaries as reference material only when enabled.
- Register `memory_recall`, `memory_remember` and `memory_delete`. Extract the relevant [contract checks](../src/contract.ts) without weakening the application's full registry verification. Show the target workspace, concept and proposed change before a mutation. Denial, cancellation or missing UI must leave the bundle unchanged.
- Add CI for the supported platforms, a quickstart, storage and deletion instructions, upgrade notes, changelog and a package contents check. Document that a host model can receive recalled content. Assign a release owner and test a local package rollback before publishing.

**Exit criteria.** Load the tarball in Pi outside the checkout with no platform YAML, Python, SQLite service or application model key. Approve a fact, recall it in a new session, reject an edit and verify the original survives. Confirm another workspace cannot see it. Verify read-only use without UI and a disabled digest. Publish the memory preview only after the Phase 1 public review and package checks pass.

## Phase 4 — Package the Python retrieval backend

- Add Python build metadata and installable ingest and query commands around [ingest.py](../rag/ingest.py) and [query.py](../rag/query.py). Accept explicit corpus, store and model cache paths outside installed code. Document first-use downloads and the current paired-index requirement even for BM25 queries.
- Replace [pickle-based BM25 loading](../rag/rag/hybrid.py) with a data-only representation. Version the index format, reject unsupported stores before deserialization and document rebuilding into a new directory from source. Preserve [generation validation and rollback](../rag/rag/store.py). Keep ingestion operator-controlled and constrain it to the selected corpus.
- Make evidence-only queries the package default. Replace implicit [provider configuration](../rag/rag/config.py) with explicit opt-in credentials and endpoint settings. Define a versioned JSON protocol independently of the index format. Include examples of successful evidence, empty results, generation failure and incompatible versions for Phase 5.

**Exit criteria.** Install the wheel into a clean environment with read-only package files. Build a synthetic corpus, restart and query vector, BM25 and hybrid modes. Verify filters, model mismatch, legacy store rejection and failed rebuild recovery. With assets cached and generation disabled, confirm queries work without network or credentials.

## Phase 5 — Release integrated retrieval

- Extract the process client and response validation from [rag_query](../src/tools/rag.ts). Accept an executable, store, model and timeout. Return structured citations, answer and generation status before Pi formatting. Preserve cancellation, output bounds and error distinctions. Register the tool only when configured.
- Test a real installed wheel and npm tarball together. The [existing Node tests](../tests/unit/kg_rag.test.ts) mock subprocess execution. Cover mismatched versions, absent backend, malformed output, timeout, invalid citation references and provider failure with usable evidence.
- Document the difference between workspace memory and an explicitly shared corpus. Show separate project memories querying the same store, English and Chinese examples, and what data can reach each model. Publish a compatibility table and a rollback procedure that retains the previous index.

**Exit criteria.** From outside the checkout, follow the published setup using only release artifacts. Verify bilingual evidence and source paths, generation opt-in and continued memory use after disabling and removing the backend. Record cold and warm query times. Release the compatible package pair after both platform jobs pass.

## Regression commands

Run from the repository root after installing the environments described in the [README](../README.md). Run the Node checks from Phase 1 onward, both Python suites for the initial baseline and integrated releases, and the affected suite for intermediate changes. Add the consumer checks above as each artifact becomes available.

```sh
git ls-files -ci --exclude-standard
npm run check
npm test
npm run build
npm run cli -- --dir . agent "Inspect repository status" --no-route --decider mock --script config/scripts/status-only.yaml
PYTHONPATH=rag rag/.venv/bin/python -m unittest discover -s rag/tests
.venv/bin/python -m pytest -q hitl
git status --short
```

Hosted storage, multi-writer support, automatic indexing, a general provider framework and publishing the entire agent remain outside these previews.
