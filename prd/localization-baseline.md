# Phase 0 localization baseline

Measured on 2026-12-19 at commit `b5d77dd2694f21db0308645a4eea925380b19afe` on `feature/localization`. Of 139 tracked files, 108 contained Han text on 2,041 lines. The text scan excludes binary contents. The line inventory below uses this commit so subsequent translations do not move its references.

## Regression results

Run from the repository root on Intel macOS, Node 24.14.1, npm 11.11.0, with the existing HITL and RAG Python 3.13 environments and cached embedding assets.

| Command | Observed result |
|---|---|
| `npm test` | 144 passed across 16 files, including approval loopback tests. Node emitted its experimental SQLite warning. |
| `npm run check` | TypeScript completed with exit code 0. The package has no separate lint script. |
| `.venv/bin/python -m pytest -q hitl` | 25 passed. Starlette emitted one AnyIO deprecation warning. |
| `PYTHONPATH=rag rag/.venv/bin/python -m unittest discover -s rag/tests` | 5 passed. |

## Retrieval controls

The [rankings](localization-retrieval-baseline.json) record every top-five chunk in rank order, including its source path, original heading, node ID, and score. The probes used the English and Chinese questions from `rag/bilingual_demo.py`, no document-type filter, no answer provider, and the same 512-dimensional `BAAI/bge-small-zh-v1.5` model. Hybrid retrieval used 20 candidates per retriever and equal-weight RRF with k=60.

| Store | Generation | BM25 tokenizer |
|---|---|---|
| Existing active store | `7ab64cbac6624904808a094ae9087154` | v1, lowercased jieba segments with whitespace removed |
| Fresh temporary store | `9aa9124cf1fc498a848311308efd755c` | v2, jieba for Chinese and normalized English tokens with underscore identifiers also indexed by component |

The fresh build indexed all 12 files at corpus tree `bdc964763a23676a7c51258d5a12dc028b922c18` with the default 384-token secondary split and zero overlap. All 36 node IDs matched the active store. Use the fresh build as the control when testing future corpus edits with the current tokenizer.

| Query | Vector | BM25 | Hybrid |
|---|---:|---:|---:|
| What is the validity period of a login session in minutes? | 2 | 3 | 1 |
| 登录会话的有效期是多少分钟？ | 1 | 4 | 1 |

Numbers are the first rank of the implementation constant in `app/session.py` or the explicit duration paragraph in `docs/session-rules.md`. Both generations had these ranks. For Chinese hybrid retrieval, the five-minute payment policy came second. Future comparisons should verify the cited passage refers to the **login** session and its 30-minute duration.

To reproduce, use the active store first, then repeat with a fresh directory created with `mktemp -d` and populated by `HF_HUB_OFFLINE=1 rag/.venv/bin/python rag/ingest.py --store "$store"`. With cached weights, run the following for each store. New builds receive a new generation ID.

```bash
for question in 'What is the validity period of a login session in minutes?' '登录会话的有效期是多少分钟？'; do
  for mode in vector bm25 hybrid; do
    HF_HUB_OFFLINE=1 rag/.venv/bin/python rag/query.py --store "$store" \
      -q "$question" --mode "$mode" --top-k 5 --candidate-k 20 --no-llm --json
  done
done
```

## Strings with more than one consumer

