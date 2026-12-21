"""Persist and reload a LlamaIndex SimpleVectorStore.

ingest.py writes JSON locally. query.py opens the same directory without a
separate vector database service.
"""

from __future__ import annotations

import hashlib
import json
import shutil
from collections import Counter
from uuid import UUID, uuid4
from pathlib import Path
from typing import List

from llama_index.core import (
    Settings,
    StorageContext,
    VectorStoreIndex,
    load_index_from_storage,
)
from llama_index.core.node_parser import (
    MarkdownNodeParser,
    SentenceSplitter,
)
from llama_index.core.schema import TextNode
from llama_index.core.vector_stores import SimpleVectorStore

from .config import EMBED_MODEL
from .hybrid import load_bm25, save_bm25
from .local_embed import LocalEmbedding

BM25_FILE = "bm25.pkl"


def get_embedding() -> LocalEmbedding:
    return LocalEmbedding(model_name=EMBED_MODEL)


# Chunk Markdown by heading and keep each code file in one node.

def _heading_of(text: str, header_path: str) -> str:
    """Combine the parent heading path with the heading on the first line."""
    import re

    first = text.strip().splitlines()[0] if text.strip() else ""
    m = re.match(r"^#{1,6}\s+(.*)$", first)
    own = m.group(1).strip() if m else ""
    parents = header_path.strip("/").replace("/", " > ")
    if parents and own:
        return f"{parents} > {own}"
    return own or parents


def _decorate(node: TextNode, doc) -> TextNode:
    header = node.metadata.get("header_path", "") or ""
    node.metadata = {
        **doc.metadata,
        "heading": _heading_of(node.text, header),
        "header_path": header,
    }
    if "page" in doc.metadata:
        node.metadata["heading"] = f"p. {doc.metadata['page']} {node.metadata['heading']}".strip()
    return node


def chunk_documents(docs, chunk_size: int = 384, overlap: int = 0) -> List[TextNode]:
    """Split Markdown by heading and keep each code file in one node."""
    parser = MarkdownNodeParser()
    inner = SentenceSplitter(chunk_size=chunk_size, chunk_overlap=overlap)
    nodes: List[TextNode] = []
    for doc in docs:
        if doc.metadata.get("doc_type") == "code":
            nodes.append(TextNode(
                text=doc.text,
                metadata={**doc.metadata, "heading": "(整文件)"},
            ))
            continue
        for node in parser.get_nodes_from_documents([doc]):
            for sub in inner.get_nodes_from_documents([node]) or [node]:
                nodes.append(_decorate(sub, doc))
    occurrences = Counter()
    for node in nodes:
        digest = hashlib.sha256(node.text.encode()).hexdigest()
        source = (node.metadata["file_path"], node.metadata.get("page"), node.metadata["heading"], digest)
        occurrences[source] += 1
        identity = json.dumps([*source, occurrences[source]], ensure_ascii=False)
        node.id_ = hashlib.sha256(identity.encode()).hexdigest()
        node.metadata["content_sha256"] = digest
        node.excluded_embed_metadata_keys.append("content_sha256")
        node.excluded_llm_metadata_keys.append("content_sha256")
    return nodes


# Build and load indexes

def build_and_save(nodes: List[TextNode], store_dir: Path,
                   overwrite: bool = True) -> VectorStoreIndex:
    """Embed nodes with BGE and persist the SimpleVectorStore in store_dir. BM25 uses the same nodes."""
    if store_dir.exists() and not overwrite:
        raise RuntimeError(f"Index directory already exists: {store_dir}. Use --overwrite to rebuild.")
    embed_model = get_embedding()
    Settings.embed_model = embed_model
    store = SimpleVectorStore()
    index = VectorStoreIndex(
        nodes,
        storage_context=StorageContext.from_defaults(vector_store=store),
        embed_model=embed_model,
        show_progress=True,
    )
    store_dir.mkdir(parents=True, exist_ok=True)
    # Persist the complete storage context, including the vector store and docstore.
    index.storage_context.persist(str(store_dir))
    return index


def load_index(store_dir: Path) -> VectorStoreIndex:
    """Load the stored index and vectors without re-embedding documents."""
    embed_model = get_embedding()
    Settings.embed_model = embed_model
    ctx = StorageContext.from_defaults(persist_dir=str(store_dir))
    return load_index_from_storage(ctx, embed_model=embed_model)


def reload_pair(directory: Path, manifest: dict):
    if manifest["embedding_model"] != EMBED_MODEL:
        raise ValueError(f"Embedding model mismatch: {manifest['embedding_model']} vs {EMBED_MODEL}; rebuild with --overwrite")
    index = load_index(directory)
    keyword = load_bm25(directory / BM25_FILE)
    vectors = index.vector_store.data.embedding_dict
    ids = {node.node_id for node in keyword.nodes}
    if (set(vectors) != ids or len(ids) != len(keyword.nodes)
            or len(ids) != manifest["node_count"] or keyword.bm25.corpus_size != len(ids)):
        raise ValueError("Vector/BM25 node IDs or counts differ; rebuild with --overwrite")
    if {len(vector) for vector in vectors.values()} != {manifest["dimension"]}:
        raise ValueError("Stored vector dimension mismatch; rebuild with --overwrite")
    return index, keyword


def active_generation(store: Path):
    pointer = store / "CURRENT"
    if not pointer.is_file():
        raise ValueError("No paired generation; rebuild with ingest.py --overwrite")
    generation = UUID(pointer.read_text().strip()).hex
    directory = store / "generations" / generation
    manifest = json.loads((directory / "manifest.json").read_text())
    if manifest["generation"] != generation:
        raise ValueError("Generation manifest mismatch")
    return directory, manifest


def load_pair(store: Path):
    return reload_pair(*active_generation(store))


def publish(nodes, store: Path):
    if not nodes:
        raise ValueError("Cannot publish an empty corpus")
    generation = uuid4().hex
    directory = store / "generations" / generation
    directory.mkdir(parents=True)
    pointer = store / (generation + ".tmp")
    try:
        index = build_and_save(nodes, directory)
        vectors = index.vector_store.data.embedding_dict
        manifest = dict(generation=generation, embedding_model=EMBED_MODEL,
                        dimension=len(next(iter(vectors.values()))), node_count=len(nodes))
        save_bm25(nodes, directory / BM25_FILE)
        (directory / "manifest.json").write_text(json.dumps(manifest, indent=2))
        reload_pair(directory, manifest)
        pointer.write_text(generation + "\n")
        pointer.replace(store / "CURRENT")
    except Exception:
        shutil.rmtree(directory)
        pointer.unlink(missing_ok=True)
        raise
    return manifest
