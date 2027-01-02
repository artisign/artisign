import { readFile, readdir, appendFile, rm, stat, lstat } from "node:fs/promises";
import type { Dirent } from "node:fs";
import { resolve, basename, extname } from "node:path";
import { isWithin } from "./paths.js";
import type { ZodError } from "zod";
import type { ArtisignConfig } from "../init/artisign-config.js";
import { CONFIG_FILENAME, CACHE_DIR } from "../init/artisign-config.js";
import { atomicWrite, ensureCacheGitignore } from "./atomic-write.js";
import { autoCommit, autoCommitPaths, getHeadCommit } from "./git.js";
import { watchProject } from "./watcher.js";
import { InvalidFileError, constellationSchema, dataObjectSchema, dataObjectsDocSchema, describeIssues, dimensionSchema, entitySchema, isValidId, personaPoolSchema, personaSchema, relationshipTypeSchema, useCaseSchema, worldSchema, type DataObject, type PersonaPool, type UseCase, type World } from "../usecases/schema.js";
import { acknowledgementSchema, acknowledgementsDocSchema, journeySchema, stageSchema, stagesDocSchema, validationsDocSchema, type Acknowledgement, type Journey, type Stage, type ValidationResult } from "../usecases/journey-schema.js";
import type { Store, UseCaseFileIssue, PoolEntryIssue, PoolList, TokensDocument, FlowRecord, ProjectChangeEvent, ScreenMeta, VariantKind, TagMeta, DesignSystemMeta, DesignDecision, CommitResult, HeadCommitResult, MockupMeta, MockupVariantMeta } from "./types.js";

type PoolListSpec = { key: PoolList; schema: { safeParse: (value: unknown) => { success: true; data: { id: string } } | { success: false; error: ZodError } } };

function emptyScreenMeta(): ScreenMeta {
  return { notes: "", tags: [] };
}

function emptyTagMeta(): TagMeta {
  return { notes: "" };
}

function emptyMockupMeta(): MockupMeta {
  return { variants: [] };
}

function emptyDesignSystemMeta(): DesignSystemMeta {
  return { idea: "", decisions: [], component_usage: {}, pattern_usage: {} };
}

/** Narrows an arbitrary parsed JSON value to a plain object, or `{}` if it isn't one (e.g. hand-edited to `null` or a bare string). */
function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/**
 * Unlike the sidecar `sanitize*Meta` helpers below (lenient — coerce a bad
 * shape away rather than fail), `artisign.json` is the file that decides
 * whether a directory is a project at all: `ProjectRegistry.open()`
 * reads it to validate a candidate root, and a project whose config silently
 * "coerced" to defaults would open successfully with the wrong name/settings
 * instead of refusing with a clear reason. So this throws, naming `path`, on
 * anything short of `{name: string, settings: object, ...}` — invalid JSON,
 * `null`, an array, a bare string/number, or a missing/mistyped `name` or
 * `settings` field.
 */
function parseArtisignConfig(raw: string, path: string): ArtisignConfig {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`invalid ${CONFIG_FILENAME} at ${path}: not valid JSON`);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`invalid ${CONFIG_FILENAME} at ${path}: expected a JSON object`);
  }
  const obj = parsed as Record<string, unknown>;
  if (typeof obj.name !== "string") {
    throw new Error(`invalid ${CONFIG_FILENAME} at ${path}: "name" must be a string`);
  }
  if (typeof obj.settings !== "object" || obj.settings === null || Array.isArray(obj.settings)) {
    throw new Error(`invalid ${CONFIG_FILENAME} at ${path}: "settings" must be an object`);
  }
  return parsed as ArtisignConfig;
}

function isDesignDecision(value: unknown): value is DesignDecision {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === "string" &&
    typeof v.date === "string" &&
    typeof v.title === "string" &&
    typeof v.body === "string" &&
    (v.status === "active" || v.status === "superseded")
  );
}

function sanitizeStringRecord(value: unknown): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, v] of Object.entries(asRecord(value))) {
    if (typeof v === "string") result[key] = v;
  }
  return result;
}

/**
 * Sidecar files are human-editable — a hand edit can leave malformed JSON
 * (caught by the caller) or valid JSON with the wrong shape (e.g. `"tags":
 * "checkout"` instead of an array), which the original lenient
 * spread-merge let straight through and crashed the frontend on
 * (`screen.tags.some is not a function`). This coerces every field to its
 * expected type, dropping anything that doesn't fit rather than throwing.
 */
