import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { CLIENTS, claudeCode, claudeDesktop, codex, cursor, defaultClientEnv, opencode, vscode, type ClientEnv } from "./clients.js";
import { installSkill, readSkill, refreshSkills, removeSkill, removeSkills, skillFile, skillStatus } from "./skill.js";
import { runSetup, type SetupDeps } from "../cli/setup.js";
import { TOOLS } from "../tools/index.js";

let root: string;
let home: string;
let skill: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "artisign-skill-"));
  home = join(root, "home");
  await mkdir(home, { recursive: true });
  skill = await readSkill();
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const env = (vars: NodeJS.ProcessEnv = {}): ClientEnv => ({ ...defaultClientEnv(), home, platform: "darwin", pathEnv: join(root, "bin"), vars });
const skillMd = (client: typeof cursor): string => skillFile(client, env()) as string;

const COMPANIONS = ["artisign-use-cases", "artisign-validate-app"];
const ALL = ["artisign", ...COMPANIONS];
const shippedText = (name: string): Promise<string> =>
  readFile(new URL(`../../skills/${name}/SKILL.md`, import.meta.url), "utf8");
const installedFile = (name: string): string => join(home, ".cursor", "skills", name, "SKILL.md");
const filesUnder = async (dir: string): Promise<string[]> =>
  (await readdir(dir, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(dir.length + 1))
    .sort();

describe("the shipped skill", () => {
  it("is the artisign skill with its frontmatter", () => {
    expect(skill).toMatch(/^---\r?\nname: artisign\r?\n/);
  });
});

/** The keys of `{a, b: {c}, d?}` without the nested ones. */
function topLevelKeys(body: string): string[] {
  const parts = [""];
  let depth = 0;
  for (const char of body) {
    if ("{[".includes(char)) depth++;
    if ("}]".includes(char)) depth--;
    if (char === "," && depth === 0) parts.push("");
    else parts[parts.length - 1] += char;
  }
  return parts
    .map((part) => part.split(":")[0]!.trim().replace("?", ""))
    .filter((key) => /^[a-z_]+$/.test(key));
}

describe("the companion skills", () => {
  const inputs = new Map(TOOLS.map((t) => [t.name, Object.keys(t.inputShape)]));
  // Tools of artisign capture, which is another server.
  const foreign = ["list_targets", "get_capture"];
  const toolLike =
    /^(get|list|set|find|delete|write|patch|update|generate|suggest|init|create|reply|promote)_[a-z_]+$/;

  it.each([
    [
      "artisign-use-cases",
      [
        "list_projects",
        "get_guide",
        "list_use_cases",
        "analyze",
        "get_use_case",
        "get_project",
        "find_nodes",
        "get_screen",
        "set_use_cases",
        "delete_entity",
      ],
    ],
    [
      "artisign-validate-app",
      ["list_projects", "analyze", "get_use_case", "get_screenshot", "set_use_cases"],
    ],
  ])("%s has its frontmatter, is short and names only what exists", async (name, tools) => {
    const text = await shippedText(name);
    const frontmatter = /^---\n([\s\S]*?)\n---\n/.exec(text)?.[1] ?? "";
    expect(frontmatter).toMatch(new RegExp(`^name: ${name}$`, "m"));
    expect(frontmatter).toMatch(/^description: \S.+$/m);
    expect(text.length).toBeLessThan(6_000);

    const spans = [...text.matchAll(/`([^`\n]+)`/g)].map((match) => match[1]!);
    for (const tool of tools) {
      expect(inputs.has(tool), tool).toBe(true);
      expect(text, tool).toMatch(new RegExp(`\\b${tool}\\b`));
    }
    for (const span of spans) {
      const word = span.split(" ")[0]!;
      if (toolLike.test(word) && !foreign.includes(word)) expect(inputs.has(word), span).toBe(true);
      const call = /^([a-z_]+) \{(.*)\}$/.exec(span);
      if (!call) continue;
      expect(inputs.has(call[1]!), span).toBe(true);
      for (const key of topLevelKeys(call[2]!)) expect(inputs.get(call[1]!), span).toContain(key);
    }
  });

  // Fields the skills name apart from a call.
  it.each([
    ["artisign-use-cases", "stages: [", "set_use_cases", "stages"],
    ["artisign-use-cases", "journeys: [", "set_use_cases", "journeys"],
    ["artisign-use-cases", 'scope: "screen:', "analyze", "scope"],
    ["artisign-validate-app", '{node: "', "get_screenshot", "node"],
  ])("%s names %s, an input of %s", async (name, snippet, tool, field) => {
    expect(await shippedText(name)).toContain(`\`${snippet}`);
    expect(inputs.get(tool)).toContain(field);
  });
});

