# English localization plan

Make the repository readable and operable in English while preserving existing Chinese task inputs, project memory, and retrieval coverage. Classify each string by who consumes it. For example, a comment in `src/tools/` is maintainer prose, a description beside it helps pi choose a tool, and a comment in `rag/corpus/app/` is searchable evidence.

## Phase 0 — Establish the baseline

- Inventory tracked text with `git grep -nI -E '[一-鿿]'` in a UTF-8 locale, or use `rg -n '\p{Han}'` for broader Han coverage. Inspect the corpus PDF and demo screenshots separately. Tag mixed files at the string level as prose, runtime text, model instructions, test or retrieval inputs, or machine contracts.
- From the checkout root, run the regression commands below before implementation. Record any existing failures and the environment needed to reproduce them. For retrieval, record the corpus revision, embedding model, tokenizer, generation, query, filters, and top five sources per mode before changing inputs.
- Use the root README’s English terminology for workspace, approval, concept, evidence, and index generation. Record intentional Chinese examples so a residual scan can distinguish reviewed material from missed copy.

| Command | Purpose |
|---|---|
| `npm test` | Agent loop, prompts, tools, task routing, approvals, memory, and evaluation. Approval tests need loopback access. |
| `npm run check` | TypeScript static check. The root package defines no separate lint script. |
| `.venv/bin/python -m pytest -q hitl` | Approval graph and HTTP service |
| `PYTHONPATH=rag rag/.venv/bin/python -m unittest discover -s rag/tests` | Retrieval, generation, query contracts, and bilingual tokenization |

## Phase 1 — Translate maintainer prose

Translate comments in TypeScript, Python, and YAML, the package description, and remaining explanatory prose in guides such as `demos/rag/README.md`. The root README and `rag/README.md` are already English. Preserve working commands, example queries, quoted output, links, and literals. Review the fixture app README, corpus comments, and expected Markdown deliverables with their fixtures in Phase 4.

**Acceptance.** Review the diff for prose-only changes and check that examples still reference the same files and commands. Keep generated reports and screenshots as historical evidence.

## Phase 2 — Localize operator messages and task routing

Translate CLI help, approval messages, validation explanations, and report headings in their producers, including `src/cli.ts`, `src/runtime.ts`, `hitl/`, and `src/eval.ts`. For a message such as `TASK_TYPE_UNKNOWN`, edit only the explanation. Trace readers of each changed message, including substring checks in tests and text returned to the agent. Put instructions the agent acts on through Phase 3.

Add English aliases alongside the Chinese `match` values in `config/tasks.yaml`. The router in `src/tasks.ts` uses the first matching task and literal substrings. Check representative English and Chinese goals, overlapping keywords, unmatched goals, and explicit task selection.

**Acceptance.** Run the Phase 0 regression commands after code edits. Verify both languages route to the intended task ID and inherit the same workspace, write boundaries, and approval policy. Update wording assertions individually and retain assertions on codes, decisions, and structured output.

## Phase 3 — Translate prompts and verify agent behavior

Translate the system template in `config/prompts.yaml`, task briefs and display names, tool and argument descriptions in `src/tools/`, and model-facing text assembled in `src/pi/`, `src/context-budget.ts`, and `src/memory.ts`. Inspect RAG answer instructions in `rag/rag/answer.py` and the provider messages in `rag/rag/llm.py`. Preserve template variables, tool names, payload shapes, approval instructions, and rules for source citations and answer language. Check markers shared by a prompt and its producer, such as the prefix on a compressed tool result.

**Acceptance.** Rerun the Phase 0 commands. Review literal expectations in `kg_prompt.test.ts` against the English requirements and verify the content hash against the rendered prompt. Exercise the scripted loop for contract-error recovery, context compression, and approval stops. Verify memory recall by ID and approved writes using a disposable bundle. Scripted decisions replay predetermined calls, so also compare the original and English prompts with the same live model, workspace, and goal before accepting the translation. Compare tool choice, arguments, approval boundaries, and evidence in the final answer. Record live coverage as pending if credentials are unavailable.

