"""Compare three retrieval rankings on one generation and check citations for the login session lifetime."""
import argparse
import json
import re
from html import escape
from pathlib import Path

from llama_index.core.vector_stores import MetadataFilter, MetadataFilters

from rag.answer import assemble
from rag.config import DEFAULT_STORE, LLM_MODEL
from rag.hybrid import rrf_fuse
from rag.llm import ask, build_llm
from rag.store import active_generation, reload_pair

QUESTION = "What is the validity period of a login session in minutes?"


def evidence(hits):
    return [dict(rank=i, file=h.node.metadata["file_path"], heading=h.node.metadata.get("heading") or "(正文)",
                 score=round(float(h.score), 5), snippet=h.node.text.strip()[:300])
            for i, h in enumerate(hits, 1)]


def check_answer(answer, hits):
    # Require one duration and verify each citation against the implementation constant or current login
    # policy.
    match = re.fullmatch(r"The login session is valid for (\d+) minutes\.\s*((?:\[\d+\]\s*)+)\.?", answer)
    if not match:
        raise ValueError("Expected one login duration and numbered evidence")
    minutes = int(match[1])
    citations = []
    for rank in dict.fromkeys(map(int, re.findall(r"\[(\d+)\]", match[2]))):
        if not 1 <= rank <= len(hits):
            raise ValueError(f"Unmatched citation [{rank}]")
        row = evidence([hits[rank - 1]])[0]
        patterns = {
            "app/session.py": rf"^SESSION_TTL_SECONDS\s*=\s*{minutes}\s*\*\s*60\s*#.*登录会话",
            "docs/session-rules.md": rf"登录会话有效期为\s*{minutes}\s*分钟",
        }
        pattern = patterns.get(row["file"])
        support = re.search(pattern, hits[rank - 1].node.text, re.M) if pattern else None
        if not support:
            raise ValueError(f"Unsupported duration at [{rank}] {row['file']}")
        citations.append(dict(index=rank, file=row["file"], heading=row["heading"], quote=support[0]))
    return minutes, citations


def render(report):
    def txt(value):
        return escape(str(value))
    columns = []
    for mode, rows in report["rankings"].items():
        cards = []
        for r in rows:
            snippet = " ".join(r["snippet"].split())
            cards.append(f'<li><b>{txt(r["file"])}</b> · {r["score"]:.5f}<br>{txt(r["heading"])}'
                         f'<br><small>{txt(snippet[:85])}</small></li>')
        columns.append(f'<section><h2>{txt(mode)}</h2><ol>{"".join(cards)}</ol></section>')
    refs = "".join(f'<p>[{r["index"]}] {txt(r["file"])} · {txt(r["quote"])}</p>' for r in report["citations"])
    return ('<meta charset="utf-8"><style>body{font:17px system-ui;color:#173142;margin:28px}main{display:flex;gap:18px}'
            'section{flex:1;min-width:0;background:#f0f5f6;padding:12px}li{margin-bottom:10px;overflow-wrap:anywhere}'
            'ol{padding-left:30px}li:nth-child(-n+3)::marker{font-weight:bold;color:#006755}small{color:#425868}'
            'h1{font-size:27px}h2{font-size:20px}</style>'
            f'<h1>{txt(report["question"])}</h1><p>Generation {txt(report["generation"])} · {txt(report["model"])}</p>'
            f'<main>{"".join(columns)}</main><h2>{txt(report["answer"])}</h2>{refs}')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--store", type=Path, default=DEFAULT_STORE)
    parser.add_argument("--doc-type", choices=["doc", "code", "web", "pdf", "table"])
    parser.add_argument("--html", type=Path)
    args = parser.parse_args()
    directory, manifest = active_generation(args.store)
    index, keyword = reload_pair(directory, manifest)
    filters = MetadataFilters(filters=[MetadataFilter(key="doc_type", value=args.doc_type)]) if args.doc_type else None
    vector = index.as_retriever(similarity_top_k=20, filters=filters).retrieve(QUESTION)
    bm25 = keyword.retrieve(QUESTION, 20, args.doc_type)
    hybrid = rrf_fuse([vector, bm25], 5)
    authoritative = [i for i, hit in enumerate(hybrid, 1)
                     if hit.node.metadata["file_path"] in {"app/session.py", "docs/session-rules.md"}]
    prompt = (f"{QUESTION}\nUse only current login implementation or login policy evidence below. "
              f"The candidate citation numbers for those sources are {authoritative}. Cite only passages that state the duration. "
              "Answer exactly: The login session is valid for N minutes. [i] "
              "Replace N and i from the evidence. Append further supporting [i] references only if applicable.\n"
              + assemble(hybrid))
    answer = ask(build_llm(), prompt).strip()
    minutes, citations = check_answer(answer, hybrid)
    report = dict(question=QUESTION, generation=manifest["generation"], model=LLM_MODEL,
                  rankings={"Vector": evidence(vector[:5]), "BM25": evidence(bm25[:5]), "RRF": evidence(hybrid)},
                  answer=answer, minutes=minutes, citations=citations)
    if args.html:
        args.html.write_text(render(report))
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