describe("skill locations", () => {
  it("are the documented user folders; Claude Desktop has none", () => {
    expect(skillFile(claudeCode, env())).toBe(join(home, ".claude", "skills", "artisign", "SKILL.md"));
    expect(skillFile(cursor, env())).toBe(join(home, ".cursor", "skills", "artisign", "SKILL.md"));
    expect(skillFile(codex, env())).toBe(join(home, ".agents", "skills", "artisign", "SKILL.md"));
    expect(skillFile(opencode, env())).toBe(join(home, ".config", "opencode", "skills", "artisign", "SKILL.md"));
    expect(skillFile(vscode, env())).toBe(join(home, ".copilot", "skills", "artisign", "SKILL.md"));
    expect(skillFile(claudeDesktop, env())).toBeUndefined();
  });
});

describe("skillStatus / installSkill / removeSkill", () => {
  it("walks missing -> installed -> outdated -> installed, writing only <dir>/artisign/SKILL.md", async () => {
    expect((await skillStatus(cursor, env(), skill)).status).toBe("missing");
    await installSkill(cursor, env(), skill);
    expect((await skillStatus(cursor, env(), skill)).status).toBe("installed");
    expect(await readdir(join(home, ".cursor"))).toEqual(["skills"]);
    expect(await readdir(join(home, ".cursor", "skills", "artisign"))).toEqual(["SKILL.md"]);

    await writeFile(skillMd(cursor), "edited\n");
    expect((await skillStatus(cursor, env(), skill)).status).toBe("outdated");
    await installSkill(cursor, env(), skill);
    expect(await readFile(skillMd(cursor), "utf8")).toBe(skill);
  });

  it("is unsupported where the tool has no skills folder", async () => {
    expect(await skillStatus(claudeDesktop, env(), skill)).toEqual({ status: "unsupported" });
    await expect(installSkill(claudeDesktop, env(), skill)).rejects.toThrow(/no skills folder/);
  });

  it("removeSkill deletes the artisign folder and leaves sibling skills alone", async () => {
    await mkdir(join(home, ".cursor", "skills", "other"), { recursive: true });
    await writeFile(join(home, ".cursor", "skills", "other", "SKILL.md"), "mine");
    await installSkill(cursor, env(), skill);
    expect(await removeSkill(cursor, env())).toBe(true);
    expect(await readdir(join(home, ".cursor", "skills"))).toEqual(["other"]);
    expect(await removeSkill(cursor, env())).toBe(false);
  });
});

