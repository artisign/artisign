// CHR-1453 — the rules of the changes mode, from the use cases review-branch-changes and commit-external-repository
// (ADR-016 §4, design tag note chr-1449).
import { describe, it, expect } from "vitest";
import { binaryNote, countsOf, diffProblem, flatRows, insideProjects, parsePatch, pathParts, projectFoldersText, rowKey, sectionCount, sectionLabel, splitForCommit, truncatedNote } from "./workspace-diff.js";

const entry = (over = {}) => ({ path: "design/screens/loan-reminder.html", status: "modified", binary: false, additions: 14, deletions: 3, ...over });

describe("use case review-branch-changes: the rows", () => {
  it("splits the path at the last slash", () => {
    expect(pathParts(entry())).toEqual({ dir: "design/screens/", name: "loan-reminder.html", from: null });
    expect(pathParts(entry({ path: "README.md" }))).toEqual({ dir: "", name: "README.md", from: null });
  });

  it("a rename shows the old name in front, with its folder only when the folder changed", () => {
    expect(pathParts(entry({ status: "renamed", path: "design/screens/reminder-sent.html", old_path: "design/screens/reminder-done.html" }))).toEqual({ dir: "design/screens/", name: "reminder-sent.html", from: "reminder-done.html" });
    expect(pathParts(entry({ status: "renamed", path: "design/b/x.html", old_path: "design/a/x.html" })).from).toBe("design/a/x.html");
  });

  it("a nested repository is one entry ending in a slash", () => {
    expect(pathParts(entry({ path: "vendor/lib/", directory: true, status: "added", untracked: true }))).toEqual({ dir: "vendor/", name: "lib/", from: null });
  });

  it("counts: +N and −N with zero parts left out; untracked, binary and folder say so in words", () => {
    expect(countsOf(entry())).toEqual({ kind: "counts", added: "+14", removed: "\u22123" });
    expect(countsOf(entry({ additions: 38, deletions: 0 }))).toEqual({ kind: "counts", added: "+38", removed: null });
    expect(countsOf(entry({ additions: 0, deletions: 22 }))).toEqual({ kind: "counts", added: null, removed: "\u221222" });
    expect(countsOf(entry({ untracked: true, status: "added", additions: null, deletions: null, binary: null }))).toEqual({ kind: "text", text: "new, untracked" });
    expect(countsOf(entry({ binary: true, additions: null, deletions: null }))).toEqual({ kind: "text", text: "binary" });
    expect(countsOf(entry({ directory: true, binary: null, additions: null, deletions: null }))).toEqual({ kind: "text", text: "folder" });
    expect(countsOf(entry({ additions: 0, deletions: 0 }))).toEqual({ kind: "text", text: "no line changes" });
  });

  it("flattens both sections in order, the same path in both sections is two rows, a null ahead is skipped", () => {
    const rows = flatRows({ uncommitted: [entry({ path: "a" }), entry({ path: "t.json" })], ahead: [entry({ path: "t.json" })] });
    expect(rows.map((r) => r.key)).toEqual([rowKey("uncommitted", "a"), rowKey("uncommitted", "t.json"), rowKey("ahead", "t.json")]);
    expect(flatRows({ uncommitted: [entry()], ahead: null })).toHaveLength(1);
  });

  it("counts a section: files, and commits when known", () => {
    expect(sectionCount([entry()])).toBe("1 file");
    expect(sectionCount([entry(), entry()], 2)).toBe("2 commits \u00b7 2 files");
    expect(sectionCount(Array.from({ length: 1000 }, () => entry()))).toBe("1,000 files");
  });
});

