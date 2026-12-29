import { appendFile, lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { join, basename, resolve } from "node:path";
import { defaultConfig, CONFIG_FILENAME, CACHE_DIR } from "./artisign-config.js";
import { ensureCacheGitignore } from "../store/index.js";

const EMPTY_TOKENS = {
  color: {},
  spacing: {},
  typography: {},
  radius: {},
  shadow: {},
  motion: {},
};

const GITIGNORE_CONTENT = "# derived cache, rebuildable from source\n.artisign/\n";

/** Lines that already keep the cache out of git. */
const CACHE_IGNORE_LINE = /^\/?\.artisign\/?[ \t\r]*$/m;

export class ProjectExistsError extends Error {
  constructor(configPath: string) {
    super(`a project already exists at ${configPath}`);
    this.name = "ProjectExistsError";
  }
}

function orUndefinedIfMissing(err: NodeJS.ErrnoException): undefined {
  if (err.code === "ENOENT") return undefined;
  throw err;
}

/** A repository's own `.gitignore` is kept; it only gains the cache line if that is missing. Returns true if the file is new. */
async function writeGitignore(path: string): Promise<boolean> {
  const existing = await readFile(path, "utf-8").catch(orUndefinedIfMissing);
  if (existing === undefined) {
    await writeFile(path, GITIGNORE_CONTENT);
    return true;
  }
  if (!CACHE_IGNORE_LINE.test(existing)) {
    const eol = existing.includes("\r\n") ? "\r\n" : "\n";
    const separator = existing === "" || existing.endsWith("\n") ? "" : eol;
    await appendFile(path, `${separator}${CACHE_DIR}/${eol}`);
  }
  return false;
}

/** Scaffolds a project in `dir`. Throws `ProjectExistsError`, before writing anything, if `dir` already holds one. */
export async function initProject(dir: string): Promise<{ gitignoreCreated: boolean }> {
  const projectDir = resolve(dir);
  const name = basename(projectDir);
  const configPath = join(projectDir, CONFIG_FILENAME);
  if (await lstat(configPath).catch(orUndefinedIfMissing)) throw new ProjectExistsError(configPath);

  await mkdir(join(projectDir, "design-system", "components"), { recursive: true });
  await mkdir(join(projectDir, "design-system", "patterns"), { recursive: true });
  await mkdir(join(projectDir, "screens"), { recursive: true });
  await mkdir(join(projectDir, "tags"), { recursive: true });
  await mkdir(join(projectDir, "mockups"), { recursive: true });
  await mkdir(join(projectDir, "assets"), { recursive: true });
  await mkdir(join(projectDir, CACHE_DIR), { recursive: true });
  await ensureCacheGitignore(projectDir);

  await writeFile(
    join(projectDir, "design-system", "tokens.json"),
    `${JSON.stringify(EMPTY_TOKENS, null, 2)}\n`,
  );
  await writeFile(join(projectDir, "flows.json"), "[]\n");
  await writeFile(join(projectDir, "comments.jsonl"), "");
  const gitignoreCreated = await writeGitignore(join(projectDir, ".gitignore"));
  // Last: this file marks a project, so a failed scaffold can be retried.
  await writeFile(configPath, `${JSON.stringify(defaultConfig(name), null, 2)}\n`);
  return { gitignoreCreated };
}
