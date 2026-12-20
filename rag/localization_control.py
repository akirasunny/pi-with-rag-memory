"""Capture bilingual rankings on a temporary index built from the Phase 4.1 corpus tree."""
import argparse
import io
import json
import subprocess
import tarfile
import tempfile
from importlib.metadata import version
from pathlib import Path
from types import SimpleNamespace

from query import retrieve
from rag.config import EMBED_MODEL, ROOT
from rag.docload import load_all
from rag.store import chunk_documents, load_pair, publish

PRD = ROOT.parent / "prd"


def capture(store, corpus, controls, baseline):
    nodes = chunk_documents(load_all(corpus), chunk_size=384, overlap=0)
    manifest = publish(nodes, store)
    index, bm25 = load_pair(store)
    if bm25.tokenizer_version != baseline["stores"]["rebuilt"]["tokenizer_version"]:
        raise ValueError("BM25 tokenizer differs from the Phase 0 rebuilt control")

    evidence = {}
    for fact, expected in controls["facts"].items():
        ids = set()
        for passage in expected["evidence"]:
            matches = [n.node_id for n in bm25.nodes if n.metadata["file_path"] == passage["file"]
                       and passage["text"] in n.text]
            if not matches:
                raise ValueError(f"Missing control passage for {fact}: {passage['file']}")
            ids.update(matches)
        evidence[fact] = sorted(ids)

    queries = []
    for pair in controls["pairs"]:
        for language in ("en", "zh"):
            question = pair[language]
            rankings = {}
            for mode in ("vector", "bm25", "hybrid"):
                args = SimpleNamespace(question=question, mode=mode, doc_type=None,
                                       top_k=5, candidate_k=20, weights="1,1")
                hits = retrieve(index, bm25, args)
                if len({hit.node.node_id for hit in hits}) != args.top_k:
                    raise ValueError(f"Incomplete ranking for {pair['id']}/{language}/{mode}")
                rankings[mode] = [{"node_id": h.node.node_id, "score": float(h.score)} for h in hits]
            queries.append(dict(pair=pair["id"], language=language, question=question, rankings=rankings))

    return dict(corpus_tree=controls["corpus_tree"], index=manifest, chunk_size=384, chunk_overlap=0,
                tokenizer_version=bm25.tokenizer_version, doc_type=None, top_k=5, candidate_k=20,
                rrf_k=60, weights=[1, 1], generation_enabled=False,
                versions={pkg: version(pkg) for pkg in baseline["versions"]},
                chunks={n.node_id: {"file": n.metadata["file_path"], "heading": n.metadata["heading"]}
                        for n in bm25.nodes}, evidence_node_ids=evidence, queries=queries)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    controls = json.loads((PRD / "localization-query-pairs.json").read_text())
    baseline = json.loads((PRD / "localization-retrieval-baseline.json").read_text())
    if EMBED_MODEL != baseline["model"] or controls["corpus_tree"] != baseline["corpus_tree"]:
        raise ValueError("Use the Phase 0 embedding model and corpus tree")
    with tempfile.TemporaryDirectory(prefix="pi-rag-query-control-") as temp:
        corpus = Path(temp) / "corpus"
        archive = subprocess.check_output(["git", "archive", controls["corpus_tree"]], cwd=ROOT.parent)
        with tarfile.open(fileobj=io.BytesIO(archive)) as files:
            files.extractall(corpus, filter="data")
        report = capture(Path(temp) / "store", corpus, controls, baseline)
    args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n")


if __name__ == "__main__":
    main()
