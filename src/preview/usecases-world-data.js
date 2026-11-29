// Use Cases tab — pure logic of the world model views (ADR-011, no DOM): participants, condition text, branch numbering and
// placement, the warning grammar of the bundle, and the variant differences of constellations, starting state and branches.
// Artisign never evaluates a condition: everything here only reads and arranges what get_use_case returns.

import { avatarOf, initials } from "./usecases-data.js";

// --- Conditions -------------------------------------------------------------------------------------------------

/** Operator symbol (what a chip shows) and word (its accessible name; the editors use the words). */
export const OPERATORS = {
  eq: { symbol: "=", word: "equals" },
  ne: { symbol: "≠", word: "does not equal" },
  lt: { symbol: "<", word: "is less than" },
  lte: { symbol: "≤", word: "is at most" },
  gt: { symbol: ">", word: "is greater than" },
  gte: { symbol: "≥", word: "is at least" },
  in: { symbol: "in", word: "is one of" },
};

/** The text of a state or condition value: strings plain, a list as comma-separated items, anything else as compact JSON. */
export function conditionValueText(value) {
  if (Array.isArray(value)) return value.map(conditionValueText).join(", ");
  if (value === undefined) return "";
  return typeof value === "string" ? value : JSON.stringify(value);
}

/** @returns {{ key: string, symbol: string, word: string, value: string }} the three parts of a condition chip */
export function conditionParts(condition) {
  const op = OPERATORS[condition.op ?? "eq"] ?? OPERATORS.eq;
  return { key: `${condition.subject}.${condition.property}`, symbol: op.symbol, word: op.word, value: conditionValueText(condition.value) };
}


// --- Participants ---------------------------------------------------------------------------------------------

export const KIND_ICONS = {
  human: { icon: "person", label: "Human" },
  agent: { icon: "smart_toy", label: "Agent" },
  service: { icon: "api", label: "Service" },
  organization: { icon: "corporate_fare", label: "Organization" },
};

/**
 * What an id names in the world of one bundle. One namespace (spec §2): a persona wins over an entity with the same id,
 * `system` is the app itself, anything else is unknown (the `unknown_participant` warning sits at its row).
 * @returns {{ kind: "persona" | "entity" | "system" | "unknown", id: string, name: string, avatar: any, persona?: any, entity?: any, type?: string }}
 */
export function participant(id, { bundle, pool }) {
  if (id === "system") return { kind: "system", id, name: "System", avatar: avatarOf("system") };
  const persona = (bundle?.personas ?? []).find((p) => p.id === id) ?? pool?.personasById?.get?.(id);
  if (persona) return { kind: "persona", id, name: persona.name, persona, avatar: avatarOf(id, new Map([[id, persona]])) };
  const entity = (bundle?.entities ?? []).find((e) => e.id === id);
  if (entity) return { kind: "entity", id, name: entity.name, entity, type: entity.type ?? "", avatar: { kind: "entity", text: entity.avatar?.emoji || initials(entity.name), color: "" } };
  return { kind: "unknown", id, name: id, avatar: { kind: "unknown", text: initials(id), color: "" } };
}

/** The members of a constellation: the ends of its relationships, in order of first appearance. */
export function constellationMembers(constellation) {
  const ids = [];
  for (const r of constellation.relationships ?? []) for (const id of [r.from, r.to]) if (!ids.includes(id)) ids.push(id);
  return ids;
}

/** A relationship type's label as a row reads it ("is parent of"), the id when the type is not in the bundle. */
export function relationLabel(typeId, bundle) {
  return (bundle?.relationship_types ?? []).find((t) => t.id === typeId)?.label ?? typeId;
}

// --- Branch numbering and placement -------------------------------------------------------------------------------

/** A, B, … Z, then AA, AB, … (a spreadsheet's columns): the letters never wrap around to a used one. */
export function branchLetter(n) {
  let out = "";
  for (let i = n + 1; i > 0; i = Math.floor((i - 1) / 26)) out = String.fromCharCode(65 + ((i - 1) % 26)) + out;
  return out;
}

/**
 * The branches of an effective case with their design numbers: `<fork step number><letter>` (2A), no fork number before the first
 * step (A); the letters restart at every fork. A fork that is not a main-flow step (a dangling `from`) leads like "before the first
 * step" and is numbered with a "?" in place of the step number.
 * @returns {{ branch: any, label: string, forkIndex: number | null, forkStep: any | null, dangling: boolean }[]}
 */
