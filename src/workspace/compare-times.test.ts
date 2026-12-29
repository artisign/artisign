import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Workspace } from "./index.js";
import { createRemote, fakeGit, git, LOCAL_REMOTES, newWorkspace, setupWorkspaceFixture, WINDOWS, type Remote, type WorkspaceFixture } from "./test-helpers.js";

vi.setConfig({ testTimeout: 30_000 });

const JAN = "2025-01-10T10:00:00.000Z";
const FEB = "2025-02-10T10:00:00.000Z";
const MAR = "2025-03-10T10:00:00.000Z";
const APR = "2025-04-10T10:00:00.000Z";
const BASE_FILES = {
  "design/artisign.json": "{}\n",
  "design/screens/catalog.html": "<p>catalog</p>\n",
  "design/screens/loans.html": "<p>loans</p>\n",
  "design/screens/returns.html": "<p>returns</p>\n",
  "design/design-system/tokens.json": '{"color":{"paper":"#fff","ink":"#111"}}\n',
};

describe("use case time per changed object (ADR-017 §4 items[].changed_at)", () => {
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

  const put = async (path: string, content: string): Promise<void> => {
    await mkdir(dirname(join(wt, path)), { recursive: true });
    await writeFile(join(wt, path), content);
  };
  const commit = (date: string, message = "work"): void => {
    git(wt, "add", "-A");
    git(wt, "commit", "-q", `--date=${date}`, "-m", message);
  };
  const touch = (path: string, date: string): Promise<void> => utimes(join(wt, path), new Date(date), new Date(date));
  const times = async (w: Workspace = ws): Promise<Record<string, string | null>> => {
    const res = await w.compareBranch({ repo: "library-app", branch });
    return Object.fromEntries(res.items.map((i) => [`${i.kind} ${i.name}`, i.changed_at]));
  };

  it("is the author date of the newest own commit that touches the object, not of the newest commit; a push keeps it", async () => {
    await put("design/screens/catalog.html", "<p>one</p>\n");
    commit(JAN);
    await put("design/screens/catalog.html", "<p>two</p>\n");
    commit(FEB);
    await put("design/screens/loans.html", "<p>new</p>\n");
    commit(MAR);
    await put("design/screens/returns.meta.json", "{}\n");
    await rm(join(wt, "design/screens/catalog.meta.json"), { force: true });
    commit(APR);
    const expected = { "screen catalog": FEB, "screen loans": MAR, "screen returns": APR };
    expect(await times()).toEqual(expected);
    await ws.pushBranch({ repo: "library-app", branch });
    expect(await times()).toEqual(expected);
  });

  it("takes the file's time for an uncommitted edit and the folder's for a removed screen", async () => {
    await put("design/screens/loans.html", "<p>committed</p>\n");
    commit(JAN);
    await put("design/screens/catalog.html", "<p>edit</p>\n");
    await touch("design/screens/catalog.html", MAR);
    await put("design/screens/loans.html", "<p>edit</p>\n");
    await touch("design/screens/loans.html", FEB);
    await rm(join(wt, "design/screens/returns.html"));
    await touch("design/screens", APR);
    expect(await times()).toEqual({ "screen catalog": MAR, "screen loans": FEB, "screen returns": APR });
  });

  it("dates a screen removed in a commit, and gives all tokens of a project the time of its tokens.json", async () => {
    await rm(join(wt, "design/screens/returns.html"));
    commit(JAN);
    await put("design/design-system/tokens.json", '{"color":{"paper":"#eee","ink":"#000"}}\n');
    commit(FEB);
    expect(await times()).toEqual({ "screen returns": JAN, "token color.ink": FEB, "token color.paper": FEB });
  });

  // The comparison does not queue: a commit can land at any point of the call.
  it.skipIf(WINDOWS)("keeps what is committed right before git status, with its patch and time", async () => {
    await put("design/screens/catalog.html", "<p>landing</p>\n");
    const gitBinary = await fakeGit(fx, "committing", '*" status --porcelain "*', `git commit -q -a --date=${JAN} -m landed >/dev/null 2>&1`);
    const racing = await newWorkspace({ ...LOCAL_REMOTES, gitBinary });
    expect(await times(racing)).toEqual({ "screen catalog": JAN });
    await put("design/screens/loans.html", "<p>landing too</p>\n");
    const file = await racing.compareBranch({ repo: "library-app", branch, path: "design/screens/loans.html" });
    expect(file.files![0]!.patch).toContain("+<p>landing too</p>");
  });

  it("takes a file's own time when it was renamed in the index and created again under its old name", async () => {
    git(wt, "mv", "design/screens/catalog.html", "design/screens/archive.html");
    await put("design/screens/catalog.html", "<main>another page</main>\n");
    await touch("design/screens/archive.html", FEB);
    await touch("design/screens/catalog.html", APR);
    await touch("design/screens", JAN);
    expect((await times())["screen catalog"]).toBe(APR);
    const recent = await ws.recentRepos({ repo: "library-app", recent: 5 });
    expect(recent.recent.find((row) => row.branch === branch)!.changed_at).toBe(APR);
  });

  it("never is later than now", async () => {
    await put("design/screens/catalog.html", "<p>future</p>\n");
    commit("2090-01-01T00:00:00Z");
    const before = Date.now();
    const at = Date.parse((await times())["screen catalog"]!);
    expect(at).toBeGreaterThanOrEqual(before - 1000);
    expect(at).toBeLessThanOrEqual(Date.now());
  });

  it("is null for an object changed only in a merge commit", async () => {
    await put("docs.txt", "x\n");
    commit(JAN);
    git(wt, "checkout", "-q", "-b", "side", "HEAD~1");
    await put("other.txt", "y\n");
    commit(FEB);
    git(wt, "checkout", "-q", branch);
    git(wt, "merge", "-q", "--no-ff", "--no-commit", "side");
    await put("design/screens/catalog.html", "<p>in the merge</p>\n");
    commit(MAR, "merge");
    expect(await times()).toEqual({ "screen catalog": null });
  });

  it("is the file time only, and nothing committed is listed, when the default branch is unknown", async () => {
    await put("design/screens/loans.html", "<p>committed</p>\n");
    commit(JAN);
    await put("design/screens/catalog.html", "<p>edit</p>\n");
    await touch("design/screens/catalog.html", MAR);
    git(join(fx.root, "library-app", ".bare"), "symbolic-ref", "--delete", "refs/remotes/origin/HEAD");
    expect(await times()).toEqual({ "screen catalog": MAR });
  });

  it.skipIf(WINDOWS)("leaves a commit without a readable date out", async () => {
    await put("design/screens/catalog.html", "<p>x</p>\n");
    commit(JAN);
    const binary = await fakeGit(fx, "undated", '*" --name-only "*', `printf '\\001\\000\\ndesign/screens/catalog.html\\000'; exit 0`);
    expect(await times(await newWorkspace({ ...LOCAL_REMOTES, gitBinary: binary }))).toEqual({ "screen catalog": null });
  });

  it.skipIf(WINDOWS)("adds one git log for the times, and a second call takes merge-base and commit times from the cache", async () => {
    await put("design/screens/catalog.html", "<p>x</p>\n");
    commit(JAN);
    const log = join(fx.scripts, "calls");
    const binary = await fakeGit(fx, "counting", "*", `echo "$*" >> ${log}`);
    const counted = await newWorkspace({ ...LOCAL_REMOTES, gitBinary: binary });
    const calls = async (): Promise<string[]> => {
      await writeFile(log, "");
      await times(counted);
      return (await readFile(log, "utf-8")).split("\n").filter(Boolean);
    };
    const first = await calls();
    expect(first.filter((c) => c.includes(" log "))).toHaveLength(1);
    expect(first.filter((c) => c.includes(" merge-base "))).toHaveLength(1);
    const second = await calls();
    expect(second.filter((c) => c.includes(" log ") || c.includes(" merge-base "))).toEqual([]);
  });
});
