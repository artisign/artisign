import { describe, it, expect } from "vitest";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ToolError } from "../tools/index.js";
import { redactUserinfo } from "./redact.js";
import { decodeBranch, encodeBranch } from "./encode.js";
import { deriveRepoName, validateCloneUrl, validateRepoName } from "./url.js";
import { toToolError } from "./core.js";
import { GitFailure } from "./git-run.js";

function refusal(fn: () => void): { code: string; reason?: string } {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(ToolError);
    const { code, reason } = err as ToolError;
    return { code, reason };
  }
  throw new Error("expected a ToolError");
}

describe("redactUserinfo (ADR-015 §3)", () => {
  it("replaces user info after any scheme", () => {
    expect(redactUserinfo("fatal: unable to access 'https://user:secret@example.com/r.git/': boom")).toBe(
      "fatal: unable to access 'https://***@example.com/r.git/': boom",
    );
    expect(redactUserinfo("ssh://git:pw@host:22/x.git and https://tok@h/y")).toBe("ssh://***@host:22/x.git and https://***@h/y");
  });

  it("leaves text without user info alone", () => {
    expect(redactUserinfo("https://example.com/a@b")).toBe("https://example.com/a@b");
    expect(redactUserinfo("git@github.com:acme/library-app.git")).toBe("git@github.com:acme/library-app.git");
  });
});

describe("branch folder encoding (ADR-015 §2)", () => {
  it("encodes every byte outside [A-Za-z0-9._-] as uppercase %XX", () => {
    expect(encodeBranch("main")).toBe("main");
    expect(encodeBranch("design/login")).toBe("design%2Flogin");
    expect(encodeBranch("100%")).toBe("100%25");
    expect(encodeBranch("a<b>|c\"d")).toBe("a%3Cb%3E%7Cc%22d");
    expect(encodeBranch("feat/ü")).toBe("feat%2F%C3%BC");
  });

  it("round-trips names with slashes, percent signs and Windows-invalid characters", () => {
    for (const name of ["feature/loan-reminders", "rel/100%-done", "x<y>|z\"w", "a/b/c", "feat/ü-ß", "%2F", "v1.0_x"]) {
      expect(decodeBranch(encodeBranch(name))).toBe(name);
    }
  });

  it("never produces a character a Windows or macOS folder name rejects", () => {
    expect(encodeBranch("a/b\\c:d*e?f\"g<h>i|j")).toMatch(/^[A-Za-z0-9._%-]+$/);
  });
});

describe("clone URL validation (ADR-015 §5)", () => {
  it.each([
    ["file:///tmp/x.git", "url_scheme"],
    ["ext::sh -c 'touch /tmp/pwn'", "url_scheme"],
    ["fd::17/x", "url_scheme"],
    ["http://example.com/acme/x.git", "url_scheme"],
    ["git://example.com/acme/x.git", "url_scheme"],
    ["ftp://example.com/acme/x.git", "url_scheme"],
    ["-oProxyCommand=evil", "url_scheme"],
    ["--upload-pack=evil", "url_scheme"],
    ["/srv/repos/x.git", "url_local"],
    ["./x.git", "url_local"],
    ["../x.git", "url_local"],
    ["~/x.git", "url_local"],
    ["x.git", "url_local"],
    ["C:\\repos\\x.git", "url_local"],
    ["https://user:pw@example.com/acme/x.git", "url_credentials"],
    ["https://token@example.com/acme/x.git", "url_credentials"],
    ["ssh://user:pw@example.com/acme/x.git", "url_credentials"],
    ["user:pw@example.com:acme/x.git", "url_credentials"],
  ])("refuses %s as validation_failed / %s", (url, reason) => {
    expect(refusal(() => validateCloneUrl(url))).toEqual({ code: "validation_failed", reason });
  });

  it.each([
    "https://github.com/acme/library-app.git",
    "https://example.com:8443/acme/library-app",
    "ssh://git@example.com/acme/library-app.git",
    "ssh://example.com:2222/acme/library-app.git",
    "git@github.com:acme/library-app.git",
  ])("accepts %s", (url) => {
    expect(() => validateCloneUrl(url)).not.toThrow();
  });

  it("under the test seam only, accepts an absolute local path of the host OS (drive letters and UNC included) and nothing relative", () => {
    expect(() => validateCloneUrl(join(tmpdir(), "remote.git"), true)).not.toThrow();
    expect(() => validateCloneUrl(join(tmpdir(), "remote.git"), false)).toThrow();
    for (const url of ["./x.git", "../x.git", "~/x.git", "x.git"]) {
      expect(refusal(() => validateCloneUrl(url, true))).toEqual({ code: "validation_failed", reason: "url_local" });
    }
    expect(refusal(() => validateCloneUrl("file:///tmp/x.git", true)).reason).toBe("url_scheme");
  });

  it("derives the repository name from the last path segment without .git", () => {
    expect(deriveRepoName("https://github.com/acme/library-app.git")).toBe("library-app");
    expect(deriveRepoName("git@github.com:acme/cafe-finder.git")).toBe("cafe-finder");
    expect(deriveRepoName("ssh://git@example.com:2222/acme/tools/")).toBe("tools");
    expect(deriveRepoName("https://example.com/acme/x")).toBe("x");
  });

  it.each(["", "..", ".", "a/b", "a\\b", "-x", ".hidden", "a b", "x:y", "ü"])("refuses the repository name %j as invalid_name", (name) => {
    expect(refusal(() => validateRepoName(name))).toEqual({ code: "validation_failed", reason: "invalid_name" });
  });

  it.each(["library-app", "a", "A1._-x", "9lives"])("accepts the repository name %s", (name) => {
    expect(() => validateRepoName(name)).not.toThrow();
  });
});

describe("toToolError", () => {
  const failure = (stderr: string): ToolError => toToolError(new GitFailure("git exited with code 128", stderr, 128, false)) as ToolError;

  it("skips the progress line of worktree add and redacts the cause", () => {
    const err = failure("Preparing worktree (checking out 'topic')\nfatal: unable to access 'https://user:secret@example.com/r.git/'\n");
    expect(err).toMatchObject({ code: "git_error", reason: "git_failed", message: "fatal: unable to access 'https://***@example.com/r.git/'" });
  });

  it("keeps the first line of every other failure", () => {
    expect(failure("error: first\nfatal: second\n").message).toBe("error: first");
    expect(failure("Preparing worktree (new branch 'x')\n").message).toBe("git exited with code 128");
  });
});
