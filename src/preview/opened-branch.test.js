// @vitest-environment jsdom
//
// CHR-1526 — the one place that reads about the branch of the open project: whose it is, what the branch list says about it
// and what it changed against the default branch.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createOpenedBranch } from "./opened-branch.js";
import { fakeDaemon, libraryApp, branch, project, ROOT } from "./workspace-fake.test-helper.js";

const wt = `${ROOT}/library-app/feature%2Floan`;
const DIR = `${wt}/design`;

let daemon, states, opened, shown;
const last = () => states.at(-1);
const flush = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
};
const names = () => daemon.calls.map((c) => (c.name === "get_branch_diff" ? (c.input.compare ? "compare" : "diff") : c.input.repo ? "repo" : "all"));

function setup(over = {}) {
  const repo = libraryApp();
  Object.assign(repo.branches[1], over);
  daemon = fakeDaemon({ repos: [repo] });
  vi.stubGlobal("fetch", daemon.fetchStub);
  states = [];
  shown = true;
  opened = createOpenedBranch({ onState: (s) => states.push(s), visible: () => shown });
  return repo.branches[1];
}

const screen = (name, over = {}) => ({ project: "design", kind: "screen", name, status: "modified", changed_at: null, ...over });

beforeEach(() => setup());
afterEach(() => {
  opened.setProject(null);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("opened branch", () => {
  it("finds the branch and its folder from the project's root, then compares it", async () => {
    await opened.setProject(DIR);
    await flush();
    expect(last().owner).toMatchObject({ repo: "library-app", branch: "feature/loan", dir: "design" });
    expect(last().compare.status).toBe("ready");
    expect(names()).toEqual(["all", "compare"]);
  });

  it("has no branch for a project outside the workspace", async () => {
    await opened.setProject("/home/me/notes/design");
    await flush();
    expect(last().owner).toBeNull();
    expect(names()).toEqual(["all"]);
  });

  it("drops the answers of a project that is no longer open", async () => {
    let release;
    const held = daemon.handlers.get_branch_diff;
    daemon.handlers.get_branch_diff = (input) => (input.branch === "feature/loan" ? new Promise((r) => (release = () => r(held(input)))) : held(input));
    void opened.setProject(DIR);
    await flush();
    void opened.setProject(`${ROOT}/library-app/design%2Flogin/design`);
    release();
    await flush();
    expect(last().owner.branch).toBe("design/login");
    expect(states.filter((s) => s.owner?.branch === "design/login" && s.compare.data).every((s) => s.compare.data.head === "h1")).toBe(true);
    expect(last().compare.status).toBe("ready");
  });

  it("compares nothing for the default branch", async () => {
    await opened.setProject(`${ROOT}/library-app/main/design`);
    await flush();
    expect(last().owner.branch).toBe("main");
    expect(names()).toEqual(["all"]);
  });

  it("asks which files are uncommitted only when that changes the order of the screens", async () => {
    setup({ items: [screen("a"), screen("b")], uncommittedFiles: [{ path: "design/screens/b.html", status: "modified" }] });
    await opened.setProject(DIR);
    await flush();
    expect(names()).toEqual(["all", "compare", "diff"]);
    expect([...last().compare.uncommitted]).toEqual(["screen:b"]);
  });

  it("reads the comparison again after a change of the project's files, once for a burst, and the branch list only when the commits moved", async () => {
    const b = setup();
    await opened.setProject(DIR);
    await flush();
    daemon.calls.length = 0;
    opened.changed();
    opened.changed();
    await new Promise((r) => setTimeout(r, 450));
    await flush();
    expect(names()).toEqual(["compare"]);
    b.ahead = 3;
    daemon.calls.length = 0;
    opened.changed();
    await new Promise((r) => setTimeout(r, 450));
    await flush();
    expect(names()).toEqual(["compare", "repo"]);
  });

  it("asks nothing while the tab is hidden and catches up when it is shown again", async () => {
    await opened.setProject(DIR);
    await flush();
    daemon.calls.length = 0;
    shown = false;
    opened.reload();
    await flush();
    expect(names()).toEqual([]);
    shown = true;
    document.dispatchEvent(new Event("visibilitychange"));
    await flush();
    expect(names()).toEqual(["repo", "compare"]);
  });

  it("never has more than one call in flight", async () => {
    let running = 0;
    let most = 0;
    const stub = daemon.fetchStub;
    vi.stubGlobal("fetch", async (...args) => {
      most = Math.max(most, ++running);
      const res = await stub(...args);
      await new Promise((r) => setTimeout(r, 1));
      running--;
      return res;
    });
    void opened.setProject(DIR);
    opened.reload();
    void opened.refreshRows();
    await new Promise((r) => setTimeout(r, 60));
    expect(most).toBe(1);
  });

  it("keeps the branch and says why when its repository cannot be read, also after one timeout", async () => {
    await opened.setProject(DIR);
    await flush();
    daemon.lib.broken = "git timed out after 10 s\nmore";
    await opened.refreshRows();
    await flush();
    expect(last().owner.branch).toBe("feature/loan");
    expect(last().unreadable).toBe("git timed out after 10 s");
    expect(last().rows.length).toBe(4);
    delete daemon.lib.broken;
    await opened.refreshRows();
    expect(last().unreadable).toBeNull();
  });

  it("finds the branch from the warning when the repository cannot be read on the first look", async () => {
    daemon.lib.broken = "git timed out after 10 s";
    await opened.setProject(DIR);
    await flush();
    expect(last().owner).toMatchObject({ repo: "library-app", branch: "feature/loan", dir: "design" });
    expect(last().unreadable).toBe("git timed out after 10 s");
  });

  it("says that the changes cannot be read, and fetches before it tries again when asked to", async () => {
    daemon.fail.get_branch_diff = { status: 500, code: "git_error", message: "fatal: bad revision" };
    await opened.setProject(DIR);
    await flush();
    expect(last().compare).toMatchObject({ status: "error", data: null, error: { message: "fatal: bad revision" } });
    daemon.calls.length = 0;
    await opened.retry({ fetch: true });
    await flush();
    expect(daemon.calls[0].input).toMatchObject({ repo: "library-app", fetch: true });
    expect(last().compare.status).toBe("ready");
  });

  it("follows a checkout of the user that switched to another branch", async () => {
    const repo = { repo: "/home/me/code/cafe", name: "cafe", kind: "external", url: null, default_branch: "main", branches: [branch("menu", { worktree: "/home/me/code/cafe", projects: [project("/home/me/code/cafe")] })] };
    daemon.state.repos.push(repo);
    await opened.setProject("/home/me/code/cafe/design");
    await flush();
    expect(last().owner.branch).toBe("menu");
    repo.branches[0].branch = "opening-hours";
    await opened.refreshRows();
    await flush();
    expect(last().owner.branch).toBe("opening-hours");
    expect(last().compare.data.branch).toBe("opening-hours");
  });

  it("2: reads the branch list after a file change on the default branch, which has no comparison", async () => {
    await opened.setProject(`${ROOT}/library-app/main/design`);
    await flush();
    daemon.lib.branches[0].changes = 2;
    opened.changed();
    await new Promise((r) => setTimeout(r, 450));
    await flush();
    expect(last().row.uncommitted).toBe(2);
    expect(names()).not.toContain("compare");
  });

  it("8: compares again after a Try again that finds the repository readable", async () => {
    await opened.setProject(DIR);
    await flush();
    daemon.lib.broken = "git timed out";
    daemon.fail.get_branch_diff = { status: 500, code: "git_error", message: "git timed out" };
    opened.reload();
    await flush();
    expect(last().compare.status).toBe("error");
    delete daemon.lib.broken;
    await opened.refreshRows();
    await flush();
    expect(last().compare.status).toBe("ready");
  });

  it("9: a fetch that hangs holds up neither the branch list nor the next project", async () => {
    await opened.setProject(DIR);
    await flush();
    const base = daemon.fetchStub;
    let release;
    vi.stubGlobal("fetch", async (url, init) => {
      if (JSON.parse(init.body).fetch) await new Promise((r) => (release = r));
      return base(url, init);
    });
    void opened.retry({ fetch: true });
    await flush();
    await opened.refreshRows();
    await opened.setProject(`${ROOT}/library-app/design%2Flogin/design`);
    await flush();
    expect(last().owner.branch).toBe("design/login");
    expect(last().compare.status).toBe("ready");
    release();
    await flush();
    expect(last().owner.branch).toBe("design/login");
  });

  const listReads = () => names().filter((n) => n === "repo").length;
  const GONE = { status: 404, code: "not_found", reason: "worktree_not_found", message: 'branch "feature/loan" is not checked out in a worktree' };

  it("review 2: follows a checkout that another branch was switched into", async () => {
    await opened.setProject(DIR);
    await flush();
    const [, was, other] = daemon.lib.branches;
    other.worktree = was.worktree;
    delete was.worktree;
    daemon.fail.get_branch_diff = { ...GONE };
    opened.changed();
    await new Promise((r) => setTimeout(r, 450));
    await flush();
    expect(last().owner.branch).toBe(other.branch);
    expect(last().compare.status).toBe("ready");
  });

  it("review 2: reads the branch list once, without a loop, when the branch did not move", async () => {
    await opened.setProject(DIR);
    await flush();
    const held = daemon.fetchStub;
    let compares = 0;
    vi.stubGlobal("fetch", async (url, init) => {
      if (String(url).endsWith("get_branch_diff")) {
        if (++compares > 5) return new Promise(() => {});
        daemon.fail.get_branch_diff = { ...GONE };
      }
      return held(url, init);
    });
    const before = listReads();
    opened.changed();
    await new Promise((r) => setTimeout(r, 450));
    await flush();
    expect(listReads() - before).toBe(1);
    expect(compares).toBe(1);
    expect(last().compare.status).toBe("error");
  });

  const settle = async () => {
    await new Promise((r) => setTimeout(r, 450));
    await flush();
  };
  const DETACHED = { status: 404, code: "not_found", reason: "repo_not_found", message: 'no repository "library-app" in the workspace — call list_repos' };
  /** What the daemon answers for a checkout outside the workspace whose HEAD is detached: it is not listed at all. */
  function detach() {
    const lib = daemon.lib;
    let gone = true;
    const base = daemon.fetchStub;
    vi.stubGlobal("fetch", async (url, init) => {
      const name = String(url).split("/").pop();
      if (gone && (name === "get_branch_diff" || (name === "list_repos" && JSON.parse(init.body).repo))) daemon.fail[name] = { ...DETACHED };
      if (gone && name === "list_repos" && !JSON.parse(init.body).repo) daemon.state.repos = [];
      return base(url, init);
    });
    return () => {
      gone = false;
      daemon.state.repos = [lib];
    };
  }

  it("review 3: names no branch once the checkout is detached, after one read of the list", async () => {
    await opened.setProject(DIR);
    await flush();
    detach();
    const before = daemon.calls.length;
    opened.changed();
    await settle();
    expect(last().owner).toBeNull();
    expect(names().slice(before)).toEqual(["compare", "repo"]);
  });

  it("review 3: finds the branch again with the next change after it is checked out again", async () => {
    await opened.setProject(DIR);
    await flush();
    const attach = detach();
    opened.changed();
    await settle();
    attach();
    opened.changed();
    await settle();
    expect(last().owner?.branch).toBe("feature/loan");
    expect(last().compare.status).toBe("ready");
  });

  it("review 3: reads nothing on a change for a project that never had a branch", async () => {
    await opened.setProject("/home/me/notes/design");
    await flush();
    opened.changed();
    await settle();
    expect(names()).toEqual(["all"]);
  });
});
