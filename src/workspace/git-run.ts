import { spawn } from "node:child_process";
import { GIT_FLAGS } from "../store/git.js";

/** A git call that exited non-zero, could not start or ran out of time. `stderr` is raw: redact before it leaves the process. */
export class GitFailure extends Error {
  constructor(
    message: string,
    readonly stderr: string,
    readonly code: number | null,
    readonly timedOut: boolean,
  ) {
    super(message);
  }
}

export type GitRunOptions = {
  cwd?: string;
  binary: string;
  timeoutMs: number;
  killGraceMs: number;
};

/**
 * Runs git without a shell: arguments as an array, stdin closed, no terminal prompts, English messages.
 * On expiry the process group gets SIGTERM, and SIGKILL after `killGraceMs`.
 */
export function runGit(args: string[], options: GitRunOptions): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(options.binary, [...GIT_FLAGS, ...args], {
      cwd: options.cwd,
      env: { ...process.env, LC_ALL: "C", GIT_TERMINAL_PROMPT: "0" },
      stdio: ["ignore", "pipe", "pipe"],
      // Its own process group (no controlling terminal either), so a timeout takes git's helpers (ssh, remote-https) with it.
      detached: process.platform !== "win32",
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let killTimer: NodeJS.Timeout | undefined;
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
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
      if (timedOut) reject(new GitFailure("git timed out", stderr, code, true));
      else if (code !== 0) reject(new GitFailure(`git exited with code ${code}`, stderr, code, false));
      else resolvePromise({ stdout, stderr });
    });
  });
}
