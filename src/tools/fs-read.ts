import { matchesGlob, relative } from "node:path";
import { readFile, readdir, stat } from "node:fs/promises";
import { Type } from "typebox";
import type { ManagedTool } from "../domain.js";
import { ToolRuntimeError } from "../domain.js";
import type { Sandbox } from "../sandbox.js";
import { integer, optionalText, text } from "./args.js";
import { clipLinesHead, formatBytes } from "./clip.js";
import { isBinary, walkFiles } from "./fs-shared.js";

const GREP_LINE_CHARS = 500;

function rel(sandbox: Sandbox, absolutePath: string): string {
  return relative(sandbox.root, absolutePath);
}

function matchesPattern(relPath: string, pattern: string): boolean {
  return relPath === pattern || matchesGlob(relPath, pattern);
}

/** Use pi's read-tool format for line numbers. For example, `  42| ` introduces line 42. */
function numbered(lines: string[], startLine: number): string {
  const width = String(startLine + lines.length).length;
  return lines.map((line, index) => `${String(startLine + index).padStart(width)}| ${line}`).join("\n");
}

export function createReadFileTool(sandbox: Sandbox): ManagedTool {
  return {
    metadata: {
      internalName: "read_file",
      description:
        "Read a workspace text file with line numbers. When output is clipped, use the offset in the header to continue. Binary files are unsupported.",
      version: "2.0.0",
      parameters: Type.Object(
        {
          path: Type.String({ description: "Workspace-relative file path, e.g. src/routes/login.ts. Use read_directory for directories.", minLength: 1 }),
          offset: Type.Optional(Type.Number({ description: "First line to read, starting at 1 (default: 1)", minimum: 1 })),
          limit: Type.Optional(
            Type.Number({ description: "Maximum lines to read. Omit to read to the end. Explicit limits may be up to 2000.", minimum: 1, maximum: 2_000 }),
          ),
        },
        { additionalProperties: false },
      ),
      risk: "read",
      permissions: ["repo:read"],
      requiresConfirmation: false,
      timeoutMs: 5_000,
      maxRetries: 2,
      idempotent: true,
      source: "local",
    },
    async handler({ args }) {
      const absolutePath = sandbox.check(text(args, "path"));
      const buffer = await readFile(absolutePath);
      if (isBinary(buffer)) {
        throw new ToolRuntimeError("BINARY_FILE", `${args.path} contains a NUL byte and cannot be read as text`);
      }

      const allLines = buffer.toString("utf8").split("\n");
      const start = integer(args, "offset", 1) - 1;
      if (start >= allLines.length) {
        throw new ToolRuntimeError("OFFSET_OUT_OF_RANGE", `offset ${start + 1} exceeds the file's ${allLines.length} lines`);
      }
      const requested = args.limit === undefined ? allLines.length - start : integer(args, "limit", allLines.length);
      const selected = allLines.slice(start, start + Math.max(requested, 0));
      const clip = clipLinesHead(selected, sandbox.rules.maxReadChars);
      const lastShown = start + clip.lines.length;
      const nextOffset = lastShown < allLines.length ? lastShown + 1 : null;

      return [
        `${rel(sandbox, absolutePath)} · ${allLines.length} lines · showing ${start + 1}-${lastShown}` +
          (nextOffset ? ` · continue at offset=${nextOffset}` : " · end of file"),
        numbered(clip.lines, start + 1),
      ].join("\n");
    },
  };
}

export function createReadDirectoryTool(sandbox: Sandbox): ManagedTool {
  return {
    metadata: {
      internalName: "read_directory",
      description: "List the immediate entries in a directory. Directory names end in /. Use list_files for recursive searches.",
      version: "2.0.0",
      parameters: Type.Object(
        {
          path: Type.Optional(Type.String({ description: "Workspace-relative directory path without a leading slash (default: workspace root)", minLength: 1 })),
          limit: Type.Optional(
            Type.Number({ description: "Maximum entries to return (default: 200, maximum: 500)", minimum: 1, maximum: 500 }),
          ),
        },
        { additionalProperties: false },
      ),
      risk: "read",
      permissions: ["repo:read"],
      requiresConfirmation: false,
      timeoutMs: 5_000,
      maxRetries: 2,
      idempotent: true,
      source: "local",
    },
    async handler({ args }) {
      const absolutePath = sandbox.check(optionalText(args, "path") ?? ".");
      const limit = integer(args, "limit", 200);
      const entries = await readdir(absolutePath, { withFileTypes: true });
      entries.sort((left, right) => {
        if (left.isDirectory() !== right.isDirectory()) return left.isDirectory() ? -1 : 1;
        return left.name.localeCompare(right.name);
      });

      const rows: string[] = [];
      for (const entry of entries.slice(0, limit)) {
        if (entry.isDirectory()) {
          rows.push(`${entry.name}/`);
        } else {
          const info = await stat(`${absolutePath}/${entry.name}`);
          rows.push(`${entry.name}  ${formatBytes(info.size)}`);
        }
      }
      const shown = rel(sandbox, absolutePath) || ".";
      return [
        `${shown} · ${entries.length} entries` + (entries.length > limit ? ` · showing first ${limit}` : ""),
        ...rows,
      ].join("\n");
    },
  };
}

