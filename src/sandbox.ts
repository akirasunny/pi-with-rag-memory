import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, matchesGlob, relative, resolve, sep } from "node:path";
import { spawn } from "node:child_process";
import { ToolRuntimeError } from "./domain.js";

export interface SandboxConfig {
  root: string;
  denyRead: string[];
  denyWrite: string[];
  /** Paths on allow_write may override deny_write. The exception list defaults to empty. */
  allowWrite?: string[];
  /** Maximum characters returned by a file read. */
  maxReadChars: number;
  /** Maximum characters returned from command output. */
  maxOutputChars: number;
  /** Byte limit on subprocess capture to bound memory use. */
  maxCaptureBytes: number;
  commandTimeoutMs: number;
  killGraceMs: number;
  secretEnvPattern: string;
}

export interface Violation {
  code: string;
  reason: string;
}

export interface ExecOptions {
  argv: string[];
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface ExecResult {
  exit_code: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  truncated: boolean;
  timed_out: boolean;
  duration_ms: number;
}

/**
 * Check workspace containment, denied reads, denied writes, and explicitly allowed write exceptions in
 * one place. Resolve symlinks through the nearest existing ancestor before checking paths.
 */
export class Sandbox {
  readonly root: string;

  constructor(private readonly config: SandboxConfig) {
    // Canonicalize the root too. On macOS /var points to /private/var, so comparing a canonical candidate
    // with an unresolved root would reject valid paths.
    const resolved = resolve(config.root);
    this.root = existsSync(resolved) ? realpathSync.native(resolved) : resolved;
  }

  get rules(): SandboxConfig {
    return this.config;
  }

  absolute(input: string): string {
    return isAbsolute(input) ? resolve(input) : resolve(this.root, input);
  }

  canonical(absolutePath: string): string {
    let cursor = absolutePath;
    const tail: string[] = [];
    for (;;) {
      try {
        return resolve(realpathSync.native(cursor), ...tail);
      } catch {
        const parent = dirname(cursor);
        if (parent === cursor) return absolutePath;
        tail.unshift(basename(cursor));
        cursor = parent;
      }
    }
  }

  isInside(candidate: string): boolean {
    const diff = relative(this.root, candidate);
    return diff === "" || (!diff.startsWith(`..${sep}`) && diff !== ".." && !isAbsolute(diff));
  }

  relativeOf(absolutePath: string): string {
    return relative(this.root, absolutePath).split(sep).join("/");
  }

  inspect(input: string, options: { write?: boolean } = {}): Violation | undefined {
    const absolutePath = this.absolute(input);
    const real = this.canonical(absolutePath);
    if (!this.isInside(real)) {
      return { code: "PATH_OUT_OF_WORKSPACE", reason: `Path ${input} resolves outside workspace ${this.root}` };
    }
    const rel = this.relativeOf(real) || ".";
    if (matchesAny(rel, this.config.denyRead)) {
      return { code: "PATH_DENY_READ", reason: `${rel} matches deny_read` };
    }
    if (options.write && matchesAny(rel, this.config.denyWrite)) {
      // Allow listed exceptions within a denied subtree, such as the directory for new tests.
      if (!matchesAny(rel, this.config.allowWrite ?? [])) {
        return { code: "PATH_DENY_WRITE", reason: `${rel} matches deny_write` };
      }
    }
    return undefined;
  }

  check(input: string, options: { write?: boolean } = {}): string {
    const violation = this.inspect(input, options);
    if (violation) throw new ToolRuntimeError(violation.code, violation.reason);
    return this.absolute(input);
  }

  commandEnv(): NodeJS.ProcessEnv {
    const pattern = new RegExp(this.config.secretEnvPattern, "i");
    return Object.fromEntries(Object.entries(process.env).filter(([key]) => !pattern.test(key)));
  }

  async exec(options: ExecOptions): Promise<ExecResult> {
    const timeoutMs = options.timeoutMs ?? this.config.commandTimeoutMs;
    const maxCaptureBytes = this.config.maxCaptureBytes;
    const startedAt = Date.now();
    const detached = process.platform !== "win32";

    return await new Promise<ExecResult>((resolvePromise, rejectPromise) => {
      const [command, ...args] = options.argv;
      const child = spawn(command, args, {
        cwd: this.root,
        env: this.commandEnv(),
        stdio: ["ignore", "pipe", "pipe"],
        detached,
      });

      let stdout = "";
      let stderr = "";
      let outBytes = 0;
      let truncated = false;
      let timedOut = false;
      let killTimer: NodeJS.Timeout | undefined;

      const kill = (signal: NodeJS.Signals) => {
        try {
          if (detached && child.pid) process.kill(-child.pid, signal);
          else child.kill(signal);
        } catch {
          // The process has already exited.
        }
      };

      const accumulate = (chunk: Buffer, target: "stdout" | "stderr") => {
        outBytes += chunk.length;
        if (outBytes > maxCaptureBytes) {
          truncated = true;
          return;
        }
        if (target === "stdout") stdout += chunk.toString("utf8");
        else stderr += chunk.toString("utf8");
      };

      child.stdout.on("data", (chunk: Buffer) => accumulate(chunk, "stdout"));
      child.stderr.on("data", (chunk: Buffer) => accumulate(chunk, "stderr"));

      const timer = setTimeout(() => {
        timedOut = true;
        kill("SIGTERM");
        killTimer = setTimeout(() => kill("SIGKILL"), this.config.killGraceMs);
      }, timeoutMs);

      const abortListener = () => {
        timedOut = true;
        kill("SIGTERM");
        killTimer = setTimeout(() => kill("SIGKILL"), this.config.killGraceMs);
      };
      options.signal?.addEventListener("abort", abortListener, { once: true });

      child.once("error", (error) => {
        cleanup();
        rejectPromise(error);
      });

      child.once("close", (exitCode, signal) => {
        cleanup();
        resolvePromise({
          exit_code: exitCode,
          signal,
          stdout: truncated ? `${stdout}\n[Subprocess capture exceeded ${maxCaptureBytes} bytes. Remaining output was discarded.]` : stdout,
          stderr,
          truncated,
          timed_out: timedOut,
          duration_ms: Date.now() - startedAt,
        });
      });

      function cleanup(): void {
        clearTimeout(timer);
        if (killTimer) clearTimeout(killTimer);
        options.signal?.removeEventListener("abort", abortListener);
      }
    });
  }
}

function matchesAny(relPath: string, patterns: string[]): boolean {
  return patterns.some((pattern) => matchesGlob(relPath, pattern));
}