**Phase 3 verification.** The 148 TypeScript, 25 approval-service, and 5 RAG tests passed. The TypeScript suite exercised scripted contract recovery, context compression, approval stops, and approved memory writes followed by recall in a fresh session.

| Live comparison | Original and English prompt results |
|---|---|
| Find the unit test command in a disposable workspace (`deepseek-v4-flash`) | Both called `read_file` on `BUILD.md` and cited line 2 for `npm run test:unit`. The original used five tool calls and replied in Chinese. The translation used six calls and replied in English. |
| Create `NOTE.md` in the same workspace and model | Both requested `write_file` with the same path and content, then stopped at `AWAITING_APPROVAL`. The file was absent after both runs. |
| Answer the session-lifetime question from one fixed Chinese policy passage (`MiniMax-M4`) | Both prompts returned 30 minutes in the language of each English and Chinese question and cited passage `[1]`. |

The disposable workspace contained a build guide and had no Git metadata, so `git_status` returned `GIT_FAILED` when attempted. Each comparison used one run per prompt and goal.

## Phase 4 — Evaluate retrieval, memory content, and fixtures separately

1. Preserve the Chinese corpus, queries, and expected outputs as controls. Pair English questions with the same intent, expected source, and policy duration. If English documents are needed, add parallel sources in an experimental corpus. Include code, CSV, HTML, PDF, and dated history when checking which source supports the current policy.
2. Use a temporary store and pin the embedding model, chunking, tokenizer, filters, and top-k across each comparison. Change queries first against a fixed index. For document changes, rebuild the paired vector and BM25 indexes in the experimental store. Evaluate a model change separately. The default model is `BAAI/bge-small-zh-v1.5`; the bilingual demo uses multilingual MiniLM.
3. Compare vector, BM25, and hybrid top-five results with generation disabled first. Record the rank of the first authoritative source and whether it appears in the top five for each query. Investigate lost baseline hits by language and mode. Then run the bilingual acceptance command below with provider access. Require correct cited answers for both languages, including opposite-language-only sources, before and after the policy changes from 30 to 20 minutes.
4. Review `fixtures/2_bug_fix/`, `config/scripts/`, `demos/reference/`, and test inputs case by case. Keep Chinese tokenizer terms, search needles, patch context, and expected evidence together. Add an English case where it demonstrates new coverage. Run `npm run cli -- eval --case fix_tests` and check the deliverable and test outcome. Treat `memory/okf/` as persisted project data. Use a copy to check existing Chinese concept IDs, keyword recall, digest rendering, and read/update behavior across runs.

### 4.1 — Bilingual query controls

The [query pairs and expected evidence](localization-query-pairs.json) apply to the tracked 30-minute corpus at the Phase 0 tree revision. Each pair shares one list of required facts across both languages. For each fact, a hit qualifies when its corpus-relative path and passage text both match one of the listed alternatives. The CSV example uses the row text produced by the existing document loader. For a compound question, record coverage for each required fact separately.

The first pair reproduces the Phase 0 questions verbatim. The second keeps the Chinese question from `config/scripts/rag-session-ttl.yaml` and pairs it with an English question that asks for both the duration and the expiry boundary. The script's recorded answer and citations remain the offline replay control. The shorter README example, `会话的有效期是多少分钟？`, has the English counterpart “How many minutes is a session valid for?” Both omit the session type. Keep them as exploratory queries without a single expected duration: the CSV distinguishes login, payment, anonymous browsing, and remember-me tokens.

| Source | How to interpret a hit |
|---|---|
| `docs/session-rules.md`, `app/session.py` | Current login policy and implementation. These are the authoritative targets used in Phase 0. `app/config.py` names an optional override and points to the implementation for the default. |
| `tables/session-matrix.csv`, `docs/payment-session.md` | Match the service and session type in the same row or passage. The payment duration is 5 minutes. The login row corroborates the 30-minute policy. |
| `docs/faq.md`, `docs/testing-guide.md` | Troubleshooting and test guidance corroborate parts of the policy. Keep these distinct from the authoritative targets when comparing ranks to Phase 0. |
| `web/release-notes-2.4.0.html`, `history/2026-09-12-expiry-bug.md` | The release records a 30-minute lifetime and the corrected boundary. The incident's investigation describes the earlier inclusive comparison. Use the document date and section to distinguish the bug from the fix. |
| `pdf/PRD-login-2.5.0.pdf`, `history/2026-10-06-logout-request.md`, `app/auth.py` | The PDF and request describe intended logout behavior. The implementation shows what happens now. A question asking for both requires evidence for both. |

