# Milestone 1 — Long-term memory across runs

**Acceptance scenario.** Run A reads a fact from a repository and stores it through an approved tool call. Run B starts with a fresh platform instance and the same OKF v0.2 bundle. Before its first decision, it receives a summary of that fact. It can retrieve the supporting detail by concept ID from memory, then independently checks the recalled test path on disk. The full assignment also exercises project isolation, migration, update, and deletion.

The [initial prompt](init-prompt-en.md) describes a stateless starting point. This checkout already contains the memory store, both tools, prompt integration, trace events, a seed bundle, and cross-session unit coverage. The work below closes specific gaps and proves the behavior through the public CLI. The separate [RAG milestone](rag-requirements-en.md) can proceed independently.

## Phase 1 — Establish the configuration and test baseline

Verify that the five memory settings in `config/platform.yaml` map to functional defaults in `src/config.ts`. Check startup with the section omitted, with memory disabled, and with an empty bundle. Run the memory suite against a temporary bundle outside the target workspace. Record the starting file list so the final change report distinguishes existing features from milestone edits.

**Exit evidence.** Record the effective bundle path, enablement, recall limits, and confirmation setting. Record baseline test results. The previous inspection found one evaluation failure due to a missing sibling fixture at `../samples/2_bug_fix/demo-app`. Obtain the expected fixture for the full-suite run and leave sample sources untouched.

### Phase 1 results

The clean starting tree was commit `0eb7479b430cb0c3a881054f67649167ad7e2e10` on `gitee`. Its 79 tracked paths can be reproduced with `git ls-tree -r --name-only 0eb7479`.

The checked-in configuration enables memory at `config/../memory/okf`, outside the configured sample workspace. Recall defaults to 20 concepts and 4,000 characters. Writes require confirmation by default. The platform starts with the memory section omitted (disabled), with an explicit disable overriding a bundle path, and with only an empty bundle configured (enabled). All three cases return a zero-length digest. Each startup test uses a temporary workspace, SQLite database, and separate bundle location.

Verification passed for all 8 memory tests, all 129 TypeScript tests, the TypeScript static check, and all 25 Python approval tests. The full suite used loopback access and a local symlink from `../samples/2_bug_fix` to the supplied `fixtures/2_bug_fix`. The fixture directory is Git-ignored, so another checkout needs to supply that fixture for the evaluation test.

## Phase 2 — Close OKF storage and validation gaps

Retain the existing list, search, read, remember, digest, and validate APIs in `src/memory.ts`. Check both creation and update, generated actor and timestamp, type-grouped index links, and newest-first daily log groups. Fix ID handling before normalization strips an absolute path's leading slash. Reserve index and log names and enforce bundle confinement for concept and metadata reads and writes, including paths through symlinks.

Strengthen validation where the current implementation accepts any nonempty index version, checks only for the presence of a dated heading, or silently skips malformed frontmatter. Add focused regression cases in `tests/unit/kg_memory.test.ts`.

**Exit evidence.** A created and then updated concept has one index link and both log entries. Invalid IDs and blank types leave the bundle intact. Validation reports malformed concepts, an incorrect version, or invalid date groups.

### Phase 2 results

Concept IDs are checked before normalization. Reads and writes reject absolute paths, traversal segments, and reserved names. Writes check the concept, index, and log paths for symlinks before changing any file. The local validator now reports malformed concepts, incorrect index versions, and empty, invalid, duplicate, or misordered log date groups.

The update regression verifies one index link under the new type, both log entries, and newest-first order across a clock rollback. The local validator accepted the checked-in one-concept bundle with zero warnings or errors. All 14 memory tests, 135 TypeScript tests, 25 Python tests, and the TypeScript static check passed. The external pi-okf check remains a Phase 5 acceptance item.

## Phase 3 — Implement project-scoped CRUD and verify governance

Bind the active workspace to its own durable OKF bundle. Resolve the same project consistently across processes and CLI/extension entry points, including approval execution. Define how the existing single-project bundle is assigned to its original project before enabling multi-project lookup. Use two workspaces with the same concept ID to prove that lookup, digest, update, and delete only affect the selected project.

Add a governed delete tool using the existing registry, contract, role, confirmation, and audit mechanisms. On approved deletion, remove the concept and index entry, append a dated deletion entry, and preserve unrelated records. Cover missing IDs, denied/rejected deletes, and fresh-process recall after deletion.

Exercise `memory_recall` and `memory_remember` through the registry, policy, and runtime using the configured roles. Cover list, query, and full read by ID. Check the tool contracts for descriptions, bounded limits, unknown-field rejection, and semantic-rule entries. Follow the existing Chinese comment style and uppercase error codes for changes.

**Exit evidence.** A reviewer can recall but cannot write. With confirmation enabled and the default gate, a proposed write leaves the bundle untouched until approval and execution. Verify the write and its audit record after execution, and verify rejection leaves no concept behind.

### Phase 3 implementation

