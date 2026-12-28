# RAG baseline

Run from the checkout root. The final command also requires Node 22.19+ and `npm ci`. The backend uses a separate Python environment from the approval service. Initial ingestion needs network access for the FastEmbed model and tokenizer assets.

```bash
python3 -m venv rag/.venv
rag/.venv/bin/python -m pip install -r rag/requirements.txt
rag/.venv/bin/python -m pip check
rag/.venv/bin/python rag/ingest.py
question='What is the validity period of a login session in minutes?'
rag/.venv/bin/python rag/query.py --no-llm --json --mode hybrid -q "$question"
node --import tsx src/cli.ts --dir . invoke rag_query '{"question":"What is the validity period of a login session in minutes?","mode":"hybrid","top_k":5,"no_llm":true}'
```

The default embedding model is `BAAI/bge-small-zh-v1.5`. To switch, export `RAG_EMBED_MODEL` with a supported FastEmbed model ID, rebuild with `rag/ingest.py --overwrite`, and keep the same setting for every query (including the agent CLI). For experiments, pass the same separate `--store` path to both Python scripts. FastEmbed supplies the model's actual vector dimensions. Reload checks the stored model ID, vector dimensions, and shared node IDs. The project-local model cache, Python environment, and default index directory are Git-ignored.

The examples above return source passages without generating an answer. Remove `--no-llm` or `"no_llm":true` to enable generation. Generation defaults to live-tested `MiniMax-M4`; override it independently with `RAG_LLM_MODEL`. The original fixture model returned HTTP 404 (retired). Generation uses the MiniMax configuration in `rag/config.py` (relative to this README) and reads `MINIMAX_CN_API_KEY` from `~/.hermes/.env`. For retrieval diagnostics, select `vector`, `bm25`, or `hybrid`. The query runs from the same corpus and persisted nodes used by the agent tool.

### Verified model-switch example

```bash
export RAG_EMBED_MODEL=sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2
rag/.venv/bin/python rag/ingest.py --overwrite --store rag/.cache/multilingual-index
HF_HUB_OFFLINE=1 rag/.venv/bin/python rag/query.py --store rag/.cache/multilingual-index --no-llm --json -q 'What is the validity period of a login session in minutes?'
unset RAG_EMBED_MODEL
```

The second command uses cached weights and a separate 384-dimensional index. Leave the override unset when querying the baseline 512-dimensional store.

### Published index layout

Ingestion writes each generation to its own directory under `storage/generations/`. The directory contains the LlamaIndex files, a fitted BM25 index with its nodes, and the model/count/dimension manifest. Only after reloading and verifying the pair does ingestion atomically replace `storage/CURRENT`. Readers resolve that pointer once per query. Previous generations remain available to readers that already opened them. For a Phase 1 flat store, run `rag/.venv/bin/python rag/ingest.py --overwrite` once to publish the first paired generation.

Look for `Reload verified` with matching vector and BM25 counts and identical node IDs. With the supplied corpus and default settings, the build produced 36 nodes. The hybrid query should return citations including `app/session.py` and `docs/session-rules.md`.

The following comparison, policy update and bilingual checks require live MiniMax access. `HF_HUB_OFFLINE=1` uses cached embedding assets and still allows requests to MiniMax.

### Compare the three retrievers

```bash
HF_HUB_OFFLINE=1 rag/.venv/bin/python rag/compare.py --html /tmp/pi-rag-phase3.html > /tmp/pi-rag-phase3.json
```

This loads the active generation once, ranks the same question with the same document-type filter (optional `--doc-type`), and sends only the five hybrid hits to the live generation provider. The assignment-specific checker accepts a single duration with supporting citations to the login implementation or policy. Open `/tmp/pi-rag-phase3.html` to compare the three rankings. In `/tmp/pi-rag-phase3.json`, expect `minutes` to equal 30 and `citations` to contain supporting passages.

### Verify a policy update

```bash
HF_HUB_OFFLINE=1 rag/.venv/bin/python rag/update_demo.py --html /tmp/pi-rag-phase4.html > /tmp/pi-rag-phase4.json
```

With the embedding weights cached and the live MiniMax provider configured, this builds a 30-minute baseline in a temporary directory and queries it. The demo then edits the copied corpus, publishes a 20-minute generation to the same temporary store, and queries it in a fresh process. It archives dated history, release notes, and the versioned PDF outside the current corpus. A corrected Markdown edition preserves the PDF's requirements and updates its login TTL reference. The CSV edit targets only the login row.

The report includes both live answers, all three rankings for each generation, revised and archived source paths, and superseded fingerprints checked against the persisted vector and BM25 nodes. The default store and the original corpus remain available for reproducing the baseline.

Check `/tmp/pi-rag-phase4.json` for `baseline.minutes = 30`, `updated.minutes = 20` and zero stale nodes in both indexes. The [retrieval demo](../demos/rag/README.md) generates HTML for all three steps.

### English and Chinese retrieval

Use `RAG_EMBED_MODEL=sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2` for a mixed-language index. Use the same model and store during ingestion and querying. `RAG_STORE_DIR` selects the published store for both Python and the agent's `rag_query` subprocess. Give it an absolute path when the agent workspace and shell working directory differ. BM25 indexes Chinese terms with jieba and English words case-insensitively. It also indexes identifiers such as `SESSION_TTL_SECONDS` both whole and by component. Rebuild to use the new tokenizer; existing indexes retain their original query tokenization.

The bilingual acceptance runner takes the Chinese login policy and an English policy fixture, publishes a 30-minute generation, then revises both sources to 20 minutes. At each stage it queries in both languages against all sources and repeats with only opposite-language sources eligible. Each answer goes through the governed CLI. The report includes three top-five rankings per language, model names, generation IDs, trace IDs, answers, and original-language citations.

```bash
RAG_EMBED_MODEL=sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2 \
  rag/.venv/bin/python rag/bilingual_demo.py --output /tmp/rag-bilingual.json
```

This uses a temporary index and calls the configured answer provider eight times. Initial use can download the multilingual embedding model; when its weights are cached, set `HF_HUB_OFFLINE=1`.

Expect `Verified 30 minutes` followed by `Verified 20 minutes`. Inspect `/tmp/rag-bilingual.json` for both generations and their citations.
