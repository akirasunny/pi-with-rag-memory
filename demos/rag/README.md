# Hybrid retrieval demo

Follow the [backend setup guide](../../rag/README.md) from the repository root. Its retrieval-only example works without a model key. For the Pi CLI examples, also run `npm ci` with Node 22.19 or newer.

## Verify a policy change

This workflow copies the corpus to a temporary directory and rebuilds both indexes there. It requires cached embedding weights and `MINIMAX_CN_API_KEY` in `~/.hermes/.env`. The two answer requests send retrieved passages to MiniMax even with `HF_HUB_OFFLINE=1`.

```bash
evidence_dir=$(mktemp -d)
HF_HUB_OFFLINE=1 rag/.venv/bin/python rag/update_demo.py \
  --evidence-dir "$evidence_dir" --html "$evidence_dir/03.html" > "$evidence_dir/report.json"
echo "$evidence_dir"
```

Inspect the files in the printed directory.

| File | Expected result |
|---|---|
| `01.html` | Vector and BM25 reload with equal counts and identical node IDs. |
| `02.html` | Vector, BM25 and fused rankings appear alongside a cited 30-minute answer. |
| `03.html` | The same question now returns 20 minutes with a different generation ID. |
| `report.json` | Both `stale_vector` and `stale_bm25` equal zero. |

For the [bilingual check](../../rag/README.md#english-and-chinese-retrieval), keep [the English policy](bilingual/session-policy.html) in place. The runner copies it into a temporary corpus.

## Query the original baseline

For a governed query against the checkout's published baseline, run:

```bash
npm run cli -- --dir . invoke rag_query '{"question":"What is the validity period of a login session in minutes?","mode":"hybrid","top_k":5}'
npm run cli -- --dir . invoke rag_query '{"question":"会话的有效期是多少分钟？","mode":"bm25","no_llm":true,"top_k":3}'
```

Each invocation prints a trace ID. Use `npm run cli -- audit --trace-id <id>` to inspect the permission decision and execution status.
