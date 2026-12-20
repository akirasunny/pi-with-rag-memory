import { Type } from "typebox";
import type { ManagedTool } from "../domain.js";
import { ToolRuntimeError } from "../domain.js";
import type { Sandbox } from "../sandbox.js";
import { flag, optionalText } from "./args.js";
import { clipHead } from "./clip.js";

export function createGitStatusTool(sandbox: Sandbox): ManagedTool {
  return {
    metadata: {
      internalName: "git_status",
      description: "Show workspace changes with git status --porcelain. Check before and after editing to verify that only the intended files changed.",
      version: "2.0.0",
      parameters: Type.Object({}, { additionalProperties: false }),
      risk: "read",
      permissions: ["git:read"],
      requiresConfirmation: false,
      timeoutMs: 10_000,
      maxRetries: 2,
      idempotent: true,
      source: "local",
    },
    async handler({ signal }) {
      const output = await git(sandbox, ["status", "--porcelain=v1"], signal);
      return output === "" ? "Working tree clean" : output;
    },
  };
}

export function createGitDiffTool(sandbox: Sandbox): ManagedTool {
  return {
    metadata: {
      internalName: "git_diff",
      description: "Show the diff between the working tree and index. Set staged to compare the index with HEAD, or supply path to narrow the diff.",
      version: "2.0.0",
      parameters: Type.Object(
        {
          staged: Type.Optional(Type.Boolean({ description: "Show staged changes when true" })),
          path: Type.Optional(Type.String({ description: "Restrict the diff to this workspace-relative file or directory", minLength: 1 })),
        },
        { additionalProperties: false },
      ),
      risk: "read",
      permissions: ["git:read"],
      requiresConfirmation: false,
      timeoutMs: 10_000,
      maxRetries: 2,
      idempotent: true,
      source: "local",
    },
    async handler({ args, signal }) {
      const target = optionalText(args, "path");
      if (target) sandbox.check(target);
      const argv = ["diff", ...(flag(args, "staged") ? ["--cached"] : []), "--", target ?? "."];
      const output = await git(sandbox, argv, signal);
      return output === "" ? "No differences" : output;
    },
  };
}

async function git(sandbox: Sandbox, argv: string[], signal: AbortSignal | undefined): Promise<string> {
  const result = await sandbox.exec({ argv: ["git", ...argv], signal, timeoutMs: 10_000 });
  if (result.timed_out) throw new ToolRuntimeError("GIT_TIMEOUT", `git ${argv.join(" ")} timed out`);
  if (result.exit_code !== 0) {
    throw new ToolRuntimeError("GIT_FAILED", result.stderr.trim() || `git ${argv.join(" ")} exited with code ${result.exit_code}`);
  }
  const clip = clipHead(result.stdout, sandbox.rules.maxOutputChars);
  if (clip.truncated) return `${clip.text}\n[Diff clipped to ${sandbox.rules.maxOutputChars} characters. Limit the scope with path.]`;
  return clip.text.trimEnd();
}