For the later 20-minute experiment, change the expected **current login** duration only in the experimental copy. Keep the original controls pinned here. For opposite-language-only login queries, the existing English fixture at `demos/rag/bilingual/session-policy.html` already supplies the parallel policy; the bilingual runner copies it into its temporary corpus. The baseline needs no additional English documents.

### 4.2 — Fixed-index query comparison

Run the [control runner](../rag/localization_control.py) from the repository root with the embedding model cached locally.

```bash
HF_HUB_OFFLINE=1 RAG_EMBED_MODEL=BAAI/bge-small-zh-v1.5 rag/.venv/bin/python rag/localization_control.py --output prd/localization-query-rankings.json
```

The runner builds both indexes in a temporary store from corpus tree `bdc964763a23676a7c51258d5a12dc028b922c18`. Both languages use the same 36 chunks, 384-token chunk size, zero overlap, tokenizer version 2, and no document filter. Each mode returns five hits. Hybrid retrieval uses 20 candidates per retriever, equal weights, and an RRF constant of 60. Answer generation is disabled.

The [recorded rankings](localization-query-rankings.json) contain 180 hits across six query pairs and three retrieval modes, with scores, chunk identifiers, and the evidence targets for each fact. The login-duration control reproduced the Phase 0 rebuilt index's top-five order in all six language and mode combinations. File hashes in the active store matched before and after the run.

### 4.3 — Retrieval quality and bilingual answers

Each cell gives the first rank (1–5) containing a Phase 4.1 evidence passage. A dash means the required passage was absent from the top five. Both languages used the same 30-minute index. Compound questions have a row for each required fact.

| Question and required fact | Vector ZH | Vector EN | BM25 ZH | BM25 EN | Hybrid ZH | Hybrid EN |
|---|---:|---:|---:|---:|---:|---:|
| Login duration | 1 | 2 | 4 | 3 | 1 | 1 |
| Login duration and boundary — duration | 2 | 2 | — | 2 | 2 | 1 |
| Login duration and boundary — boundary | 1 | 2 | — | 2 | 3 | 1 |
| Payment duration | 1 | 1 | 1 | — | 1 | 4 |
| Release 2.4.0 duration | — | 3 | 5 | 5 | 3 | 3 |
| Incident comparison | 5 | 2 | — | — | — | 3 |
| Logout draft and implementation — draft | 1 | — | 2 | 4 | 1 | 4 |
| Logout draft and implementation — implementation | — | 2 | 5 | 3 | 4 | 2 |
| **Questions with all facts in top five (of six)** | **4** | **5** | **4** | **4** | **5** | **6** |

The standalone login question is the only pair with Phase 0 history. Its first supporting passage had the same rank on the Phase 0 active index, the Phase 0 rebuild, and the Phase 4.2 index for each language and mode. The other rows compare the Chinese control and its English counterpart. The [ranked chunks](localization-query-rankings.json) show where the evidence moved:

- English BM25 lost the payment evidence. Code, a testing guide, and a logout request filled its top five. Vector placed the payment policy first, and hybrid recovered it at rank four.
- For logout, English vector returned the implementation and four passages from the October request, missing the draft PDF. Chinese vector ranked the PDF first and omitted the implementation. Hybrid covered both facts in both languages.
- For the historical incident, BM25 retrieved the incident heading in both languages but missed the investigation passage containing the old comparison. Chinese vector placed that passage fifth. Chinese hybrid retained the heading, symptoms, and fix, losing the investigation. English hybrid retained it at rank three.
- For the release question, Chinese vector found the release heading first but missed the section stating the duration. For the compound login question, Chinese BM25 returned related material including the old incident and FAQ. Neither authoritative login passage made its top five. Hybrid recovered the required passages for both questions.

