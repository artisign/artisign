// Use Cases tab — a variant against the base on the storyboard (design chr-1301: usecases-storyboard-variant-diff;
// uc-change-badge, uc-ghost-step, uc-lane ghost). The data is the bundle get_use_case returns for a selected variant: steps and
// branches flagged `change` (changed | added), `removed_steps` (`after`, `branch?`) and `removed_branches`. Read only. New is green,
// Changed is blue; neither is ever amber (branches, warnings) or teal (selection). Without a variant nothing here draws anything.

import { h, icon } from "./usecases-dom.js";
import { participant } from "./usecases-world-data.js";
import { plural } from "./usecases-data.js";

const BADGES = {
  changed: { icon: "edit", label: "Changed" },
  new: { icon: "add", label: "New" },
  removed: { icon: "block", label: "Removed" },
  emptied: { icon: "layers_clear", label: "Emptied" },
};

/** `uc-change-badge`: Changed and Emptied (blue), New (green) or Removed (neutral). The label always says the kind: colour is never the only signal. */
export function changeBadge(kind) {
  const spec = BADGES[kind];
  return h("span", { class: "sb-badge", dataset: { kind } }, icon(spec.icon), spec.label);
}

/** The badge kind of a `change` value a step or branch carries; `null` for none. */
export function badgeKind(change) {
  return change === "added" ? "new" : change === "changed" ? "changed" : change === "emptied" ? "emptied" : null;
}

/** The words after the number in a card's aria-label: ", changed in this variant". */
export function changeWords(change) {
  return change === "added" ? ", new in this variant" : change === "changed" ? ", changed in this variant" : change === "emptied" ? ", emptied in this variant" : "";
}

/** Whether the variant left a branch without steps that it had in the base. */
export function branchEmptied(ctx, branch) {
  const base = (ctx.base?.use_case.branches ?? []).find((b) => b.id === branch.id);
  return (branch.steps ?? []).length === 0 && (base?.steps ?? []).length > 0;
}

/** `changed | added | emptied | null`: what a variant did to a branch. An emptied one is its own kind, whatever flag the API sets. */
export function branchChange(ctx, branch) {
  return ctx.diff && branchEmptied(ctx, branch) ? "emptied" : (branch.change ?? null);
}

const BRIEF_KEYS = { who: ["personas", "actors"], when: ["trigger"], goal: ["goal"], world: ["constellations", "state"] };

/**
 * What the variant changes against the base, or `null` for the base flow. Only the bundle of the selected variant has a diff: while
 * another variant is loading, the controller still holds the previous bundle.
 * `ghosts`: removed main-flow steps by the step they followed (`null` = the start; an unknown one goes to the end).
 * `branchGhosts`: the same per branch. `removedBranches`: the removed base branches. `overridden`: brief cells the variant overrides.
 */
export function diffOf(ctx) {
  const { bundle, variantId } = ctx;
  if (!variantId || bundle.variant?.id !== variantId) return null; // a variant switch renders the previous bundle for a moment: no diff of A under B
  const steps = bundle.use_case.steps ?? [];
  /**
   * Removed steps by the surviving step they hang after (`null` = the start). `after` is the predecessor at op time and stays the
   * anchor; one that names another removed step is followed through that step's own `after` (adjacent removals, in any op order).
   * Only when the chain names nothing known (a step the variant added and later dropped) the base order decides: the nearest base
   * step before it that survives, else the end. Ghosts of one anchor keep their base order.
   */
  const group = (list, kept, baseList, endId) => {
    const byId = new Map(list.map((g) => [g.id, g]));
    const baseAt = (id) => baseList.findIndex((b) => b.id === id);
    const anchorOf = (step) => {
      const seen = new Set([step.id]);
      for (let after = step.after; ; ) {
        if (after === null || after === undefined) return null;
        if (kept.has(after)) return after;
        const hop = byId.get(after);
        if (!hop || seen.has(after)) break;
        seen.add(after);
        after = hop.after;
      }
      for (let i = baseAt(step.id) - 1; i >= 0; i--) if (kept.has(baseList[i].id)) return baseList[i].id;
      return baseAt(step.id) >= 0 ? null : endId;
    };
    const map = new Map();
    for (const step of list) {
      const key = anchorOf(step);
      map.set(key, [...(map.get(key) ?? []), step]);
    }
    for (const [key, ghosts] of map) map.set(key, ghosts.sort((x, y) => baseAt(x.id) - baseAt(y.id)));
    return map;
  };
  const removed = bundle.removed_steps ?? [];
  const baseCase = ctx.base?.use_case;
  const ghosts = group(removed.filter((s) => s.branch === undefined), new Set(steps.map((s) => s.id)), baseCase?.steps ?? [], steps.length > 0 ? steps[steps.length - 1].id : null);
  const branchGhosts = new Map();
  for (const branch of bundle.use_case.branches ?? []) {
    const mine = removed.filter((s) => s.branch === branch.id);
    const own = branch.steps ?? [];
    if (mine.length > 0) branchGhosts.set(branch.id, group(mine, new Set(own.map((s) => s.id)), (baseCase?.branches ?? []).find((b) => b.id === branch.id)?.steps ?? [], own.length > 0 ? own[own.length - 1].id : null));
  }
  const raw = (ctx.source?.variants ?? []).find((v) => v.id === variantId);
  const overridden = new Set(raw ? Object.entries(BRIEF_KEYS).filter(([, keys]) => keys.some((key) => (key === "state" ? (raw.state ?? []).length > 0 : key === "actors" ? Object.entries(raw.actors ?? {}).some(([from, to]) => from !== to) : raw[key] !== undefined))).map(([cell]) => cell) : []);
  return { ghosts, branchGhosts, removedBranches: bundle.removed_branches ?? [], overridden };
}

