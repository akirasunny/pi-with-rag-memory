# Hybrid retrieval submission

The [Python backend and setup guide](../../rag/README.md) include the dependency manifest and login corpus. The three screenshots below were captured from one clean run of the update workflow. The RAG runner builds a baseline in a disposable directory, queries it in a new process, publishes the updated generation, and repeats the same question against both refreshed indexes.

| Step | Evidence |
|---|---|
| Build shared vector and fitted BM25 indexes | [Build command, node counts, model and source chunk](../../fixtures/demos/rag/01-index-build.png) |
| Compare vector, keyword and fused results | [Three ranked lists and live cited answer](../../fixtures/demos/rag/02-retrieval-comparison.png) · [rankings and citations](../../fixtures/demos/rag/02-retrieval-comparison.json) |
| Update the login TTL and replace both indexes | [Updated answer and stale-node checks](../../fixtures/demos/rag/03-policy-update.png) · [before/after records and source changes](../../fixtures/demos/rag/03-policy-update.json) |

From the repository root, install the dependencies and cache the embedding model as described in the setup guide. Configure the MiniMax credential for live generation. To reproduce the recorded workflow:

```bash
evidence_dir=$(mktemp -d)
HF_HUB_OFFLINE=1 rag/.venv/bin/python rag/update_demo.py \
  --evidence-dir "$evidence_dir" --html "$evidence_dir/03.html" > "$evidence_dir/report.json"
```

Open the generated `01.html`, `02.html`, and `03.html` to inspect or capture the three views. The offline flag uses cached embedding weights; both answer generations call MiniMax. The report contains both rankings and the before/after generation IDs. New runs receive new generation IDs.

For a governed query against the checkout's published baseline, run:

```bash
npm run cli -- --dir . invoke rag_query '{"question":"What is the validity period of a login session in minutes?","mode":"hybrid","top_k":5}'
npm run cli -- --dir . invoke rag_query '{"question":"会话的有效期是多少分钟？","mode":"bm25","no_llm":true,"top_k":3}'
```

Each invocation prints a trace ID. Use `npm run cli -- audit --trace-id <id>` to inspect the permission decision and execution status.
