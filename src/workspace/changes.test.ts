import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Workspace } from "./index.js";
import type { BranchCompareResult, DesignItem } from "./types.js";
import { createRemote, fakeGit, git, LOCAL_REMOTES, newWorkspace, pushToRemote, refusal, setupWorkspaceFixture, WINDOWS, type Remote, type WorkspaceFixture } from "./test-helpers.js";

vi.setConfig({ testTimeout: 30_000 });

const TOKENS = { color: { paper: "#fff", ink: "#111" }, typography: { body: { size: 16 } } };
const BASE_FILES = {
  "README.md": "library\n",
  "design/artisign.json": "{}\n",
  "design/screens/catalog.html": "<p>catalog</p>\n",
  "design/screens/catalog.meta.json": "{}\n",
  "design/screens/loans.html": "<p>loans</p>\n",
  "design/design-system/tokens.json": `${JSON.stringify(TOKENS)}\n`,
  "design/design-system/components/card.html": "<div></div>\n",
  "design/design-system/patterns/shelf.html": "<div></div>\n",
  "design/mockups/hall/mockup.json": "{}\n",
  "design/mockups/hall/a.html": "<p>a</p>\n",
  "design/usecases/cases/borrow.json": "{}\n",
  "design/usecases/personas.json": "[]\n",
};

