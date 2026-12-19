"""Assemble evidence and build the prompt for a cited answer."""

from __future__ import annotations

PROMPT_TEMPLATE = """你是知识库助手。
规则：
1. 只能依据下面的证据回答，不允许使用证据之外的知识。
2. 每条结论后面用 [编号] 标出它来自哪条证据。
3. 用问题的语言简洁回答：英文提问用英文，中文提问用中文，即使证据来自另一种语言。来源和引用编号保持原样。
4. 只回答所问的事实；证据不够时，用问题的语言说明依据不足。

证据：
{context}

问题：{question}
"""


def label(hit_or_node) -> str:
    node = getattr(hit_or_node, "node", hit_or_node)
    head = node.metadata.get("heading") or "(正文)"
    return f"{node.metadata.get('file_path', '?')} § {head}"


def assemble(hits, max_chars: int | None = None) -> str:
    """Format retrieved nodes as numbered evidence passages."""
    parts = []
    for i, hit in enumerate(hits, 1):
        text = hit.node.text.strip()
        parts.append(f"[{i}] 来源：{label(hit)}\n{text}")
    context = "\n\n".join(parts)
    if max_chars is not None and len(context) > max_chars:
        context = context[:max_chars]
    return context


def build_prompt(question: str, context: str) -> str:
    return PROMPT_TEMPLATE.format(context=context, question=question)