function sanitizeScreenMeta(value: unknown): ScreenMeta {
  const v = asRecord(value);
  const isVariant =
    typeof v.variant_of === "string" && v.variant_of.length > 0 && (v.variant_kind === "state" || v.variant_kind === "overlay" || v.variant_kind === "step");
  return {
    notes: typeof v.notes === "string" ? v.notes : "",
    tags: Array.isArray(v.tags) ? v.tags.filter((t): t is string => typeof t === "string") : [],
    ...(isVariant ? { variant_of: v.variant_of as string, variant_kind: v.variant_kind as VariantKind } : {}),
    ...(v.flow_role === "start" || v.flow_role === "terminal" ? { flow_role: v.flow_role } : {}),
  };
}

/** Same leniency as `sanitizeScreenMeta`: coerce a bad shape (or a hand-edited wrong type) to defaults rather than throw. */
function sanitizeTagMeta(value: unknown): TagMeta {
  const v = asRecord(value);
  return { notes: typeof v.notes === "string" ? v.notes : "" };
}

function sanitizeMockupVariant(value: unknown): MockupVariantMeta | undefined {
  const v = asRecord(value);
  if (typeof v.id !== "string") return undefined;
  return {
    id: v.id,
    title: typeof v.title === "string" ? v.title : "",
    description: typeof v.description === "string" ? v.description : "",
  };
}

/** Same leniency as `sanitizeScreenMeta`: coerce a bad shape to defaults rather than throw. */
function sanitizeMockupMeta(value: unknown): MockupMeta {
  const v = asRecord(value);
  const meta: MockupMeta = {
    variants: Array.isArray(v.variants) ? v.variants.map(sanitizeMockupVariant).filter((m): m is MockupVariantMeta => m !== undefined) : [],
  };
  if (typeof v.title === "string") meta.title = v.title;
  if (typeof v.description === "string") meta.description = v.description;
  if (Array.isArray(v.tags)) meta.tags = v.tags.filter((t): t is string => typeof t === "string");
  return meta;
}

function sanitizeDesignSystemMeta(value: unknown): DesignSystemMeta {
  const v = asRecord(value);
  return {
    idea: typeof v.idea === "string" ? v.idea : "",
    decisions: Array.isArray(v.decisions) ? v.decisions.filter(isDesignDecision) : [],
    component_usage: sanitizeStringRecord(v.component_usage),
    pattern_usage: sanitizeStringRecord(v.pattern_usage),
  };
}

/** Lists `dir`'s entries filtered/named by `pick`, sorted; `[]` when `dir` doesn't exist. */
async function listEntries(dir: string, pick: (entry: Dirent) => string | undefined): Promise<string[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    const names: string[] = [];
    for (const entry of entries) {
      const name = pick(entry);
      if (name !== undefined) names.push(name);
    }
    return names.sort();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
}

function listHtmlFiles(dir: string): Promise<string[]> {
  return listEntries(dir, (entry) => (extname(entry.name) === ".html" ? basename(entry.name, ".html") : undefined));
}

function listDirs(dir: string): Promise<string[]> {
  return listEntries(dir, (entry) => (entry.isDirectory() ? entry.name : undefined));
}

/** Project sources `lastWriteAt` scans — deliberately not `.artisign/` (derived) or `.git/`. */
const LAST_WRITE_SOURCES = [CONFIG_FILENAME, "screens", "design-system", "mockups", "tags", "flows.json", "comments.jsonl", "usecases"];

/** How many case files are read at once — enough to hide disk latency, few enough to stay clear of the fd limit. */
const CASE_READ_CONCURRENCY = 64;
const SIGNATURE_CONCURRENCY = 64;

type CachedCase = { signature: string; value: { useCase: UseCase } | { error: string } };

export class FsStore implements Store {
  readonly projectDir: string;
  /** Parsed case files by id, valid while the file's inode/mtime/size are unchanged (atomic writes always yield a new inode). */
  private readonly caseCache = new Map<string, CachedCase>();

  constructor(projectDir: string) {
    this.projectDir = resolve(projectDir);
  }

  /**
   * Joins `segments` onto the project directory and rejects the result if
   * it would escape it (e.g. a tool caller passing `name: "../../pwned"`).
   * This is the only place path segments derived from caller-supplied names
   * (screen/component/pattern names) are turned into filesystem paths.
   */
  private path(...segments: string[]): string {
    const full = resolve(this.projectDir, ...segments);
    if (!isWithin(this.projectDir, full)) {
      throw new Error(`refusing to access path outside the project directory: ${segments.join("/")}`);
    }
    return full;
  }

