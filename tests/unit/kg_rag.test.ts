import { describe, expect, it, vi } from "vitest";
import { createWorkspaceHarness } from "./helpers/workspace.js";

const args = { question: "session?" };
const source = { index: 1, file: "policy.md", heading: "Login", score: 0.1, snippet: "30 minutes" };
const payload = { ...args, mode: "hybrid", top_k: 5, answer: "30 minutes [1]", llm_error: null, citations: [source] };
const result = { exit_code: 0, signal: null, stdout: JSON.stringify(payload), stderr: "", timed_out: false, truncated: false, duration_ms: 1 };

describe("rag_query governance and backend contract", () => {
  it.each(["reviewer", "developer", "maintainer"])("allows the %s role to query RAG and records a successful audit entry", async role => {
    const h = createWorkspaceHarness();
    vi.spyOn(h.sandbox, "exec").mockResolvedValue(result);
    const response = await h.invoke("rag_query", args, { roles: [role] });
    expect(response.ok).toBe(true);
    expect(response.content).toContain("policy.md");
    expect(h.store.listAudit()).toContainEqual(expect.objectContaining({ tool_name: "rag_query", status: "success" }));
  });

  it("rejects invalid input and disabled queries before spawning a process", async () => {
    const h = createWorkspaceHarness();
    const exec = vi.spyOn(h.sandbox, "exec").mockResolvedValue(result);
    for (const invalid of [{ top_k: 1.5 }, { top_k: 0 }, { top_k: 21 }, { top_k: "3" }, { extra: true },
      { mode: "all" }, { doc_type: "binary" }, { no_llm: "true" }]) {
      expect((await h.invoke("rag_query", { ...args, ...invalid })).code).toBe("INVALID_ARGUMENT");
    }
    expect((await h.invoke("rag_query", { question: "  " })).code).toBe("CONTRACT_RAG_QUESTION_BLANK");
    h.config.rag.enabled = false;
    expect((await h.invoke("rag_query", args)).code).toBe("RAG_DISABLED");
    expect(exec).not.toHaveBeenCalled();
  });

  it("distinguishes timeouts, backend failures, and malformed output", async () => {
    const h = createWorkspaceHarness();
    const exec = vi.spyOn(h.sandbox, "exec");
    exec.mockResolvedValueOnce({ ...result, timed_out: true });
    expect((await h.invoke("rag_query", args)).code).toBe("RAG_TIMEOUT");
    exec.mockResolvedValueOnce({ ...result, exit_code: 1, stdout: '{"error":"missing index"}' });
    expect((await h.invoke("rag_query", args)).code).toBe("RAG_BACKEND_FAILED");
    for (const stdout of ["invalid", "null", "{}", JSON.stringify({ ...payload, citations: [{}] }),
      JSON.stringify({ ...payload, answer: "unsupported [2]" })]) {
      exec.mockResolvedValueOnce({ ...result, stdout });
      expect((await h.invoke("rag_query", args)).code).toBe("RAG_BAD_OUTPUT");
    }
  });

  it("retains retrieved evidence when the model is unavailable", async () => {
    const h = createWorkspaceHarness();
    vi.spyOn(h.sandbox, "exec").mockResolvedValue({ ...result, stdout: JSON.stringify({
      ...payload, answer: null, llm_error: "Generation provider unavailable",
    }) });
    const response = await h.invoke("rag_query", args);
    expect(response.ok).toBe(true);
    expect(response.content).toContain("Generation provider unavailable");
    expect(response.content).toContain("policy.md");
  });
});
