# Phase 5 localization compatibility audit

**Decision.** Keep the existing tool IDs, configuration keys, and error codes. Comparing the Phase 0 input (`b5d77dd`) with the end of Phase 4 (`9eb397d`) found no rename requiring migration. The highest-impact remaining literals are the ones used to identify stored records, construct retrieval evidence, replay a tool call, or parse another component's output.

## What the comparison established

| Surface | Check and result |
|---|---|
| Registered tools | Built the registry from each revision using the workspace harness. All 14 internal and model names matched. Compared complete serialized metadata and semantic rule codes/fields after removing prose descriptions and explanations. Argument names (including the argument named `description`), types, required fields, bounds, permissions, risks, approval settings, and versions matched. |
| Configuration and scripts | Parsed all 11 tracked YAML files under `config/` at both revisions. The platform configuration and all eight replay scripts were value-identical, including multiline deliverables and patch context. Task definitions differed in briefs, display names, and the 11 added English routing phrases. All 11 Chinese phrases and their order survived. The prompt name, active version, and six required template variables matched. |
| Codes and CLI | Compared quoted uppercase identifiers and uppercase message prefixes in production TS and Python sources. Both revisions had the same 104 distinct tokens, a set that includes statuses and environment names as well as error codes. The only per-file occurrence-count difference was a removed backtick quotation in a comment in `src/deliverable.ts`. All 41 Commander command, option, required-option, and argument declaration strings matched in order. These counts describe static literals; the regression suites also exercise runtime decisions. |
| Stored material | Git blobs matched for the tracked OKF bundle, corpus, reference deliverable, archived evaluation reports, and all six PNGs. The corpus tree is `bdc964763a23676a7c51258d5a12dc028b922c18`. The Phase 0 binary inspection therefore still applies to the Chinese draft PDF and to the create/verify/update and RAG screenshots. The bilingual JSON demo was refreshed with the Phase 4.3 run. |
| Residual text | The same tracked-text scan found 809 matching lines in 65 of 144 files, down from 2,041 lines in 108 of 139. Counts include quotations in the localization evidence and repeated headings in generated JSON. The inventory below pins its line references to the audited commit. |

## Blast radius and compatibility decisions

| Literal or artifact | Where a change propagates | Decision and checks needed for a future change |
|---|---|---|
| Tool IDs, argument keys, permissions | The registry projects internal names to model names. The policy allowlist, task approval gates, scripts, semantic rules, pi extension, audit joins, and deliverable verifier use these names. SQLite stores the tool name and arguments. The approval digest binds both to a specific call and workspace. | Keep one canonical stored name. A future alias would need consistent resolution before policy and contract checks. Test old scripts, denied calls, historical delivery reports, and the fate of an already-pending approval. Reissuing an incompatible pending request preserves its approval boundary. |
| Configuration keys, CLI flags, task IDs, and routing phrases | Operators, external YAML, and CLI automation rely on spellings such as `memory.enabled`, `rag.top_k`, `fix_tests`, and `--no-route`. Defaults and first-match routing can conceal a misread key or select a different workspace, test command, and approval gate. Phase 2 also made keyword matching case-insensitive. | Keep spellings and explicit task selection. For a future key change, check legacy-only, new-only, missing, and conflicting configurations. Exercise mixed-language goals that match two tasks and verify effective permissions and workspace. |
| Error codes, statuses, and HTTP fields | Runtime decisions, HITL client and service, approval checkpoints, CLI output, and evaluation reports share values such as `SELF_APPROVAL_DENIED`, `AWAITING_APPROVAL`, and `MEMORY_NOT_FOUND`. New English feedback can appear beside old Chinese feedback in stored history. | Use the structured code/status for decisions. A renamed code or state would require versioned readers and replay tests for old tickets, traces, and reports. Human-message equality is already language-dependent. |
| Output consumed as syntax | The bilingual runner splits on `Answer:` and `Cited sources:` and parses numbered citations. The project-memory demo matches `exit code 0`. The prompt teaches the marker `[Context compressed]` emitted by the context budgeter. Historical captures and external stdout parsers may still expect the Chinese forms. | Change producer and consumer together. Preserve structured RAG JSON fields, command exit status, and audit records for programmatic use. Verify citation parsing, recall after compression, and any consumer of old captured text before another wording change. |
| Prompt and tool prose | The local template retains `codebase.agent/v1` while its rendered content hash changes with wording and memory content. Model tool selection and answer language can change even with identical argument schemas. A separately hosted gateway template has its own publication lifecycle. | Identify prompt content by hash when comparing runs. Recheck tool choice, arguments, approval stops, original-language citations, and gateway/local parity when publishing a translation. |
| OKF IDs, paths, titles, and generated headings | `src/memory.ts` still writes Chinese index prose and a default log title. Index rebuilding can change output on the next write; existing log headers can survive. IDs resolve to filenames and Markdown links. Titles can supply a new ID when an explicit ID is omitted. Recall uses literal keyword matching; the bounded digest includes a title and first sentence. | Localizing generated headings is a writer change. Translating a stored concept is a data change. Preserve explicit IDs, links, log history, original search terms, and digest limits. Phase 4.4 exercised an English update under both ASCII and Han IDs across sessions on copies. |
| Retrieval text and display headings | CSV rendering inserts `是` and Chinese punctuation into indexed text. The code heading `(整文件)` participates in node identity with the path, content digest, page, and occurrence. The empty-heading display fallback `(正文)` is applied later in query/comparison output. Corpus edits can change vector and BM25 rankings, source citations, expected node IDs, and exact replacement counts in the update demo. | The display fallback can be reviewed with output consumers alone. For indexed wording or corpus edits, rebuild both indexes in a temporary store, retain the old generation, and compare passage-level ranks by language and mode before checking cited answers. Preserve tokenizer-version behavior for existing stores. |
| Test data, replay transcripts, and evidence | Chinese task goals select routes. Script text is visible in mock runs and exact assertions. Search needles, patch blocks, and expected evidence must match their source. Historical reports and screenshots document the language of the observed run. | Keep these inputs paired with their assertions. For an English replay or reference output, add a parallel case and regenerate evidence from its producer. Standalone test display names are low-impact cleanup candidates. |