  async readArtisignConfig(): Promise<ArtisignConfig> {
    const path = this.path(CONFIG_FILENAME);
    const raw = await readFile(path, "utf-8");
    return parseArtisignConfig(raw, path);
  }

  async writeArtisignConfig(config: ArtisignConfig): Promise<void> {
    await atomicWrite(this.path(CONFIG_FILENAME), `${JSON.stringify(config, null, 2)}\n`);
  }

  async listScreens(): Promise<string[]> {
    return listHtmlFiles(this.path("screens"));
  }

  async readScreen(name: string): Promise<string> {
    return readFile(this.path("screens", `${name}.html`), "utf-8");
  }

  async writeScreen(name: string, html: string): Promise<void> {
    await atomicWrite(this.path("screens", `${name}.html`), html);
  }

  async deleteScreen(name: string): Promise<void> {
    await rm(this.path("screens", `${name}.html`), { force: true });
    await rm(this.path("screens", `${name}.meta.json`), { force: true });
  }

  async screenMtime(name: string): Promise<string> {
    const html = (await stat(this.path("screens", `${name}.html`))).mtimeMs;
    // The sidecar is optional; its tags/notes/variant fields are part of what get_screen reports.
    const sidecar = await stat(this.path("screens", `${name}.meta.json`)).then((info) => info.mtimeMs, () => 0);
    return new Date(Math.max(html, sidecar)).toISOString();
  }

  async lastWriteAt(): Promise<string | undefined> {
    let newest = 0;
    const visit = async (full: string): Promise<void> => {
      try {
        // lstat: a symlink counts by its own mtime and is never followed, so a link loop cannot recurse.
        const info = await lstat(full);
        // A directory's own mtime counts too: deleting a screen or mockup only touches its directory.
        newest = Math.max(newest, info.mtimeMs);
        if (info.isDirectory()) await Promise.all((await readdir(full)).map((entry) => visit(resolve(full, entry))));
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      }
    };
    for (const source of LAST_WRITE_SOURCES) await visit(this.path(source));
    return newest > 0 ? new Date(newest).toISOString() : undefined;
  }

  async sourceSignatures(): Promise<Map<string, string>> {
    const usecases = async (dir: string): Promise<string[]> => {
      const entries = await listEntries(this.path(dir), (entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name.endsWith(".json") ? entry.name : undefined));
      const nested = await Promise.all(entries.map((name) => (name.endsWith("/") ? usecases(`${dir}/${name.slice(0, -1)}`) : [`${dir}/${name}`])));
      return nested.flat();
    };
    const screens = await listEntries(this.path("screens"), (entry) => (entry.name.endsWith(".html") || entry.name.endsWith(".meta.json") ? `screens/${entry.name}` : undefined));
    const paths = ["flows.json", "design-system/tokens.json", ...screens, ...(await usecases("usecases"))];
    const signatures = new Map<string, string>();
    let next = 0;
    const worker = async (): Promise<void> => {
      for (let i = next++; i < paths.length; i = next++) {
        const path = paths[i]!;
        try {
          const info = await stat(this.path(path));
          signatures.set(path, `${info.ino}:${info.mtimeMs}:${info.size}`);
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(SIGNATURE_CONCURRENCY, paths.length) }, worker));
    return signatures;
  }

  /** A sidecar that is no JSON reads as an empty one, unless `strict`: then it throws. */
  async readScreenMeta(name: string, { strict = false } = {}): Promise<ScreenMeta> {
    try {
      const raw = await readFile(this.path("screens", `${name}.meta.json`), "utf-8");
      return sanitizeScreenMeta(JSON.parse(raw));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return emptyScreenMeta();
      if (err instanceof SyntaxError && !strict) return emptyScreenMeta();
      throw err;
    }
  }

  async writeScreenMeta(name: string, meta: ScreenMeta): Promise<void> {
    await atomicWrite(this.path("screens", `${name}.meta.json`), `${JSON.stringify(meta, null, 2)}\n`);
  }

  async listTagMetas(): Promise<string[]> {
    return listEntries(this.path("tags"), (entry) => (entry.name.endsWith(".meta.json") ? entry.name.slice(0, -".meta.json".length) : undefined));
  }

  /** Lowercases `tag` before touching disk — see the type's doc comment for why. */
  async readTagMeta(tag: string): Promise<TagMeta> {
    try {
      const raw = await readFile(this.path("tags", `${tag.toLowerCase()}.meta.json`), "utf-8");
      return sanitizeTagMeta(JSON.parse(raw));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return emptyTagMeta();
      if (err instanceof SyntaxError) return emptyTagMeta();
      throw err;
    }
  }

