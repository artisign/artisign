import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FsStore } from "../store/index.js";
import { initProject } from "../init/init-project.js";
import type { Edge, Finding, NotCheckable, ScreenInfo, Snapshot } from "../analysis/types.js";
import { journeySchema, stageSchema, type Journey, type Stage, type ValidationResult, type Visit } from "../usecases/journey-schema.js";
import { objectIdsOf } from "../usecases/query.js";
import {
  constellationSchema,
  dataObjectSchema,
  dimensionSchema,
  entitySchema,
  personaSchema,
  useCaseSchema,
  type UseCase,
} from "../usecases/schema.js";
import type { SetUseCasesInput } from "./usecases.js";

export type ProjectFixture = {
  dir: string;
  store: FsStore;
  cleanup: () => Promise<void>;
};

// Keep patches (including deliberately invalid entries) at the tool's input boundary.
export type JourneyWrite = SetUseCasesInput & {
  stages?: Record<string, unknown>[];
  journeys?: Record<string, unknown>[];
};

export function circleCase(id = "view-session", title = "View a session") {
  return {
    id, title,
    inputs: [{ object: "session", example: { title: "Poetry" } }],
    outputs: [{ object: "session", example: { title: "Poetry" } }],
    steps: [{ id: "show", actor: "system", action: "Shows the session" }],
  };
}

export const sessionStage: Stage = { id: "schedule", title: "Session schedule", use_case: "view-session" };

export function circleJourney(id: string): Journey {
  return { id, visits: [{ id: "read", stage: "schedule", start: "self", end: true }] };
}

/** Scaffolds a fresh temp project (autoCommit disabled, so tests don't need git and run fast). */
export async function setupProject(): Promise<ProjectFixture> {
  const dir = await mkdtemp(join(tmpdir(), "artisign-tools-"));
  await initProject(dir);
  const store = new FsStore(dir);

  const config = await store.readArtisignConfig();
  config.settings.autoCommit = false;
  await store.writeArtisignConfig(config);

  return {
    dir,
    store,
    cleanup: () => rm(dir, { recursive: true, force: true }),
  };
}

/**
 * Approximates token count as chars/4 — the same estimation convention
 * Tool-Palette-Budgets.md itself uses for design targets ("expect +/-10-15%
 * drift to the actual tokenizer"; real measurement is a separate M2/M6 eval
 * harness, not a unit test concern).
 */
export function estimateTokens(value: unknown): number {
  return Math.ceil(JSON.stringify(value).length / 4);
}

export type GitConfigFixture = {
  cleanup: () => Promise<void>;
};

// Everything git consults for an author/committer identity besides the
// config files: `EMAIL` is its last resort before auto-detection.
const GIT_IDENTITY_ENV = [
  "GIT_AUTHOR_NAME",
  "GIT_AUTHOR_EMAIL",
  "GIT_COMMITTER_NAME",
  "GIT_COMMITTER_EMAIL",
  "EMAIL",
];

/**
 * Makes git see exactly `identity` — or none at all — for the duration of a
 * test, whatever the developer's or CI's own `~/.gitconfig` and environment
 * say: the global config is swapped for a private temp file, the system
 * config disabled, and the identity environment variables cleared.
 * `user.useConfigOnly` keeps git from inventing `login@hostname` on a host
 * whose name happens to pass as a mail domain, so "no identity" means the
 * same thing on every machine. Call `cleanup()` in `afterEach`.
 */
export async function setupGitConfig(
  identity: { name?: string; email?: string } | null,
): Promise<GitConfigFixture> {
  const dir = await mkdtemp(join(tmpdir(), "artisign-gitconfig-"));
  const file = join(dir, "gitconfig");
  const user =
    (identity?.name === undefined ? "" : `\tname = ${identity.name}\n`) +
    (identity?.email === undefined ? "" : `\temail = ${identity.email}\n`);
  await writeFile(file, `[user]\n\tuseConfigOnly = true\n${user}`);

  const saved = new Map<string, string | undefined>();
  for (const name of ["GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM", ...GIT_IDENTITY_ENV])
    saved.set(name, process.env[name]);
  for (const name of GIT_IDENTITY_ENV) delete process.env[name];
  process.env.GIT_CONFIG_GLOBAL = file;
  process.env.GIT_CONFIG_NOSYSTEM = "1";

  return {
    cleanup: async () => {
      for (const [name, value] of saved) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
      await rm(dir, { recursive: true, force: true });
    },
  };
}