## Residual findings

The remaining production TypeScript matches are the OKF writer in `src/memory.ts` and the Chinese sample question inside the English `rag_query` parameter description in `src/tools/rag.ts`. The latter is visible to the model. Rewording that example warrants the tool-selection check even though the schema would still validate. Remaining production Python matches are retrieval examples, evidence regexes, update fixtures, indexed text, and display fallbacks. The escaped Han range in `rag/bilingual_demo.py` checks the answer language; the escaped ideographic space in `rag/rag/docload.py` normalizes input. Neither appears as a literal ideograph in the source.

Two concrete low-risk cleanup sites are the parameterized test labels in `tests/unit/kg_memory.test.ts` (configuration cases and symlink checks) and `tests/unit/kg_rag.test.ts` (role/audit case). Translating just their labels changes test-runner output. Keep their payloads and assertions in the original language. The historical reports, reference Markdown, and six screenshots can still show substantial Chinese content to readers.

## Verification and limits

At the audit revision, `npm test` passed 150 TypeScript tests, `npm run check` passed, `.venv/bin/python -m pytest -q hitl` passed 25 tests, and `PYTHONPATH=rag rag/.venv/bin/python -m unittest discover -s rag/tests` passed five. The root package defines no separate lint command.

Earlier live evidence covers the two Phase 3 DeepSeek goals and eight Phase 4.3 MiniMax answers across two policy versions. Those provider runs were not repeated for this documentation audit. The fixed-corpus Chinese hybrid incident query still missed the authoritative investigation passage (five of six Chinese questions fully covered, versus six of six English). The Phase 4.4 governed repair evaluation stopped at approval; its separate fixture-copy check passed all seven tests after the scripted patch. Remote gateway prompt contents, third-party parsers and configurations, and upgrades against externally held checkpoints or customer stores were outside the observed evidence. See the [phase results](localization-plan.md) and [Phase 0 binary and retrieval inventory](localization-baseline.md).

## Tracked-text inventory

Reproduce the exact lines with `git grep -nIP '\p{Han}' 9eb397d`. This is a count of matching source lines, including shared punctuation matched by Git's Unicode engine. The seven binary assets are accounted for separately above. Generated, ignored runtime state is outside the tracked-file scan.

