"""LangGraph approval workflow. request_human pauses at an interrupt.

pi communicates through service.py over HTTP. The checkpointer persists graph
state so pending approvals survive service restarts.
"""

from __future__ import annotations

from typing import TypedDict

from langgraph.graph import END, START, StateGraph
from langgraph.types import interrupt


class Ticket(TypedDict, total=False):
    ticket_id: str
    trace_id: str
    tenant_id: str
    user_id: str
    roles: list[str]
    tool_name: str
    args_digest: str
    workspace: str
    risk: str
    reason: str
    approvers: list[str]
    status: str
    code: str
    decided_by: str
    actor_roles: list[str]
    feedback: str


def check_eligible(state: Ticket) -> dict:
    """Check that the requester has an eligible role before asking for human review."""
    approvers = state.get("approvers") or []
    roles = state.get("roles") or []
    if not approvers:
        # An empty role list disables approval for this task.
        return {
            "status": "rejected",
            "code": "NO_APPROVER_CONFIGURED",
            "feedback": "No eligible reviewers configured (approvers is empty)",
        }
    if not set(approvers) & set(roles):
        return {
            "status": "rejected",
            "code": "NO_ELIGIBLE_APPROVER",
            "feedback": f"Requester roles ({', '.join(roles) or 'none'}) do not match any eligible role ({', '.join(approvers)})",
        }
    return {"status": "awaiting_human", "code": "AWAITING_HUMAN"}


def request_human(state: Ticket) -> dict:
    """Pause for an HTTP decision and resume with the human response from interrupt."""
    decision = interrupt(
        {
            "kind": "approval",
            "ticket_id": state["ticket_id"],
            "tool_name": state["tool_name"],
            "args_digest": state["args_digest"],
            "workspace": state["workspace"],
            "risk": state.get("risk", ""),
            "reason": state.get("reason", ""),
            "approvers": state.get("approvers", []),
            "actions": ["approve", "reject"],
        }
    ) or {}
    return {
        "decided_by": str(decision.get("actor") or ""),
        "actor_roles": [str(r) for r in (decision.get("roles") or [])],
        "feedback": str(decision.get("feedback") or ""),
        "status": "decided",
        "code": str(decision.get("action") or ""),
    }


def check_approver(state: Ticket) -> dict:
    """Require an eligible reviewer distinct from the requester."""
    if state.get("code") not in ("approve", "reject"):
        return {"status": "rejected", "code": "INVALID_DECISION", "feedback": "Decision action must be approve or reject"}
    if not state.get("decided_by") or state["decided_by"] == state.get("user_id"):
        return {"status": "rejected", "code": "SELF_APPROVAL_DENIED", "feedback": "The requester cannot approve their own ticket"}
    approvers = state.get("approvers") or []
    actor_roles = state.get("actor_roles") or []
    if not set(approvers) & set(actor_roles):
        return {
            "status": "rejected",
            "code": "APPROVER_ROLE_DENIED",
            "feedback": f"Reviewer roles ({', '.join(actor_roles) or 'none'}) do not match any eligible role ({', '.join(approvers)})",
        }
    if state["code"] == "reject":
        return {"status": "rejected", "code": "HUMAN_REJECTED"}
    return {"status": "approved", "code": "APPROVED"}


def _after_eligibility(state: Ticket) -> str:
    return END if state.get("status") == "rejected" else "request_human"


def build_graph(checkpointer):
    graph = StateGraph(Ticket)
    graph.add_node("check_eligible", check_eligible)
    graph.add_node("request_human", request_human)
    graph.add_node("check_approver", check_approver)
    graph.add_edge(START, "check_eligible")
    graph.add_conditional_edges(
        "check_eligible", _after_eligibility, {END: END, "request_human": "request_human"}
    )
    graph.add_edge("request_human", "check_approver")
    graph.add_edge("check_approver", END)
    return graph.compile(checkpointer=checkpointer)