  async writeTagMeta(tag: string, meta: TagMeta): Promise<void> {
    await atomicWrite(this.path("tags", `${tag.toLowerCase()}.meta.json`), `${JSON.stringify(meta, null, 2)}\n`);
  }

  async listMockups(): Promise<string[]> {
    return listDirs(this.path("mockups"));
  }

  async readMockupMeta(name: string): Promise<MockupMeta> {
    const raw = await readFile(this.path("mockups", name, "mockup.json"), "utf-8");
    try {
      return sanitizeMockupMeta(JSON.parse(raw));
    } catch (err) {
      if (err instanceof SyntaxError) return emptyMockupMeta();
      throw err;
    }
  }

  async writeMockupMeta(name: string, meta: MockupMeta): Promise<void> {
    await atomicWrite(this.path("mockups", name, "mockup.json"), `${JSON.stringify(meta, null, 2)}\n`);
  }

  async readMockupVariant(name: string, variantId: string): Promise<string> {
    return readFile(this.path("mockups", name, `${variantId}.html`), "utf-8");
  }

  async writeMockupVariant(name: string, variantId: string, html: string): Promise<void> {
    await atomicWrite(this.path("mockups", name, `${variantId}.html`), html);
  }

  async deleteMockupVariant(name: string, variantId: string): Promise<void> {
    await rm(this.path("mockups", name, `${variantId}.html`), { force: true });
  }

  async deleteMockup(name: string): Promise<void> {
    await rm(this.path("mockups", name), { recursive: true, force: true });
  }

  async listComponents(): Promise<string[]> {
    return listHtmlFiles(this.path("design-system", "components"));
  }

  async readComponent(name: string): Promise<string> {
    return readFile(this.path("design-system", "components", `${name}.html`), "utf-8");
  }

  async writeComponent(name: string, html: string): Promise<void> {
    await atomicWrite(this.path("design-system", "components", `${name}.html`), html);
  }

  async deleteComponent(name: string): Promise<void> {
    await rm(this.path("design-system", "components", `${name}.html`), { force: true });
  }

  async listPatterns(): Promise<string[]> {
    return listHtmlFiles(this.path("design-system", "patterns"));
  }

  async readPattern(name: string): Promise<string> {
    return readFile(this.path("design-system", "patterns", `${name}.html`), "utf-8");
  }

  async writePattern(name: string, html: string): Promise<void> {
    await atomicWrite(this.path("design-system", "patterns", `${name}.html`), html);
  }

  async deletePattern(name: string): Promise<void> {
    await rm(this.path("design-system", "patterns", `${name}.html`), { force: true });
  }

  async readTokens(): Promise<TokensDocument> {
    const raw = await readFile(this.path("design-system", "tokens.json"), "utf-8");
    return JSON.parse(raw) as TokensDocument;
  }

  async writeTokens(tokens: TokensDocument): Promise<void> {
    await atomicWrite(this.path("design-system", "tokens.json"), `${JSON.stringify(tokens, null, 2)}\n`);
  }

  async readDesignSystemMeta(): Promise<DesignSystemMeta> {
    try {
      const raw = await readFile(this.path("design-system", "meta.json"), "utf-8");
      return sanitizeDesignSystemMeta(JSON.parse(raw));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return emptyDesignSystemMeta();
      if (err instanceof SyntaxError) return emptyDesignSystemMeta();
      throw err;
    }
  }

  async writeDesignSystemMeta(meta: DesignSystemMeta): Promise<void> {
    await atomicWrite(this.path("design-system", "meta.json"), `${JSON.stringify(meta, null, 2)}\n`);
  }

  async readFlows(): Promise<FlowRecord[]> {
    const raw = await readFile(this.path("flows.json"), "utf-8");
    return JSON.parse(raw) as FlowRecord[];
  }

  async writeFlows(flows: FlowRecord[]): Promise<void> {
    await atomicWrite(this.path("flows.json"), `${JSON.stringify(flows, null, 2)}\n`);
  }

  async readComments(): Promise<string[]> {
    const raw = await readFile(this.path("comments.jsonl"), "utf-8");
    return raw.split("\n").filter((line) => line.length > 0);
  }

  async appendComment(line: string): Promise<void> {
    await appendFile(this.path("comments.jsonl"), `${line}\n`);
  }

