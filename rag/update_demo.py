"""Verify paired index updates on a corpus copy when the login lifetime changes from 30 to 20 minutes."""
import argparse
import hashlib
import json
import re
import shutil
import subprocess
import sys
import tempfile
from html import escape
from pathlib import Path

from pypdf import PdfReader

from rag.config import DEFAULT_CORPUS, ROOT
from rag.store import active_generation, reload_pair

CHANGES = {
    "app/session.py": ("30 * 60", "20 * 60", 1),
    "docs/session-rules.md": ("30 分钟", "20 分钟", 3),
    "docs/faq.md": ("30 分钟", "20 分钟", 1),
    "docs/testing-guide.md": ("30 分钟", "20 分钟", 1),
    "docs/payment-session.md": ("登录会话 30 分钟", "登录会话 20 分钟", 1),
    "tables/session-matrix.csv": ("login_demo,登录会话,30 分钟", "login_demo,登录会话,20 分钟", 1),
}


def replace_exact(text, before, after, count):
    if text.count(before) != count:
        raise ValueError(f"Unexpected source contents for {before!r}")
    return text.replace(before, after)


def revise(corpus, archive):
    for name, change in CHANGES.items():
        path = corpus / name
        path.write_text(replace_exact(path.read_text(), *change))
    # Archive the versioned PDF draft and derive the corrected edition from its text.
    pdf = corpus / "pdf/PRD-login-2.5.0.pdf"
    pages = [page.extract_text() for page in PdfReader(pdf).pages]
    corrected = replace_exact("\n\n".join(pages), "30 分钟", "20 分钟", 1)
    revision = "docs/logout-prd-revised.md"
    (corpus / revision).write_text("# 登录退出需求（修订版）\n\n" + corrected)
    archived = []
    for path in [*sorted((corpus / "history").glob("*")), *sorted((corpus / "web").glob("release-notes-*")), pdf]:
        relative = path.relative_to(corpus)
        destination = archive / relative
        destination.parent.mkdir(parents=True, exist_ok=True)
        path.rename(destination)
        archived.append(str(relative))
    return revision, archived


def snapshot(store):
    directory, manifest = active_generation(store)
    vector, keyword = reload_pair(directory, manifest)
    nodes = {n.id_: n for n in keyword.nodes}
    vector_ids = set(vector.vector_store.data.embedding_dict)
    vector_hashes = {hashlib.sha256(vector.docstore.get_node(i).text.encode()).hexdigest() for i in vector_ids}
    keyword_hashes = {hashlib.sha256(n.text.encode()).hexdigest() for n in nodes.values()}
    assert vector_hashes == keyword_hashes
    return manifest, vector_hashes, keyword_hashes, nodes


def run(root, name, *args):
    return subprocess.check_output([sys.executable, str(ROOT / name), *map(str, args)], cwd=root, text=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--html", type=Path)
    parser.add_argument("--evidence-dir", type=Path, help="Save index build and baseline comparison evidence from this run")
    args = parser.parse_args()
    if args.evidence_dir:
        args.evidence_dir = args.evidence_dir.resolve()
        args.evidence_dir.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="rag-ttl-update-") as tmp:
        root = Path(tmp)
        corpus, store = root / "corpus", root / "storage"
        shutil.copytree(DEFAULT_CORPUS, corpus)
        build_output = run(root, "ingest.py", "--corpus", corpus, "--store", store)
        compare_args = []
        if args.evidence_dir:
            receipt = "$ python rag/ingest.py --corpus " + str(corpus) + " --store " + str(store)
            (args.evidence_dir / "01.html").write_text('<meta charset="utf-8"><style>body{margin:40px;font:20px system-ui}pre{font:18px/1.45 monospace;white-space:pre-wrap;overflow-wrap:anywhere}</style><h1>Index construction</h1><pre>' + escape(receipt + "\n" + build_output) + '</pre>')
            compare_args = ["--html", args.evidence_dir / "02.html"]
        before, old_hashes, _, old_nodes = snapshot(store)
        baseline = json.loads(run(root, "compare.py", "--store", store, *compare_args))
        assert baseline["minutes"] == 30 and baseline["generation"] == before["generation"]
        revision, archived = revise(corpus, root / "archive")
        run(root, "ingest.py", "--corpus", corpus, "--store", store, "--overwrite")
        after, vector_hashes, bm25_hashes, new_nodes = snapshot(store)
        # Identify superseded fingerprints from the source nodes and check each persisted index
        # independently.
        from rag.docload import load_all
        from rag.store import chunk_documents
        expected = chunk_documents(load_all(corpus))
        expected_hashes = {n.metadata["content_sha256"] for n in expected}
        removed = old_hashes - expected_hashes
        assert removed and vector_hashes == bm25_hashes == expected_hashes
        assert {n.id_ for n in expected} == set(new_nodes)
        assert not any(re.search(r"(?<!\d)30\s*(?:分钟|\*\s*60)", n.text) for n in new_nodes.values())
        updated = json.loads(run(root, "compare.py", "--store", store))
        assert updated["question"] == baseline["question"] and updated["minutes"] == 20
        assert updated["generation"] == after["generation"] != before["generation"]
        for rows in updated["rankings"].values():
            assert len(rows) == 5 and all(row["file"] not in archived for row in rows)
        superseded = [dict(file=n.metadata["file_path"], fingerprint=n.metadata["content_sha256"])
                      for n in old_nodes.values() if n.metadata["content_sha256"] in removed]
        report = dict(baseline=baseline, updated=updated, changed=[*CHANGES, revision], archived=archived,
                      superseded=superseded, stale_vector=len(removed & vector_hashes),
                      stale_bm25=len(removed & bm25_hashes), updated_nodes=len(new_nodes))
        if args.html:
            refs = "\n".join(f"[{c['index']}] {c['file']} · {c['heading']}\n{c['quote']}" for c in updated["citations"])
            text = (f"{updated['question']}\n\nBefore · {baseline['generation']}\n{baseline['answer']}\n\n"
                    f"After · {after['generation']} · {updated['model']}\n{updated['answer']}\n\n{refs}\n\n"
                    f"Superseded fingerprints: {len(removed)}\nRemaining in vector: {report['stale_vector']}\n"
                    f"Remaining in BM25: {report['stale_bm25']}\nUpdated nodes in each index: {len(new_nodes)}")
            args.html.write_text('<meta charset="utf-8"><style>body{margin:44px;font:22px system-ui;color:#173142}'
                                 'pre{padding:24px;background:#eff5f6;white-space:pre-wrap;font:20px/1.6 monospace}'
                                 '</style><h1>Login session policy update</h1><pre>' + escape(text) + '</pre>')
        print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
