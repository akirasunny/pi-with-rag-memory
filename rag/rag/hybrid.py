"""混合检索：BGE 向量 + BM25 关键词，RRF 融合（参考 4-4）。

BM25 索引在入库时和向量库一起落盘（保存节点及已拟合的索引），
查询时不需要重建语料，加载即用。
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


# ---------------------------------------------------------------- 分词

def tokenize(text: str) -> List[str]:
    """中文用 jieba 切，英文和代码符号按原样保留。"""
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
    """关键词检索：不依赖向量，符号名和命令能精确命中。"""

    def __init__(self, nodes: Sequence[TextNode]):
        self.tokenizer_version = 2
        self.nodes = list(nodes)
        self.bm25 = BM25Okapi([tokenize(n.text) for n in self.nodes])

    def retrieve(self, query: str, top_k: int = 5, doc_type: str | None = None) -> List[NodeWithScore]:
        # 旧索引使用原来的分词方式查询；重建时才切换版本。
        terms = tokenize(query) if getattr(self, "tokenizer_version", 1) == 2 else [
            t for t in jieba.lcut(query.lower()) if t.strip()
        ]
        scores = self.bm25.get_scores(terms)
        eligible = (i for i, node in enumerate(self.nodes) if not doc_type or node.metadata.get("doc_type") == doc_type)
        order = sorted(eligible, key=lambda i: scores[i], reverse=True)[:top_k]
        return [NodeWithScore(node=self.nodes[i], score=float(scores[i])) for i in order]


def save_bm25(nodes: Sequence[TextNode], path: Path) -> None:
    """持久化已拟合的词频、文档长度、IDF 以及对应节点。"""
    path.write_bytes(pickle.dumps(BM25Retriever(nodes)))


def load_bm25(path: Path) -> BM25Retriever:
    return pickle.loads(path.read_bytes())


# ---------------------------------------------------------------- RRF 融合

def rrf_fuse(result_lists: Iterable[Sequence[NodeWithScore]], top_k: int = 5,
             k: int = 60, weights: Sequence[float] | None = None) -> List[NodeWithScore]:
    """倒数排名融合：只看名次，不看两边的分数。

    RRF 的分数 = Σ weight / (k + rank)，rank 从 1 开始。
    向量分和 BM25 分不在一个量纲上，直接相加没有意义。
    weights 让召回更准的一路占更大比重；不传就是等权。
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


# ---------------------------------------------------------------- 混合入口

def hybrid_retrieve(index, bm25: BM25Retriever, query: str, top_k: int = 5,
                    candidate_k: int = 20, weights: Sequence[float] | None = None,
                    filters: MetadataFilters | None = None, doc_type: str | None = None) -> List[NodeWithScore]:
    """BGE + BM25 各召回 candidate_k 条，RRF 融合后取 top_k。"""
    vector_hits = index.as_retriever(
        similarity_top_k=candidate_k, filters=filters).retrieve(query)
    bm25_hits = bm25.retrieve(query, candidate_k, doc_type)
    return rrf_fuse([vector_hits, bm25_hits], top_k=top_k, weights=weights)