  /**
   * Unlike `path()`, this confines `relPath` to the `assets/` subtree
   * specifically, not just the project directory — an asset reference is
   * always `assets/<something>`, so a caller-supplied `relPath` that
   * resolves anywhere else (via `..` or an absolute path) is rejected the
   * same way `path()` rejects escaping the project root.
   */
  private assetPath(relPath: string): string {
    const assetsRoot = resolve(this.projectDir, "assets");
    const full = resolve(assetsRoot, relPath);
    if (!isWithin(assetsRoot, full)) {
      throw new Error(`refusing to access path outside assets/: ${relPath}`);
    }
    return full;
  }

  async readAsset(relPath: string): Promise<Buffer> {
    return readFile(this.assetPath(relPath));
  }

  /** Case ids become filenames, so a caller-supplied one is checked before it is joined onto a path. */
  private casePath(id: string): string {
    if (!isValidId(id)) throw new Error(`invalid use case id "${id}": must be lowercase kebab-case`);
    return this.path("usecases", "cases", `${id}.json`);
  }

  /** Reads and validates a JSON document; a missing file yields `empty`, an invalid one throws naming `file`. */
  private async readUseCaseDocument<T>(file: string, parse: (value: unknown) => { success: true; data: T } | { success: false; error: ZodError }, empty: T): Promise<T> {
    let raw: string;
    try {
      raw = await readFile(this.path("usecases", file), "utf-8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return empty;
      throw err;
    }
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      throw new InvalidFileError(`usecases/${file}`, "not valid JSON");
    }
    const result = parse(json);
    if (!result.success) throw new InvalidFileError(`usecases/${file}`, describeIssues(result.error));
    return result.data;
  }

  /**
   * The read path of a pool file: each entry is validated on its own, valid ones are kept (the first of two with one id), every other one is reported.
   * Only a file there is nothing to salvage from — not JSON, not an object, an unknown top-level key, a list that is not an array — throws like the strict read.
   */
  private async readPoolEntries(file: string, lists: readonly PoolListSpec[]): Promise<{ kept: Record<string, unknown[]>; invalid: PoolEntryIssue[] }> {
    const rel = `usecases/${file}`;
    const kept: Record<string, unknown[]> = Object.fromEntries(lists.map((l) => [l.key, []]));
    let raw: string;
    try {
      raw = await readFile(this.path("usecases", file), "utf-8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return { kept, invalid: [] };
      throw err;
    }
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      throw new InvalidFileError(rel, "not valid JSON");
    }
    if (typeof json !== "object" || json === null || Array.isArray(json)) throw new InvalidFileError(rel, "(root): expected an object");
    const document = json as Record<string, unknown>;
    const unknown = Object.keys(document).find((key) => !lists.some((l) => l.key === key));
    if (unknown !== undefined) throw new InvalidFileError(rel, `(root): unrecognized key "${unknown}"`);

    const invalid: PoolEntryIssue[] = [];
    for (const { key, schema } of lists) {
      const items = document[key];
      if (items === undefined) continue;
      if (!Array.isArray(items)) throw new InvalidFileError(rel, `${key}: expected an array`);
      const seen = new Set<string>();
      items.forEach((item: unknown, index) => {
        const rawId = typeof item === "object" && item !== null && typeof (item as { id?: unknown }).id === "string" ? (item as { id: string }).id : undefined;
        const issue = (error: string): PoolEntryIssue => ({ file: rel, list: key, index, ...(rawId !== undefined ? { id: rawId } : {}), error });
        const result = schema.safeParse(item);
        if (!result.success) invalid.push(issue(describeIssues(result.error)));
        else if (seen.has(result.data.id)) invalid.push(issue(`duplicate id "${result.data.id}" — the first entry with this id is kept`));
        else {
          seen.add(result.data.id);
          kept[key]!.push(result.data);
        }
      });
    }
    return { kept, invalid };
  }

  async readPersonaPoolLenient(): Promise<{ pool: PersonaPool; invalid: PoolEntryIssue[] }> {
    const { kept, invalid } = await this.readPoolEntries("personas.json", [
      { key: "dimensions", schema: dimensionSchema },
      { key: "personas", schema: personaSchema },
    ]);
    return { pool: { dimensions: kept.dimensions as PersonaPool["dimensions"], personas: kept.personas as PersonaPool["personas"] }, invalid };
  }

  async readWorldLenient(): Promise<{ world: World; invalid: PoolEntryIssue[] }> {
    const { kept, invalid } = await this.readPoolEntries("world.json", [
      { key: "entities", schema: entitySchema },
      { key: "relationship_types", schema: relationshipTypeSchema },
      { key: "constellations", schema: constellationSchema },
    ]);
    return { world: { entities: kept.entities as World["entities"], relationship_types: kept.relationship_types as World["relationship_types"], constellations: kept.constellations as World["constellations"] }, invalid };
  }

