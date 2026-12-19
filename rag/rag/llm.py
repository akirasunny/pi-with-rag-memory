"""MiniMax adapter for the OpenAI-compatible chat endpoint used in lesson 4-4.

The OpenAI model registry does not recognize MiniMax names. Supply the context
window explicitly and mark the model as chat-capable so chat() uses the proper
endpoint instead of falling back to /completions.
"""

from __future__ import annotations

import re

from llama_index.core.base.llms.types import LLMMetadata, MessageRole
from llama_index.core.llms import ChatMessage
from llama_index.llms.openai import OpenAI

from .config import API_BASE, LLM_MODEL, api_key


class MiniMaxLLM(OpenAI):
    @classmethod
    def class_name(cls) -> str:
        return "minimax_llm"

    @property
    def metadata(self) -> LLMMetadata:
        return LLMMetadata(
            context_window=1_000_000,
            num_output=self.max_tokens or -1,
            is_chat_model=True,
            is_function_calling_model=True,
            model_name=self.model,
            system_role=MessageRole.SYSTEM,
        )

    @property
    def _tokenizer(self):
        """Skip local tokenization because tiktoken does not recognize MiniMax model names."""
        return None


def build_llm(temperature: float = 0.0, max_tokens: int = 800) -> OpenAI:
    return MiniMaxLLM(
        model=LLM_MODEL,
        api_base=API_BASE,
        api_key=api_key(),
        temperature=temperature,
        max_tokens=max_tokens,
        timeout=120,
    )


def ask(llm, prompt: str) -> str:
    """Send one chat request and return the text response."""
    resp = llm.chat([ChatMessage(role="user", content=prompt)])
    content = resp.message.content or ""
    return re.sub(r"<think>.*?</think>", "", content, flags=re.DOTALL).strip()