describe("use case review-branch-changes: one file's diff", () => {
  const patch = [
    "diff --git a/f.html b/f.html",
    "index 111..222 100644",
    "--- a/f.html",
    "+++ b/f.html",
    "@@ -12,3 +12,4 @@ <section id=\"x\">",
    " keep",
    "-old line",
    "+new line",
    "+<script>alert(1)</script>",
    " tail",
    "\\ No newline at end of file",
    "@@ -31,1 +33,1 @@",
    "-a",
    "+b",
    "",
  ].join("\n");

  it("skips the file header and numbers lines from the hunk header", () => {
    const lines = parsePatch(patch);
    expect(lines.map((l) => l.type)).toEqual(["hunk", "context", "removed", "added", "added", "context", "note", "hunk", "removed", "added"]);
    expect(lines[0].text).toBe('@@ -12,3 +12,4 @@ <section id="x">');
    expect(lines[1]).toMatchObject({ old: 12, new: 12, text: "keep" });
    expect(lines[2]).toMatchObject({ old: 13, new: null, text: "old line" });
    expect(lines[3]).toMatchObject({ old: null, new: 13, text: "new line" });
    expect(lines[5]).toMatchObject({ old: 14, new: 15, text: "tail" });
    expect(lines[6]).toMatchObject({ type: "note", text: "No newline at end of file" });
    expect(lines[8]).toMatchObject({ old: 31, new: null });
    expect(lines[9]).toMatchObject({ old: null, new: 33 });
  });

  it("keeps file content as text: markup in a line stays a string for the DOM layer to escape", () => {
    expect(parsePatch(patch)[4].text).toBe("<script>alert(1)</script>");
  });

  it("handles CRLF, a blank context line, and a patch with no hunk", () => {
    expect(parsePatch("@@ -1,2 +1,2 @@\r\n a\r\n\r\n").map((l) => l.text)).toEqual(["@@ -1,2 +1,2 @@", "a", ""]);
    expect(parsePatch("diff --git a/x b/y\nsimilarity index 100%\nrename from x\nrename to y\n")).toEqual([]);
    expect(parsePatch("")).toEqual([]);
  });

  it("binary and truncated notes say what happened, per section", () => {
    expect(binaryNote(entry({ status: "added" }), "uncommitted", "feature/loan")).toBe("artisign shows line changes for text files only. This file is new in feature/loan and not committed yet.");
    expect(binaryNote(entry({ status: "modified" }), "ahead", "main")).toBe("artisign shows line changes for text files only. This file is changed in main.");
    expect(truncatedNote(entry({ path: "design/flows.json", additions: 2140, deletions: 0 }), "ahead")).toBe("flows.json changed by 2,140 lines in these commits. The rest is cut at a line end. To read all of it, use git diff in the branch folder.");
    expect(truncatedNote(entry({ additions: null, deletions: null }), "uncommitted")).toContain("has more changes than fit here.");
  });

  it("maps a failed read to its state", () => {
    expect(diffProblem({ reason: "worktree_not_found" }, { branch: "f/x" })).toMatchObject({ state: "gone", title: "The changes of f/x can't be read" });
    expect(diffProblem({ reason: "empty_repository" }, { branch: "main" })).toMatchObject({ state: "empty", title: "No commits yet" });
    expect(diffProblem({ code: "git_error", reason: "git_failed", message: "fatal: bad object\nmore" }, { branch: "main" })).toMatchObject({ state: "failed", text: "fatal: bad object" });
  });
});

describe("use case commit-external-repository: what goes into the commit", () => {
  const dirs = ["design"];
  it("a file is inside when it lies in a project folder; a project at the top takes everything", () => {
    expect(insideProjects("design/screens/menu.html", dirs)).toBe(true);
    expect(insideProjects("design", dirs)).toBe(true);
    expect(insideProjects("designs/x.html", dirs)).toBe(false);
    expect(insideProjects("src/menu.js", dirs)).toBe(false);
    expect(insideProjects("README.md", ["."])).toBe(true);
    expect(insideProjects("README.md", [])).toBe(false);
  });

  it("splits the uncommitted files into will be committed and not included", () => {
    const list = ["design/screens/menu.html", "src/menu.js", "design/flows.json", "README.md"].map((path) => entry({ path }));
    const { included, outside } = splitForCommit(list, dirs);
    expect(included.map((e) => e.path)).toEqual(["design/screens/menu.html", "design/flows.json"]);
    expect(outside.map((e) => e.path)).toEqual(["src/menu.js", "README.md"]);
  });

  it("names the project folders", () => {
    expect(projectFoldersText(["design", "docs/ux/"])).toBe("design/, docs/ux/");
    expect(projectFoldersText(["."])).toBe("the whole checkout");
  });
});

describe("CHR-1526: what an opened branch's review needs", () => {
  it("says that line counts are unknown instead of no line changes", () => {
    expect(countsOf(entry({ additions: null, deletions: null, binary: null }))).toEqual({ kind: "text", text: "line counts unknown" });
  });

  it("walks the pushed files after the ones not pushed, and names the section by the default branch", () => {
    const rows = flatRows({ uncommitted: [entry({ path: "a" })], ahead: [], pushed: [entry({ path: "a" })] });
    expect(rows.map((r) => r.key)).toEqual(["uncommitted:a", "pushed:a"]);
    expect(sectionLabel("pushed", "trunk")).toBe("Pushed, not in trunk");
  });
});
