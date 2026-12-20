"""Verify governed English and Chinese queries and cross-language evidence on the same index generation."""
import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from compare import QUESTION, evidence
from rag.config import DEFAULT_CORPUS, EMBED_MODEL, LLM_MODEL, ROOT
from rag.hybrid import rrf_fuse
from rag.store import active_generation, reload_pair

QUESTIONS = {"en": QUESTION, "zh": "登录会话的有效期是多少分钟？"}
CN = "docs/session-rules.md"
EN = "web/session-policy.html"


def governed(question, language, minutes, corpus, store, doc_type=None):
    args = {"question": question, "top_k": 5}
    if doc_type:
        args["doc_type"] = doc_type
    output = subprocess.check_output(
        ["node", "--import", "tsx", "src/cli.ts", "--dir", ".", "invoke", "rag_query",
         json.dumps(args, ensure_ascii=False)], cwd=ROOT.parent, text=True,
        env={**os.environ, "RAG_STORE_DIR": str(store)})
    if not output.startswith("OK · OK"):
        raise RuntimeError(output)
    answer = output.split("Answer:\n")[1].split("\nCited sources:")[0].strip()
    pattern = rf"\b{minutes}\s+minutes?\b" if language == "en" else rf"{minutes}\s*分钟"
    if not re.search(pattern, answer, re.I) or (language == "en" and re.search(r"[\u4e00-\u9fff]", answer)):
        raise ValueError(f"Unexpected {language} answer: {answer}")
    cited = []
    for match in re.finditer(r"^\[(\d+)\] (.+?) § (.+?) \(score [^)]+\)\n    (.*?)(?=\n\[\d+\] |\nInspect this call with audit|\Z)",
                             output, re.M | re.S):
        number, file, heading, snippet = match.groups()
        required_file = {"doc": CN, "web": EN}.get(doc_type)
        assert file in {CN, EN} and (not required_file or file == required_file)
        passage = re.search(rf"{minutes}\s*(?:分钟|minutes)", snippet, re.I)
        assert passage and passage[0] in (corpus / file).read_text(), (file, snippet)
        cited.append(dict(index=int(number), file=file, heading=heading, snippet=snippet.strip()))
    assert cited and {c["index"] for c in cited} == set(map(int, re.findall(r"\[(\d+)\]", answer)))
    return dict(answer=answer, citations=cited, trace=re.search(r"trace=([\w-]+)", output)[1])


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    report = dict(embedding_model=EMBED_MODEL, answer_model=LLM_MODEL, generations=[])
    with tempfile.TemporaryDirectory(prefix="rag-bilingual-") as temp:
        corpus, store = Path(temp) / "corpus", Path(temp) / "store"
        for name, src in [(CN, DEFAULT_CORPUS / CN), (EN, ROOT.parent / "demos/rag/bilingual/session-policy.html")]:
            path = corpus / name
            path.parent.mkdir(parents=True)
            shutil.copyfile(src, path)
        for minutes in (30, 20):
            if minutes == 20:
                for name, unit in [(CN, "分钟"), (EN, "minutes")]:
                    path = corpus / name
                    path.write_text(path.read_text().replace("30 " + unit, "20 " + unit))
            subprocess.run([sys.executable, str(ROOT / "ingest.py"), "--corpus", str(corpus),
                            "--store", str(store), "--overwrite"], check=True)
            directory, manifest = active_generation(store)
            index, bm25 = reload_pair(directory, manifest)
            stage = dict(generation=manifest["generation"], minutes=minutes, queries={})
            for lang, question in QUESTIONS.items():
                vec = index.as_retriever(similarity_top_k=20).retrieve(question)
                lex = bm25.retrieve(question, 20)
                rankings = {k: evidence(v[:5]) for k, v in
                            [("vector", vec), ("bm25", lex), ("rrf", rrf_fuse([vec, lex]))]}
                assert all(len(rows) == 5 for rows in rankings.values())
                stage["queries"][lang] = dict(question=question, rankings=rankings,
                    mixed=governed(question, lang, minutes, corpus, store),
                    cross_language=governed(question, lang, minutes, corpus, store, "doc" if lang == "en" else "web"))
            report["generations"].append(stage)
            args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n")
            print(f"Verified {minutes} minutes: {manifest['generation']}", flush=True)


if __name__ == "__main__":
    main()
