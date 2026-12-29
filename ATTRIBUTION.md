# Sources and dependencies

The project owner confirmed the [2027 MIT notice](LICENSE) under the name pi-with-rag-memory and permission to distribute the included course-derived code, exercises and examples under MIT.

## Included materials

| Material | Origin and use |
|---|---|
| [Agent](src/), [configuration](config/) and [approval service](hitl/) | Codebase agent exercise, extended with managed tools, approvals, memory and retrieval. |
| [Login example](fixtures/1_login_demo/) and [historical walkthrough](demos/reference/) | In-process example created for this repository. The older walkthrough describes a separate Express exercise. |
| [Bug-fix exercise](fixtures/2_bug_fix/) and [memory example](fixtures/memory/okf/) | Session expiry regression exercise and an OKF sample from the login exercise. |
| [Retrieval prototype and extensions](rag/), [corpus](rag/corpus/) and [bilingual input](demos/rag/bilingual/session-policy.html) | Login policy teaching materials, including the draft [logout requirements PDF](rag/corpus/pdf/PRD-login-2.5.0.pdf), used to test retrieval and policy changes. |

## Installed separately

The table records license identifiers from the [npm lockfile](package-lock.json) and installed Python distribution metadata for [RAG](rag/requirements.txt) and [approvals](hitl/requirements.txt). Dependencies retain their upstream licenses. The source snapshot excludes installed packages and downloaded models.

| Component | Declared license |
|---|---|
| @earendil-works/pi-agent-core, pi-ai and pi-coding-agent, commander, typebox | MIT |
| yaml | ISC |
| @types/node, tsx, vitest | MIT |
| TypeScript | Apache-2.0 |
| llama-index-core, llama-index-llms-openai, jieba, beautifulsoup4 | MIT |
| fastembed, rank_bm25 | Apache-2.0 |
| pypdf, lxml | BSD-3-Clause |
| langgraph, langgraph-checkpoint-sqlite, pytest | MIT |
| starlette, uvicorn, httpx | BSD-3-Clause |

FastEmbed downloads embedding assets separately. The upstream model cards list MIT for [BAAI/bge-small-zh-v1.5](https://huggingface.co/BAAI/bge-small-zh-v1.5) and Apache-2.0 for [sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2](https://huggingface.co/sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2). DeepSeek and MiniMax are optional external services. Their models and credentials are excluded from the source distribution.

Review the actual dependency tree, model files and upstream notices again before distributing any bundled dependencies, weights or binaries.