export type ArtisignHomeFixture = {
  home: string;
  cleanup: () => Promise<void>;
};

/**
 * Points `$ARTISIGN_HOME` (src/daemon/global-config.ts) at a private temp
 * directory for the duration of a test — daemon-level state (global config,
 * daemon.lock) must never touch a developer's real `~/.artisign`, and two
 * daemon-starting test files running in parallel must not collide on the
 * same global lock. Call `cleanup()` in `afterEach` — it restores the
 * environment variable and removes the temp directory.
 */
export async function setupArtisignHome(): Promise<ArtisignHomeFixture> {
  const home = await mkdtemp(join(tmpdir(), "artisign-home-"));
  process.env.ARTISIGN_HOME = home;

  return {
    home,
    cleanup: async () => {
      delete process.env.ARTISIGN_HOME;
      await rm(home, { recursive: true, force: true });
    },
  };
}

// --- Plan analysis (ADR-019): in-memory snapshots ------------------------------

type Raw = Record<string, unknown>;

/** Every case needs an input and an output; this object is an entity instance that is only ever read and updated. */
export const BASELINE_OBJECT = "shelf";

export type CaseSpec = Raw & { id: string; reads?: string[]; creates?: string[] };

/** A valid use case; `reads` become inputs and `creates` outputs next to the baseline object. */
export function analysisCase({ reads = [], creates = [], ...rest }: CaseSpec): UseCase {
  const example = { code: "a" };
  return useCaseSchema.parse({
    title: rest.id,
    inputs: [BASELINE_OBJECT, ...reads].map((object) => ({ object, example })),
    outputs: [BASELINE_OBJECT, ...creates].map((object) => ({ object, example })),
    ...rest,
  });
}

export function analysisStep(id: string, extra: Raw = {}): Raw {
  return { id, actor: "system", action: "Continues", ...extra };
}

export type SnapshotSpec = {
  useCases?: CaseSpec[];
  dimensions?: Raw[];
  personas?: Raw[];
  entities?: Raw[];
  constellations?: Raw[];
  dataObjects?: Raw[];
  stages?: Raw[];
  journeys?: Raw[];
  screens?: ScreenInfo[];
  edges?: Edge[];
  invalid?: string[];
};

/** One stage per case. By default the reader visits each once, in the supplied order. */
export function readerJourney(
  useCases: CaseSpec[],
  visits: Visit[] = useCases.map(({ id }, index) => ({
    id,
    stage: id,
    ...(index === 0 ? { start: "self" } : {}),
    ...(index === useCases.length - 1 ? { end: true } : {}),
  })),
  extra: SnapshotSpec = {},
): Snapshot {
  return analysisSnapshot({
    useCases,
    personas: [{ id: "reader" }],
    stages: useCases.map(({ id }) => ({ id, use_case: id })),
    journeys: [{ id: "reader", visits }],
    ...extra,
  });
}

export function screenStep(screen: string, actor = "reader"): Raw {
  return analysisStep(`open-${screen}`, { actor, target: { screen } });
}

export function analysisEdge(from_screen: string, to_screen: string): Edge {
  return { from_screen, from_node: `to-${to_screen}`, event: "tap", to_screen };
}