  async readDataObjectsLenient(): Promise<{ objects: DataObject[]; invalid: PoolEntryIssue[] }> {
    const { kept, invalid } = await this.readPoolEntries("data-objects.json", [{ key: "objects", schema: dataObjectSchema }]);
    return { objects: kept.objects as DataObject[], invalid };
  }

  async readPersonaPool(): Promise<PersonaPool> {
    return this.readUseCaseDocument("personas.json", (v) => personaPoolSchema.safeParse(v), { dimensions: [], personas: [] });
  }

  async writePersonaPool(pool: PersonaPool): Promise<void> {
    // Never write a pool this store could not read back.
    const checked = personaPoolSchema.safeParse({ dimensions: pool.dimensions, personas: pool.personas });
    if (!checked.success) throw new InvalidFileError("usecases/personas.json", `refusing to write: ${describeIssues(checked.error)}`);
    await atomicWrite(this.path("usecases", "personas.json"), `${JSON.stringify(checked.data, null, 2)}\n`);
  }

  async readWorld(): Promise<World> {
    return this.readUseCaseDocument("world.json", (v) => worldSchema.safeParse(v), { entities: [], relationship_types: [], constellations: [] });
  }

  async writeWorld(world: World): Promise<void> {
    const checked = worldSchema.safeParse({ entities: world.entities, relationship_types: world.relationship_types, constellations: world.constellations });
    if (!checked.success) throw new InvalidFileError("usecases/world.json", `refusing to write: ${describeIssues(checked.error)}`);
    await atomicWrite(this.path("usecases", "world.json"), `${JSON.stringify(checked.data, null, 2)}\n`);
  }

  async readDataObjects(): Promise<DataObject[]> {
    return (await this.readUseCaseDocument("data-objects.json", (v) => dataObjectsDocSchema.safeParse(v), { objects: [] })).objects;
  }

  async dataModelExists(): Promise<boolean> {
    return stat(this.path("usecases", "data-objects.json")).then(() => true, (err: NodeJS.ErrnoException) => {
      if (err.code === "ENOENT") return false;
      throw err;
    });
  }

  async writeDataObjects(objects: DataObject[]): Promise<void> {
    const checked = dataObjectsDocSchema.safeParse({ objects });
    if (!checked.success) throw new InvalidFileError("usecases/data-objects.json", `refusing to write: ${describeIssues(checked.error)}`);
    await atomicWrite(this.path("usecases", "data-objects.json"), `${JSON.stringify(checked.data, null, 2)}\n`);
  }

  async listUseCaseIds(): Promise<string[]> {
    return listEntries(this.path("usecases", "cases"), (entry) => (entry.isFile() && entry.name.endsWith(".json") ? entry.name.slice(0, -".json".length) : undefined));
  }