export function numberBranches(useCase) {
  const steps = useCase.steps ?? [];
  const letters = new Map();
  return (useCase.branches ?? []).map((branch) => {
    const forkIndex = branch.from === undefined ? null : steps.findIndex((s) => s.id === branch.from);
    const dangling = branch.from !== undefined && forkIndex === -1;
    // One letter group per fork step; every branch with a dangling fork shares one group (they all lead, numbered "?A", "?B", …).
    const groupKey = branch.from === undefined ? "" : dangling ? "?" : branch.from;
    const n = letters.get(groupKey) ?? 0;
    letters.set(groupKey, n + 1);
    const letter = branchLetter(n);
    const prefix = branch.from === undefined ? "" : dangling ? "?" : String(forkIndex + 1);
    return { branch, label: `${prefix}${letter}`, forkIndex: dangling ? null : forkIndex, forkStep: dangling || branch.from === undefined ? null : steps[forkIndex], dangling };
  });
}

/** The branches that sit at one place of the flow: after the main step `stepId`, or (`null`) at the top, before the first step (no `from`, or a `from` that is no main step). The one placement rule of the detail, the mapping view and the numbering. */
export function lanesAtStep(numbered, stepId) {
  return numbered.filter((e) => (stepId === null ? e.branch.from === undefined || e.dangling : e.branch.from === stepId && !e.dangling));
}

/**
 * The steps of a case in flow order with their numbers: the branches that start before the first step, then every main step
 * (numbered 1, 2, …) followed by the branches forking after it (numbered 2A.1, 2A.2, …). `branch` is the numbered branch a step is in.
 * @returns {{ step: any, number: number | string, branch: ReturnType<typeof numberBranches>[number] | null }[]}
 */
export function flowSequence(steps, branches = []) {
  const numbered = numberBranches({ steps, branches });
  const out = [];
  const addLanes = (entries) => {
    for (const entry of entries) (entry.branch.steps ?? []).forEach((step, i) => out.push({ step, number: branchStepNumber(entry.label, i + 1), branch: entry }));
  };
  addLanes(lanesAtStep(numbered, null));
  steps.forEach((step, i) => {
    out.push({ step, number: i + 1, branch: null });
    addLanes(lanesAtStep(numbered, step.id));
  });
  return out;
}

/** `2A.1` for the first step of branch 2A. */
export function branchStepNumber(label, position) {
  return `${label}.${position}`;
}

/** Where a branch goes on: the end badge's kind and text. */
export function branchEnd(branch, steps) {
  if (branch.rejoin === undefined) return { kind: "end", text: branch.outcome ? `Ends: ${branch.outcome}` : "Ends the case" };
  const index = steps.findIndex((s) => s.id === branch.rejoin);
  if (index === -1) return { kind: "warning", text: `Continues at ${branch.rejoin}, which is not a main-flow step` };
  return { kind: "rejoin", text: `Continues at step ${index + 1} · ${steps[index].action}` };
}

// --- Warnings at their targets (spec §6 grammar) ----------------------------------------------------------------

/**
 * Splits the bundle's warnings by where they belong. A target is `use_case:<id>[#<variant>]` followed by nothing (the case), `/trigger`,
 * `/trigger/state:<s>.<p>`, `/state:<s>.<p>`, `/branch:<id>`, `/branch:<id>/state:<s>.<p>`, `/constellation:<id>` or `/<step id>`.
 * A base view reads the targets without a variant, a variant view only its own (a variant repeats no base warning).
 */
export function warningsByTarget(warnings, useCaseId, variantId) {
  const at = `use_case:${useCaseId}${variantId ? `#${variantId}` : ""}`;
  const out = { case: [], trigger: [], triggerState: new Map(), state: new Map(), branch: new Map(), branchState: new Map(), constellation: new Map(), step: new Map(), pool: new Map() };
  const push = (map, key, w) => map.set(key, [...(map.get(key) ?? []), w]);
  for (const w of warnings ?? []) {
    const target = w.target ?? "";
    if (!target.startsWith("use_case:")) {
      push(out.pool, target, w);
      continue;
    }
    if (target !== at && !target.startsWith(`${at}/`)) continue;
    const rest = target.slice(at.length + 1);
    if (target === at) out.case.push(w);
    else if (rest === "trigger") out.trigger.push(w);
    else if (rest.startsWith("trigger/state:")) push(out.triggerState, rest.slice("trigger/state:".length), w);
    else if (rest.startsWith("state:")) push(out.state, rest.slice("state:".length), w);
    else if (rest.startsWith("constellation:")) push(out.constellation, rest.slice("constellation:".length), w);
    else if (rest.startsWith("branch:")) {
      const [id, ...tail] = rest.slice("branch:".length).split("/");
      if (tail.length === 0) push(out.branch, id, w);
      else if (tail[0].startsWith("state:")) push(out.branchState, `${id}/${tail[0].slice("state:".length)}`, w);
      else push(out.branch, id, w);
    } else push(out.step, rest, w);
  }
  return out;
}