describe("the task skills", () => {
  it("are installed beside the main one: three files and nothing else", async () => {
    await installSkill(cursor, env(), skill);
    expect(await filesUnder(home)).toEqual(
      ALL.map((name) => join(".cursor", "skills", name, "SKILL.md")).sort(),
    );
    for (const name of COMPANIONS) {
      expect(await readFile(installedFile(name), "utf8")).toBe(await shippedText(name));
    }
    expect((await skillStatus(cursor, env(), skill)).status).toBe("installed");
  });

  it("are added by an update to a tool that only has the main skill", async () => {
    await mkdir(join(home, ".cursor", "skills", "artisign"), { recursive: true });
    await writeFile(installedFile("artisign"), skill);
    expect((await skillStatus(cursor, env(), skill)).status).toBe("outdated");
    expect(await refreshSkills(env(), CLIENTS)).toEqual([{ name: "Cursor", status: "done" }]);
    expect(await filesUnder(home)).toHaveLength(3);
    expect((await skillStatus(cursor, env(), skill)).status).toBe("installed");
  });

  it.each(COMPANIONS)("make the tool outdated when %s is edited or gone", async (name) => {
    await installSkill(cursor, env(), skill);
    for (const damage of [
      () => writeFile(installedFile(name), "edited\n"),
      () => rm(installedFile(name)),
    ]) {
      await damage();
      expect((await skillStatus(cursor, env(), skill)).status).toBe("outdated");
      expect(await refreshSkills(env(), CLIENTS)).toEqual([{ name: "Cursor", status: "done" }]);
      expect(await readFile(installedFile(name), "utf8")).toBe(await shippedText(name));
    }
    expect(await refreshSkills(env(), CLIENTS)).toEqual([]);
  });

  it.each([
    ["an edited task skill", ["artisign-validate-app"], []],
    ["a missing task skill", [], ["artisign-use-cases"]],
    ["the main skill and a task skill", ["artisign", "artisign-validate-app"], []],
    ["everything but one, edited or missing", ["artisign", "artisign-validate-app"], ["artisign-use-cases"]],
  ])("names exactly the files an update writes, and asks with them: %s", async (_what, edited, gone) => {
    await installSkill(cursor, env(), skill);
    for (const name of edited) await writeFile(installedFile(name), "mine\n");
    for (const name of gone) await rm(installedFile(name));
    // The main skill first, then the task skills by name.
    const changed = ALL.filter((name) => edited.includes(name) || gone.includes(name)).map(installedFile);
    expect(await skillStatus(cursor, env(), skill)).toEqual({
      status: "outdated",
      path: skillMd(cursor),
      changed,
    });

    await mkdir(join(home, ".cursor"), { recursive: true });
    const ask = vi.fn(async () => "n");
    await runSetup(
      { cliEntry: "e", skill: true },
      {
        env: env(),
        clients: [cursor],
        version: "9.9.9",
        isTTY: true,
        ask,
        restartDaemon: vi.fn(async () => "unchanged" as const),
        log: () => {},
        error: () => {},
      },
    );
    expect(ask.mock.calls).toEqual([
      [`Update the artisign skills for Cursor? It replaces or adds: ${changed.join(", ")}. [Y/n/r] `],
    ]);
  });

  it("names no files when nothing is there or nothing differs", async () => {
    expect(await skillStatus(cursor, env(), skill)).toEqual({ status: "missing", path: skillMd(cursor) });
    await installSkill(cursor, env(), skill);
    expect(await skillStatus(cursor, env(), skill)).toEqual({ status: "installed", path: skillMd(cursor) });
    await rm(installedFile("artisign"));
    expect(await skillStatus(cursor, env(), skill)).toEqual({ status: "missing", path: skillMd(cursor) });
  });

  it("names a file of the user that a first install would replace, and keeps it on no", async () => {
    const own = installedFile("artisign-use-cases");
    await mkdir(dirname(own), { recursive: true });
    await writeFile(own, "mine\n");
    expect(await skillStatus(cursor, env(), skill)).toEqual({
      status: "missing",
      path: skillMd(cursor),
      changed: [own],
    });

    await mkdir(join(home, ".cursor"), { recursive: true });
    const ask = vi.fn(async () => "n");
    await runSetup(
      { cliEntry: "e", skill: true },
      {
        env: env(),
        clients: [cursor],
        version: "9.9.9",
        isTTY: true,
        ask,
        restartDaemon: vi.fn(async () => "unchanged" as const),
        log: () => {},
        error: () => {},
      },
    );
    expect(ask.mock.calls).toEqual([
      [`Install the artisign skills for Cursor? It replaces: ${own}. [Y/n/r] `],
    ]);
    expect(await readFile(own, "utf8")).toBe("mine\n");
  });

  it("do not count without the main skill: missing, and an update installs nothing", async () => {
    await installSkill(cursor, env(), skill);
    await rm(installedFile("artisign"));
    await writeFile(installedFile("artisign-use-cases"), "edited\n");
    expect((await skillStatus(cursor, env(), skill)).status).toBe("missing");
    expect(await refreshSkills(env(), CLIENTS)).toEqual([]);
    await expect(stat(installedFile("artisign"))).rejects.toThrow();
    expect(await readFile(installedFile("artisign-use-cases"), "utf8")).toBe("edited\n");
  });

  it("are removed with the main one, and a foreign skill beside them stays", async () => {
    const foreign = join(home, ".cursor", "skills", "artisign-mine");
    await mkdir(foreign, { recursive: true });
    await writeFile(join(foreign, "SKILL.md"), "mine");
    await installSkill(cursor, env(), skill);
    expect(await removeSkill(cursor, env())).toBe(true);
    expect(await readdir(join(home, ".cursor", "skills"))).toEqual(["artisign-mine"]);
    expect(await removeSkill(cursor, env())).toBe(false);
  });

  it.each(ALL)("count as something to remove when only %s is left", async (left) => {
    await installSkill(cursor, env(), skill);
    for (const name of ALL.filter((other) => other !== left)) {
      await rm(join(home, ".cursor", "skills", name), { recursive: true });
    }
    expect(await removeSkills(env(), CLIENTS)).toEqual([{ name: "Cursor", status: "done" }]);
    expect(await readdir(join(home, ".cursor", "skills"))).toEqual([]);
  });

  it("leave a tool without a skills folder alone", async () => {
    expect(await removeSkill(claudeDesktop, env())).toBe(false);
    expect(await removeSkills(env(), [claudeDesktop])).toEqual([]);
    expect(await refreshSkills(env(), [claudeDesktop])).toEqual([]);
    expect(await filesUnder(home)).toEqual([]);
  });
});

