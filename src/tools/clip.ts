export interface ClipResult {
  text: string;
  truncated: boolean;
  total_chars: number;
}

/**
 * Keep the first maxChars characters. Tool output and agent history use the same character measure. pi's
 * truncateHead instead limits lines and bytes (truncate.d.ts:4-8).
 */
export function clipHead(value: string, maxChars: number): ClipResult {
  if (value.length <= maxChars) return { text: value, truncated: false, total_chars: value.length };
  return { text: value.slice(0, maxChars), truncated: true, total_chars: value.length };
}

/** Clip at whole-line boundaries and keep at least one line so a minified file still returns content. */
export function clipLinesHead(lines: string[], maxChars: number): { lines: string[]; truncated: boolean } {
  const kept: string[] = [];
  let used = 0;
  for (const line of lines) {
    used += line.length + 1;
    if (used > maxChars && kept.length > 0) break;
    kept.push(line);
  }
  return { lines: kept, truncated: kept.length < lines.length };
}

export function formatBytes(count: number): string {
  if (count < 1_024) return `${count} B`;
  if (count < 1_024 * 1_024) return `${(count / 1_024).toFixed(1)} KB`;
  return `${(count / 1_024 / 1_024).toFixed(1)} MB`;
}
