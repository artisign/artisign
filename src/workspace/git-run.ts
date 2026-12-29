import { spawn } from "node:child_process";
import { GIT_FLAGS } from "../store/git.js";

/** A git call that exited non-zero, could not start or ran out of time. `stderr` is raw: redact before it leaves the process. */
export class GitFailure extends Error {
  constructor(
    message: string,
    readonly stderr: string,
    readonly code: number | null,
    readonly timedOut: boolean,
    /** Whatever stdout held when git failed (a `--no-index` diff exits 1 with output). */
    readonly stdout: string = "",
  ) {
    super(message);
  }
}

export type GitRunOptions = {
  cwd?: string;
  binary: string;
  timeoutMs: number;
  killGraceMs: number;
  /** Once stdout passes this many bytes the rest is discarded and git is stopped; hitting it is not an error (`truncated`). */
  maxStdoutBytes?: number;
  /** Exit codes besides 0 that are an answer, not a failure (`diff --no-index` exits 1 for "differences"). */
  okCodes?: number[];
  /**
   * Never contact a remote: a partial clone does not fetch a missing object, the call fails instead. Older git versions
   * ignore `GIT_NO_LAZY_FETCH`; the empty `GIT_ALLOW_PROTOCOL` allows no transport on any version, and the empty
   * `fetch.bundleURI` keeps them from starting a transfer before they look at the protocol.
   */
  localOnly?: boolean;
};

/**
 * Runs git without a shell: arguments as an array, stdin closed, no terminal prompts, English messages.
 * On expiry the process group gets SIGTERM, and SIGKILL after `killGraceMs`.
 */
export function runGit(args: string[], options: GitRunOptions): Promise<{ stdout: string; stderr: string; truncated: boolean }> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(options.binary, [...GIT_FLAGS, ...(options.localOnly ? ["-c", "fetch.bundleURI="] : []), ...args], {
      cwd: options.cwd,
      // GIT_OPTIONAL_LOCKS=0: read calls (status, diff) never refresh the index behind the caller's back.
      env: { ...process.env, LC_ALL: "C", GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", ...(options.localOnly ? { GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "" } : {}) },
      stdio: ["ignore", "pipe", "pipe"],
      // Its own process group (no controlling terminal either), so a timeout takes git's helpers (ssh, remote-https) with it.
      detached: process.platform !== "win32",
      windowsHide: true,
    });
    const chunks: Buffer[] = [];
    let size = 0;
    let truncated = false;
    let stderr = "";
    let timedOut = false;
    let killTimer: NodeJS.Timeout | undefined;
    const max = options.maxStdoutBytes;
    child.stdout.on("data", (chunk: Buffer) => {
      if (truncated) return;
      if (max !== undefined && size + chunk.length > max) {
        chunks.push(chunk.subarray(0, max - size));
        size = max;
        truncated = true;
        signal("SIGTERM");
        killTimer = setTimeout(() => signal("SIGKILL"), options.killGraceMs);
        return;
      }
      chunks.push(chunk);
      size += chunk.length;
    });
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));

    const signal = (name: NodeJS.Signals): void => {
      try {
        if (process.platform !== "win32" && child.pid !== undefined) process.kill(-child.pid, name);
        else child.kill(name);
      } catch {
        // already gone
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      signal("SIGTERM");
      killTimer = setTimeout(() => signal("SIGKILL"), options.killGraceMs);
    }, options.timeoutMs);

    child.on("error", (err) => {
      clearTimeout(timer);
      clearTimeout(killTimer);
      reject(new GitFailure(err.message, "", null, false));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      clearTimeout(killTimer);
      const stdout = Buffer.concat(chunks).toString();
      if (timedOut) reject(new GitFailure("git timed out", stderr, code, true, stdout));
      else if (truncated) resolvePromise({ stdout, stderr, truncated });
      else if (code !== 0 && !(code !== null && options.okCodes?.includes(code))) reject(new GitFailure(`git exited with code ${code}`, stderr, code, false, stdout));
      else resolvePromise({ stdout, stderr, truncated });
    });
  });
}
