# RAG milestone implementation plan

**Decision.** Use the login corpus and Python retrieval modules from the original RAG prototype as the starting point. Bring the needed source, corpus inputs, and dependency manifest into a tracked `rag/` directory. Build fresh indexes from those inputs. The original assignment defines the submission. The fixture prompt adds an integration requirement for the read-only agent tool. This assessment is based on source inspection; real embedding downloads, provider access, ranking quality, and rebuild behavior still need execution evidence.

## What the fixtures provide

| Input | Reusable evidence | Gap or scope decision |
|---|---|---|
| Original Python prototype | LlamaIndex loaders and chunkers; FastEmbed BGE query and passage embeddings; persisted SimpleVectorStore; jieba/BM25 and RRF keyed by node ID; JSON query CLI and MiniMax generation. Its code and policy specify a 30-minute login TTL. Payment (5) and anonymous browsing (120) provide useful distractors. | Ingest prints paths and a count but omits sample chunk text. The pickle holds nodes; BM25 tokenizes and fits again at query time. Vector and keyword artifacts are written sequentially to the live directory. Filtering happens after BM25 ranking in one mode and is absent on the keyword side of hybrid. |
| `fixtures/2_bug_fix` | TypeScript login flow, session-boundary tests, and a sample already used by the existing regression suite. | Its session factory hardcodes a 2099 expiration date and its expiry policy compares dates. It establishes no 30-minute default. Keep it as a regression fixture and exclude it from the assignment corpus. |
| Original integration brief and `src/tools/rag.ts` | The adapter already invokes absolute-path `query.py --json`, exposes three modes, declares read permission, and allows cleanup time beyond the subprocess deadline. | The configured backend path points outside the checkout. JSON parsing alone accepts incomplete payloads, and numbering retrieved hits does not demonstrate that a generated claim cites the correct evidence. The adapter prompt alone does not cover indexing, comparison, or update proof. |

The active backend and corpus live in `rag/`. The bug-fix fixture lives in `fixtures/2_bug_fix/`. Generated indexes, downloaded models, and credentials stay local.

## Phase 1 — Establish a runnable baseline

Set up a separate Python environment for the fixture's dependency pins. Confirm a compatible Python version, real embedding-model download/cache, and that the configured generation provider can return a live answer. Start with the provided MiniMax adapter; document the tested provider, model, and interpreter. A retrieval-only run can diagnose missing credentials, but submission sign-off needs real generation. Point the agent config at the tracked backend. Record the exact English assignment question and use it unchanged for every scored run. The Chinese corpus, tokenizer, and embedding model make this a meaningful baseline test. If the English query misses login evidence, document and test a consistent bilingual query strategy across all three methods.

The fixture uses FastEmbed with `BAAI/bge-small-zh-v1.5` for embeddings and MiniMax for answer generation. Make the embedding model ID configurable independently of the generation model. Use the same setting for ingestion and query, document its default and override, and derive the vector dimension from the selected model. Verify that switching to a supported multilingual embedding model requires only a configuration change and an index rebuild.

### Phase 1 results

On Python 3.13.13 (macOS x86_64), the new project-local backend ingested 12 documents into 36 nodes. Removed the fixture's conflicting direct OpenAI SDK pin so the LlamaIndex adapter could resolve its supported SDK. The default FastEmbed BGE index contained 36 vectors of dimension 512. Switching only the embedding setting and rebuilding in a separate directory produced 36 vectors of dimension 384 with multilingual MiniLM. A fresh process reloaded that index and returned `app/session.py` first for the English assignment question.

The governed CLI issued the same unmodified English question with the default BGE model and hybrid top five. The MiniMax service reported the fixture's `MiniMax-Text-01` retired. The independently configurable replacement, `MiniMax-M4`, answered 30 minutes in Chinese and cited [1] `app/session.py` and [2] `docs/session-rules.md` (trace `bcefaf86-7fdf-4171-8d8d-54f0a68eb896`). The answer language remains a Phase 6 acceptance item. [Setup and reproduction commands](../rag/README.md)