  private parseCase(id: string, raw: string): CachedCase["value"] {
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      return { error: "not valid JSON" };
    }
    const result = useCaseSchema.safeParse(json);
    if (!result.success) return { error: describeIssues(result.error) };
    if (result.data.id !== id) return { error: `id "${result.data.id}" does not match the filename` };
    return { useCase: result.data };
  }

  async readUseCase(id: string): Promise<UseCase> {
    const parsed = this.parseCase(id, await readFile(this.casePath(id), "utf-8"));
    if ("error" in parsed) throw new InvalidFileError(`usecases/cases/${id}.json`, parsed.error);
    return parsed.useCase;
  }

  async readUseCases(): Promise<{ useCases: UseCase[]; invalid: UseCaseFileIssue[] }> {
    const ids = await this.listUseCaseIds();
    const known = new Set(ids);
    for (const cached of this.caseCache.keys()) if (!known.has(cached)) this.caseCache.delete(cached);

    const results = new Array<CachedCase["value"] | undefined>(ids.length);
    let next = 0;
    const worker = async (): Promise<void> => {
      for (let i = next++; i < ids.length; i = next++) {
        const id = ids[i]!;
        if (!isValidId(id)) {
          // A hand-made or mis-named file: reported, never allowed to break the listing.
          results[i] = { error: "the filename is not a valid use case id (lowercase kebab-case)" };
          continue;
        }
        const path = this.casePath(id);
        try {
          const info = await stat(path);
          const signature = `${info.ino}:${info.mtimeMs}:${info.size}`;
          const cached = this.caseCache.get(id);
          if (cached?.signature === signature) {
            results[i] = cached.value;
            continue;
          }
          const value = this.parseCase(id, await readFile(path, "utf-8"));
          this.caseCache.set(id, { signature, value });
          results[i] = value;
        } catch (err) {
          // Deleted between the directory listing and the read; anything else is the caller's problem.
          if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(CASE_READ_CONCURRENCY, ids.length) }, worker));

    const useCases: UseCase[] = [];
    const invalid: UseCaseFileIssue[] = [];
    ids.forEach((id, i) => {
      const value = results[i];
      if (value === undefined) return;
      if ("error" in value) invalid.push({ id, error: value.error });
      else useCases.push(value.useCase);
    });
    return { useCases, invalid };
  }

  async writeUseCase(useCase: UseCase): Promise<void> {
    await atomicWrite(this.casePath(useCase.id), `${JSON.stringify(useCase, null, 2)}\n`);
  }

  async deleteUseCase(id: string): Promise<void> {
    await rm(this.casePath(id), { force: true });
    this.caseCache.delete(id);
  }

  async readStages(): Promise<Stage[]> {
    return (await this.readUseCaseDocument("stages.json", (v) => stagesDocSchema.safeParse(v), { stages: [] })).stages;
  }

  async readStagesLenient(): Promise<{ stages: Stage[]; invalid: PoolEntryIssue[]; unreadable?: string }> {
    try {
      const { kept, invalid } = await this.readPoolEntries("stages.json", [{ key: "stages", schema: stageSchema }]);
      return { stages: kept.stages as Stage[], invalid };
    } catch (err) {
      if (!(err instanceof InvalidFileError)) throw err;
      return { stages: [], invalid: [], unreadable: err.message };
    }
  }

  async writeStages(stages: Stage[]): Promise<void> {
    const checked = stagesDocSchema.safeParse({ stages });
    if (!checked.success) throw new InvalidFileError("usecases/stages.json", `refusing to write: ${describeIssues(checked.error)}`);
    await atomicWrite(this.path("usecases", "stages.json"), `${JSON.stringify(checked.data, null, 2)}\n`);
  }

  async readAcknowledgements(): Promise<Acknowledgement[]> {
    return (await this.readUseCaseDocument("acknowledgements.json", (v) => acknowledgementsDocSchema.safeParse(v), { acknowledgements: [] })).acknowledgements;
  }

  async readAcknowledgementsLenient(): Promise<{ acknowledgements: Acknowledgement[]; invalid: PoolEntryIssue[]; unreadable?: string }> {
    try {
      const { kept, invalid } = await this.readPoolEntries("acknowledgements.json", [{ key: "acknowledgements", schema: acknowledgementSchema }]);
      return { acknowledgements: kept.acknowledgements as Acknowledgement[], invalid };
    } catch (err) {
      if (!(err instanceof InvalidFileError)) throw err;
      return { acknowledgements: [], invalid: [], unreadable: err.message };
    }
  }

  async writeAcknowledgements(acknowledgements: Acknowledgement[]): Promise<void> {
    const checked = acknowledgementsDocSchema.safeParse({ acknowledgements });
    if (!checked.success) throw new InvalidFileError("usecases/acknowledgements.json", `refusing to write: ${describeIssues(checked.error)}`);
    await atomicWrite(this.path("usecases", "acknowledgements.json"), `${JSON.stringify(checked.data, null, 2)}\n`);
  }

  private validationsPath(useCaseId: string): string {
    if (!isValidId(useCaseId)) throw new Error(`invalid use case id "${useCaseId}": must be lowercase kebab-case`);
    return this.path("usecases", "validations", `${useCaseId}.json`);
  }

  async readValidations(useCaseId: string): Promise<ValidationResult[]> {
    this.validationsPath(useCaseId);
    return (await this.readUseCaseDocument(`validations/${useCaseId}.json`, (v) => validationsDocSchema.safeParse(v), { results: [] })).results;
  }

  async readAllValidations(): Promise<{ results: ValidationResult[]; invalid: UseCaseFileIssue[] }> {
    const ids = await listEntries(this.path("usecases", "validations"), (entry) => (entry.isFile() && entry.name.endsWith(".json") ? entry.name.slice(0, -".json".length) : undefined));
    const results: ValidationResult[] = [];
    const invalid: UseCaseFileIssue[] = [];
    for (const id of ids.filter(isValidId)) {
      try {
        results.push(...(await this.readValidations(id)));
      } catch (err) {
        if (!(err instanceof InvalidFileError)) throw err;
        invalid.push({ id, error: err.message });
      }
    }
    return { results, invalid };
  }

  async writeValidations(useCaseId: string, results: ValidationResult[]): Promise<void> {
    const checked = validationsDocSchema.safeParse({ results });
    if (!checked.success) throw new InvalidFileError(`usecases/validations/${useCaseId}.json`, `refusing to write: ${describeIssues(checked.error)}`);
    await atomicWrite(this.validationsPath(useCaseId), `${JSON.stringify(checked.data, null, 2)}\n`);
  }

  async deleteValidations(useCaseId: string): Promise<boolean> {
    try {
      await rm(this.validationsPath(useCaseId));
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw err;
    }
  }

  private journeyPath(id: string): string {
    if (!isValidId(id)) throw new Error(`invalid journey id "${id}": must be lowercase kebab-case`);
    return this.path("usecases", "journeys", `${id}.json`);
  }

  private parseJourney(id: string, raw: string): { journey: Journey } | { error: string } {
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      return { error: "not valid JSON" };
    }
    const result = journeySchema.safeParse(json);
    if (!result.success) return { error: describeIssues(result.error) };
    if (result.data.id !== id) return { error: `id "${result.data.id}" does not match the filename` };
    // Checked here, not in the schema: a write names this problem its own way (Journeys §5).
    const visitIds = result.data.visits.map((visit) => visit.id);
    const duplicate = visitIds.find((visitId, i) => visitIds.indexOf(visitId) !== i);
    if (duplicate !== undefined) return { error: `duplicate visit id "${duplicate}"` };
    return { journey: result.data };
  }

  async readJourney(id: string): Promise<Journey> {
    const parsed = this.parseJourney(id, await readFile(this.journeyPath(id), "utf-8"));
    if ("error" in parsed) throw new InvalidFileError(`usecases/journeys/${id}.json`, parsed.error);
    return parsed.journey;
  }

  async readJourneys(): Promise<{ journeys: Journey[]; invalid: UseCaseFileIssue[] }> {
    const ids = await listEntries(this.path("usecases", "journeys"), (entry) => (entry.isFile() && entry.name.endsWith(".json") ? entry.name.slice(0, -".json".length) : undefined));
    const journeys: Journey[] = [];
    const invalid: UseCaseFileIssue[] = [];
    // One file per persona: few enough to read one after the other.
    for (const id of ids) {
      if (!isValidId(id)) {
        invalid.push({ id, error: "the filename is not a valid journey id (lowercase kebab-case)" });
        continue;
      }
      let raw: string;
      try {
        raw = await readFile(this.journeyPath(id), "utf-8");
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") continue; // deleted since the listing
        throw err;
      }
      const parsed = this.parseJourney(id, raw);
      if ("error" in parsed) invalid.push({ id, error: parsed.error });
      else journeys.push(parsed.journey);
    }
    return { journeys, invalid };
  }

  async writeJourney(journey: Journey): Promise<void> {
    const checked = journeySchema.safeParse(journey);
    if (!checked.success) throw new InvalidFileError(`usecases/journeys/${journey.id}.json`, `refusing to write: ${describeIssues(checked.error)}`);
    await atomicWrite(this.journeyPath(checked.data.id), `${JSON.stringify(checked.data, null, 2)}\n`);
  }

  async deleteJourney(id: string): Promise<void> {
    await rm(this.journeyPath(id), { force: true });
  }

  async readCacheIndex(): Promise<unknown | undefined> {
    try {
      const raw = await readFile(this.path(CACHE_DIR, "index.json"), "utf-8");
      return JSON.parse(raw) as unknown;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw err;
    }
  }

  async writeCacheIndex(index: unknown): Promise<void> {
    await atomicWrite(this.path(CACHE_DIR, "index.json"), `${JSON.stringify(index, null, 2)}\n`);
    await ensureCacheGitignore(this.projectDir);
  }

  watch(onChange: (event: ProjectChangeEvent) => void): () => void {
    return watchProject(this.projectDir, onChange);
  }

  async commit(message: string): Promise<CommitResult> {
    const config = await this.readArtisignConfig();
    if (!config.settings.autoCommit) return { sha: null, skipped_reason: "disabled" };
    return autoCommit(this.projectDir, message);
  }

  async commitPaths(message: string, paths: string[]): Promise<CommitResult> {
    const config = await this.readArtisignConfig();
    if (!config.settings.autoCommit) return { sha: null, skipped_reason: "disabled" };
    return autoCommitPaths(this.projectDir, message, paths);
  }

  async headCommit(): Promise<HeadCommitResult> {
    return getHeadCommit(this.projectDir);
  }
}
