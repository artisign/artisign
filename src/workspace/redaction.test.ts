import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Workspace } from "./index.js";
import { createRemote, newWorkspace, refusal, setupWorkspaceFixture, type Remote, type WorkspaceFixture } from "./test-helpers.js";

vi.setConfig({ testTimeout: 30_000 });

const SECRET = "ghp_SECRET";
const URL_WITH_TOKEN = `https://bot:${SECRET}@example.com/acme/app.git`;

describe("caller input never echoes user info (ADR-015 §3, review round 1)", () => {
  let fx: WorkspaceFixture;
  let ws: Workspace;
  let remote: Remote;
  beforeEach(async () => {
    fx = await setupWorkspaceFixture();
    ws = await newWorkspace();
    remote = await createRemote(fx, "library-app");
    await ws.cloneRepo({ url: remote.url });
  });
  afterEach(() => fx.cleanup());

  async function pushLog(): Promise<string> {
    return readFile(join(fx.home, "push-log.jsonl"), "utf-8").catch(() => "");
  }

  async function expectClean(call: Promise<unknown>): Promise<void> {
    const res = await refusal(call);
    expect(res.message).not.toContain(SECRET);
    expect(await pushLog()).not.toContain(SECRET);
  }

  it("repo input: the error message and the push log carry ***, never the token", async () => {
    await expectClean(ws.pushBranch({ repo: URL_WITH_TOKEN, branch: "feat" }));
    expect(await pushLog()).toContain("https://***@example.com");
    await expectClean(ws.openBranch({ repo: URL_WITH_TOKEN, branch: "feat" }));
    await expectClean(ws.commitBranch({ repo: URL_WITH_TOKEN, branch: "feat", message: "m" }));
    await expectClean(ws.listRepos({ repo: URL_WITH_TOKEN }));
  });

  it("an unknown but valid-looking repo name is not echoed raw either", async () => {
    await expectClean(ws.listRepos({ repo: `x${URL_WITH_TOKEN}` }));
  });

  it("branch input in every tool", async () => {
    const branch = `https://bot:${SECRET}@example.com/x`;
    await expectClean(ws.pushBranch({ repo: "library-app", branch }));
    await expectClean(ws.openBranch({ repo: "library-app", branch }));
    await expectClean(ws.commitBranch({ repo: "library-app", branch, message: "m" }));
    expect(await pushLog()).toContain("https://***@example.com");
  });

  it("base input", async () => {
    await expectClean(ws.openBranch({ repo: "library-app", branch: "x", create: true, base: URL_WITH_TOKEN }));
  });

  it("name and url input of clone_repo", async () => {
    await expectClean(ws.cloneRepo({ url: remote.url, name: URL_WITH_TOKEN }));
    await expectClean(ws.cloneRepo({ url: URL_WITH_TOKEN }));
    await expectClean(ws.cloneRepo({ url: `ssh://bot:${SECRET}@example.com/acme/app.git` }));
  });

  it("a branch that does not exist but looks like a URL with user info", async () => {
    await expectClean(ws.openBranch({ repo: "library-app", branch: `nope@${SECRET}://bot:${SECRET}@h` }));
  });
});