## Phase 2 — Build and persist both indexes

Load the login materials, preserve relative source paths and section or page metadata, and chunk once. Give each chunk an identifiable source and content fingerprint. Build real embeddings and the BM25 index over precisely the same node IDs. Persist reloadable keyword-index state alongside the vector index. Write both to a new generation, verify ID equality and counts on reload, then switch the active generation. Record the embedding model ID and dimension with each generation. On reload, reject a model mismatch even when the dimensions match, and tell the operator to rebuild. An interrupted build must leave the previous generation queryable.

**Screenshot 1:** show the ingest command, embedding model, generation, node totals for both indexes, and one actual chunk with its text and source. Confirm a fresh process can retrieve from disk.

### Phase 2 results

Generation `7ab64cbac6624904808a094ae9087154` reloaded with 36 vector entries and 36 fitted BM25 entries sharing identical node IDs. The default model produced 512-dimensional vectors. The [build screenshot](../fixtures/demos/rag/01-index-build.png) records a complete FAQ chunk, source heading, and content fingerprint. A separate offline query process reopened the generation and returned five hybrid hits for the assignment question. A failure injected during BM25 persistence left the prior generation queryable. Regression checks also rejected a different model ID, wrong dimension, and equal-count mismatched node sets.

## Phase 3 — Compare retrieval and verify the cited answer

Run vector, BM25, and RRF against one index generation with identical question and filters. Apply filtering to both candidate pools before ranking. Record ranks 1–5 for each method with source, heading, score, and snippet. Show all five and emphasize the first three to satisfy both result-count instructions. Explain differences using observed hits; scores from different algorithms have different meanings.

Generate one live answer from numbered hybrid evidence. Keep the five retrieved hits available separately from the sources actually cited. Check every citation number against the supplied evidence and verify that its text supports the claimed value and refers to login sessions. Reject unsupported or unmatched references. For the baseline, expect 30 minutes from current login policy or implementation.

**Screenshot 2:** show the exact question, three ranked lists, model answer, and readable source citations in a single comparison view.

### Phase 3 results

The [recorded comparison](../fixtures/demos/rag/02-retrieval-comparison.json) used generation `7ab64cbac6624904808a094ae9087154` and the unmodified English question. Vector retrieval ranked a session-rules chunk first. BM25 ranked the configuration override first; it contains relevant keywords but leaves the default value empty. The implementation ranked second for vector and third for BM25, moving to first after rank fusion. MiniMax-M4 answered “The login session is valid for 30 minutes. [1]”. Reference [1] resolves to the login implementation's `SESSION_TTL_SECONDS = 30 * 60`. [Screenshot 2](../fixtures/demos/rag/02-retrieval-comparison.png) shows all five hits per method and the verified answer.

## Phase 4 — Demonstrate synchronized replacement

Copy the baseline corpus into a disposable working directory. Change the current login TTL to 20 minutes in the implementation, policy, FAQ, test guide, login row of the CSV, and current cross-references. Inspect the PDF and other formats for current claims too. Preserve unrelated TTLs. Treat dated release notes and history as historical evidence; identify their scope explicitly and exclude superseded statements from current-policy retrieval. Record changed source paths and superseded chunk fingerprints.

Rebuild both indexes, activate the verified generation together, restart the query process, and rerun the exact question. Check both stored node sets for superseded chunks, retrieve with each method, and verify the live answer says 20 minutes with citations to updated material. Include a failed-build test showing the old pair remains usable until the new pair is complete.

**Screenshot 3:** show the same question, updated generation, new live answer and cited source text. Include the stale-chunk check and the prior value for comparison.

### Phase 4 results

