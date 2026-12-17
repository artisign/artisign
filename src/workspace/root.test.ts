import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { homedir } from "node:os";
import { join } from "node:path";
import { writeGlobalConfig } from "../daemon/global-config.js";
import { resolveWorkspaceRoot } from "./root.js";
import { setupWorkspaceFixture, type WorkspaceFixture } from "./test-helpers.js";

describe("workspace root (ADR-015 §1)", () => {
  let fx: WorkspaceFixture;
  beforeEach(async () => {
    fx = await setupWorkspaceFixture();
    delete process.env.ARTISIGN_WORKSPACE;
  });
  afterEach(() => fx.cleanup());

  it("defaults to ~/artisign-workspace", async () => {
    expect(await resolveWorkspaceRoot()).toMatchObject({ path: join(homedir(), "artisign-workspace"), source: "default", valid: true });
  });

  it("reads workspaceRoot from config.json", async () => {
    await writeGlobalConfig({ workspaceRoot: fx.root });
    expect(await resolveWorkspaceRoot()).toMatchObject({ path: fx.root, source: "config", valid: true });
  });

  it("lets ARTISIGN_WORKSPACE win over config.json", async () => {
    await writeGlobalConfig({ workspaceRoot: join(fx.root, "from-config") });
    process.env.ARTISIGN_WORKSPACE = join(fx.root, "from-env");
    expect(await resolveWorkspaceRoot()).toMatchObject({ path: join(fx.root, "from-env"), source: "env", valid: true });
  });

  it.each([
    ["a relative path", () => "relative/workspace"],
    ["ARTISIGN_HOME itself", () => fx.home],
    ["a folder inside ARTISIGN_HOME", () => join(fx.home, "ws")],
    ["a folder containing ARTISIGN_HOME", () => join(fx.home, "..")],
  ])("is invalid for %s", async (_label, path) => {
    process.env.ARTISIGN_WORKSPACE = path();
    const root = await resolveWorkspaceRoot();
    expect(root.valid).toBe(false);
    expect(root.error).toBeTruthy();
  });
});
