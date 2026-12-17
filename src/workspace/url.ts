import { redactUserinfo } from "./redact.js";
import { isAbsolute } from "node:path";
import { ToolError } from "../tools/types.js";

const REPO_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function refuse(reason: string, message: string): never {
  throw new ToolError("validation_failed", message, reason);
}

/**
 * Accepts `https://host[:port]/path` (no user info), `ssh://[user@]host[:port]/path` and scp-like `user@host:path`.
 * `allowLocalPaths` is the test seam's switch for bare repositories on disk; nothing else is relaxed by it.
 */
export function validateCloneUrl(url: string, allowLocalPaths = false): void {
  if (url.startsWith("-")) refuse("url_scheme", "the URL must not start with '-'");
  if (/^[A-Za-z][A-Za-z0-9+.-]*::/.test(url)) refuse("url_scheme", "transport helpers (<transport>::) are not allowed — use an https or ssh URL");
  if (/\s/.test(url) || [...url].some((char) => char.charCodeAt(0) < 0x20)) refuse("url_scheme", "the URL contains whitespace or control characters");

  const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/(.*)$/.exec(url);
  if (scheme) {
    const name = scheme[1]!.toLowerCase();
    if (name !== "https" && name !== "ssh") refuse("url_scheme", `the scheme ${name}:// is not allowed — use https or ssh`);
    const authority = scheme[2]!.split("/")[0]!;
    const at = authority.lastIndexOf("@");
    const userinfo = at === -1 ? "" : authority.slice(0, at);
    const host = at === -1 ? authority : authority.slice(at + 1);
    if (host === "") refuse("url_local", "the URL has no host");
    if (name === "https" && at !== -1) refuse("url_credentials", "https URLs must not carry user info — credentials come from the host's git setup");
    if (name === "ssh" && userinfo.includes(":")) refuse("url_credentials", "ssh URLs must not carry a password — credentials come from the host's git setup");
    return;
  }

  if (allowLocalPaths && isAbsolute(url)) return;
  if (/^(\/|\.{1,2}[\\/]|~|[A-Za-z]:[\\/]|\\\\)/.test(url)) refuse("url_local", "local paths are not allowed — use an https or ssh URL");

  const scp = /^([^@\s/]+)@([^@\s/:]+):(.+)$/.exec(url);
  if (scp) {
    if (scp[1]!.includes(":")) refuse("url_credentials", "scp-style URLs must not carry a password — credentials come from the host's git setup");
    return;
  }
  refuse("url_local", "not an https or ssh git URL (accepted: https://host/path, ssh://host/path, user@host:path)");
}

/** The last path segment of a clone URL without `.git`. */
export function deriveRepoName(url: string): string {
  const segments = url.replace(/[/\\]+$/, "").split(/[/:\\]/);
  return (segments[segments.length - 1] ?? "").replace(/\.git$/, "");
}

export function validateRepoName(name: string): void {
  if (!REPO_NAME.test(name)) {
    refuse("invalid_name", `"${redactUserinfo(name)}" is not a valid repository name — letters, digits, '.', '_' and '-', starting with a letter or digit`);
  }
}
