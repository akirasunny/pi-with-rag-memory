import { join } from "node:path";
import { Check } from "typebox/value";
import { Type } from "typebox";
import type { RagConfig } from "../config.js";
import type { ManagedTool } from "../domain.js";
import { ToolRuntimeError } from "../domain.js";
import type { Sandbox } from "../sandbox.js";
import { integer, optionalText, text } from "./args.js";

/** JSON response contract for rag/query.py --json. */
const nonBlank = Type.String({ pattern: "\\S" });
const responseSchema = Type.Object({
  question: nonBlank, mode: nonBlank, top_k: Type.Integer(),
  answer: Type.Union([nonBlank, Type.Null()]),
  llm_error: Type.Union([nonBlank, Type.Null()]),
  citations: Type.Array(Type.Object({
    index: Type.Integer({ minimum: 1 }), file: nonBlank, heading: nonBlank,
    score: Type.Number(), snippet: nonBlank,
  }), { minItems: 1 }),
});

/**
 * The external RAG tool uses the registry, policy engine, and audited runtime with rag:read permission.
 * Its backend is separate from the sandbox repository.
 *
 * Invoke python <rag.dir>/query.py --json -q "<question>" with an absolute script path. query.py locates
 * storage using __file__ even though sandbox.exec runs in the workspace.
 */
export function createRagTools(rag: RagConfig, sandbox: Sandbox): ManagedTool[] {
  return [createRagQueryTool(rag, sandbox)];
}

export function createRagQueryTool(rag: RagConfig, sandbox: Sandbox): ManagedTool {
  return {
    metadata: {
      internalName: "rag_query",
      description:
        "查询外部 RAG 知识库（BGE 向量 + BM25 关键词混合检索），返回「答案 + 引用来源追溯」。" +
        "答案只依据命中的文档片段生成，每条结论都带 [编号]，编号对应 citations 里的同一条来源。" +
        "需要事实依据、追溯出处时用它的返回，不要凭印象编。查不到会明确说明。",
      version: "2.0.0",
      parameters: Type.Object(
        {
          question: Type.String({
            description: "要查询的自然语言问题，例如「会话的有效期是多少分钟？」",
            minLength: 1,
          }),
          mode: Type.Optional(
            Type.String({
              description: "检索方式：hybrid（默认，向量+BM25 融合）/ vector（仅向量）/ bm25（仅关键词）",
              enum: ["hybrid", "vector", "bm25"],
            }),
          ),
          top_k: Type.Optional(
            Type.Integer({
              description: `最终返回的证据条数，默认 ${rag.defaultTopK}，上限 20`,
              minimum: 1,
              maximum: 20,
            }),
          ),
          doc_type: Type.Optional(
            Type.String({
              description: "元数据过滤，只看某一类来源：doc / code / web / table / pdf",
              enum: ["doc", "code", "web", "table", "pdf"],
            }),
          ),
          no_llm: Type.Optional(
            Type.Boolean({ description: "true 时只召回证据、不调生成模型（离线或省调用时用）" }),
          ),
        },
        { additionalProperties: false },
      ),
      strictArguments: true,
      risk: "read",
      permissions: ["rag:read"],
      requiresConfirmation: false,
      // Allow time beyond rag.timeoutMs in the outer deadline so the handler can report its subprocess
      // timeout.
      timeoutMs: rag.timeoutMs + 15_000,
      maxRetries: 0,
      idempotent: true,
      source: "local",
    },
    async handler({ args, signal }) {
      if (!rag.enabled) {
        throw new ToolRuntimeError("RAG_DISABLED", "RAG is disabled (rag.enabled=false in config/platform.yaml).");
      }
      const question = text(args, "question");
      const argv = [rag.python, join(rag.dir, "query.py"), "--json", "-q", question];
      const mode = optionalText(args, "mode");
      if (mode) argv.push("--mode", mode);
      const topK = args.top_k === undefined ? rag.defaultTopK : integer(args, "top_k", rag.defaultTopK);
      argv.push("--top-k", String(topK));
      const docType = optionalText(args, "doc_type");
      if (docType) argv.push("--doc-type", docType);
      if (args.no_llm === true) argv.push("--no-llm");

      let result;
      try {
        result = await sandbox.exec({ argv, timeoutMs: rag.timeoutMs, signal });
      } catch (error) {
        throw new ToolRuntimeError(
          "RAG_SPAWN_FAILED",
          `Cannot start RAG query process (${rag.python} ${join(rag.dir, "query.py")}): ` +
            (error instanceof Error ? error.message : String(error)),
        );
      }
      if (result.timed_out) {
        throw new ToolRuntimeError("RAG_TIMEOUT", `RAG query exceeded ${rag.timeoutMs} ms and was terminated`);
      }

      let payload: unknown;
      const detail = result.stderr.trim().slice(-1200);
      try {
        payload = JSON.parse(result.stdout);
      } catch {
        throw new ToolRuntimeError(result.exit_code === 0 ? "RAG_BAD_OUTPUT" : "RAG_BACKEND_FAILED",
          `query.py returned invalid JSON (exit code ${result.exit_code}): ${detail || result.stdout.slice(-200)}`);
      }
      const error = payload && typeof payload === "object" && "error" in payload ? payload.error : undefined;
      if (result.exit_code !== 0 || error !== undefined) {
        throw new ToolRuntimeError("RAG_BACKEND_FAILED", `query.py failed: ${String(error ?? detail).slice(-1200)}`);
      }
      if (!Check(responseSchema, payload) || payload.question !== question || payload.mode !== (mode ?? "hybrid")
          || payload.top_k !== topK || payload.citations.length > topK) {
        throw new ToolRuntimeError("RAG_BAD_OUTPUT", `query.py response does not match the request: ${detail}`);
      }
      const { answer, llm_error: llmError, citations } = payload;
      const ids = new Set(citations.map(item => item.index));
      const refs = new Set(Array.from((answer ?? "").matchAll(/\[(\d+)\]/g), match => Number(match[1])));
      if (ids.size !== citations.length || citations.some(item => item.index > topK) ||
          (answer !== null && (args.no_llm === true || llmError !== null || refs.size !== ids.size || [...refs].some(id => !ids.has(id)))) ||
          (answer === null && !llmError && args.no_llm !== true)) {
        throw new ToolRuntimeError("RAG_BAD_OUTPUT", "Inconsistent answer, generation status, or citation numbers");
      }
      return [
        `RAG query: ${question} (mode ${payload.mode} · top_k ${topK} · ${citations.length} passages · ${result.duration_ms}ms)`,
        "Answer:", answer ?? (llmError ? `Generation unavailable: ${llmError}` : "Retrieval only; generation skipped"),
        "Cited sources:",
        ...citations.map(item => `[${item.index}] ${item.file} § ${item.heading} (score ${item.score.toFixed(4)})\n    ${item.snippet}`),
      ].join("\n");
    },
  };
}