| Location and example | Treatment |
|---|---|
| `config/tasks.yaml` uses `修复` in `match`, Chinese prose in `brief`, and a task title in `display_name`. | Keep the routing input as a Chinese control. Review the brief with the prompt, and the title with both the prompt and CLI. Preserve the keys. |
| `src/tools/rag.ts` describes `rag_query` and formats `【回答】` and `【引用来源追溯】`. | The description influences tool choice. The two output headings are literal delimiters in `rag/bilingual_demo.py`. Change the producer and consumer together when localizing output. |
| `src/context-budget.ts` emits `[上下文压缩]`; the system template explains how to recognize it. | Verify both sides and the context-budget tests. Preserve the sequence of instructions for recovering earlier tool output. |
| `hitl/graph.py` returns `SELF_APPROVAL_DENIED` alongside Chinese feedback. | Translate the feedback only. Preserve the code, status, field names, and approval decision. Apply the same rule to tool errors and their structured details. |
| `demos/project-memory/run.mjs` checks `退出码 0` in tool output. | Check the demo consumer when localizing the execution result. Preserve OKF concept IDs, links, and existing memory content as data. |
| `rag/rag/docload.py` inserts `是` between CSV keys and values. `rag/rag/store.py` gives code chunks the heading `(整文件)`. | Both strings enter the index. The heading also contributes to node IDs. Keep them with the corpus and tokenizer controls. |
| `rag/update_demo.py` replaces exact Chinese durations. `rag/compare.py` checks original-language evidence. | Preserve the search and replacement pair, regexes, and citation targets. The Chinese query in `demos/rag/README.md` and paired questions in `prd/rag-implementation-plan.md` are intentional examples. |
| `config/scripts/understand-login.yaml` includes Markdown headings inside a tool argument. | Treat the block as scripted deliverable content. Its headings look like YAML comments when read out of context. |
| `tests/unit/`, `hitl/test_*.py`, and `rag/tests/` mix test names, simulated input, and exact assertions. | Test descriptions are maintainer prose. Preserve behavioral inputs and expected tokens, including `登录` and `会话` in the bilingual tokenizer test. Check wording assertions against their producers. |

## Binary material

The single-page `rag/corpus/pdf/PRD-login-2.5.0.pdf` contains a Chinese draft logout requirement, the 30-minute reference, expiry boundary, module names, and acceptance test. It participates in retrieval and the update demo. Inspect any future edition as a corpus change.

All six demo screenshots contain Chinese text. In `demos/project-memory/`, the create screenshot shows the write receipt, verify shows recall and file-read output, and update shows the exit-code label. In `demos/rag/`, the index build shows ingestion output and a sample passage, the comparison shows ranked headings and source excerpts, and the policy update shows the original code comment. Preserve these captures as historical evidence and regenerate from their producers when publishing a localized demo.

## Vocabulary

Use **workspace** for the repository root selected for a run, **approval** for the decision governing an action, **concept** for a stored OKF entry, **evidence** for a retrieved passage, and **index generation** for the published vector and BM25 pair.

## Tracked text inventory

Reproduce the matching source lines with `git grep -nI -P '\p{Han}' b5d77dd`. Each cell groups line numbers by the primary use of the Chinese text. P = maintainer prose, R = runtime or operator output, M = model instructions or descriptions, F = fixture, retrieval input, persisted content, or recorded evidence, and C = machine-consumed literal. The tags guide review. Identifiers and placeholders embedded in any category retain their spelling. The scan expression in the localization plan is itself intentional.