The live acceptance run uses a separate two-document corpus and the multilingual model. It checks the answer language, duration, citation numbers, and quoted duration against the source for mixed and opposite-language-only retrieval.

```bash
RAG_EMBED_MODEL=sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2 \
  rag/.venv/bin/python rag/bilingual_demo.py --output /tmp/pi-localization-43.json
```

**Live result.** All eight MiniMax-M4 answers passed. On each generation, both mixed-source answers cited both policy documents. With the source filter applied, the English answer cited the Chinese policy and the Chinese answer cited the English policy. All four answers changed from 30 to 20 minutes after reindexing. The [recorded run](../demos/rag/bilingual/results.json) contains the answers, citation snippets, traces, and rankings for both generations. The regression suites passed (148 TypeScript, 25 HITL, and 5 RAG tests), as did the TypeScript check.

### 4.4 — Fixtures, replay scripts, and persisted memory

| Surface | Localization decision |
|---|---|
| Bug-fix app and task JSON | Translated the fixture README and verified its test counts. The Chinese goals exercise task routing, and the Chinese test names identify failures in the baseline output. |
| `fix-session-boundary.yaml` | Translated the maintainer comment about YAML indentation. The script's tool calls and exact patch text form the repair control. |
| `understand-login.yaml`, `debt-audit.yaml`, and `demos/reference/` | Retained the search patterns, quoted source, scripted Markdown deliverables, and Chinese reference write-up for reviewing the original examples. |
| `rag-session-ttl.yaml` | Retained the compound Chinese question with its recorded citations. Phase 4.1 supplies the paired English query and expected evidence. |
| `context-three-reads.yaml`, `contract-retry.yaml`, `decider-override.yaml`, and `status-only.yaml` | Retained the replay turns alongside their tool arguments. They exercise context compression, invalid-argument recovery, script selection, and tool registration. |
| TypeScript and Python test inputs | Retained Chinese routing goals, search needles, matching assertions, and mixed-script tokenizer examples. Added a memory regression for English keyword recall after updating a Chinese entry. |

**Repair verification.** The offline `fix_tests` evaluation stopped at its first `run_test` approval. The report recorded one approval and no audited write to `src/auth/session-policy.ts`. A separate check copied that evaluation workspace and ran the fixture suite before and after applying the exact YAML edit. The original code failed at expiry, one millisecond after expiry, and later on the same day (4 passed, 3 failed). The patched copy passed all seven tests. The fixture test files matched the tracked inputs byte for byte.

**Memory verification.** The tracked bundle stores the Chinese title `登录调用链` under the ASCII ID `concepts/login-flow`. The regression copies that bundle and also exercises an explicitly seeded Han ID, `concepts/登录调用链`. For each ID it reads the Chinese body, approves an English description update, and opens a fresh session. Both Chinese and English keyword recall find the updated entry, and the rendered prompt links its Chinese title to the same ID with the English description.

## Phase 5 — Review compatibility separately

Keep error codes, configuration keys, and tool identifiers stable throughout Phases 1–4. This includes names such as `MEMORY_NOT_FOUND`, `memory.enabled`, and `rag_query`, plus their references in scripts, tests, and prompts. Any proposed rename requires a separate compatibility decision covering consumers, aliases, stored data, and migration tests.

Close the localization review with a residual Han scan. Account for remaining strings by purpose, including bilingual inputs, historical reports, and original source quotations. Record the regression results and any unverified live scenarios alongside the review.

The [Phase 5 compatibility audit](localization-compatibility-audit.md) records the baseline comparison, residual literals, affected consumers, and regression results at the end of Phase 4.

### Scope decision after the audit

Exclude the top-level `demos/`, `prd/`, and `fixtures/` trees from future translation work and localization acceptance counts. They may still supply test inputs, reference output, and planning records. The full audit remains a historical snapshot. Applying the exclusions to its baseline leaves **384 matching lines in 49 tracked files**. This is an inventory of Chinese text, including intentional bilingual data.

### Suggested implementation order

