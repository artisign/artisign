import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdir, mkdtemp, rm, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initProject, ProjectExistsError } from "./init-project.js";

describe("initProject", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "artisign-init-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("scaffolds artisign.json with default settings", async () => {
    await initProject(dir);

    const config = JSON.parse(await readFile(join(dir, "artisign.json"), "utf-8"));
    expect(config.settings.autoCommit).toBe(true);
    // The daemon's port is no longer sourced from artisign.json (see
    // src/daemon/global-config.ts) — a new project no longer writes one.
    expect(config.settings.port).toBeUndefined();
    expect(typeof config.name).toBe("string");
  });

  it("scaffolds the design system, screens, flows and comments files", async () => {
    await initProject(dir);

    const tokens = JSON.parse(
      await readFile(join(dir, "design-system", "tokens.json"), "utf-8"),
    );
    expect(tokens).toEqual({
      color: {},
      spacing: {},
      typography: {},
      radius: {},
      shadow: {},
      motion: {},
    });

    expect((await stat(join(dir, "design-system", "components"))).isDirectory()).toBe(true);
    expect((await stat(join(dir, "design-system", "patterns"))).isDirectory()).toBe(true);
    expect((await stat(join(dir, "screens"))).isDirectory()).toBe(true);
    expect((await stat(join(dir, "tags"))).isDirectory()).toBe(true);
    expect((await stat(join(dir, "mockups"))).isDirectory()).toBe(true);
    expect((await stat(join(dir, "assets"))).isDirectory()).toBe(true);

    const flows = JSON.parse(await readFile(join(dir, "flows.json"), "utf-8"));
    expect(flows).toEqual([]);

    const comments = await readFile(join(dir, "comments.jsonl"), "utf-8");
    expect(comments).toBe("");
  });

  it("scaffolds a gitignored .artisign/ directory", async () => {
    await initProject(dir);

    expect((await stat(join(dir, ".artisign"))).isDirectory()).toBe(true);
    const gitignore = await readFile(join(dir, ".gitignore"), "utf-8");
    expect(gitignore).toContain(".artisign/");
  });

  it("makes .artisign/ self-ignoring, independent of the project's own .gitignore", async () => {
    await initProject(dir);

    const cacheGitignore = await readFile(join(dir, ".artisign", ".gitignore"), "utf-8");
    expect(cacheGitignore).toBe("*\n");
  });

  it("refuses a folder that already holds an artisign.json and changes no file", async () => {
    await writeFile(join(dir, "artisign.json"), '{"name":"keep"}\n');
    await writeFile(join(dir, "flows.json"), "keep\n");
    await writeFile(join(dir, ".gitignore"), "keep\n");

    await expect(initProject(dir)).rejects.toBeInstanceOf(ProjectExistsError);

    expect((await readdir(dir)).sort()).toEqual([".gitignore", "artisign.json", "flows.json"]);
    expect(await readFile(join(dir, "artisign.json"), "utf-8")).toBe('{"name":"keep"}\n');
    expect(await readFile(join(dir, "flows.json"), "utf-8")).toBe("keep\n");
    expect(await readFile(join(dir, ".gitignore"), "utf-8")).toBe("keep\n");
  });

  it.each([
    ["node_modules/\n.env\n", "node_modules/\n.env\n.artisign/\n"],
    ["node_modules/", "node_modules/\n.artisign/\n"],
    ["node_modules/\r\n", "node_modules/\r\n.artisign/\r\n"],
    ["", ".artisign/\n"],
    ["# .artisign/\n!.artisign/\n", "# .artisign/\n!.artisign/\n.artisign/\n"],
  ])("keeps an existing .gitignore %j and adds the cache line", async (before, after) => {
    await writeFile(join(dir, ".gitignore"), before);

    await initProject(dir);

    expect(await readFile(join(dir, ".gitignore"), "utf-8")).toBe(after);
  });

  it.each([".artisign/\n", "dist/\r\n.artisign\r\n", "/.artisign/"])(
    "leaves a .gitignore %j that already ignores the cache untouched",
    async (before) => {
      await writeFile(join(dir, ".gitignore"), before);

      await initProject(dir);

      expect(await readFile(join(dir, ".gitignore"), "utf-8")).toBe(before);
    },
  );

  it("leaves no artisign.json when .gitignore cannot be written, so the retry succeeds", async () => {
    // A directory in its place fails on every platform, unlike a read-only file.
    await mkdir(join(dir, ".gitignore"));

    await expect(initProject(dir)).rejects.toThrow();
    await expect(stat(join(dir, "artisign.json"))).rejects.toMatchObject({ code: "ENOENT" });

    await rm(join(dir, ".gitignore"), { recursive: true });
    await initProject(dir);

    expect((await stat(join(dir, "artisign.json"))).isFile()).toBe(true);
  });

  it("writes the same .gitignore as before when there is none", async () => {
    await initProject(dir);

    expect(await readFile(join(dir, ".gitignore"), "utf-8")).toBe("# derived cache, rebuildable from source\n.artisign/\n");
  });
});
