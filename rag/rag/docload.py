"""Load Markdown, Python, HTML, CSV, and PDF into LlamaIndex documents."""

from __future__ import annotations

import csv
import io
import re
from pathlib import Path
from typing import List

from llama_index.core import Document

EXT_TO_TYPE = {
    ".md": "doc",
    ".py": "code",
    ".html": "web",
    ".csv": "table",
    ".pdf": "pdf",
}


def _rel(path: Path, corpus: Path) -> str:
    """Identify sources by corpus-relative path so citations resolve to files."""
    return str(path.relative_to(corpus))


# Text cleanup

def clean_text(text: str) -> str:
    """Remove page markers, excess blank lines, trailing whitespace, and full-width spaces."""
    text = re.sub(r"<!--\s*page\s*\d+\s*-->", "", text)
    text = text.replace("\u3000", " ")
    lines = [line.rstrip() for line in text.splitlines()]
    text = "\n".join(lines)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


# Format-specific parsers

def parse_front_matter(text: str) -> tuple[dict, str]:
    """Extract YAML front matter as metadata and remove it from the Markdown body."""
    if not text.startswith("---"):
        return {}, text
    parts = text.split("\n")
    if len(parts) < 2:
        return {}, text
    end = None
    for i in range(1, len(parts)):
        if parts[i].strip() == "---":
            end = i
            break
    if end is None:
        return {}, text
    meta: dict = {}
    for line in parts[1:end]:
        if ":" not in line:
            continue
        key, value = line.split(":", 1)
        meta[key.strip()] = value.strip()
    body = "\n".join(parts[end + 1:]).lstrip("\n")
    return meta, body


def load_html(path: Path) -> str:
    """Extract HTML text while preserving the heading hierarchy."""
    from bs4 import BeautifulSoup

    soup = BeautifulSoup(path.read_text(encoding="utf-8"), "lxml")
    lines = []
    for tag in soup.find_all(["h1", "h2", "h3", "p", "li"]):
        text = tag.get_text(" ", strip=True)
        if not text:
            continue
        if tag.name.startswith("h"):
            lines.append(f"{'#' * int(tag.name[1])} {text}")
        else:
            lines.append(text)
    return "\n\n".join(lines)


def load_table(path: Path) -> str:
    """Render each CSV row as a sentence with its column names."""
    rows = list(csv.DictReader(io.StringIO(path.read_text(encoding="utf-8"))))
    out = []
    for row in rows:
        cells = "；".join(f"{k}是{v}" for k, v in row.items() if v)
        out.append(cells + "。")
    return "\n".join(out)


# Document loading

def load_all(corpus: Path) -> List[Document]:
    """Recursively load supported files as documents with metadata."""
    docs: List[Document] = []
    for path in sorted(corpus.rglob("*")):
        if path.suffix not in EXT_TO_TYPE or path.name.startswith("."):
            continue
        base = {
            "file_path": _rel(path, corpus),
            "doc_type": EXT_TO_TYPE[path.suffix],
            "source": path.suffix.lstrip("."),
        }
        if path.suffix in {".md", ".py"}:
            meta, body = parse_front_matter(path.read_text(encoding="utf-8"))
            # Use scalar metadata so the vector store can index and filter it.
            docs.append(Document(text=body, metadata={**base, **meta},
                                 id_=base["file_path"]))
        elif path.suffix == ".html":
            text = load_html(path)
            docs.append(Document(text=clean_text(text), metadata=base,
                                 id_=base["file_path"]))
        elif path.suffix == ".csv":
            text = load_table(path)
            docs.append(Document(text=clean_text(text), metadata=base,
                                 id_=base["file_path"]))
        elif path.suffix == ".pdf":
            from pypdf import PdfReader

            for number, page in enumerate(PdfReader(path).pages, 1):
                text = clean_text(page.extract_text() or "")
                if text.strip():
                    docs.append(Document(text=text, metadata={**base, "page": number},
                                         id_=f"{base['file_path']}#page={number}"))
    return docs