The [recorded run](../fixtures/demos/rag/03-policy-update.json) rebuilt a disposable copy and used separate query processes with MiniMax-M4. Baseline generation `b830ebbe6944488ab55d5eeb66157f4b` answered 30 minutes. Updated generation `09d1cd41edda43b78808212b278297a5` answered 20 minutes. Both persisted indexes matched all 22 current nodes, with zero of the 22 superseded fingerprints remaining. The report lists changed paths, archival exclusions, result rankings and supporting source text. The failed-publication regression also passed. [Screenshot 3](../fixtures/demos/rag/03-policy-update.png)

## Phase 5 — Verify the agent integration and package the submission

Exercise `rag_query` through the public CLI and ToolRuntime. Verify actual hybrid generation, BM25 retrieval-only output, strict inputs including integer top-k, all three roles, audit records, disabled behavior, missing indexes, malformed output, provider unavailability, and timeouts. Return an explicit error on backend failure and a clear explanation when generation is skipped. Check that queries leave corpus and index files unchanged. Keep ingestion and updates in the operator workflow.

Ship runnable code, dependency and reproduction commands, corpus inputs, and the three screenshots from the same recorded before/after workflow. Run Python retrieval tests, `npm run check`, `npm test`, and the existing approval-service tests. Record generation IDs, model names, ranked results and actual validator/test outcomes. Verify the submission with a clean build, a disk reload, the two live cited answers, and successful agent invocation.

### Phase 5 results

The [submission package](../demos/rag/README.md) now contains three screenshots from the same clean build and update workflow. It supersedes the independently captured screenshots from Phases 2–4. BGE-small-zh-v1.5 generated 512-dimensional vectors. MiniMax-M4 cited the login constant in both generations: `eee9de668e1f44e8afd5bfe443d5d13b` returned 30 minutes; `16ece9c284d64015b5cb406af0fd94db` returned 20. The JSON reports retain the ranked results and stale-fingerprint checks.

Separately, governed CLI trace `454ceca3-cf79-4d08-af23-6c6e905b88b6` returned a live hybrid answer citing the implementation. Trace `385331ef-e9f2-4905-bc67-c801663bb2b4` returned three BM25 sources in retrieval-only mode. Before/after file inventories and SHA-256 digests matched for all 33 files in the working corpus and index store.

The integrated suite passed 144 TypeScript tests, four Python RAG tests, 25 approval-service tests, and the TypeScript static check. The real missing-index process exited 1, the short-deadline CLI invocation reported `RAG_TIMEOUT`, and role, invalid-payload, and unavailable-provider regressions passed.

## Phase 6 — Verify English and Chinese compatibility

Use a mixed English and Chinese corpus and a multilingual embedding model selected through configuration. Exercise English word tokenization and Chinese segmentation in BM25, including mixed-language identifiers such as `SESSION_TTL_SECONDS`. Keep original source text and headings in citations. Generate the answer in the language of the question.

**Acceptance.** Ask “What is the validity period of a login session in minutes?” and “登录会话的有效期是多少分钟？” against the same generation. Record the top five vector, BM25, and RRF hits for each. Include cases in which the authoritative source is in the other language, in both directions. Verify that hybrid retrieval finds supporting evidence, the English and Chinese answers both report 30 minutes before the update and 20 minutes afterward, and each citation resolves to an original passage supporting that value. Exercise both questions through `rag_query` and record the embedding model, generation IDs, and results alongside the submission.

### Phase 6 results

All eight governed calls passed with multilingual MiniLM (384 dimensions) and MiniMax-M4. Each language returned 30 minutes on generation `47ee6116a22c4bc484628f967b1e3d5f` and 20 on `1fa2c15f882d41fea95f4a7dc3a83337`. English queries also passed with only Chinese policy passages eligible, and Chinese queries passed with only English passages eligible. Both generations contained 11 chunks. Each trace matched a successful SQLite audit record, and every returned citation's file, heading, and snippet matched an original-language chunk in its generation. The [full report](../fixtures/demos/rag/bilingual/results.json) records all answers and top-five rankings; see the [reproduction commands](../rag/README.md#english-and-chinese-retrieval).