describe("use case changes against the default branch (ADR-017 §2, §3)", () => {
  let fx: WorkspaceFixture;
  let ws: Workspace;
  let remote: Remote;
  let wt: string;
  const branch = "feature/design";

  beforeEach(async () => {
    fx = await setupWorkspaceFixture();
    ws = await newWorkspace();
    remote = await createRemote(fx, "library-app", BASE_FILES);
    await ws.cloneRepo({ url: remote.url });
    wt = (await ws.openBranch({ repo: "library-app", branch, create: true })).path;
  });
  afterEach(() => fx.cleanup());

  const compare = (path?: string, on = branch): Promise<BranchCompareResult> => ws.compareBranch({ repo: "library-app", branch: on, ...(path ? { path } : {}) });
  const put = async (path: string, content: string | Buffer, root = wt): Promise<void> => {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  };
  const commit = (message = "work", on = branch) => ws.commitBranch({ repo: "library-app", branch: on, message });
  const push = () => ws.pushBranch({ repo: "library-app", branch });
  const fetch = () => ws.listRepos({ repo: "library-app", fetch: true });
  const lines = (res: BranchCompareResult): string[] => res.items.map((i: DesignItem) => `${i.project} ${i.kind} ${i.name} ${i.status}`);
  /** Merges the branch into main on the remote, as a pull request would. */
  const mergeOnRemote = (squash: boolean): void => {
    git(remote.seed, "fetch", "origin");
    git(remote.seed, "checkout", "-q", "main");
    if (squash) {
      git(remote.seed, "merge", "--squash", `origin/${branch}`);
      git(remote.seed, "commit", "-qm", "squashed");
    } else git(remote.seed, "merge", "--no-ff", "-qm", "merged", `origin/${branch}`);
    git(remote.seed, "push", "origin", "main");
  };

  it("maps every kind of file and status; everything else is counted", async () => {
    await put("design/screens/catalog.html", "<p>new</p>\n");
    await rm(join(wt, "design/screens/loans.html"));
    await put("design/screens/search.html", "<p></p>\n");
    await put("design/screens/search.meta.json", "{}\n");
    await rm(join(wt, "design/design-system/components/card.html"));
    await put("design/design-system/patterns/shelf.html", "<div>b</div>\n");
    await put("design/design-system/patterns/row.html", "<div></div>\n");
    await put("design/mockups/hall/a.html", "<p>b</p>\n");
    await put("design/mockups/desk/mockup.json", "{}\n");
    await put("design/mockups/desk/a.html", "<p></p>\n");
    await rm(join(wt, "design/usecases/cases/borrow.json"));
    await put("design/usecases/cases/return.json", "{}\n");
    // Everything else, inside and outside the project.
    await put("design/usecases/personas.json", "[1]\n");
    await put("design/comments.jsonl", "{}\n");
    await put("design/screens/notes.txt", "x\n");
    await put("design/assets/logo.svg", "<svg/>\n");
    await put("README.md", "changed\n");
    await put("screens/outside.html", "<p></p>\n");
    const res = await compare();
    expect(lines(res)).toEqual([
      "design component card deleted",
      "design mockup desk added",
      "design mockup hall modified",
      "design pattern row added",
      "design pattern shelf modified",
      "design screen catalog modified",
      "design screen loans deleted",
      "design screen search added",
      "design use_case borrow deleted",
      "design use_case return added",
    ]);
    expect(res.other_files).toBe(6);
    expect(res.compared_to).toBe("origin/main");
    expect(res.uncommitted_files).toBe(18);
    expect(res.truncated).toBe(false);
    expect(res.files).toBeUndefined();
    expect(res.warnings).toEqual([]);
  });

  it("is identical before and after a push, apart from ahead and behind", async () => {
    await put("design/screens/catalog.html", "<p>committed</p>\n");
    await commit();
    await put("design/screens/search.html", "<p></p>\n");
    const before = await compare();
    expect(before).toMatchObject({ ahead: 1, behind: null, uncommitted_files: 1 });
    await push();
    const after = await compare();
    expect(after).toEqual({ ...before, ahead: 0, behind: 0 });
    expect(lines(after)).toEqual(["design screen catalog modified", "design screen search added"]);
    expect((await ws.branchDiff({ repo: "library-app", branch })).ahead).toEqual([]);
  });

  it("is net: added then deleted is absent; a side file alone means modified; a rename is two items", async () => {
    await put("design/screens/draft.html", "<p></p>\n");
    await commit("draft");
    await rm(join(wt, "design/screens/draft.html"));
    await put("design/screens/catalog.meta.json", '{"title":"Catalog"}\n');
    await rename(join(wt, "design/screens/loans.html"), join(wt, "design/screens/lending.html"));
    const res = await compare();
    expect(lines(res)).toEqual(["design screen catalog modified", "design screen lending added", "design screen loans deleted"]);
    expect(res.other_files).toBe(0);
  });

  it("counts a path removed from the index but still on disk as modified, with the net patch", async () => {
    git(wt, "rm", "-q", "--cached", "design/screens/loans.html");
    await put("design/screens/loans.html", "<p>loans again</p>\n");
    expect(lines(await compare())).toEqual(["design screen loans modified"]);
    const file = (await compare("design/screens/loans.html")).files![0]!;
    expect(file).toMatchObject({ status: "modified", untracked: true, additions: 1, deletions: 1 });
    expect(file.patch).toContain("-<p>loans</p>");
    expect(file.patch).toContain("+<p>loans again</p>");
  });

  it("lists token changes value by value", async () => {
    await put("design/design-system/tokens.json", JSON.stringify({ color: { paper: "#fff", ink: "#000", stamp: "#c00" } }, null, 2));
    expect(lines(await compare())).toEqual(["design token color.ink modified", "design token color.stamp added", "design token typography.body deleted"]);
  });

  it("counts a token file rewritten without a value change as another file", async () => {
    await put("design/design-system/tokens.json", JSON.stringify(TOKENS, null, 2));
    expect(await compare()).toMatchObject({ items: [], other_files: 1 });
  });

  it("lists one item `*` for an unparseable token file, and every token of a new or removed one", async () => {
    await put("design/design-system/tokens.json", "{ nope\n");
    expect(lines(await compare())).toEqual(["design token * modified"]);
    await rm(join(wt, "design/design-system/tokens.json"));
    expect(lines(await compare())).toEqual(["design token color.ink deleted", "design token color.paper deleted", "design token typography.body deleted"]);
    await put("kiosk/artisign.json", "{}\n");
    await put("kiosk/design-system/tokens.json", '{"color":{"paper":"#eee"}}\n');
    expect(lines(await compare()).filter((l) => l.startsWith("kiosk"))).toEqual(["kiosk token color.paper added"]);
  });

  it("maps files to the nearest of two projects, a nested one and a removed one", async () => {
    await put("artisign.json", "{}\n");
    await put("screens/top.html", "<p></p>\n");
    await put("design/kiosk/artisign.json", "{}\n");
    await put("design/kiosk/screens/scan.html", "<p></p>\n");
    await put("design/screens/search.html", "<p></p>\n");
    const res = await compare();
    expect(lines(res)).toEqual([". screen top added", "design screen search added", "design/kiosk screen scan added"]);
    expect(res.other_files).toBe(2);

    await rm(join(wt, "artisign.json"));
    await rm(join(wt, "screens"), { recursive: true });
    await rm(join(wt, "design"), { recursive: true });
    const removed = await compare();
    expect(lines(removed)).toContain("design screen catalog deleted");
    expect(lines(removed)).toContain("design component card deleted");
    expect(removed.other_files).toBe(2);
  });

  it.each([
    ["without an enclosing project", false],
    ["inside a root project", true],
  ])("counts files of a fixture project as other files, %s", async (_name, rootProject) => {
    if (rootProject) {
      await put("artisign.json", "{}\n");
      await commit();
      await push();
    }
    const base = (await compare()).other_files;
    const files = ["artisign.json", "screens/note.html", "design-system/tokens.json", "mockups/pad/mockup.json"].map((file) => `src/__fixtures__/notes-app/${file}`);
    for (const file of files) await put(file, "{}\n");
    // Below a project's own folders too.
    await put("design/mockups/__fixtures__/artisign.json", "{}\n");
    const added = await compare();
    expect(added.items).toEqual([]);
    expect(added.other_files).toBe(base + 5);

    await commit();
    await push();
    git(remote.seed, "fetch", "origin");
    git(remote.seed, "checkout", "-q", "main");
    git(remote.seed, "merge", "--ff-only", "-q", `origin/${branch}`);
    git(remote.seed, "push", "origin", "main");
    await fetch();
    await put(files[0]!, '{"name":"x"}\n');
    await put(files[1]!, "<p></p>\n");
    const modified = await compare();
    expect(modified.items).toEqual([]);
    expect(modified.other_files).toBe(2);

    await rm(join(wt, "src"), { recursive: true });
    const deleted = await compare();
    expect(deleted.items).toEqual([]);
    expect(deleted.other_files).toBe(4);
  });

  it("is empty on a clean default branch, lists commits not on origin when ahead or diverged, and is empty after a push", async () => {
    const main = join(fx.root, "library-app", "main");
    expect(await compare(undefined, "main")).toMatchObject({ items: [], other_files: 0, ahead: 0, behind: 0, uncommitted_files: 0 });
    await put("design/screens/search.html", "<p></p>\n", main);
    await commit("local", "main");
    expect(lines(await compare(undefined, "main"))).toEqual(["design screen search added"]);
    await pushToRemote(remote, "main", { "design/screens/theirs.html": "<p></p>\n" }, "theirs");
    await fetch();
    const diverged = await compare(undefined, "main");
    expect(lines(diverged)).toEqual(["design screen search added"]);
    expect(diverged).toMatchObject({ ahead: 1, behind: 1 });
    git(main, "rebase", "-q", "origin/main");
    git(main, "push", "-q", "origin", "main");
    expect(await compare(undefined, "main")).toMatchObject({ items: [], other_files: 0, ahead: 0 });
    // The local default branch has no part in another branch's comparison.
    expect(await compare()).toMatchObject({ items: [] });
  });

  it("is empty after a merge commit, apart from uncommitted work", async () => {
    await put("design/screens/search.html", "<p></p>\n");
    await commit();
    await push();
    mergeOnRemote(false);
    await fetch();
    expect(await compare()).toMatchObject({ items: [], other_files: 0 });
    await put("design/screens/catalog.html", "<p>more</p>\n");
    expect(lines(await compare())).toEqual(["design screen catalog modified"]);
  });

  it("keeps a squash-merged branch's changes, the remote branch kept or deleted; after merging the default branch in only the difference remains", async () => {
    await put("design/screens/search.html", "<p></p>\n");
    await commit();
    await push();
    mergeOnRemote(true);
    await fetch();
    expect(lines(await compare())).toEqual(["design screen search added"]);
    git(remote.seed, "push", "-q", "origin", "--delete", branch);
    await fetch();
    expect(lines(await compare())).toEqual(["design screen search added"]);
    git(wt, "merge", "-q", "--no-edit", "origin/main");
    await put("design/screens/search.html", "<p>after</p>\n");
    expect(lines(await compare())).toEqual(["design screen search modified"]);
  });

  it.skipIf(WINDOWS)("fails when git cannot compute the merge-base, instead of reporting nothing changed", async () => {
    await put("design/screens/search.html", "<p></p>\n");
    await commit();
    const binary = await fakeGit(fx, "no-merge-base", '*" merge-base "*', "exit 128");
    const broken = await newWorkspace({ ...LOCAL_REMOTES, gitBinary: binary });
    expect(await refusal(broken.compareBranch({ repo: "library-app", branch }))).toMatchObject({ code: "git_error" });
  });

  it.each([
    ["empty", ""],
    ["garbage", "nonsense\n"],
    ["pointing to a missing commit", `${"1".repeat(40)}\n`],
  ])("fails when origin/<default> is %s, instead of comparing with nothing", async (_name, content) => {
    await put("design/screens/search.html", "<p></p>\n");
    await commit();
    await writeFile(join(fx.root, "library-app", ".bare", "refs", "remotes", "origin", "main"), content);
    expect(await refusal(compare())).toMatchObject({ code: "git_error" });
  });

  it("lists uncommitted work only when the default branch is unknown or shares no history", async () => {
    await put("design/screens/search.html", "<p></p>\n");
    await commit();
    await put("design/screens/catalog.html", "<p>new</p>\n");
    const only = { base: null, compared_to: null, uncommitted_files: 1 };
    const bare = join(fx.root, "library-app", ".bare");
    const orphan = git(bare, "commit-tree", "-m", "other", git(bare, "mktree"));
    const main = git(bare, "rev-parse", "refs/remotes/origin/main");
    git(bare, "update-ref", "refs/remotes/origin/main", orphan);
    const unrelated = await compare();
    expect(unrelated).toMatchObject(only);
    expect(lines(unrelated)).toEqual(["design screen catalog modified"]);
    // origin/HEAD still names the default branch, but there is no ref for it.
    git(bare, "update-ref", "-d", "refs/remotes/origin/main");
    expect(await compare()).toMatchObject(only);
    git(bare, "update-ref", "refs/remotes/origin/main", main);
    git(bare, "symbolic-ref", "--delete", "refs/remotes/origin/HEAD");
    const unknown = await compare();
    expect(unknown).toMatchObject(only);
    expect(lines(unknown)).toEqual(["design screen catalog modified"]);
    const file = (await compare("design/screens/catalog.html")).files![0]!;
    expect(file.patch).toContain("+<p>new</p>");
  });

  it("returns one file's net patch over commits and uncommitted work, with no items", async () => {
    await put("design/screens/catalog.html", "<p>one</p>\n");
    await commit();
    await push();
    await put("design/screens/catalog.html", "<p>two</p>\n");
    const res = await compare("design/screens/catalog.html");
    expect(res).toMatchObject({ items: [], other_files: 0, truncated: false });
    expect(res.files).toMatchObject([{ path: "design/screens/catalog.html", status: "modified", binary: false, additions: 1, deletions: 1 }]);
    expect(res.files![0]!.patch).toContain("-<p>catalog</p>");
    expect(res.files![0]!.patch).toContain("+<p>two</p>");
    expect(res.files![0]!.patch).not.toContain("<p>one</p>");
  });

  it("applies the patch rules to untracked, binary, large and literally named files", async () => {
    await put("notes [1].txt", "hello\n");
    expect((await compare("notes [1].txt")).files![0]).toMatchObject({ status: "added", untracked: true, additions: 1, patch: expect.stringContaining("+hello") });
    await put("cover.bin", Buffer.from([0, 1, 2, 0, 255]));
    expect((await compare("cover.bin")).files![0]).toMatchObject({ binary: true, patch: null });
    await commit();
    expect((await compare("cover.bin")).files![0]).toMatchObject({ status: "added", binary: true, patch: null });
    await put("big.txt", "a line of text\n".repeat(20_000));
    git(wt, "add", "big.txt");
    expect((await compare("big.txt")).files![0]).toMatchObject({ patch_truncated: true });
    await mkdir(join(wt, "sub"));
    git(join(wt, "sub"), "init", "-q");
    await put("sub/f.txt", "x\n");
    git(join(wt, "sub"), "add", "-A");
    git(join(wt, "sub"), "commit", "-qm", "x");
    expect((await compare("sub/")).files![0]).toMatchObject({ directory: true, patch: null });
    expect((await compare()).other_files).toBe(4);
  });

  it("cuts items at 1000 and says so", async () => {
    await Promise.all(Array.from({ length: 1005 }, (_, i) => put(`design/screens/s${i}.html`, "<p></p>\n")));
    const res = await compare();
    expect(res.items).toHaveLength(1000);
    expect(res.truncated).toBe(true);
    expect(res.uncommitted_files).toBe(1005);
  });

  it("refuses an unchanged path and a branch without a worktree", async () => {
    expect(await refusal(compare("README.md"))).toMatchObject({ code: "not_found", reason: "file_not_changed" });
    expect(await refusal(compare("../../etc/passwd"))).toMatchObject({ reason: "file_not_changed" });
    expect(await refusal(compare(undefined, "nope"))).toMatchObject({ code: "not_found", reason: "worktree_not_found" });
  });

  // A commit_branch runs `git add -A` while the comparison, which does not queue, is between its two reads.
  for (const [name, match] of [
    ["untracked listing", '*" ls-files --others "*'],
    ["diff", '*" diff "*" --name-status "*'],
  ] as const) {
    it.skipIf(WINDOWS)(`keeps a new file as added when it is staged before the ${name} is read`, async () => {
      await put("design/screens/search.html", "<p></p>\n");
      const binary = await fakeGit(fx, "staging-git", match, "sleep 1; git add -A");
      const racing = await newWorkspace({ ...LOCAL_REMOTES, gitBinary: binary });
      const res = await racing.compareBranch({ repo: "library-app", branch });
      expect(lines(res)).toEqual(["design screen search added"]);
    });
  }

  it("changes nothing in the worktree", async () => {
    await put("design/screens/catalog.html", "<p>new</p>\n");
    await put("design/screens/search.html", "<p></p>\n");
    const status = git(wt, "status", "--porcelain");
    await compare();
    await compare("design/screens/catalog.html");
    expect(git(wt, "status", "--porcelain")).toBe(status);
    expect(git(wt, "diff", "--cached", "--name-only")).toBe("");
  });
});