/** Parses every entry; data objects the cases use are declared (named like their id) unless given. */
export function analysisSnapshot(spec: SnapshotSpec = {}): Snapshot {
  const useCases = (spec.useCases ?? []).map(analysisCase).sort((a, b) => (a.id < b.id ? -1 : 1));
  const declared = (spec.dataObjects ?? []).map((o) => dataObjectSchema.parse(o));
  const known = new Set(declared.map((o) => o.id));
  const used = [...new Set(useCases.flatMap((c) => [...objectIdsOf(c)]))].filter(
    (id) => !known.has(id),
  );
  const named = (o: Raw): Raw => ({ name: o["id"], ...o });
  return {
    useCases,
    dimensions: (spec.dimensions ?? []).map((d) => dimensionSchema.parse(named(d))),
    personas: (spec.personas ?? []).map((p) => personaSchema.parse(named(p))),
    entities: [{ id: "main-shelf", object: BASELINE_OBJECT }, ...(spec.entities ?? [])].map((e) =>
      entitySchema.parse(named(e)),
    ),
    constellations: (spec.constellations ?? []).map((c) =>
      constellationSchema.parse(named({ relationships: [], ...c })),
    ),
    // Used ids are free strings, so the undeclared remainder bypasses the id schema.
    dataObjects: [
      ...declared,
      ...used
        .filter((id) => /^[a-z0-9-]+$/.test(id))
        .map((id) => dataObjectSchema.parse({ id, name: id })),
    ],
    stages: (spec.stages ?? []).map((s) => stageSchema.parse({ title: s["id"], ...s })),
    journeys: (spec.journeys ?? []).map((j) => journeySchema.parse(j)),
    screens: spec.screens ?? [],
    edges: spec.edges ?? [],
    invalid: spec.invalid ?? [],
  };
}

/** Findings of one check, optionally only those naming `ref` in their identity. Keeps tests independent of other checks. */
export function findingsOf(
  result: { findings: Finding[] },
  check: string,
  ref?: string,
): Finding[] {
  return result.findings.filter(
    (f) => f.check === check && (ref === undefined || f.refs.includes(ref)),
  );
}

export function notCheckableOf(
  result: { not_checkable: NotCheckable[] },
  check: string,
): NotCheckable[] {
  return result.not_checkable.filter((n) => n.check === check);
}

/** Write the same cases and pools as the engine fixtures, without warming the analysis cache. */
export async function writeAnalysisPlan(
  store: FsStore,
  spec: Pick<
    SnapshotSpec,
    "useCases" | "dimensions" | "personas" | "entities" | "constellations" | "dataObjects"
  >,
): Promise<Snapshot> {
  const plan = analysisSnapshot(spec);
  const { dimensions, personas, entities, constellations, dataObjects, useCases } = plan;
  await store.writePersonaPool({ dimensions, personas });
  await store.writeWorld({ entities, constellations, relationship_types: [] });
  await store.writeDataObjects(dataObjects);
  for (let i = 0; i < useCases.length; i += 64) {
    await Promise.all(useCases.slice(i, i + 64).map((entry) => store.writeUseCase(entry)));
  }
  return plan;
}

export function numberedIds(prefix: string, count: number): string[] {
  return Array.from({ length: count }, (_, i) => `${prefix}-${String(i).padStart(3, "0")}`);
}

export const staleAcknowledgementPlans = [
  { name: "all levels active", skipped: [] },
  { name: "no flows", skipped: [{ level: "flows", reason: "no_flows" }] },
  { name: "no journeys", skipped: [{ level: "journeys", reason: "no_journeys" }] },
  {
    name: "no use cases",
    skipped: ["plan", "screens", "flows", "journeys"].map((level) => ({
      level,
      reason: "no_use_cases",
    })),
  },
] as const;

