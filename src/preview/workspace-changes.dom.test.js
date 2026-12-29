// @vitest-environment jsdom
//
// CHR-1526 — Review code shows what is pushed and not yet in the default branch, says what it could not read, and never
// claims "no line changes" for counts git did not give (design `workspace-view-changes`, ADR-017 §4).
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import html from "./index.html?raw";
import { createChangesPanel } from "./workspace-changes.js";
import { json } from "./workspace-fake.test-helper.js";

const bodyHtml = html.slice(html.indexOf("<body>") + 6, html.lastIndexOf('<script type="module"'));
const $ = (sel) => document.querySelector(sel);
const flush = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
};
const file = (path, over = {}) => ({ path, status: "modified", binary: false, additions: 1, deletions: 0, ...over });
const answer = (over) => json(200, { uncommitted: [], ahead: [], pushed: [], pushed_commits: 0, truncated: false, warnings: [], ...over });

let calls, respond, panel;

beforeEach(() => {
  document.body.innerHTML = bodyHtml;
  calls = [];
  vi.stubGlobal("fetch", async (url, init) => {
    const input = JSON.parse(init.body);
    calls.push(input);
    return respond(input);
  });
  panel = createChangesPanel({ colEl: $("#ws-col-changes"), diffEl: $("#ws-col-diff"), onBack: () => {}, onCommit: () => {}, onPush: () => {} });
});
afterEach(() => vi.unstubAllGlobals());

const open = async (over = {}) => {
  panel.open({ repo: "library-app", repoLabel: "library-app", branch: "feature/loan", changes: 0, ahead: 0, gone: false, defaultBranch: "main", ...over });
  await flush();
};
const list = () => $("#ws-file-list").textContent;

describe("review code of an opened branch", () => {
  it("lists what is pushed and not in the default branch, with its patch, also on a fully pushed branch", async () => {
    respond = (input) => answer({ pushed: [file("design/screens/loan.html", input.path ? { patch: "@@ -1 +1 @@\n+pushed line\n" } : {})], pushed_commits: 3 });
    await open();
    expect(calls[0]).toMatchObject({ pushed: true });
    expect(list()).toContain("Pushed, not in main");
    expect(list()).toContain("3 commits, 1 file");
    expect(calls[1]).toMatchObject({ path: "design/screens/loan.html", pushed: true });
    expect($("#ws-col-diff").textContent).toContain("pushed line");
  });

  it("says that the unpushed files could not be read, and still shows the uncommitted ones", async () => {
    respond = (input) =>
      input.pushed
        ? json(500, { code: "git_error", message: "fatal: bad object" })
        : json(200, { uncommitted: [file("a.txt", { patch: "@@ -1 +1 @@\n+x\n" })], ahead: null, base: null, truncated: false, warnings: [{ kind: "repo_unreadable", message: "fatal: bad object\nmore" }] });
    await open({ changes: 1 });
    expect(list()).toContain("a.txt");
    expect(list()).toContain("Commits can't be compared");
    expect(list()).toContain("fatal: bad object");
    expect(calls.at(-1)).not.toHaveProperty("pushed");
  });

  it("shows unknown line counts as unknown, never as no line changes", async () => {
    respond = () => answer({ ahead: [file("big.bin", { additions: null, deletions: null, binary: null, patch: null })] });
    await open({ ahead: 1 });
    expect(list()).toContain("line counts unknown");
    expect($("#ws-col-diff").textContent).not.toContain("No line changes");
    expect($("#ws-col-diff").textContent).toContain("can’t be read");
  });

  it("says that the list is cut", async () => {
    respond = () => answer({ uncommitted: [file("a")], truncated: true });
    await open({ changes: 1 });
    expect(list()).toContain("Showing the first 1,000 changed files.");
  });

  it("offers to push a branch that is gone from origin again", async () => {
    respond = () => answer({});
    await open({ gone: true, ahead: 4 });
    expect($("#ws-changes-push").textContent).toBe("Push to origin again…");
    expect($("#ws-changes-push").disabled).toBe(false);
    panel.setCounts({ gone: false, ahead: 0 });
    expect($("#ws-changes-push").disabled).toBe(true);
  });

  it("offers no Try again for a repository without commits, and names a file that has no changes any more", async () => {
    respond = () => json(409, { code: "invalid_state", reason: "empty_repository", message: "empty" });
    await open();
    expect(list()).toContain("This repository has no commits yet, so there is nothing to compare.");
    expect($("#ws-changes-retry")).toBeNull();
    let gone = false;
    respond = (input) => {
      if (input.path === "a.txt") {
        gone = true;
        return json(404, { code: "not_found", reason: "file_not_changed", message: "x" });
      }
      return answer({ uncommitted: gone ? [file("b.txt", { patch: "@@ -1 +1 @@\n+y\n" })] : [file("a.txt"), file("b.txt")] });
    };
    await open({ changes: 2 });
    expect($("#ws-col-diff").textContent).toContain("a.txt has no changes any more.");
    expect(list()).toContain("b.txt");
  });

  it("10: says that the pushed files cannot be compared when the default branch is unknown, never that nothing changed", async () => {
    respond = () => answer({ pushed: null, pushed_commits: null });
    await open();
    expect(list()).not.toContain("No changed files");
    expect(list()).toContain("Pushed files can’t be compared");
  });

  it("11: is titled Review code with the branch below it", async () => {
    respond = () => answer({ pushed: [file("a")], pushed_commits: 1 });
    await open();
    expect($("#ws-changes-title").textContent).toBe("Review code");
    expect($("#ws-changes-branch").textContent).toBe("feature/loan");
    expect(list()).toContain("1 commit, 1 file");
  });
});