| File | Matching lines by use |
|---|---|
| `artifacts/eval_report.json` | F 7, 12, 23–24, 28, 33, 38, 49–50, 54, 59, 64, 75–76, 83 |
| `artifacts/eval_report.md` | F 1, 3, 5, 7, 9–11, 13, 15–17, 19, 21–23 |
| `config/platform.yaml` | P 7–8, 13–17, 24, 37–41, 47–54, 65–67, 71, 74, 77–79, 83, 128, 141–142, 149, 152–153, 157 |
| `config/prompts.yaml` | M 14–15, 17, 19–27, 29, 31, 33–39, 41, 43–51, 53, 55, 57–58 |
| `config/scripts/context-three-reads.yaml` | P 1–3 · F 5, 11, 18, 23 |
| `config/scripts/contract-retry.yaml` | P 1–4 · F 6, 12, 18, 25, 31 |
| `config/scripts/debt-audit.yaml` | P 1–2 · F 4, 12, 18, 24, 26–27, 29, 31, 33, 35, 37–40, 44 |
| `config/scripts/decider-override.yaml` | P 1–3 · F 5, 10 |
| `config/scripts/fix-session-boundary.yaml` | P 1–3 · F 5, 10, 19, 25–26, 38, 43, 49 |
| `config/scripts/rag-session-ttl.yaml` | P 1–3 · F 5, 9, 13 |
| `config/scripts/status-only.yaml` | P 1–2 · F 4, 8 |
| `config/scripts/understand-login.yaml` | P 1–3 · F 5, 12, 21, 33, 39, 43, 49, 51–53, 55–60, 62–65, 67–69, 71–76 |
| `config/tasks.yaml` | P 1–2, 4–6, 8–24, 41–42, 58, 70–72, 94–95 · M 27, 33–37, 50, 62–66, 82, 88–90 · C 28, 51, 83 |
| `demos/project-memory/run.mjs` | C 110 |
| `demos/rag/02-retrieval-comparison.json` | F 10, 12, 17, 19, 24, 26, 31, 33, 38, 40, 47, 49, 54, 56, 61, 63, 68, 70, 75, 77, 84, 86, 91, 93, 98, 100, 105, 107, 112, 114, 124–125 |
| `demos/rag/03-policy-update.json` | F 11, 13, 18, 20, 25, 27, 32, 34, 39, 41, 48, 50, 55, 57, 62, 64, 69, 71, 76, 78, 85, 87, 92, 94, 99, 101, 106, 108, 113, 115, 125–126, 139, 141, 146, 148, 153, 155, 160, 162, 167, 169, 176, 178, 183, 185, 190, 192, 197, 199, 204, 206, 213, 215, 220, 222, 227, 229, 234, 236, 241, 243, 253–254 |
| `demos/rag/README.md` | F 25 |
| `demos/rag/bilingual/results.json` | F 23, 25, 30, 32, 37, 39, 81, 83, 104, 106, 118, 120, 142–143, 150, 163, 165, 170, 172, 177, 179, 193, 195, 200, 202, 207, 209, 214, 216, 221, 223, 230, 232, 237, 239, 251, 253, 258, 260, 265, 270–271, 283, 315, 317, 322, 324, 329, 331, 373, 375, 396, 398, 410, 412, 434–435, 442, 455, 457, 462, 464, 469, 471, 485, 487, 492, 494, 499, 501, 506, 508, 513, 515, 522, 524, 529, 531, 543, 545, 550, 552, 557, 562–563, 575 |
| `demos/reference/1_login_demo.login-flow.expected.md` | F 1, 3, 5–12, 14, 16, 20–23, 25, 29–34, 36, 40–41, 43, 47–49, 52, 54, 58–60, 62, 66–70, 72, 76–80, 82, 86–87, 91, 93, 95–108, 110, 114, 116, 118, 122, 124, 126–128, 130, 132, 134–136, 138, 140, 142, 144, 146–151, 153, 157, 159, 161–167, 169, 171–174 |
| `fixtures/2_bug_fix/demo-app/README.md` | F 3, 5–8, 10, 13 |
| `fixtures/2_bug_fix/demo-app/tests/login-flow.test.ts` | F 6, 16 |
| `fixtures/2_bug_fix/demo-app/tests/session-boundary.test.ts` | F 8, 13, 18 |
| `fixtures/2_bug_fix/demo-app/tests/session-policy.test.ts` | F 6, 13 |
| `fixtures/2_bug_fix/task_fix.json` | F 2 |
| `fixtures/2_bug_fix/task_understand.json` | F 2 |
| `hitl/graph.py` | P 1, 3–4, 35, 39, 55, 79 · R 43, 49, 81, 83, 90 |
| `hitl/requirements.txt` | P 5 |
| `hitl/service.py` | P 1, 3–7, 27, 33, 69, 113, 135–136, 159 · R 92, 115, 140, 197 |
| `hitl/test_graph.py` | P 1, 3–5, 44, 54, 183, 185–186 · F 27, 64, 141, 198 |
| `hitl/test_service.py` | P 1, 3–6, 63, 97, 132 · F 35, 87, 95 |
| `memory/okf/concepts/login-flow.md` | F 5–6, 14–15 |
| `memory/okf/index.md` | F 5, 7, 12 |
| `memory/okf/log.md` | F 1, 4, 7, 10, 12 |
| `package.json` | P 6 |
| `prd/localization-plan.md` | C 7 |
| `prd/rag-implementation-plan.md` | F 79 |
| `rag/bilingual_demo.py` | P 1 · F 17, 33, 42, 62 · C 32, 37 |
| `rag/compare.py` | P 1, 26 · F 20, 37–38 |
| `rag/corpus/app/auth.py` | F 1, 3–4, 21, 26, 39, 47, 58, 64, 76, 85, 87–88 |
| `rag/corpus/app/config.py` | F 1, 3–4, 9 |
| `rag/corpus/app/session.py` | F 1, 3, 6, 10, 12–13, 19 |
| `rag/corpus/docs/faq.md` | F 4, 8, 10, 12–14, 16, 18, 20, 22 |
| `rag/corpus/docs/payment-session.md` | F 4, 8, 10, 12, 14–15, 17, 19–20, 22, 24–25 |
| `rag/corpus/docs/session-rules.md` | F 4, 8, 10, 12, 14–16, 18, 20–22, 24, 26–27, 29, 31 |
| `rag/corpus/docs/testing-guide.md` | F 4, 8, 10, 12–14, 16, 18–20, 22, 24–26 |
| `rag/corpus/history/2026-09-12-expiry-bug.md` | F 4, 8, 10, 12, 14, 16–17, 19, 21–23, 25, 27 |
| `rag/corpus/history/2026-10-06-logout-request.md` | F 4, 8, 10, 12, 14, 16–18, 20, 22–24, 26, 28 |
| `rag/corpus/tables/session-matrix.csv` | F 1–5 |
| `rag/corpus/web/release-notes-2.4.0.html` | F 5, 8–9, 11, 13–15, 18–19, 21–22 |
| `rag/ingest.py` | P 1, 3–6, 8–9, 11 · R 29, 31, 33, 35, 37, 41, 43, 47, 52 |
| `rag/query.py` | P 1, 3–6, 8–13, 15–17, 120 · R 57–58, 60, 62–63, 65, 67, 69, 71, 73, 75, 90, 93, 106, 134, 136, 149, 157–158 |
| `rag/rag/__init__.py` | P 1, 3–5 |
| `rag/rag/answer.py` | P 1, 26 · M 5–10, 12, 15, 21, 30 |
| `rag/rag/config.py` | P 1, 3–5, 13, 16, 19, 22, 28 |
| `rag/rag/docload.py` | P 1, 23, 27, 30, 39, 42, 66, 83, 92, 95, 107 · F 87–88 |
| `rag/rag/hybrid.py` | P 1, 3–4, 22, 25, 40, 48, 59, 67, 71, 73–75, 91, 96 |
| `rag/rag/llm.py` | P 1, 3–6, 38, 54 |
| `rag/rag/local_embed.py` | P 1, 30 |
| `rag/rag/store.py` | P 1, 3–4, 41, 44, 69, 96, 100, 113, 119 · F 77 · R 102 |
| `rag/tests/test_bilingual.py` | F 8–9 |
| `rag/tests/test_comparison.py` | F 10–11 |
| `rag/update_demo.py` | P 1, 38, 93 · F 20–24, 41, 43, 101 · R 72 |
| `src/cli.ts` | R 13–15, 19, 35–36, 44, 46, 52, 78–87, 113, 120, 125, 132, 136, 146–149, 152, 168, 182, 190, 198–201, 213, 216, 229, 271–274, 284 · P 67, 116–117, 159, 233–234, 264 |
| `src/config.ts` | P 17, 30, 33–35, 41, 43, 45, 47, 52–54, 62–63, 67, 69, 71, 73, 78, 82, 85, 87, 92–94, 98, 100, 102, 104, 128–129, 148, 167, 171, 181–182, 187, 195, 206–207, 216–218, 229 · R 226, 233 |
| `src/context-budget.ts` | P 5–8, 10–12, 20, 34, 76, 95–96, 139–143, 167, 203–205 · M 110, 116, 131, 133 · R 229 |
| `src/contract.ts` | P 4, 6–7, 9–11, 15, 17, 19, 22, 26, 39, 52, 65, 81, 97, 108, 119, 154, 160–161, 175–176, 182, 213, 244–245, 290–291 · M 31, 34–35, 44, 47–48, 57, 60–61, 70, 76–77, 86, 92–93, 102, 104, 113, 115, 124, 128–129, 295, 298, 300, 307–309 · R 190, 194, 199, 202–203, 206, 220, 226, 230, 237 |
| `src/deliverable.ts` | P 3, 6, 16, 27, 29, 37, 40, 42, 44, 46, 48, 50, 56, 58–59, 93–95, 141–142 · R 146–147 |
| `src/domain.ts` | P 15 |
| `src/eval.ts` | P 10, 12–15, 18, 22, 24, 28, 39, 43, 53, 67, 69, 71, 73, 95–96, 113, 138, 154 · R 83, 114, 130–131, 170, 173, 206, 215, 221, 227, 229, 231, 237, 242, 246, 254–256 |
| `src/hitl/client.ts` | P 3–4, 8, 47, 71, 140 · R 58, 61, 64, 67, 129, 143, 151 |
| `src/loop-guard.ts` | R 35, 38, 43, 47, 60–66 · P 80, 96, 98–100, 107–109 |
| `src/memory.ts` | P 8, 10, 14, 21, 31, 41, 43, 61–62, 64, 77, 87–88, 110, 134, 180–181, 201, 240, 267, 277, 286, 356 · R 115, 119, 138, 141, 144, 213, 216, 220, 223, 230, 233–235, 294, 299, 307, 316, 328, 363, 367, 375, 383, 385, 387, 402, 406, 413 · F 258, 260, 262, 272, 275 |
| `src/pi/agent-runner.ts` | P 21, 23, 26–27, 30, 32, 34, 84–85, 113–115, 118, 128, 164–165, 178, 185, 206, 211, 227, 245, 259 · R 76, 110, 168, 188–189, 266 |
| `src/pi/coding-agent-extension.ts` | P 12–13, 43–44, 47, 136–137, 153–155, 162–166, 175, 181–183, 202, 211–214, 226, 245 · R 16–24, 58, 63–64, 107–108, 235 · M 88 |
| `src/pi/decider.ts` | P 18, 40–42, 62–63, 88–89, 111, 117, 119, 122, 128, 130, 132, 136, 143–144, 151, 159, 174, 199, 224 · R 34, 68, 87, 96, 153, 163, 189, 202, 207, 211, 215, 219–220, 234 |
| `src/pi/prompt-client.ts` | P 13, 28, 38–40, 56–58 · M 29, 32–33, 65–66 · R 76, 79, 82 |
| `src/pi/provider.ts` | P 16–18 |
| `src/platform.ts` | P 25, 33, 41, 50, 59–60, 62–63 · R 67 |
| `src/policy.ts` | P 10, 17, 63–64, 66 · R 38, 44, 48, 67, 74, 78 |
| `src/runtime.ts` | P 18, 55, 58, 64, 84–85, 94–95, 103–104, 122–123, 173–175, 177–179, 201–202, 215–216, 221, 226, 235, 255–257, 265, 299–300, 321, 374–375, 481–482, 506, 552–553, 583–584 · R 77, 86, 208, 223, 228–230, 241, 272, 284, 294, 310, 314, 345, 349, 361, 363, 372, 515, 585, 627 · M 90 |
| `src/sandbox.ts` | P 10, 12, 14, 16, 45–48, 54–55, 103, 149 · R 96, 100, 105, 189 |
| `src/store.ts` | P 255–256, 262, 266 |
| `src/tasks.ts` | P 9–13, 22–23, 28, 30, 32, 36, 40, 88, 128, 141–143, 156–159, 177–178 · R 66–67, 69, 92, 114, 123, 133–134, 151, 185 |
| `src/tools/clip.ts` | P 8–10, 17 |
| `src/tools/exec.ts` | P 11, 86–87 · M 21, 25, 28, 55, 60, 64 · R 82–83, 102–103, 107 |
| `src/tools/fs-read.ts` | P 21 · M 32, 36–37, 39, 83, 87, 89, 133, 138, 141, 143, 184, 189, 192, 194, 196–199 · R 56, 62, 71–72, 122, 171–172, 220, 253–255 |
| `src/tools/fs-shared.ts` | P 4, 24 |
| `src/tools/fs-write.ts` | M 15, 19–20, 50, 55, 61–62, 66 · R 40, 83, 89, 92, 104, 106 · P 94 |
| `src/tools/git.ts` | M 12, 34, 38–39 · R 25, 56, 63, 65, 68 |
| `src/tools/index.ts` | P 9 |
| `src/tools/memory.ts` | P 7–8, 10–11 · M 26–27, 32, 36, 40, 93–94, 100, 105, 108–109, 111–112, 117, 120–121, 158, 161 · R 59–62, 74, 77, 80, 82, 146–148, 174 |
| `src/tools/rag.ts` | P 10, 23–25, 27–29, 79 · M 40–42, 47, 52, 58, 65, 70 · R 87, 105, 110, 119, 123, 127, 135, 138 · C 139–140 |
| `tests/unit/helpers/workspace.ts` | P 40–41, 48–49, 53, 55, 57, 59, 66–67, 79, 87–88, 105 |
| `tests/unit/kg_agent-loop.test.ts` | F 18, 35–36, 39, 54, 56, 64, 75, 81, 91, 101, 107–108, 113, 123, 134, 148, 155, 167, 174, 184 · P 32–33, 51, 73, 87, 104, 116, 130, 145, 164, 182 |
| `tests/unit/kg_context-budget.test.ts` | P 16, 52–53, 60, 67, 76, 85, 95–96, 105, 109–110, 115–119, 132–133, 145, 152, 168–169, 189 · F 22, 37, 39–40, 63, 70, 72–73, 82, 163, 178, 182 |
| `tests/unit/kg_contract.test.ts` | P 23–24, 34, 38, 40–41, 50–51, 64, 70, 79, 84, 95, 108, 119, 123, 140, 157–158, 184, 193–194 · F 33, 45–46, 60, 134–137, 145, 147, 161–163, 166, 181 |
| `tests/unit/kg_decider-pluggable.test.ts` | P 23, 33–34, 39, 47, 53, 65, 71, 78, 82, 86, 92, 113, 117, 126, 134, 143, 156, 166, 170, 176, 190 · F 27, 74–75, 97, 102–104, 114, 119–122, 130, 140, 147, 151, 178, 181, 193 |
| `tests/unit/kg_decider.test.ts` | P 19–20, 36, 41, 47–48, 58, 72 · F 24, 28, 33, 37–38, 42–43, 49, 59, 74 |
| `tests/unit/kg_eval.test.ts` | P 7–9, 16, 19, 26, 30, 37 · F 24, 34, 41, 45, 50, 61, 65–69 |
| `tests/unit/kg_hitl.test.ts` | P 10–13, 50, 76–77, 83, 110, 124–125, 129, 144, 151, 158, 163, 178–179, 187, 210–211, 217, 231, 239, 256, 274, 283–284 · F 33, 80, 96, 122, 137, 192, 205, 208 |
| `tests/unit/kg_loop-guard.test.ts` | F 49 · P 65 |
| `tests/unit/kg_memory.test.ts` | P 13, 27, 54, 62, 79, 96, 116, 132, 146, 162, 176, 192, 198, 208 · F 17–18, 21–24, 29–32, 65, 85–86, 89, 105, 110, 113, 127, 136, 139, 142, 167–168, 179–182, 200, 202, 235–236, 238–239, 245 |
| `tests/unit/kg_prompt.test.ts` | P 9–10, 21, 33, 48, 68, 83, 93, 111 · F 17–18, 39, 45, 54, 62, 65, 72, 79 |
| `tests/unit/kg_rag.test.ts` | P 9, 19, 32, 46 · F 10 |
| `tests/unit/kg_repo-tools.test.ts` | P 18–19, 29, 45–48, 59, 84, 97, 107–108, 125, 142, 158, 178, 188–189, 197–199, 208, 214, 225, 238 · F 23, 35, 63, 73, 81, 89, 94, 152, 164, 193, 221, 231, 242, 252 |
| `tests/unit/kg_runtime.test.ts` | P 227–228, 246 |
| `tests/unit/kg_sandbox.test.ts` | P 17–18, 25, 35, 44–45, 49, 53, 70–71, 82, 88, 97, 106 · F 103, 114 |
| `tests/unit/kg_tasks.test.ts` | P 24–25, 33, 41, 45, 48, 54, 58, 63, 74, 88, 91, 94–95, 102, 111, 121, 123, 139, 148, 152, 157, 162, 167, 172, 183, 190, 194, 197, 204, 208, 214, 219–220, 231, 244 · F 27, 56, 59, 82, 97, 118, 127, 131, 135, 137, 143–144, 177, 182, 195 |