| Step | Change | Verification |
|---|---|---|
| 1. Test display names | Translate the configuration-case and symlink test labels in `tests/unit/kg_memory.test.ts` and the role/audit label in `tests/unit/kg_rag.test.ts`. Preserve the Chinese test inputs and expected values. | Run both suites. Confirm the same cases and assertions pass under the new names. |
| 2. Model-facing example | In `src/tools/rag.ts`, use an English example for the `rag_query` question parameter. Keep the tool name, schema, and stored query pairs stable. | Compare tool selection and arguments for the same English and Chinese questions before and after the edit. A direct tool invocation checks the handler only. Use the governed bilingual answer checks for citations. |
| 3. Generated OKF prose | Translate the index introduction, empty-index link label, and default log heading in `src/memory.ts`. Apply the new wording when the writer normally creates or rebuilds these files. Preserve existing log titles and entries, explicit concept IDs, and link targets. | Exercise a new bundle and a copy of the existing bundle. Check creation, update, and deletion of the last concept, then reopen and verify index links, history, Chinese keyword recall, and prompt digest. |
| 4. Close the scoped review | Run the Phase 0 regression commands and the scoped scan below. Classify remaining hits by use. Retain original routing aliases, replay scripts, corpus text, indexed headings, tokenizer terms, paired evidence, and historical records. | Review any new production match against its consumer. Keep the empty-heading display fallback in `rag/query.py` and `rag/compare.py` paired unless a separate output change checks both consumers. |

The audit found no compatibility rename to implement. These steps require no corpus rebuild, stored-memory migration, or change to error codes, configuration keys, or tool identifiers. Reproduce the scoped count at the audit commit with:

```bash
git grep -cIP '\p{Han}' b261e95 -- . ':!demos/**' ':!prd/**' ':!fixtures/**' |
  awk -F: '{lines += $NF} END {print NR " files, " lines " matching lines"}'
```

### 5.4 — Final scoped review

The scoped localization work is complete at `937da22`. The tracked-text scan counted **372 matching lines in 46 files**, down from 384 in 49 at `b261e95`. Six test-label lines, five OKF writer lines, and one model-facing example account for the full reduction. No new production Han matches appeared. Reproduce the final inventory with:

```bash
git grep -cIP '\p{Han}' 937da22 -- . ':!demos/**' ':!prd/**' ':!fixtures/**'
```

| Remaining surface | Files | Lines | Reason to retain |
|---|---:|---:|---|
| `config/` | 9 | 69 | Chinese task aliases and scripted turns, tool inputs, and expected deliverables support routing and offline replay. |
| `rag/corpus/` | 11 | 119 | Original evidence supplies source-language passages and citations. The corpus PDF is binary and counted separately in the Phase 5 audit. |
| RAG loaders, query code, and evaluation runners | 6 | 21 | CSV wording and whole-file headings feed the index. Examples, exact update strings, and evidence regexes exercise retrieval. The paired `(正文)` fallback in `query.py` and `compare.py` labels results with missing headings. |
| `tests/unit/`, `hitl/test_*.py`, and `rag/tests/` | 15 | 121 | Bilingual inputs and assertions cover routing, recall, tokenization, approvals, and replay. |
| `memory/okf/` | 3 | 12 | Existing concept content, links, index, and log history are persisted project data. |
| `artifacts/` | 2 | 30 | Archived evaluation reports preserve the wording observed in those runs. |

**Compatibility.** The Phase 5 source diff is confined to OKF writer prose and titleless-log handling in `src/memory.ts`, plus the example in the `rag_query` parameter description. Tool IDs, argument keys, error codes, and configuration keys retained their spellings. Comparing Git trees confirmed that `rag/`, `config/`, `memory/okf/`, and `artifacts/` match the audit baseline.

**Verification.** All 182 regression tests passed (152 TypeScript, 25 HITL, and 5 RAG), and the TypeScript check passed. Phase 5.3 exercised index links, prior log history, Chinese recall, and digest rendering on disposable bundles. Live model evidence comes from Phase 5.2: DeepSeek selected `rag_query` for explicit knowledge-base requests in both languages before and after the example translation, and all eight governed citation checks passed. Phase 5.4 did not repeat provider calls. The earlier Chinese hybrid incident query still has a recorded top-five evidence miss. Deployment-specific gateway prompts and third-party consumers remain outside the verified scope.
