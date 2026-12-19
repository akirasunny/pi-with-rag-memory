"""Fuse BGE vector and BM25 keyword rankings with reciprocal rank fusion.

Ingestion persists the fitted BM25 index and its nodes alongside the vector
store so queries can load them directly.
"""

from __future__ import annotations

import pickle
import re
from pathlib import Path
from typing import Iterable, List, Sequence

import jieba
from llama_index.core.schema import NodeWithScore, TextNode
from llama_index.core.vector_stores import MetadataFilters
from rank_bm25 import BM25Okapi

jieba.setLogLevel(60)


# Tokenization

def tokenize(text: str) -> List[str]:
    """Segment Chinese with jieba and index English words and code identifiers."""
    tokens = []
    for part in re.split(r"([a-z0-9]+(?:_[a-z0-9]+)*)", text.lower()):
        if part.isascii() and part and part[0].isalnum():
            tokens.append(part)
            if "_" in part:
                tokens.extend(part.split("_"))
        else:
            tokens.extend(t for t in jieba.lcut(part) if t.isalnum())
    return tokens


# ---------------------------------------------------------------- BM25

class BM25Retriever:
    """Retrieve keywords such as identifiers and commands by lexical match."""

    def __init__(self, nodes: Sequence[TextNode]):
        self.tokenizer_version = 2
        self.nodes = list(nodes)
        self.bm25 = BM25Okapi([tokenize(n.text) for n in self.nodes])

    def retrieve(self, query: str, top_k: int = 5, doc_type: str | None = None) -> List[NodeWithScore]:
        # Use the original query tokenizer until a rebuild upgrades the index.
        terms = tokenize(query) if getattr(self, "tokenizer_version", 1) == 2 else [
            t for t in jieba.lcut(query.lower()) if t.strip()
        ]
        scores = self.bm25.get_scores(terms)
        eligible = (i for i, node in enumerate(self.nodes) if not doc_type or node.metadata.get("doc_type") == doc_type)
        order = sorted(eligible, key=lambda i: scores[i], reverse=True)[:top_k]
        return [NodeWithScore(node=self.nodes[i], score=float(scores[i])) for i in order]


def save_bm25(nodes: Sequence[TextNode], path: Path) -> None:
    """Persist fitted term frequencies, document lengths, IDF values, and nodes."""
    path.write_bytes(pickle.dumps(BM25Retriever(nodes)))


def load_bm25(path: Path) -> BM25Retriever:
    return pickle.loads(path.read_bytes())


# Reciprocal rank fusion

def rrf_fuse(result_lists: Iterable[Sequence[NodeWithScore]], top_k: int = 5,
             k: int = 60, weights: Sequence[float] | None = None) -> List[NodeWithScore]:
    """Combine ranks using sum(weight / (k + rank)), with ranks starting at one.

    Vector and BM25 scores have different scales. Optional weights control each
    ranking's contribution and default to equal weights.
    """
    lists = list(result_lists)
    if weights is None:
        weights = [1.0] * len(lists)
    fused: dict[str, float] = {}
    keep: dict[str, TextNode] = {}
    for weight, results in zip(weights, lists):
        for rank, item in enumerate(results, 1):
            key = item.node.node_id
            fused[key] = fused.get(key, 0.0) + weight / (k + rank)
            keep.setdefault(key, item.node)
    order = sorted(fused.items(), key=lambda kv: kv[1], reverse=True)[:top_k]
    return [NodeWithScore(node=keep[key], score=score) for key, score in order]


# Hybrid retrieval

def hybrid_retrieve(index, bm25: BM25Retriever, query: str, top_k: int = 5,
                    candidate_k: int = 20, weights: Sequence[float] | None = None,
                    filters: MetadataFilters | None = None, doc_type: str | None = None) -> List[NodeWithScore]:
    """Retrieve candidate_k hits from BGE and BM25, fuse with RRF, and return top_k."""
    vector_hits = index.as_retriever(
        similarity_top_k=candidate_k, filters=filters).retrieve(query)
    bm25_hits = bm25.retrieve(query, candidate_k, doc_type)
    return rrf_fuse([vector_hits, bm25_hits], top_k=top_k, weights=weights)
