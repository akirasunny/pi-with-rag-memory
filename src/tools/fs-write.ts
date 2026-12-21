import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { Type } from "typebox";
import { generateUnifiedPatch } from "@earendil-works/pi-coding-agent";
import type { ManagedTool } from "../domain.js";
import { ToolRuntimeError } from "../domain.js";
import type { Sandbox } from "../sandbox.js";
import { edits, text } from "./args.js";
import { clipHead } from "./clip.js";

export function createWriteFileTool(sandbox: Sandbox): ManagedTool {
  return {
    metadata: {
      internalName: "write_file",
      description: "Write the complete contents of a new file. Prefer apply_patch for existing files to preserve content you have not read.",
      version: "2.0.0",
      parameters: Type.Object(
        {
          path: Type.String({ description: "Workspace-relative target path, e.g. docs/tech-debt-audit.md", minLength: 1 }),
          content: Type.String({ description: "Complete file contents. An empty string truncates the target to zero bytes." }),
        },
        { additionalProperties: false },
      ),
      risk: "write",
      permissions: ["repo:write"],
      requiresConfirmation: true,
      timeoutMs: 5_000,
      maxRetries: 0,
      idempotent: true,
      source: "local",
    },
    async handler({ args }) {
      const absolutePath = sandbox.check(text(args, "path"), { write: true });
      const content = text(args, "content");
      const existed = await exists(absolutePath);
      await mkdir(dirname(absolutePath), { recursive: true });
      await writeFile(absolutePath, content, "utf8");
      const rel = sandbox.relativeOf(absolutePath);
      const bytes = Buffer.byteLength(content, "utf8");
      return existed ? `Overwrote ${rel} (${bytes} bytes)` : `Created ${rel} (${bytes} bytes)`;
    },
  };
}

export function createApplyPatchTool(sandbox: Sandbox): ManagedTool {
  return {
    metadata: {
      internalName: "apply_patch",
      description:
        "Replace exact text in an existing file. Each oldText must match exactly once. If any edit fails, the entire batch is rejected.",
      version: "2.0.0",
      parameters: Type.Object(
        {
          path: Type.String({
            description: "Workspace-relative path to an existing file. Use write_file to create a file.",
            minLength: 1,
          }),
          edits: Type.Array(
            Type.Object(
              {
                oldText: Type.String({ description: "Exact text to replace, matching the file verbatim", minLength: 1 }),
                newText: Type.String({ description: "Replacement text" }),
              },
              { additionalProperties: false },
            ),
            { description: "One or more replacements to apply in order as a single batch", minItems: 1 },
          ),
        },
        { additionalProperties: false },
      ),
      risk: "write",
      permissions: ["repo:write"],
      requiresConfirmation: true,
      timeoutMs: 5_000,
      maxRetries: 0,
      idempotent: false,
      source: "local",
    },
    async handler({ args }) {
      const absolutePath = sandbox.check(text(args, "path"), { write: true });
      const original = await readFile(absolutePath, "utf8");
      const incoming = edits(args, "edits");
      if (incoming.length === 0) throw new ToolRuntimeError("EMPTY_PATCH", "edits must contain at least one entry");

      let next = original;
      incoming.forEach((edit, index) => {
        const occurrences = countOccurrences(next, edit.oldText);
        if (occurrences === 0) {
          throw new ToolRuntimeError("PATCH_CONTEXT_NOT_FOUND", `Edit ${index + 1}: oldText was not found. No edits were written.`);
        }
        if (occurrences > 1) {
          throw new ToolRuntimeError("PATCH_AMBIGUOUS", `Edit ${index + 1}: oldText matched ${occurrences} times. Provide more context. No edits were written.`);
        }
        // Splice by index so replacement text containing $& or $1 stays literal.
        const at = next.indexOf(edit.oldText);
        next = `${next.slice(0, at)}${edit.newText}${next.slice(at + edit.oldText.length)}`;
      });

      await writeFile(absolutePath, next, "utf8");
      const rel = sandbox.relativeOf(absolutePath);
      const delta = Buffer.byteLength(next, "utf8") - Buffer.byteLength(original, "utf8");
      const patch = clipHead(generateUnifiedPatch(rel, original, next, 3), sandbox.rules.maxOutputChars);
      return [
        `Applied ${incoming.length} edits to ${rel} (${delta >= 0 ? "+" : ""}${delta} bytes)`,
        patch.text.trimEnd(),
        patch.truncated ? `[Diff clipped to ${sandbox.rules.maxOutputChars} characters. Use git_diff for more detail.]` : "",
      ]
        .filter(Boolean)
        .join("\n");
    },
  };
}

function countOccurrences(haystack: string, needle: string): number {
  if (needle.length === 0) return 0;
  let count = 0;
  let index = haystack.indexOf(needle);
  while (index !== -1) {
    count += 1;
    index = haystack.indexOf(needle, index + needle.length);
  }
  return count;
}

async function exists(absolutePath: string): Promise<boolean> {
  try {
    await access(absolutePath);
    return true;
  } catch {
    return false;
  }
}
