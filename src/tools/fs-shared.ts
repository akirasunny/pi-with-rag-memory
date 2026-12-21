import { readdir } from "node:fs/promises";
import { join } from "node:path";

/** Skip dependency directories and build outputs during repository traversal. */
export const IGNORED_DIRECTORIES = new Set(["node_modules", ".git", "dist", "build", "coverage", ".next"]);

const MAX_DEPTH = 16;

export async function* walkFiles(directory: string, depth = 0): AsyncGenerator<string> {
  if (depth > MAX_DEPTH) return;
  const entries = await readdir(directory, { withFileTypes: true });
  entries.sort((left, right) => left.name.localeCompare(right.name));
  for (const entry of entries) {
    const absolutePath = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (IGNORED_DIRECTORIES.has(entry.name)) continue;
      yield* walkFiles(absolutePath, depth + 1);
    } else if (entry.isFile()) {
      yield absolutePath;
    }
  }
}

/** Treat a NUL byte as binary content without checking file signatures. */
export function isBinary(buffer: Buffer): boolean {
  const sample = buffer.subarray(0, 8_000);
  return sample.includes(0);
}
