import { Type } from "typebox";
import type { ManagedTool } from "../domain.js";
import type { OkfMemory } from "../memory.js";
import { integer, optionalText, text } from "./args.js";

/**
 * Memory tools register with ToolRegistry and use PolicyEngine and ToolRuntime for authorization,
 * approvals, and auditing. Reads require memory:read and writes require memory:write.
 *
 * OkfMemory enforces paths within its own OKF bundle, which is separate from sandbox.root.
 */
export function createMemoryTools(memory: OkfMemory, options: { requireConfirmation: boolean }): ManagedTool[] {
  return [
    createMemoryRecallTool(memory),
    createMemoryRememberTool(memory, options.requireConfirmation),
    createMemoryDeleteTool(memory, options.requireConfirmation),
  ];
}

export function createMemoryRecallTool(memory: OkfMemory): ManagedTool {
  return {
    metadata: {
      internalName: "memory_recall",
      description:
        "Recall long-term memory from the OKF bundle. Supply id for a full concept, query for keyword matches, or neither to list summaries. " +
        "The system prompt includes the concept index. Fetch full entries when you need details.",
      version: "2.0.0",
      parameters: Type.Object(
        {
          id: Type.Optional(Type.String({
            description: "Concept ID, e.g. concepts/login-flow. Returns the full entry and takes precedence over query.",
            minLength: 1,
          })),
          query: Type.Optional(Type.String({
            description: "Keywords matched against titles, descriptions, tags, and bodies. Omit to list all summaries.",
            minLength: 1,
          })),
          limit: Type.Optional(
            Type.Number({ description: "Maximum summaries to return (default: 20, maximum: 100)", minimum: 1, maximum: 100 }),
          ),
        },
        { additionalProperties: false },
      ),
      risk: "read",
      permissions: ["memory:read"],
      requiresConfirmation: false,
      timeoutMs: 5_000,
      maxRetries: 2,
      idempotent: true,
      source: "local",
    },
    async handler({ args }) {
      const id = optionalText(args, "id");
      if (id) {
        const concept = memory.read(id);
        return [
          `# ${concept.title}`,
          `Concept ID: ${concept.id} · type: ${concept.type}` +
            (concept.tags.length ? ` · tags: ${concept.tags.join(", ")}` : "") +
            (concept.generatedAt ? ` · generated: ${concept.generatedAt}` : ""),
          concept.description ? `Description: ${concept.description}` : "",
          "",
          concept.body.trim(),
        ]
          .filter((line) => line !== "")
          .join("\n");
      }
      const limit = integer(args, "limit", 20);
      const query = optionalText(args, "query");
      const hits = memory.search(query, limit);
      const all = memory.list();
      if (all.length === 0) {
        return "Memory is empty. Use memory_remember to save a concept worth keeping across runs.";
      }
      if (hits.length === 0) {
        return `No matches for "${query}" among ${all.length} concepts. Try another keyword or call memory_recall without arguments.`;
      }
      return [
        `Matched ${hits.length} of ${all.length} concepts:`,
        ...hits.map((meta) => `- [${meta.id}] ${meta.title} · ${meta.type}${meta.description ? ` · ${meta.description}` : ""}`),
        "Read the full entry with memory_recall id=<concept ID>.",
      ].join("\n");
    },
  };
}

export function createMemoryRememberTool(memory: OkfMemory, requireConfirmation: boolean): ManagedTool {
  return {
    metadata: {
      internalName: "memory_remember",
      description:
        "Save a reusable project concept in the OKF bundle, updating the existing entry for the same ID. Provide a nonempty type and body. " +
        "Ground the entry in code you have actually read.",
      version: "2.0.0",
      parameters: Type.Object(
        {
          id: Type.Optional(
            Type.String({
              description: "Concept ID, e.g. concepts/login-flow. Omit to derive it from the title. Reuse the same ID for updates.",
              minLength: 1,
            }),
          ),
          type: Type.String({
            description: "Nonempty OKF concept type, e.g. Code Concept, Architecture, Glossary, or Playbook",
            minLength: 1,
          }),
          title: Type.String({ description: "Short title identifying the concept", minLength: 1 }),
          description: Type.Optional(Type.String({ description: "One-sentence summary for the memory index", minLength: 1 })),
          tags: Type.Optional(
            Type.Array(Type.String({ description: "One tag", minLength: 1 }), {
              description: "Tags for later retrieval",
              maxItems: 12,
            }),
          ),
          body: Type.String({
            description: "Markdown body explaining the concept, its location, supporting evidence, pitfalls, and relationships",
            minLength: 1,
          }),
          resource: Type.Optional(Type.String({ description: "Optional external URI or bundle-relative path for the resource", minLength: 1 })),
          status: Type.Optional(Type.String({ description: "Optional lifecycle status: draft, stable, or deprecated", minLength: 1 })),
        },
        { additionalProperties: false },
      ),
      risk: "write",
      permissions: ["memory:write"],
      requiresConfirmation: requireConfirmation,
      timeoutMs: 5_000,
      maxRetries: 0,
      idempotent: false,
      source: "local",
    },
    async handler({ args, context }) {
      const result = memory.remember({
        id: optionalText(args, "id"),
        type: text(args, "type"),
        title: text(args, "title"),
        description: optionalText(args, "description"),
        tags: Array.isArray(args.tags) ? (args.tags as string[]) : undefined,
        body: text(args, "body"),
        resource: optionalText(args, "resource"),
        status: optionalText(args, "status"),
        generatedBy: `${context.agentName}/2.0.0`,
      });
      return (
        `${result.created ? "Created" : "Updated"} concept ${result.id}\n` +
        `Saved to ${result.path}\n` +
        `Updated index.md and log.md. The next run will load the concept digest.`
      );
    },
  };
}

function createMemoryDeleteTool(memory: OkfMemory, requireConfirmation: boolean): ManagedTool {
  return {
    metadata: {
      internalName: "memory_delete",
      description: "Delete a concept by ID from the current project's long-term memory, update the index, and record the deletion in the log.",
      version: "2.0.0",
      parameters: Type.Object({
        id: Type.String({ description: "Concept ID to delete, e.g. concepts/login-flow", minLength: 1 }),
      }, { additionalProperties: false }),
      risk: "write",
      permissions: ["memory:write"],
      requiresConfirmation: requireConfirmation,
      timeoutMs: 5000,
      maxRetries: 0,
      idempotent: false,
      source: "local",
    },
    async handler({ args }) {
      const id = text(args, "id");
      memory.delete(id);
      return `Deleted concept ${id}`;
    },
  };
}