| File | Matching lines | Role |
|---|---:|---|
| `artifacts/eval_report.json` | 15 | Historical evaluation |
| `artifacts/eval_report.md` | 15 | Historical evaluation |
| `config/scripts/context-three-reads.yaml` | 4 | Scripted turns, arguments, and replay output |
| `config/scripts/contract-retry.yaml` | 5 | Scripted turns, arguments, and replay output |
| `config/scripts/debt-audit.yaml` | 15 | Scripted turns, arguments, and replay output |
| `config/scripts/decider-override.yaml` | 2 | Scripted turns, arguments, and replay output |
| `config/scripts/fix-session-boundary.yaml` | 6 | Scripted turns, arguments, and replay output |
| `config/scripts/rag-session-ttl.yaml` | 3 | Scripted turns, arguments, and replay output |
| `config/scripts/status-only.yaml` | 2 | Scripted turns, arguments, and replay output |
| `config/scripts/understand-login.yaml` | 29 | Scripted turns, arguments, and replay output |
| `config/tasks.yaml` | 3 | Chinese task-routing phrases |
| `demos/rag/02-retrieval-comparison.json` | 32 | Recorded rankings, citations, or policy evidence |
| `demos/rag/03-policy-update.json` | 64 | Recorded rankings, citations, or policy evidence |
| `demos/rag/README.md` | 1 | Runnable Chinese query example |
| `demos/rag/bilingual/results.json` | 90 | Recorded rankings, citations, or policy evidence |
| `demos/reference/1_login_demo.login-flow.expected.md` | 105 | Original expected deliverable |
| `fixtures/2_bug_fix/demo-app/tests/login-flow.test.ts` | 2 | Fixture test names in failure output |
| `fixtures/2_bug_fix/demo-app/tests/session-boundary.test.ts` | 3 | Fixture test names in failure output |
| `fixtures/2_bug_fix/demo-app/tests/session-policy.test.ts` | 2 | Fixture test names in failure output |
| `fixtures/2_bug_fix/task_fix.json` | 1 | Routing goal |
| `fixtures/2_bug_fix/task_understand.json` | 1 | Routing goal |
| `hitl/test_graph.py` | 3 | Decision reason or feedback fixture |
| `hitl/test_service.py` | 3 | Decision reason or feedback fixture |
| `memory/okf/concepts/login-flow.md` | 4 | Persisted project memory |
| `memory/okf/index.md` | 3 | Persisted project memory |
| `memory/okf/log.md` | 5 | Persisted project memory |
| `prd/localization-baseline.md` | 8 | Audit, retrieval controls, or quoted acceptance query |
| `prd/localization-plan.md` | 3 | Audit, retrieval controls, or quoted acceptance query |
| `prd/localization-query-pairs.json` | 14 | Audit, retrieval controls, or quoted acceptance query |
| `prd/localization-query-rankings.json` | 40 | Audit, retrieval controls, or quoted acceptance query |
| `prd/localization-retrieval-baseline.json` | 58 | Audit, retrieval controls, or quoted acceptance query |
| `prd/rag-implementation-plan.md` | 1 | Audit, retrieval controls, or quoted acceptance query |
| `rag/bilingual_demo.py` | 4 | Query, language checks, and edit units |
| `rag/compare.py` | 3 | Evidence regexes and heading fallback |
| `rag/corpus/app/auth.py` | 13 | Original indexed evidence |
| `rag/corpus/app/config.py` | 4 | Original indexed evidence |
| `rag/corpus/app/session.py` | 7 | Original indexed evidence |
| `rag/corpus/docs/faq.md` | 10 | Original indexed evidence |
| `rag/corpus/docs/payment-session.md` | 12 | Original indexed evidence |
| `rag/corpus/docs/session-rules.md` | 16 | Original indexed evidence |
| `rag/corpus/docs/testing-guide.md` | 14 | Original indexed evidence |
| `rag/corpus/history/2026-09-12-expiry-bug.md` | 13 | Original indexed evidence |
| `rag/corpus/history/2026-10-06-logout-request.md` | 14 | Original indexed evidence |
| `rag/corpus/tables/session-matrix.csv` | 5 | Original indexed evidence |
| `rag/corpus/web/release-notes-2.4.0.html` | 11 | Original indexed evidence |
| `rag/query.py` | 3 | Query examples and heading fallback |
| `rag/rag/docload.py` | 2 | CSV text construction |
| `rag/rag/store.py` | 1 | Code chunk identity |
| `rag/tests/test_bilingual.py` | 2 | Token or passage assertions |
| `rag/tests/test_comparison.py` | 2 | Token or passage assertions |
| `rag/update_demo.py` | 8 | Experimental policy edits and evidence checks |
| `src/memory.ts` | 5 | Generated OKF index and log prose |
| `src/tools/rag.ts` | 1 | Model-visible Chinese query example |
| `tests/unit/kg_agent-loop.test.ts` | 21 | Behavioral inputs, replay assertions, or test labels |
| `tests/unit/kg_context-budget.test.ts` | 7 | Behavioral inputs, replay assertions, or test labels |
| `tests/unit/kg_contract.test.ts` | 5 | Behavioral inputs, replay assertions, or test labels |
| `tests/unit/kg_decider-pluggable.test.ts` | 12 | Behavioral inputs, replay assertions, or test labels |
| `tests/unit/kg_decider.test.ts` | 7 | Behavioral inputs, replay assertions, or test labels |
| `tests/unit/kg_eval.test.ts` | 7 | Behavioral inputs, replay assertions, or test labels |
| `tests/unit/kg_hitl.test.ts` | 7 | Behavioral inputs, replay assertions, or test labels |
| `tests/unit/kg_memory.test.ts` | 33 | Behavioral inputs, replay assertions, or test labels |
| `tests/unit/kg_prompt.test.ts` | 4 | Behavioral inputs, replay assertions, or test labels |
| `tests/unit/kg_rag.test.ts` | 1 | Behavioral inputs, replay assertions, or test labels |
| `tests/unit/kg_repo-tools.test.ts` | 1 | Behavioral inputs, replay assertions, or test labels |
| `tests/unit/kg_tasks.test.ts` | 12 | Behavioral inputs, replay assertions, or test labels |
