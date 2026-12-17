import { appendFile, mkdir, open, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { artisignHome } from "../daemon/global-config.js";
import { ToolError } from "../tools/types.js";

export type PushLogLine = {
  at: string;
  source: "agent" | "human";
  client?: string;
  repo: string;
  url: string | null;
  branch: string;
  old: string | null;
  new: string | null;
  commits: number;
  result: "pushed" | "up_to_date" | "refused" | "failed";
  reason?: string;
};

/** `$ARTISIGN_HOME/push-log.jsonl`: append-only, outside the workspace. Nothing reads, rewrites or deletes it. */
export const pushLogPath = (): string => join(artisignHome(), "push-log.jsonl");

/** Opens the log for append before anything is pushed; the push does not happen when this fails. */
export async function openPushLog(): Promise<FileHandle> {
  try {
    await mkdir(artisignHome(), { recursive: true });
    const handle = await open(pushLogPath(), "a");
    // Windows lets a directory be opened for append; the write would fail only after the push.
    if (!(await handle.stat()).isFile()) {
      await handle.close();
      throw new Error("not a file");
    }
    return handle;
  } catch {
    throw new ToolError("io_error", "the push log cannot be written, so nothing was pushed", "push_log_unwritable");
  }
}

export async function writePushLog(handle: FileHandle, line: PushLogLine): Promise<void> {
  try {
    await appendFile(handle, `${JSON.stringify(line)}\n`);
  } catch (err) {
    console.error(`push log: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    await handle.close().catch(() => undefined);
  }
}
