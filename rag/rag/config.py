"""Shared paths, model settings, and storage locations.

FastEmbed runs BGE locally with ONNX. LlamaIndex persists its SimpleVectorStore
as JSON and stores the pickled BM25 index alongside it.
"""

import os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]  # 4-6/rag

# Use the bundled corpus from lesson 4-4.
DEFAULT_CORPUS = ROOT / "corpus"

# Directory for the persisted vector and BM25 indexes.
DEFAULT_STORE = Path(os.environ.get("RAG_STORE_DIR", ROOT / "storage")).resolve()

# FastEmbed handles the query instruction prefix for the Chinese BGE model.
EMBED_MODEL = os.environ.get("RAG_EMBED_MODEL", "BAAI/bge-small-zh-v1.5")

# Use MiniMax's OpenAI-compatible chat endpoint for answer generation.
LLM_MODEL = os.environ.get("RAG_LLM_MODEL", "MiniMax-M4")
API_BASE = "https://api.minimaxi.com/v1"


def api_key() -> str:
    """Read the MiniMax key from ~/.hermes/.env, as in lesson 4-4."""
    env = Path.home() / ".hermes" / ".env"
    if not env.is_file():
        raise RuntimeError("MiniMax credential file is missing")
    for line in env.read_text().splitlines():
        if line.startswith("MINIMAX_CN_API_KEY="):
            return line.split("=", 1)[1].strip().strip("\'\"")
    raise RuntimeError("MINIMAX_CN_API_KEY not found in ~/.hermes/.env")