The configured default workspace owns the existing bundle. Other workspaces use sibling bundles whose suffix is the SHA-256 of their canonical directory path. Reopening the same directory, including through a symlink, selects the same records. Moving a workspace changes its project key. Keep the configured default workspace and bundle paired when changing deployment settings.

Use `memory_recall` to list, search, or read, `memory_remember` to create or update, and `memory_delete` with a concept ID to delete. For a nondefault CLI project, pass the same `--dir` when invoking the tool and executing its approval. The runtime checks the stored workspace before claiming the approval. Deletion rebuilds the project index and appends a deletion entry to the project log.

## Phase 4 — Make automatic recall bounded and traceable

Update the existing digest to emit complete entries containing title, ID, and a one-sentence description. Today it includes the type and slices the rendered text after counting entries, so a trace can count a concept whose ID never reached the model. Apply both budgets while selecting complete entries. Verify the long-term memory section and its usage rules in the rendered system prompt for the CLI and pi extension. Those rules should direct the agent to recall detail on demand, remember only observed or established facts, and correct stale memory from current code.

**Exit evidence.** Before the first decision, the prompt contains a usable ID and summary and excludes the concept body. Under a tight character budget, the injected text stays within bounds and the `memory.recalled` event reports the actual number of entries and characters injected.

### Phase 4 results

The digest selects complete entries in concept-ID order, skipping entries that exceed the remaining space. Each entry carries its title, bundle-relative link, and the first sentence of its description when available. Both limits apply during selection. The trace counts the emitted summary text, including newline separators, in JavaScript string units. Fixed prompt instructions and the section heading are outside that budget. Enabled memory with zero fitting entries records zero counts and adds no digest section.

The CLI renders before its first model request. The pi extension now refreshes memory at each `before_agent_start`, including subsequent prompts in an open session. An offline pi smoke run against a temporary copy of the seed bundle recorded one concept and 50 characters, followed by `prompt_delivered`. The configured usage rules cover on-demand reads, observed facts, and correcting stale memory from current code.

## Phase 5 — Run the assignment and collect submission evidence

Use a runnable, disposable Python project with a session test and test instructions. Ship the demo inputs or a repeatable setup with the submission so it works from a clean checkout. Keep the supplied bug-fix fixture available for the separate regression suite. Use the public agent and approval paths throughout.

1. **Create.** In Run A, read both files, save the observed test path, command, and sources, and complete approval. Capture screenshot 1 showing the persisted record and actual storage path.
2. **Find and verify.** End Run A. In a new process for the same project, use project-scoped recall before inspecting the filesystem. Show the returned record, then check the recalled path exists. Capture screenshot 2 showing the comparison and answer. Use the trace to establish the order of these operations.
3. **Update.** In the disposable project, move the test to `tests/auth/test_session.py`, update its instructions, and run the new command. Record its actual outcome, update the same concept ID through approval, and query it again. Capture screenshot 3 showing the updated answer and command result. Verify that the index contains only one entry for the record.
4. **Delete.** After the screenshots, delete the record through approval. Verify the deletion in the log and audit, its absence from subsequent reads and digests, and the continued availability of a second project's same-ID record.

**Sign-off.** Submit runnable code, reproduction commands, and the three screenshots specified in the PRD. Retain run IDs and the changed-file list. Run `npm run check`, `npm test`, and `node <pi-okf>/bin/pi-okf.js validate <bundle>`. Record external validator warnings and require zero hard errors.

### Phase 5 evidence

The [submission guide](../demos/project-memory/README.md) includes the runnable demo, reproduction commands, and three screenshots from the recorded run. The test moved from `tests/test_session.py` to `tests/auth/test_session.py`. The new command exited 0 and ran one test. The same concept ID returned the new path, command, sources, and result.

| Recorded step | Trace ID |
|---|---|
| Approved creation | `47a17400-94c9-44d5-b36b-a79633680b84` |
| Fresh-session recall followed by file check | `608ca431-d0cc-4e58-8871-a4dcf1b787f9` |
| Migrated test run | `214a2a99-9024-493a-9a2f-8a170afda3c0` |
| Approved update | `e5b70f64-81d6-407c-8f64-12d77fd725c4` |
| Updated answer | `94cb408e-0a5b-4461-99bd-0fc7754406de` |
| Second project's same-ID record | `dc7e4dc8-62af-4ec8-8b4f-d35e54236704` |
| Approved deletion | `e6d34af5-95d1-401c-b418-19dc2e3f272c` |
| Fresh-session verification after deletion | `e32dd296-6870-45e1-aee4-2cbfd08a9645` |

Phase 5 added `demos/project-memory/run.mjs`, its README, and the three PNG files. The post-deletion validator check also prompted a change in `src/memory.ts` and a regression assertion in `tests/unit/kg_memory.test.ts`: an empty index links to the bundle log and contains zero concept links. The demo checks the populated and empty bundles with pi-okf 0.4.0. Historical log entries retain their original links for audit purposes.
