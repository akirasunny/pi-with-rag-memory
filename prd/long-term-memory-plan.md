# Milestone 1 — Long-term memory across runs

**Acceptance scenario.** Run A reads a fact from a repository and stores it through an approved tool call. Run B starts with a fresh platform instance and the same OKF v0.2 bundle. Before its first decision, it receives a summary of that fact. It can retrieve the supporting detail by concept ID without reading the repository again.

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

## Phase 3 — Verify governed reads and writes

Exercise `memory_recall` and `memory_remember` through the registry, policy, and runtime using the configured roles. Cover list, query, and full read by ID. Check the tool contracts for descriptions, bounded limits, unknown-field rejection, and semantic-rule entries. Follow the existing Chinese comment style and uppercase error codes for changes.

**Exit evidence.** A reviewer can recall but cannot write. With confirmation enabled and the default gate, a proposed write leaves the bundle untouched until approval and execution. Verify the write and its audit record after execution, and verify rejection leaves no concept behind.

## Phase 4 — Make automatic recall bounded and traceable

Update the existing digest to emit complete entries containing title, ID, and a one-sentence description. Today it includes the type and slices the rendered text after counting entries, so a trace can count a concept whose ID never reached the model. Apply both budgets while selecting complete entries. Verify the long-term memory section and its usage rules in the rendered system prompt for the CLI and pi extension. Those rules should direct the agent to recall detail on demand, remember only observed or established facts, and correct stale memory from current code.

**Exit evidence.** Before the first decision, the prompt contains a usable ID and summary and excludes the concept body. Under a tight character budget, the injected text stays within bounds and the `memory.recalled` event reports the actual number of entries and characters injected.

## Phase 5 — Demonstrate two independent runs and sign off

Use an isolated copy of the configured bundle and a temporary workspace containing a verifiable source fact. In Run A, read the source, request a uniquely named concept through `memory_remember`, then use `approvals decide` and `approvals execute`. Inspect the concept, index, and log. In a fresh process, verify query lookup. Start Run B against the same bundle with an offline script that retrieves the full concept by ID. Check its pre-run digest, recalled detail, and trace for zero repository-read calls.

**Exit evidence.** Capture the two run IDs, the approved write, the recall trace, and the changed-file list. Run `npm run check`, `npm test` with the expected fixtures available, and `node <pi-okf>/bin/pi-okf.js validate <bundle>` on the resulting bundle. Sign off when the full suite passes and the external validator reports no hard errors. Record any soft warnings and explicitly identify any unavailable fixture or validator as an open acceptance item.
