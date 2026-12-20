"""Query the RAG backend and optionally generate a cited answer.

hybrid (default) retrieves candidate_k BGE and BM25 hits per retriever, then
returns the top_k after reciprocal rank fusion. vector and bm25 run independently.

Examples:
  python query.py --question "会话的有效期是多少分钟？"
  python query.py -q "embo-01 的维度" --mode bm25 --top-k 3
  python query.py -q "..." --no-llm          # Retrieval only
  python query.py -q "..." --doc-type code   # Filter by metadata
  python query.py -q "..." --json            # Machine-readable answer and citations

--json writes a single object to stdout with question, mode, top_k, answer
(null when generation is skipped or fails), and llm_error (null on success).
The index in each citations[] entry identifies its numbered reference in the
answer. Entries also include file, heading, score, and snippet.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from llama_index.core.vector_stores import MetadataFilter, MetadataFilters

from rag.answer import assemble, build_prompt, label
from rag.config import DEFAULT_STORE
from rag.hybrid import BM25Retriever, hybrid_retrieve
from rag.store import load_pair


def retrieve(index, bm25: BM25Retriever, args):
    filters = None
    if args.doc_type:
        filters = MetadataFilters(
            filters=[MetadataFilter(key="doc_type", value=args.doc_type)])
    if args.mode == "vector":
        return index.as_retriever(similarity_top_k=args.top_k,
                                  filters=filters).retrieve(args.question)
    if args.mode == "bm25":
        return bm25.retrieve(args.question, args.top_k, args.doc_type)
    weights = None
    if args.weights:
        weights = [float(x) for x in args.weights.split(",")]
    return hybrid_retrieve(index, bm25, args.question, top_k=args.top_k,
                           candidate_k=args.candidate_k, weights=weights,
                           filters=filters, doc_type=args.doc_type)


def main() -> None:
    ap = argparse.ArgumentParser(description="Query the BGE and BM25 indexes")
    ap.add_argument("--question", "-q", required=True, help="Question to retrieve evidence for")
    ap.add_argument("--store", type=Path, default=DEFAULT_STORE,
                    help=f"Index directory built by ingest.py (default: {DEFAULT_STORE})")
    ap.add_argument("--mode", choices=["hybrid", "vector", "bm25"],
                    default="hybrid", help="Retrieval mode (default: hybrid)")
    ap.add_argument("--top-k", type=int, default=5, help="Maximum passages to return (default: 5)")
    ap.add_argument("--candidate-k", type=int, default=20,
                    help="Candidates per retriever in hybrid mode (default: 20)")
    ap.add_argument("--weights", type=str, default="",
                    help="Vector and BM25 RRF weights, e.g. 0.7,0.3 (default: equal)")
    ap.add_argument("--doc-type", type=str, default="",
                    help="Filter by document type")
    ap.add_argument("--no-llm", action="store_true",
                    help="Retrieve evidence without generating an answer")
    ap.add_argument("--show-evidence", action="store_true",
                    help="Show passage text alongside source information")
    ap.add_argument("--json", action="store_true", dest="as_json",
                    help="Print the answer and source citations as JSON")
    args = ap.parse_args()

    try:
        index, bm25 = load_pair(args.store)
    except (OSError, ValueError, KeyError) as exc:
        if args.as_json:
            print(json.dumps({"question": args.question, "answer": None, "citations": [], "error": str(exc)}))
            sys.exit(1)
        sys.exit(str(exc))

    hits = retrieve(index, bm25, args)
    if not hits:
        if args.as_json:
            print(json.dumps({"question": args.question, "mode": args.mode, "top_k": args.top_k,
                              "answer": None, "llm_error": None, "citations": [], "error": "No evidence retrieved."},
                             ensure_ascii=False))
            sys.exit(0)
        sys.exit("No evidence retrieved.")

    if args.as_json:
        payload = {
            "question": args.question,
            "mode": args.mode,
            "top_k": args.top_k,
            "answer": None,
            "llm_error": None,
            "citations": [
                {
                    "index": i,
                    "file": hit.node.metadata.get("file_path", "?"),
                    "heading": hit.node.metadata.get("heading") or "(正文)",
                    "score": round(float(hit.score), 4),
                    "snippet": hit.node.text.strip()[:300],
                }
                for i, hit in enumerate(hits, 1)
            ],
        }
        payload["retrieved"] = payload["citations"]
        if not args.no_llm:
            prompt = build_prompt(args.question, assemble(hits))
            try:
                from rag.llm import ask, build_llm

                answer = ask(build_llm(), prompt)
            except Exception as exc:  # Keep retrieved evidence while excluding the provider's raw response from the audit.
                payload["llm_error"] = f"Generation provider unavailable ({type(exc).__name__})"
            else:
                refs = {int(i) for i in re.findall(r"\[(\d+)\]", answer)}
                if not refs or not refs.issubset(range(1, len(hits) + 1)):
                    payload["error"] = "Answer has missing or out-of-range citations"
                    print(json.dumps(payload, ensure_ascii=False))
                    sys.exit(1)
                payload["citations"] = [item for item in payload["retrieved"] if item["index"] in refs]
                payload["answer"] = answer
        print(json.dumps(payload, ensure_ascii=False))
        return

    print("=" * 80)
    print(f"Question: {args.question}  |  Mode: {args.mode}  |  top_k: {args.top_k}")
    print("=" * 80)
    print("Retrieved evidence:")
    for i, hit in enumerate(hits, 1):
        print(f"  [{i}] {label(hit)}  score={hit.score:.4f}")
        if args.show_evidence:
            text = hit.node.text.strip().replace("\n", "\n      ")
            print(f"      {text[:300]}")

    if args.no_llm:
        return

    context = assemble(hits)
    prompt = build_prompt(args.question, context)
    print("\n" + "=" * 80)
    print("Generated answer (MiniMax):")
    print("=" * 80)
    try:
        from rag.llm import ask, build_llm

        llm = build_llm()
        print(ask(llm, prompt))
    except Exception as exc:
        print(f"[Generation failed; retrieved evidence is available] {exc!r}")
        print("Use --no-llm for retrieval only, or check MINIMAX_CN_API_KEY in ~/.hermes/.env.")


if __name__ == "__main__":
    main()
