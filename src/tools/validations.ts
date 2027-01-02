/** The `validations` list of `set_use_cases`: results of validation plan steps, one file per use case (ADR-019 §8, §9). */
import { createHash } from "node:crypto";
import { stepSpecs } from "../analysis/plan.js";
import { compareText, useCaseRef } from "../analysis/refs.js";
import type { StepSpec } from "../analysis/validation-status.js";
import type { Store } from "../store/index.js";
import {
  describeIssues,
  resolveUseCase,
  type UseCase,
  type UseCaseVariant,
} from "../usecases/index.js";
import { validationResultSchema, type ValidationResult } from "../usecases/journey-schema.js";
import type { ToolHandlerContext, Warning } from "./types.js";

/** Artisign sets `by` and `at`; a caller who gives them gets a shape error. */
const inputSchema = validationResultSchema.omit({ by: true, at: true });

export type ValidationCall = {
  problems: string[];
  entries: { id: string; created: boolean }[];
  /** The whole new content of each result file the call changes. */
  files: { caseId: string; results: ValidationResult[] }[];
  warnings: Warning[];
};

async function storedCase(store: Store, id: string): Promise<UseCase | undefined> {
  try {
    return await store.readUseCase(id);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw err;
  }
}

/** The current fingerprint of every step of a case, variants included, by step ref. */
async function currentSpecs(
  store: Store,
  base: UseCase,
  screens: Set<string>,
  hashes: Map<string, string>,
): Promise<Map<string, StepSpec & { screen?: string }>> {
  const specs = new Map<string, StepSpec & { screen?: string }>();
  for (const variant of [undefined, ...(base.variants ?? [])] as (UseCaseVariant | undefined)[]) {
    const item = { useCase: resolveUseCase(base, variant).use_case, variant: variant?.id };
    for (const { id, spec, step } of stepSpecs(item, hashes)) {
      const screen = step.target?.screen;
      specs.set(id, { id, spec, screen: screen && screens.has(screen) ? screen : undefined });
    }
  }
  return specs;
}

export async function prepareValidations(
  store: Store,
  items: Record<string, unknown>[] | undefined,
  inCall: Map<string, UseCase>,
  ctx: ToolHandlerContext | undefined,
): Promise<ValidationCall> {
  const call: ValidationCall = { problems: [], entries: [], files: [], warnings: [] };
  if (!items?.length) return call;

  const at = new Date().toISOString();
  const by = ctx?.source === "human" ? "human" : (ctx?.clientName ?? "agent");
  const seen = new Set<string>();
  const byCase = new Map<string, { label: string; entry: ValidationResult }[]>();
  items.forEach((item, index) => {
    const id = typeof item.id === "string" ? item.id : undefined;
    const label = `validations[${index}]${id ? ` (${id})` : ""}`;
    const parsed = inputSchema.safeParse(item);
    if (!parsed.success) {
      call.problems.push(describeIssues(parsed.error, `${label}.`));
      return;
    }
    if (seen.has(parsed.data.id)) {
      call.problems.push(`${label}: id appears twice in this call`);
      return;
    }
    seen.add(parsed.data.id);
    const caseId = parsed.data.id.slice("use_case:".length).split(/[#/]/, 1)[0]!;
    const entries = byCase.get(caseId) ?? [];
    entries.push({ label, entry: { ...parsed.data, by, at } });
    byCase.set(caseId, entries);
  });

  const screens = new Set(await store.listScreens());
  const hashes = new Map<string, string>();
  async function hashScreen(name: string): Promise<void> {
    if (hashes.has(name) || !screens.has(name)) return;
    const html = await store.readScreen(name);
    hashes.set(name, createHash("sha256").update(html).digest("hex"));
  }

  for (const [caseId, entries] of byCase) {
    const base = inCall.get(caseId) ?? (await storedCase(store, caseId));
    let live = base
      ? await currentSpecs(store, base, screens, hashes)
      : new Map<string, StepSpec & { screen?: string }>();
    const known = entries.filter(({ label, entry }) => {
      if (live.has(entry.id)) return true;
      const step = entry.id.slice(entry.id.indexOf("/") + 1);
      call.problems.push(`${label}: step "${step}" does not exist`);
      return false;
    });
    if (!base || !known.length) continue;

    // The screen files of the recorded steps are read only now; their part of the fingerprint follows.
    for (const { entry } of known) {
      const screen = live.get(entry.id)!.screen;
      if (screen) await hashScreen(screen);
    }
    live = await currentSpecs(store, base, screens, hashes);

    const results = new Map(
      (await store.readValidations(caseId))
        .filter((result) => live.has(result.id))
        .map((result) => [result.id, result]),
    );
    for (const { entry } of known) {
      call.entries.push({ id: entry.id, created: !results.has(entry.id) });
      results.set(entry.id, entry);
      if (entry.spec !== live.get(entry.id)!.spec) {
        call.warnings.push({
          kind: "spec_changed",
          target: entry.id,
          message: `the spec of "${entry.id}" is not the current one of ${useCaseRef(caseId)}: the result shows as stale`,
        });
      }
    }
    call.files.push({
      caseId,
      results: [...results.values()].sort((a, b) => compareText(a.id, b.id)),
    });
  }
  return call;
}
