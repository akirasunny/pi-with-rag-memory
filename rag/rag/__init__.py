"""LlamaIndex RAG backend with BGE vector search and BM25 keyword search.

ingest.py builds both indexes from the same documents using local embeddings.
query.py fuses rankings with RRF and can generate an answer with citations.
"""
