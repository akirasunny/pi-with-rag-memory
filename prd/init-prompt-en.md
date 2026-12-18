## Role

You are the maintainer of `pi-rag-memory`, a **governed Codebase Agent**. The project consists of three components:
pi extension points (`src/pi/*`), the tool runtime (`src/runtime.ts` + `src/registry.ts` + `src/policy.ts`),
and ten repository tools (`src/tools/*`). Each Run is stateless: all code the Agent has read and all conclusions it has drawn
are lost when the Run ends, so the next Run must read everything again from scratch.

## Objective

Add **long-term memory** to this Agent: retain concepts about the codebase across Runs and
**persist them as Open Knowledge Format (OKF v0.2) documents**, automatically recalling them before the next Run begins rather than relying solely on the model to initiate recall.

Cross-run persistence criterion: **Using the same memory bundle, Run A writes a concept, and Run B retrieves it without rereading the code.**

## Assignment acceptance and submission

Support four actions for the active project: persist a record, find and read it by project, update that same record, and delete it. A fresh session must resolve the same project's records; two projects may use the same concept ID independently. Tool names are flexible. The existing Markdown OKF bundle can satisfy persistence without a vector database.

| Verification step | Observable result | Required screenshot |
|---|---|---|
| Read the current project's session test file and test instructions. Save the test path, runnable command, and source references. | The write completes and the answer returns the actual saved concept path. | 1. Initial persisted record, sources, and storage path |
| Close the session. In a new session for the same project, find the session test entry in memory, read it, then check whether the recalled file exists. | The answer shows the remembered path and command followed by the independent filesystem check. | 2. Query result, comparison with the current project, and answer |
| Move the session test to `tests/auth/test_session.py`, update the test instructions, and execute the new test command. Update the existing memory record from the observed result. | A subsequent answer gives the updated path, command, sources, and actual test outcome under the original record ID. | 3. Updated answer after the migration |

Submit runnable code and all three screenshots from an actual run. Verify deletion separately after capturing screenshot 3: after an approved delete, a fresh session cannot list, search, read, or automatically recall the deleted record. Preserve the audit and change history. The six technical deliverables below support this assignment workflow.

## Six Required Deliverables

1. **Configuration**
   - Add a `memory` section to `config/platform.yaml`: `enabled`, `bundle` (bundle root directory, resolved relative to `config/`),
     `recall_limit`, `recall_chars`, and `require_confirmation`.
   - In `src/config.ts`, parse this section into `PlatformConfig.memory` (use camelCase field names and provide functional defaults).
   - By default, place the memory bundle outside the repository workspace (e.g., `../memory/okf`). It is not part of the repository governed by `sandbox.root`.

2. **Memory Module `src/memory.ts`**
   - Concept ID = path relative to the bundle root, excluding the `.md` extension. Every concept file must contain YAML frontmatter with a non-empty `type` (a hard OKF requirement).
   - Provide `list()`, `search(query)`, `read(id)`, `remember(input)`, `digest(limit, chars)`, and `validate()`.
   - `remember` creates or updates a concept and maintains the bundle root's `index.md` (including `okf_version: "0.2"` and grouped links)
     and `log.md` (grouped by `YYYY-MM-DD` dates, newest first, with at least one list item per group).
   - All paths must be confined to the bundle. Reject `..` path traversal and absolute paths.
   - Recommended frontmatter fields: `type`, `title`, `description`, `tags`, `generated: { by, at }`;
     optional fields: `resource`, `status`, and `sources`. `generated.by` must follow the OKF actor convention (e.g., `codebase-agent/2.0.0`).

