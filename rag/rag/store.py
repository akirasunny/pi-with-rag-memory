"""向量库持久化：SimpleVectorStore 落盘 / 加载（参考 4-4）。

用 SimpleVectorStore（JSON 文件）替代 Milvus：零服务依赖，
ingest.py 写完以后 query.py 打开同一个目录即可。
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


# ---------------------------------------------------------------- 分块（同 4-4：Markdown 按标题切，代码整文件一个节点）

def _heading_of(text: str, header_path: str) -> str:
    """取小节标题：优先用正文第一行的标题，再拼上级路径。"""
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
    """Markdown 交给 MarkdownNodeParser 按标题切；代码整文件一个节点。"""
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


# ---------------------------------------------------------------- 建库 / 开库

def build_and_save(nodes: List[TextNode], store_dir: Path,
                   overwrite: bool = True) -> VectorStoreIndex:
    """BGE 向量化写入 SimpleVectorStore，落盘到 store_dir；nodes 供 BM25 用。"""
    if store_dir.exists() and not overwrite:
        raise RuntimeError(f"{store_dir} 已存在；加 --overwrite 覆盖")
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
    # 整个存储目录落盘（default_vector_store.json + docstore.json 等）
    index.storage_context.persist(str(store_dir))
    return index


def load_index(store_dir: Path) -> VectorStoreIndex:
    """从落盘目录重建索引（向量数据直接读，不重新 embedding）。"""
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
