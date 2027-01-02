import { access, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { atomicWrite } from "../store/atomic-write.js";
import { CLIENTS, type Client, type ClientEnv } from "./clients.js";

const SKILL_NAME = "artisign";
/** Task skills installed, updated and removed together with the main one; `artisign skill` and the preview show the main one. */
const COMPANION_NAMES = ["artisign-use-cases", "artisign-validate-app"];

// `skills/` sits next to `dist/` and `src/`, one level under the package root (see package.json "files") — the same
// relative-path trick as `AGENT_GUIDE_URL` in `src/tools/guide.ts`, so it resolves from `src/setup/` and `dist/setup/`.
const shipped = (name: string): URL => new URL(`../../skills/${name}/SKILL.md`, import.meta.url);

/** The shipped `SKILL.md`. */
export async function readSkill(): Promise<string> {
  return readFile(shipped(SKILL_NAME), "utf8");
}

export async function readCompanionSkills(): Promise<{ name: string; content: string }[]> {
  return Promise.all(COMPANION_NAMES.map(async (name) => ({ name, content: await readFile(shipped(name), "utf8") })));
}

export type SkillStatus = "installed" | "outdated" | "missing" | "unsupported";

/** Where the skill lives for `client`, or undefined when the tool has no skills folder. The folder is always `<skillsDir>/artisign`. */
export function skillFile(client: Client, env: ClientEnv): string | undefined {
  return client.skillsDir === undefined ? undefined : join(client.skillsDir(env), SKILL_NAME, "SKILL.md");
}

async function readIfPresent(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw err;
  }
}

/**
 * `installed` = the file equals `content` and the task skills equal the shipped ones; `outdated` = the main file exists but
 * one of them differs or is missing; `missing` = no main file; `unsupported` = the tool has no skills folder.
 * `changed` names the existing or missing files an update writes (outdated), or the task skill files that a first install
 * would replace (missing): the main one first, then the task skills by name.
 */
export async function skillStatus(client: Client, env: ClientEnv, content: string): Promise<{ status: SkillStatus; path?: string; changed?: string[] }> {
  const path = skillFile(client, env);
  if (path === undefined) return { status: "unsupported" };
  const main = await readIfPresent(path);
  const changed = main === undefined || main === content ? [] : [path];
  for (const skill of await readCompanionSkills()) {
    const file = join(client.skillsDir!(env), skill.name, "SKILL.md");
    const current = await readIfPresent(file);
    // A first install writes what is not there without asking about it by name; only a file of the user is named.
    if (current !== skill.content && (main !== undefined || current !== undefined)) changed.push(file);
  }
  if (main === undefined) return { status: "missing", path, ...(changed.length ? { changed } : {}) };
  return changed.length ? { status: "outdated", path, changed } : { status: "installed", path };
}

/** Writes `<skillsDir>/<name>/SKILL.md` atomically for the main and the task skills, nothing else. Returns the main path. */
export async function installSkill(client: Client, env: ClientEnv, content: string): Promise<string> {
  const path = skillFile(client, env);
  if (path === undefined) throw new Error(`${client.name} has no skills folder`);
  for (const skill of await readCompanionSkills()) await atomicWrite(join(client.skillsDir!(env), skill.name, "SKILL.md"), skill.content);
  await atomicWrite(path, content);
  return path;
}

/** Removes the artisign skill folders (and only them). True when there was one. */
export async function removeSkill(client: Client, env: ClientEnv): Promise<boolean> {
  if (client.skillsDir === undefined) return false;
  let present = false;
  for (const name of [SKILL_NAME, ...COMPANION_NAMES]) {
    const dir = join(client.skillsDir(env), name);
    present ||= await access(dir).then(
      () => true,
      () => false,
    );
    await rm(dir, { recursive: true, force: true });
  }
  return present;
}

export type SkillResult = { name: string; status: "done" | "failed"; error?: string };

/** `update`: rewrites the skill where it is already installed and outdated; installs it nowhere new. */
export async function refreshSkills(env: ClientEnv, clients: Client[] = CLIENTS): Promise<SkillResult[]> {
  const results: SkillResult[] = [];
  let content: string;
  try {
    content = await readSkill();
  } catch (err) {
    return [{ name: "artisign skill", status: "failed", error: err instanceof Error ? err.message : String(err) }];
  }
  for (const client of clients) {
    try {
      if ((await skillStatus(client, env, content)).status !== "outdated") continue;
      await installSkill(client, env, content);
      results.push({ name: client.name, status: "done" });
    } catch (err) {
      results.push({ name: client.name, status: "failed", error: err instanceof Error ? err.message : String(err) });
    }
  }
  return results;
}

/** `setup --remove`: removes the skill folder from every client that has one. */
export async function removeSkills(env: ClientEnv, clients: Client[] = CLIENTS): Promise<SkillResult[]> {
  const results: SkillResult[] = [];
  for (const client of clients) {
    try {
      if (await removeSkill(client, env)) results.push({ name: client.name, status: "done" });
    } catch (err) {
      results.push({ name: client.name, status: "failed", error: err instanceof Error ? err.message : String(err) });
    }
  }
  return results;
}