/** The messages of a list of warnings joined into one line (a space between them); `null` when there are none. */
export const warningLine = (list) => (list && list.length > 0 ? list.map((w) => w.message).join(" ") : null);

// --- Starting state ---------------------------------------------------------------------------------------------

const stateKey = (e) => `${e.subject}.${e.property}`;

/**
 * The rows of the starting-state table. Base: the entries as stored. A variant: the effective entries each flagged `changed`,
 * `added` or `base` (from base, with the base value of a changed one), plus the unset ones from `removed_state`, each right after the
 * base entry that preceded it (at the top when none of its predecessors is shown).
 */
export function stateRows({ state = [], removedState = [], baseState = [], variantSelected }) {
  if (!variantSelected) return state.map((entry) => ({ entry, change: null }));
  const baseByKey = new Map(baseState.map((e) => [stateKey(e), e]));
  const rows = state.map((entry) => ({ entry, change: entry.change ?? "base", was: entry.change === "changed" ? baseByKey.get(stateKey(entry)) : undefined }));
  const baseKeys = baseState.map(stateKey);
  for (const entry of removedState) {
    let at = 0;
    for (let i = baseKeys.indexOf(stateKey(entry)) - 1; i >= 0; i--) {
      const found = rows.findIndex((row) => stateKey(row.entry) === baseKeys[i]);
      if (found >= 0) {
        at = found + 1;
        break;
      }
    }
    rows.splice(at, 0, { entry, change: "removed" });
  }
  return rows;
}

/** "1 changed · 1 added · 1 unset · 4 from base". */
export function stateSummary(rows) {
  const n = (c) => rows.filter((r) => r.change === c).length;
  return [n("changed") && `${n("changed")} changed`, n("added") && `${n("added")} added`, n("removed") && `${n("removed")} unset`, n("base") && `${n("base")} from base`].filter(Boolean).join(" · ");
}

// --- Constellations in a variant ------------------------------------------------------------------------------

// --- Branches in a variant -------------------------------------------------------------------------------------

// --- Trigger -------------------------------------------------------------------------------------------------

/** The object form of a trigger whichever way it came (a string is text only). */
export function triggerObject(trigger) {
  if (trigger === undefined || trigger === null) return { text: "" };
  return typeof trigger === "string" ? { text: trigger } : trigger;
}

// --- Variant "applies when" -------------------------------------------------------------------------------------

/** The scope of a dimension; stored dimensions without one are persona dimensions (spec §3.1). */
export const scopeOf = (dimension) => dimension?.scope ?? "personas";

/**
 * The base trigger set against the variant's, part by part (text, actor, via, state, at), as `{ label, value, kind }`: the base's own
 * parts first - `same` (kept), `changed` (the variant says something else) or `removed` (the variant says nothing) - then the parts only
 * the variant has as `added`. A trigger without any part gives one `same` part "no trigger".
 */
export function triggerBaseParts(baseTrigger, trigger) {
  const partsOf = (value) => {
    const t = triggerObject(value);
    return [
      ["", t.text || undefined],
      ["actor", t.actor],
      ["via", t.via],
      ["when", (t.state ?? []).length > 0 ? t.state.map((c) => { const part = conditionParts(c); return `${part.key} ${part.symbol} ${part.value}`; }).join(", ") : undefined],
      ["from", t.at],
    ];
  };
  const now = new Map(partsOf(trigger));
  const base = partsOf(baseTrigger);
  const out = [];
  for (const [label, value] of base) {
    if (value === undefined) continue;
    const next = now.get(label);
    out.push({ label, value, kind: next === value ? "same" : next === undefined ? "removed" : "changed" });
  }
  const had = new Set(base.filter(([, value]) => value !== undefined).map(([label]) => label));
  for (const [label, value] of partsOf(trigger)) if (value !== undefined && !had.has(label)) out.push({ label, value, kind: "added" });
  return out.length > 0 ? out : [{ label: "", value: "no trigger", kind: "same" }];
}