3. **Governed Memory Tools `src/tools/memory.ts`**
   - `memory_recall` (risk=read): search when `query` is provided, return the full concept when `id` is provided, or list existing concept summaries when neither is provided.
     Results must include concept IDs so that the full content can subsequently be retrieved by ID.
   - `memory_remember` (risk=write): create or update a concept using OKF frontmatter.
   - Add a governed delete action by concept ID. Scope every memory operation, including the pre-run digest, to the active project. Apply write permissions and confirmation to deletion.
   - All memory tools must be registered with `ToolRegistry` and added to `policy.agent_tool_allowlist` and
     `policy.role_permissions` (`memory:read` / `memory:write`) in `config/platform.yaml`.
     Register their semantic rules in `src/contract.ts` (the self-check requires a path entry for every registered tool, even if it is an empty array).
   - All invocations must go through `ToolRuntime`, follow the existing audit logging process, and remain subject to `gate` and approval constraints. Do not bypass the governance layer.

4. **Automatic Pre-Run Recall (Retrieval Injection)**
   - `renderSystemPrompt` must append a "Long-Term Memory (OKF)" section to the system prompt, populated using the memory module's `digest`.
   - Include only the title, concept ID, and a one-sentence description in the digest, not the full content. Let the model retrieve full content on demand using `memory_recall id=...`.
   - Recall must be traceable: record a `memory.recalled` event in the Trace, specifying how many concepts and characters were injected.

5. **Prompt Rules**
   - Add long-term memory usage rules to the `codebase.agent` template in `config/prompts.yaml`:
     when to use `memory_recall`, when to use `memory_remember`, OKF field requirements,
     "If memory conflicts with the current code, treat the code as the source of truth and update the memory," and "Do not write information into memory that the Agent has not actually read."

6. **Tests `tests/unit/kg_memory.test.ts`**
   - Cover at least the following: `remember` persists a valid OKF concept (frontmatter contains `type`); `index.md` and `log.md` are updated accordingly;
     recall retrieves concepts by both `query` and `id`; `..` path traversal and empty `type` values are rejected;
     the system prompt contains a long-term memory digest; **cross-session recall** (using the same bundle, a new platform instance can retrieve a concept written during the previous session).
   - Do not modify the sample repository or cause any of the existing 121 unit tests to fail.

## Constraints

- Comply with OKF v0.2: `type` is required; `index.md` and `log.md` are reserved filenames; links between concepts use bundle-relative paths (`/concepts/x.md`);
  log dates use `YYYY-MM-DD`, with the newest entries first.
- Do not break existing unit tests. All tests must pass when running `npm test`.
- Do not fabricate business rules: information written into memory must come from code the Agent has actually read or explicitly established facts.
- Preserve the existing coding style: Chinese-language comments, uppercase snake_case error codes, and a complete `description` and parameter bounds for every new tool
  (`limit` must specify both lower and upper bounds; `additionalProperties: false`).

## Acceptance Checklist

1. All 121+ tests pass with `npm test`.
2. After running `node --import tsx src/cli.ts invoke memory_remember '{...}'` and completing `approvals decide` + `approvals execute`,
   a concept file appears under `memory/okf/`, and both `index.md` and `log.md` are updated accordingly.
3. `node --import tsx src/cli.ts invoke memory_recall '{"query":"..."}'` retrieves the newly written concept.
4. Validate using `pi-okf`: `node <pi-okf>/bin/pi-okf.js validate memory/okf` returns exit code 0 (or only soft warnings),
   with no hard errors.
5. Compare the old and new code: use `git status` or a file list to clearly identify which files were added and which were modified.

6. Complete the three assignment verification steps above, confirm project isolation and deletion, and submit runnable code with the three screenshots.

## Test Commands

```bash
# 1) Remember a concept (write operations require approval)
BODY=$(printf '# Call Chain\nRoute → Service → Repository (in-memory mock database).')
node --import tsx src/cli.ts invoke memory_remember "$(jq -nc --arg b "$BODY" '{id:"concepts/login-flow",type:"Code Concept",title:"Login Call Chain",description:"The main login call chain from the route to the mock database",tags:["auth"],body:$b}')"

node --import tsx src/cli.ts approvals decide <approvalId> --decision approve --actor trainer-1 --roles maintainer

node --import tsx src/cli.ts approvals execute <approvalId>

# 2) Recall from a new process (= a new Run)
node --import tsx src/cli.ts invoke memory_recall '{"query":"login"}'

# 3) Run the full test suite
npm test
```