describe("refreshSkills / removeSkills", () => {
  it("refreshes outdated skills only and installs none that are missing", async () => {
    await installSkill(cursor, env(), "old text\n");
    await installSkill(opencode, env(), skill);
    const results = await refreshSkills(env(), CLIENTS);
    expect(results).toEqual([{ name: "Cursor", status: "done" }]);
    expect(await readFile(skillMd(cursor), "utf8")).toBe(skill);
    await expect(stat(join(home, ".claude", "skills"))).rejects.toThrow();
  });

  it("a missing shipped SKILL.md is one failed result, not a throw", async () => {
    vi.resetModules();
    vi.doMock("node:fs/promises", async (orig) => ({
      ...(await orig<typeof import("node:fs/promises")>()),
      readFile: async () => {
        throw Object.assign(new Error("ENOENT: SKILL.md"), { code: "ENOENT" });
      },
    }));
    const fresh = await import("./skill.js");
    const results = await fresh.refreshSkills(env(), CLIENTS);
    vi.doUnmock("node:fs/promises");
    vi.resetModules();
    expect(results).toHaveLength(1);
    expect(results[0]?.status).toBe("failed");
  });

  it("removeSkills reports the tools that had one", async () => {
    await installSkill(cursor, env(), skill);
    expect(await removeSkills(env(), CLIENTS)).toEqual([{ name: "Cursor", status: "done" }]);
  });
});