/** C35: leave the cache cold and the real reader finding open whenever the plan runs. */
export async function writeStaleAcknowledgementPlan(
  store: FsStore,
  name: (typeof staleAcknowledgementPlans)[number]["name"],
) {
  await writeAnalysisPlan(store, {
    personas: [{ id: "reader" }, { id: "host" }],
    useCases: [{ id: "browse", personas: ["host"] }],
  });
  if (name === "no use cases") await store.deleteUseCase("browse");
  if (name !== "no journeys" && name !== "no use cases") {
    await store.writeStages([{ ...sessionStage, use_case: "browse" }]);
    await store.writeJourney(circleJourney("host"));
  }
  await store.writeScreen("catalog", '<button id="open">Open</button>');
  await store.writeScreen("detail", '<main id="book"></main>');
  if (name !== "no flows") {
    await store.writeFlows([{ from: "catalog.open", event: "tap", to: "detail" }]);
  }

  const stale = ["coverage.personas|persona:reader", "persona:reader", "|persona:reader"].map(
    (id) => ({ id, reason: "Reads the printed catalogue" }),
  );
  // Without a start screen, flow.unreachable is either skipped or not_checkable.
  const withheld =
    name === "no use cases"
      ? { id: "coverage.persona|persona:reader", reason: "Reads at home" }
      : { id: "flow.unreachable|screen:catalog", reason: "Opened from a link" };
  return { stale, withheld };
}

export async function writeInvalidCases(dir: string, ids: string[]): Promise<void> {
  const cases = join(dir, "usecases", "cases");
  await mkdir(cases, { recursive: true });
  await Promise.all(ids.map((id) => writeFile(join(cases, `${id}.json`), "{")));
}

// --- App validation (ADR-019 §11) --------------------------------------------

export type ValidationWrite = SetUseCasesInput & { validations: Raw[] };
export type PlanStep = {
  id: string;
  spec: string;
  last?: Pick<ValidationResult, "at" | "result"> & { stale?: ("step" | "screen")[] };
};
export type PlanPage = {
  total_steps: number;
  segments: { steps: PlanStep[]; visit?: string }[];
  gaps: string[];
  next_cursor?: string;
};

export async function readValidationPlan(
  store: FsStore,
  scope: string,
  page: { cursor?: string; limit?: number } = {},
): Promise<PlanPage> {
  const { analyze } = await import("./analyze.js");
  return (await analyze(store, { mode: "validation_plan", scope, ...page })) as PlanPage;
}

/** Callers supply literal canonical JSON or the original HTML, independent of production code. */
export function specPart(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 12);
}

export const sessionPass = {
  id: "use_case:view-session/show",
  result: "pass",
  spec: specPart('{"action":"Shows the session","actor":"system"}'),
} as const;

export function answerCase() {
  return analysisCase({
    id: "answer",
    title: "Answer a reading circle invitation",
    personas: ["reader"],
    constellations: ["west"],
    state: [{ subject: "system", property: "online", value: true }],
    inputs: [{ object: "invitation", source: "Host", example: { book: "Emma" } }],
    outcome: "The host receives an answer",
    outputs: [{ object: "reply", target: "Host", example: { attending: true } }],
    steps: [
      { id: "open", actor: "reader", action: "Opens the invitation" },
      {
        id: "accept", actor: "reader", action: "Accepts", note: "One seat",
        target: { screen: "invitation", node: "join" },
        data: [{ object: "reply", before: { attending: null }, after: { attending: true } }],
      },
      { id: "send", actor: "system", action: "Sends the answer", via: "email" },
    ],
    branches: [
      {
        id: "full", title: "No seats", from: "open",
        when: [{ subject: "system", property: "seats", value: 0 }],
        steps: [{ id: "wait", actor: "reader", action: "Joins the waiting list" }],
        outcome: "On the waiting list",
      },
      {
        id: "busy", title: "Cannot attend", from: "open", rejoin: "send",
        when: [{ subject: "reader", property: "busy", value: true }],
        steps: [{ id: "decline", actor: "reader", action: "Declines" }],
      },
    ],
    variants: [{
      id: "guest", title: "Guest", when: { membership: ["guest"] },
      actors: { reader: "visitor" },
      steps: [
        { op: "remove", step_id: "accept" },
        { op: "insert_after", step_id: "open", step: { id: "ask", actor: "visitor", action: "Requests a seat" } },
      ],
    }],
  });
}
