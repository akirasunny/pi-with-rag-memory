# Phased implementation plan for Pi memory and retrieval

Reviewed against `8d37b66` on `feature/open-source`. This plan updates the release priorities in the [original scope](open-source-library-scope.md). All phases below are proposed work.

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

The cleanup added an [MIT license](../LICENSE) and removed both generated evaluation reports from the current tree. The reports in the parent commit still contain absolute home paths. The [ignore rules](../.gitignore) cover runtime memory and generated demo evidence, but `git ls-files -ci --exclude-standard` still lists **three memory files and nine demo files**. A new clone receives all twelve.

Work in this order to avoid breaking tests or losing local data.

1. **Separate fixtures from live memory.** Check the committed OKF sample for project-specific data and copy a reviewed version into `fixtures/memory/okf/`. Preserve the concept ID, multilingual content and log structure exercised by [the memory tests](../tests/unit/kg_memory.test.ts#L99). Change both copies at lines 99 and 201 to read the fixture. Prove the tests pass with no runtime bundle. Then untrack only the three files under `memory/okf/`, retaining local copies. Update the [README](../README.md) to link to the fixture and describe first-run creation. Give existing users backup instructions before they pull a change removing tracked memory.
2. **Choose durable demo inputs.** Keep the [memory demo runner](../demos/project-memory/run.mjs) and [bilingual HTML input](../demos/rag/bilingual/session-policy.html) read by [bilingual_demo.py](../rag/bilingual_demo.py#L56). Replace links to the six PNGs and three JSON recordings in the [memory demo guide](../demos/project-memory/README.md) and [RAG guide](../rag/README.md) with reproducible commands and short expected results. Then untrack those generated files. If a screenshot is worth publishing, review it and move it to a tracked documentation directory.
3. **Remove external sample assumptions.** The [default sandbox](../config/platform.yaml#L128) and the [understand and debt_audit tasks](../config/tasks.yaml) point to `../../samples/1_login_demo` outside the clone. Give the default a self-contained workspace. Supply a reviewed fixture matching the scripts or require an explicit workspace for these optional tasks. Check script paths and expected results before reusing the existing bug-fix fixture. Keep the existing default memory bundle accessible when changing the workspace mapping.
4. **Review what will become public.** Confirm the license holder and 2027 notice, review dependencies, course materials, sample PDF, corpus and remaining examples, and record attribution. Review the intended public history for private data and credentials. Decide whether to publish reviewed history or a clean source snapshot. Removing files from the current tree does not clean earlier commits. Add contribution and reporting instructions.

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

These are planned acceptance checks. The repository review for this plan used static inspection. Hosted storage, multi-writer support, automatic indexing, a general provider framework and publishing the entire agent remain outside these previews.