describe("setup: the skill step", () => {
  const make = (over: Partial<SetupDeps> = {}) => {
    const out: string[] = [];
    const err: string[] = [];
    const d: SetupDeps = {
      env: env(),
      clients: [cursor],
      version: "9.9.9",
      isTTY: true,
      ask: vi.fn(async () => ""),
      restartDaemon: vi.fn(async () => "unchanged" as const),
      log: (l) => out.push(l),
      error: (l) => err.push(l),
      ...over,
    };
    return { d, out, err };
  };
  const installNpx = async (): Promise<void> => {
    await mkdir(join(root, "bin"), { recursive: true });
    await writeFile(join(root, "bin", "npx"), "#!/bin/sh\n", { mode: 0o755 });
  };

  beforeEach(async () => {
    await mkdir(join(home, ".cursor"), { recursive: true });
    await installNpx();
  });

  it("asks per client after the MCP step; Y installs, and a second run changes nothing", async () => {
    const { d, out } = make();
    expect(await runSetup({ cliEntry: "e" }, d)).toBe(0);
    expect(d.ask).toHaveBeenNthCalledWith(1, "Connect Cursor? [Y/n] ");
    expect(d.ask).toHaveBeenNthCalledWith(2, "Install the artisign skill for Cursor? [Y/n/r] ");
    expect(await readFile(skillMd(cursor), "utf8")).toBe(skill);

    const again = make();
    await runSetup({ cliEntry: "e" }, again.d);
    expect(again.d.ask).not.toHaveBeenCalledWith(expect.stringContaining("skill"));
    expect(again.out.join("\n")).toContain("skill in Cursor is up to date");
    expect(out.join("\n")).toContain("Installed the artisign skill for Cursor");
  });

  it("an outdated copy gets an update prompt that names the path; a fresh install prints no next steps without an MCP connection", async () => {
    await installSkill(cursor, env(), "old\n");
    const { d, out } = make();
    await runSetup({ cliEntry: "e", skill: true }, d);
    expect(d.ask).toHaveBeenCalledWith(`Update the artisign skills for Cursor? It replaces or adds: ${skillMd(cursor)}. [Y/n/r] `);
    expect(await readFile(skillMd(cursor), "utf8")).toBe(skill);
    expect(out.join("\n")).not.toContain("Next: open your AI tool");
  });

  it("--skill with tools found but none having a skills folder says so and exits 0", async () => {
    const dir = join(home, "Library", "Application Support", "Claude");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "claude_desktop_config.json"), "{}");
    const { d, out } = make({ clients: [claudeDesktop] });
    expect(await runSetup({ cliEntry: "e", skill: true }, d)).toBe(0);
    expect(out.join("\n")).toContain("None of the AI tools found has a skills folder");
  });

  it("r prints SKILL.md and asks again; n skips", async () => {
    const answers = ["y", "r", "n"];
    const { d, out } = make({ ask: vi.fn(async () => answers.shift() ?? "") });
    await runSetup({ cliEntry: "e" }, d);
    expect(out).toContain(skill.replace(/\n$/, ""));
    expect(d.ask).toHaveBeenCalledTimes(3);
    await expect(stat(skillMd(cursor))).rejects.toThrow();
    expect(out.join("\n")).toContain("Skipped the artisign skill for Cursor");
  });

  it("r prints all three skills", async () => {
    const answers = ["r", "n"];
    const { d, out } = make({ ask: vi.fn(async () => answers.shift() ?? "") });
    await runSetup({ cliEntry: "e", skill: true }, d);
    for (const name of ALL)
      expect(out, name).toContain((await shippedText(name)).replace(/\n$/, ""));
    expect(await filesUnder(join(home, ".cursor"))).toEqual([]);
  });

  it("offers an update when only a task skill changed, and writes all three on install", async () => {
    await runSetup({ cliEntry: "e", skill: true }, make().d);
    expect(await filesUnder(join(home, ".cursor"))).toHaveLength(3);
    await writeFile(installedFile("artisign-validate-app"), "edited\n");
    const { d } = make();
    await runSetup({ cliEntry: "e", skill: true }, d);
    expect(d.ask).toHaveBeenCalledWith(
      `Update the artisign skills for Cursor? It replaces or adds: ${installedFile("artisign-validate-app")}. [Y/n/r] `,
    );
    expect(await readFile(installedFile("artisign-validate-app"), "utf8")).toBe(
      await shippedText("artisign-validate-app"),
    );
  });

  it("--remove --skill takes all three folders", async () => {
    await runSetup({ cliEntry: "e", skill: true }, make().d);
    await runSetup({ cliEntry: "e", remove: true, skill: true }, make().d);
    expect(await readdir(join(home, ".cursor", "skills"))).toEqual([]);
  });

  it("--yes installs without asking", async () => {
    const { d } = make();
    await runSetup({ cliEntry: "e", yes: true }, d);
    expect(d.ask).not.toHaveBeenCalled();
    expect(await readFile(skillMd(cursor), "utf8")).toBe(skill);
  });

  it("without a TTY and without --yes changes nothing", async () => {
    const { d } = make({ isTTY: false });
    expect(await runSetup({ cliEntry: "e" }, d)).toBe(1);
    await expect(stat(skillMd(cursor))).rejects.toThrow();
  });

  it("--skill runs only the skill step", async () => {
    const { d } = make();
    expect(await runSetup({ cliEntry: "e", skill: true }, d)).toBe(0);
    expect(d.ask).toHaveBeenCalledTimes(1);
    await expect(stat(join(home, ".cursor", "mcp.json"))).rejects.toThrow();
    expect(await readFile(skillMd(cursor), "utf8")).toBe(skill);
  });

  it("--remove removes the skill folder and nothing else; --remove --skill leaves the MCP entry", async () => {
    await runSetup({ cliEntry: "e", yes: true }, make().d);
    await mkdir(join(home, ".cursor", "skills", "other"), { recursive: true });
    const only = make();
    await runSetup({ cliEntry: "e", remove: true, skill: true }, only.d);
    expect(only.out.join("\n")).toContain("Removed the artisign skill from Cursor");
    expect(JSON.parse(await readFile(join(home, ".cursor", "mcp.json"), "utf8")).mcpServers.artisign).toBeDefined();

    await runSetup({ cliEntry: "e", yes: true }, make().d);
    await runSetup({ cliEntry: "e", remove: true }, make().d);
    expect(JSON.parse(await readFile(join(home, ".cursor", "mcp.json"), "utf8")).mcpServers.artisign).toBeUndefined();
    expect(await readdir(join(home, ".cursor", "skills"))).toEqual(["other"]);
  });
});