/** The counts of the summary line, in the design's order; zero counts are left out. @returns {{ kind: "changed" | "emptied" | "new" | "removed", text: string }[]} */
export function diffCounts(ctx) {
  const { bundle } = ctx;
  const branches = bundle.use_case.branches ?? [];
  const steps = [...(bundle.use_case.steps ?? []), ...branches.flatMap((b) => b.steps ?? [])];
  const n = (list, change) => list.filter((x) => x.change === change).length;
  const branchN = (change) => branches.filter((b) => branchChange(ctx, b) === change).length;
  const entries = [
    ["changed", n(steps, "changed"), "step", "steps"],
    ["new", n(steps, "added"), "step", "steps"],
    ["removed", (bundle.removed_steps ?? []).length, "step", "steps"],
    ["changed", branchN("changed"), "branch", "branches"],
    ["emptied", branchN("emptied"), "branch", "branches"],
    ["new", branchN("added"), "branch", "branches"],
    ["removed", (bundle.removed_branches ?? []).length, "branch", "branches"],
  ];
  return entries.filter(([, count]) => count > 0).map(([kind, count, one, many]) => ({ kind, text: `${plural(count, one, many)} ${kind}` }));
}

/** The summary of `uc-flow-head`'s `extra` slot: "Compared with Base" and one badge per kind with its count. */
export function diffSummary(ctx) {
  const counts = diffCounts(ctx);
  return h(
    "span",
    { class: "sb-diff-summary", dataset: { summary: "true" } },
    h("span", { class: "sb-diff-sep", "aria-hidden": "true" }, "|"),
    h("span", { class: "sb-diff-base" }, "Compared with Base"),
    counts.length === 0 ? h("span", { class: "sb-flow-meta" }, "No differences") : counts.map((c) => h("span", { class: "sb-badge is-count", dataset: { kind: c.kind } }, c.text)),
  );
}

/** `uc-ghost-step`: a step the variant removes, struck, in the place it had; not focusable, read as "Removed: …". `row`: the compact row of an emptied lane. */
export function ghostStep(ctx, step, row = false) {
  const who = participant(step.actor, ctx).name;
  const where = step.target ? ` (${step.target.screen}${step.target.node ? `, ${step.target.node}` : ""})` : "";
  const full = `Removed: ${who}: ${step.action}${where}`;
  return h("div", { class: row ? "sb-ghost is-row" : "sb-ghost", role: "note", title: full, "aria-label": full, dataset: { ghost: step.id } }, icon("block"), h("span", { class: "sb-ghost-label" }, `${who}: ${step.action}`));
}

/** `uc-lane` ghost: a branch the variant removes, struck and dashed. `label` is the branch's number in the base ("2A"). */
export function ghostLane(ctx, branch, label, conditions) {
  const steps = (branch.steps ?? []).length;
  const full = `Removed branch ${label}: ${branch.title}${steps > 0 ? `, ${plural(steps, "step")}` : ""}`;
  return h(
    "section",
    { class: "sb-lane is-ghost", role: "note", "aria-label": full, title: full, dataset: { branch: branch.id, change: "removed" } },
    h("div", { class: "sb-lane-head" }, h("span", { class: "sb-branch-chip" }, icon("call_split"), label), h("h3", { class: "sb-lane-title" }, branch.title), h("span", { class: "sb-spacer" }), changeBadge("removed")),
    conditions,
  );
}
