"""Assemble evidence and build the prompt for a cited answer."""

from __future__ import annotations

PROMPT_TEMPLATE = """You are a knowledge base assistant.
Use only the evidence below. Cite each claim with the number of its supporting passage, for example [1].
Answer concisely in the language of the question, even when the evidence is in another language.
Preserve source names and citation numbers. Answer only the fact requested.
If the evidence is insufficient, say so in the language of the question.

Evidence:
{context}

Question: {question}
"""


def label(hit_or_node) -> str:
    node = getattr(hit_or_node, "node", hit_or_node)
    head = node.metadata.get("heading") or "(body)"
    return f"{node.metadata.get('file_path', '?')} § {head}"


def assemble(hits, max_chars: int | None = None) -> str:
    """Format retrieved nodes as numbered evidence passages."""
    parts = []
    for i, hit in enumerate(hits, 1):
        text = hit.node.text.strip()
        parts.append(f"[{i}] Source: {label(hit)}\n{text}")
    context = "\n\n".join(parts)
    if max_chars is not None and len(context) > max_chars:
        context = context[:max_chars]
    return context


def build_prompt(question: str, context: str) -> str:
    return PROMPT_TEMPLATE.format(context=context, question=question)