export function createListFilesTool(sandbox: Sandbox): ManagedTool {
  return {
    metadata: {
      internalName: "list_files",
      description: "Find workspace files recursively by glob. Skips dependency and build directories such as node_modules, .git, dist, and build.",
      version: "2.0.0",
      parameters: Type.Object(
        {
          pattern: Type.String({
            description: "Glob for relative paths, e.g. **/*.ts or src/routes/**. Omit the leading slash.",
            minLength: 1,
          }),
          path: Type.Optional(Type.String({ description: "Starting directory relative to the workspace root, without a leading slash (default: workspace root)", minLength: 1 })),
          limit: Type.Optional(
            Type.Number({ description: "Maximum entries to return (default: 200, maximum: 500)", minimum: 1, maximum: 500 }),
          ),
        },
        { additionalProperties: false },
      ),
      risk: "read",
      permissions: ["repo:read"],
      requiresConfirmation: false,
      timeoutMs: 8_000,
      maxRetries: 2,
      idempotent: true,
      source: "local",
    },
    async handler({ args }) {
      const scope = sandbox.check(optionalText(args, "path") ?? ".");
      const pattern = text(args, "pattern");
      const limit = integer(args, "limit", 200);

      const matched: string[] = [];
      let scanned = 0;
      for await (const filePath of walkFiles(scope)) {
        scanned += 1;
        if (matchesPattern(rel(sandbox, filePath), pattern)) {
          matched.push(rel(sandbox, filePath));
          if (matched.length >= limit) break;
        }
      }
      return [
        `${pattern} · ${matched.length} matching files (${scanned} scanned)` +
          (matched.length === 0 ? " · no matches; change pattern or broaden path" : ""),
        ...matched,
      ].join("\n");
    },
  };
}

export function createSearchCodeTool(sandbox: Sandbox): ManagedTool {
  return {
    metadata: {
      internalName: "search_code",
      description:
        "Search workspace text files by keyword or regular expression. Results include path, line number, and matching text. Use read_file to inspect the surrounding code.",
      version: "2.0.0",
      parameters: Type.Object(
        {
          pattern: Type.String({
            description: "Search text. Supply a valid regular expression unless literal is true.",
            minLength: 1,
          }),
          path: Type.Optional(Type.String({ description: "Limit the search to a workspace-relative directory or file (default: entire workspace)", minLength: 1 })),
          glob: Type.Optional(
            Type.String({ description: "Search only files matching this workspace-relative glob, e.g. **/*.ts. Omit the leading slash.", minLength: 1 }),
          ),
          ignoreCase: Type.Optional(Type.Boolean({ description: "Ignore letter case (default: false)" })),
          literal: Type.Optional(Type.Boolean({ description: "Match the search text literally instead of interpreting it as a regular expression" })),
          context: Type.Optional(Type.Number({ description: "Extra lines before and after each match (default: 0, maximum: 10)", minimum: 0, maximum: 10 })),
          limit: Type.Optional(Type.Number({ description: "Maximum matches to return (default: 50, maximum: 200)", minimum: 1, maximum: 200 })),
        },
        { additionalProperties: false },
      ),
      risk: "read",
      permissions: ["repo:read"],
      requiresConfirmation: false,
      timeoutMs: 15_000,
      maxRetries: 2,
      idempotent: true,
      source: "local",
    },
    async handler({ args }) {
      const scope = sandbox.check(optionalText(args, "path") ?? ".");
      const raw = text(args, "pattern");
      let tester: (line: string) => boolean;
      try {
        const source = args.literal === true ? raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : raw;
        const regexp = new RegExp(source, args.ignoreCase === true ? "i" : "");
        tester = (line) => regexp.test(line);
      } catch (error) {
        throw new ToolRuntimeError("INVALID_PATTERN", error instanceof Error ? error.message : "Invalid regular expression");
      }
      const glob = optionalText(args, "glob");
      const around = integer(args, "context", 0);
      const limit = integer(args, "limit", 50);

      const rows: string[] = [];
      let hits = 0;
      let files = 0;
      let bytes = 0;
      search: for (const filePath of await collectFiles(sandbox, scope)) {
        files += 1;
        if (glob && !matchesPattern(rel(sandbox, filePath), glob)) continue;
        const buffer = await readFile(filePath);
        bytes += buffer.length;
        if (isBinary(buffer)) continue;
        const path = rel(sandbox, filePath);
        const lines = buffer.toString("utf8").split("\n");
        for (let index = 0; index < lines.length; index += 1) {
          if (!tester(lines[index])) continue;
          hits += 1;
          const from = Math.max(0, index - around);
          for (let cursor = from; cursor < index; cursor += 1) {
            rows.push(`${path}-${cursor + 1}- ${lines[cursor].trimEnd()}`);
          }
          rows.push(`${path}:${index + 1}: ${lines[index].slice(0, GREP_LINE_CHARS).trimEnd()}`);
          for (let cursor = index + 1; cursor <= Math.min(lines.length - 1, index + around); cursor += 1) {
            rows.push(`${path}-${cursor + 1}- ${lines[cursor].trimEnd()}`);
          }
          if (hits >= limit) break search;
        }
      }
      return [
        `${raw} · matches: ${hits} (${files} files scanned / ${formatBytes(bytes)})` +
          (hits === 0 ? " · no matches; change the keyword or inspect the directory with list_files" : "") +
          (hits >= limit ? " · limit reached; narrow path or increase limit" : ""),
        ...rows,
      ].join("\n");
    },
  };
}

async function collectFiles(sandbox: Sandbox, scope: string): Promise<string[]> {
  const info = await stat(scope);
  if (info.isFile()) return [scope];
  const files: string[] = [];
  for await (const filePath of walkFiles(scope)) files.push(filePath);
  return files;
}
