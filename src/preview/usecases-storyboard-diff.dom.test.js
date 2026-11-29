// @vitest-environment jsdom
//
// A variant against the base on the storyboard (CHR-1308): the variant pill and its menu, New / Changed badges and outlines, the
// ghosts of removed steps (main flow and branch) and removed branches, an emptied branch, the summary line and the brief band marks.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { createStoryboard } from "./usecases-storyboard.js";
import { makePool, baseBundle, variantBundle, rawUseCase } from "./usecases.test-helper.js";
import { resolveUseCase } from "../usecases/resolve.ts";

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const text = (el) => {
  const copy = el.cloneNode(true);
  for (const icon of copy.querySelectorAll(".icon")) icon.remove();
  return copy.textContent.replace(/\s+/g, " ").trim();
};

const step = (id, over = {}) => ({ id, actor: "dana", action: `Does ${id}`, target: { screen: "picker" }, ...over });
const when = [{ subject: "system", property: "minutes_late", op: "gt", value: 5 }];

// The base: a main flow tap, pick, notify; branch "late" after pick with two steps, "empty" with one, "gone" after tap.
const baseBranches = [
  { id: "late", title: "The user is late", from: "pick", when, steps: [step("late-1"), step("late-2")] },
  { id: "empty", title: "Nothing to do", from: "notify", when, steps: [step("empty-1")] },
  { id: "gone", title: "Only on Mondays", from: "tap", when, steps: [step("gone-1")] },
];
const base = { ...baseBundle, use_case: { ...baseBundle.use_case, branches: baseBranches } };
// The variant "agent": pick changed, time added, notify removed; "late" keeps late-1 (changed), adds late-new and drops late-2; "empty" is emptied;
// "extra" is new; "gone" is removed.
const variant = {
  ...variantBundle,
  use_case: {
    ...variantBundle.use_case,
    branches: [
      { id: "late", title: "The user is late", from: "pick", when, steps: [step("late-1", { change: "changed" }), step("late-new", { change: "added" })] },
      { id: "empty", title: "Nothing to do", from: "notify", when, steps: [], change: "changed" },
      { id: "extra", title: "Something extra", from: "tap", when, steps: [step("extra-1", { change: "added" })], change: "added" },
    ],
  },
  removed_steps: [...variantBundle.removed_steps, { ...step("late-2"), change: "removed", after: "late-1", branch: "late" }],
  removed_branches: [{ id: "gone", title: "Only on Mondays", from: "tap", when, steps: [step("gone-1")], change: "removed" }],
};
// notify is gone from the variant's main flow, so "empty" would fork at a removed step: it hangs at that ghost's column.

let handlers;
let root;

function mount(bundle = variant, over = {}) {
  root = document.createElement("div");
  document.body.replaceChildren(root);
  const board = createStoryboard({ root, fetchRender: vi.fn(async () => ({ ok: true, html: "<main></main>" })), handlers: {} });
  board.show({ project: "/p", bundle, base: base, source: rawUseCase, variantId: bundle.variant ? "agent" : null, pool: makePool(), paused: null, handlers, ...over });
  return board;
}

beforeEach(() => {
  document.body.innerHTML = "";
  handlers = { onEdit: vi.fn(), onCopyId: vi.fn(), onDelete: vi.fn(), onOpenWorld: vi.fn(), onVariant: vi.fn(), onAddVariant: vi.fn(), onShowCoverage: vi.fn() };
});

describe("marks on the steps", () => {
  it("a changed step has a Changed badge and a changed outline, an added one a New badge", () => {
    mount();
    const changed = $(".sb-step[data-step=pick]");
    expect(changed.dataset.change).toBe("changed");
    expect(text($(".sb-badge", changed))).toBe("Changed");
    expect($(".sb-badge", changed).dataset.kind).toBe("changed");
    expect(changed.getAttribute("aria-label")).toBe("Step 2, Dex, changed in this variant: Picks the agent");
    const added = $(".sb-step[data-step=time]");
    expect(added.dataset.change).toBe("added");
    expect(text($(".sb-badge", added))).toBe("New");
    expect($(".sb-badge", added).dataset.kind).toBe("new");
    expect(added.getAttribute("aria-label")).toBe("Step 3, Dex, new in this variant: Sets the time");
    expect($(".sb-badge", $(".sb-step[data-step=tap]"))).toBeNull();
  });

  it("a branch step is marked the same way, a lone new one as a wide card", () => {
    mount();
    const changed = $(".sb-lane-step[data-step=late-1]");
    expect(text($(".sb-badge", changed))).toBe("Changed");
    expect(text($(".sb-badge", $(".sb-lane-step[data-step=late-new]")))).toBe("New");
    const wide = $(".sb-lane-step[data-step=extra-1]");
    expect(wide.classList.contains("is-wide")).toBe(true);
    expect(text($(".sb-badge", wide))).toBe("New");
  });

  it("the base flow carries no diff marks, whatever the bundle says", () => {
    mount(base, { variantId: null });
    expect($(".sb-badge")).toBeNull();
    expect($(".sb-ghost")).toBeNull();
    expect($(".sb-diff-summary")).toBeNull();
    expect($$("[data-change]").filter((el) => el.dataset.change !== "")).toEqual([]);
    // the previous variant's bundle shown for a moment while the base loads: still no marks
    mount(variant, { variantId: null });
    expect($(".sb-badge")).toBeNull();
    expect($(".sb-ghost")).toBeNull();
  });
});

describe("removed steps", () => {
  it("a removed main step stays at its base position as a struck ghost, the full action in its tooltip", () => {
    mount();
    const order = $$(".sb-flow > .sb-step-item").map((li) => $("[data-step]", li)?.dataset.step ?? $("[data-ghost]", li)?.dataset.ghost);
    expect(order).toEqual(["tap", "pick", "notify", "time"]);
    const ghost = $("[data-ghost=notify]");
    expect(ghost.getAttribute("role")).toBe("note");
    expect(ghost.tabIndex).toBe(-1);
    expect(ghost.getAttribute("data-tooltip")).toBe("Removed: System: Dex gets a push (gone-screen)");
    expect(ghost.getAttribute("aria-label")).toBe(ghost.getAttribute("data-tooltip"));
    expect(text(ghost)).toBe("System: Dex gets a push");
    // the ghost takes its own narrow column
    expect($(".sb-flow").style.gridTemplateColumns.split(" ")).toEqual(["var(--sb-card)", "var(--sb-card)", "var(--sb-ghost)", "var(--sb-card)", "var(--sb-outcome)"]);
  });

  it("a step removed at the start of the flow is a ghost before the first step", () => {
    mount({ ...variant, removed_steps: [{ ...step("first"), change: "removed", after: null }] });
    expect($(".sb-flow > .sb-step-item [data-ghost=first]")).not.toBeNull();
    expect($$(".sb-flow > .sb-step-item")[0].querySelector("[data-ghost=first]")).not.toBeNull();
  });

  it("a removed branch step stays in its lane, after the step it followed", () => {
    mount();
    const lane = $(".sb-lane[data-branch=late]");
    const order = $$(".sb-lane-steps > *", lane).map((el) => el.dataset.step ?? el.dataset.ghost);
    expect(order).toEqual(["late-1", "late-2", "late-new"]);
    expect($("[data-ghost=late-2]", lane).getAttribute("data-tooltip")).toContain("Removed: ");
    expect($(".sb-lane-step.is-wide", lane)).toBeNull();
  });
});

describe("branches", () => {
  it("a changed or new branch gets its badge, a changed branch a blue outline", () => {
    mount();
    expect($(".sb-lane[data-branch=extra]").dataset.change).toBe("added");
    expect(text($(".sb-lane[data-branch=extra] .sb-lane-head .sb-badge"))).toBe("New");
    expect($(".sb-lane[data-branch=extra]").getAttribute("aria-label")).toBe("Branch 1A, Something extra, new in this variant");
  });

  it("a removed branch is a struck ghost lane at its base fork, with its conditions", () => {
    mount();
    const ghost = $(".sb-lane.is-ghost[data-branch=gone]");
    expect(ghost.dataset.change).toBe("removed");
    expect(ghost.getAttribute("role")).toBe("note");
    expect(ghost.getAttribute("aria-label")).toBe("Removed branch 1A: Only on Mondays, 1 step");
    expect(text($(".sb-badge", ghost))).toBe("Removed");
    expect($(".uc-lane-when", ghost).textContent).toContain("minutes_late");
    // it hangs under the step it forked at, next to the new branch there
    expect(ghost.closest(".sb-fork").style.gridColumn).toBe("1");
    expect($(".sb-lane[data-branch=extra]").closest(".sb-fork")).toBe(ghost.closest(".sb-fork"));
    expect($(".sb-lane-step", ghost)).toBeNull();
  });

  it("a branch the variant left without steps is the emptied lane: Emptied badge, its note, the removed steps as rows", () => {
    const emptied = { ...variant, removed_steps: [...variant.removed_steps, { ...step("empty-1"), change: "removed", after: null, branch: "empty" }] };
    mount(emptied);
    const lane = $(".sb-lane[data-branch=empty]");
    expect(lane.dataset.emptied).toBe("true");
    expect(lane.dataset.change).toBe("emptied");
    expect(lane.getAttribute("aria-label")).toMatch(/, Nothing to do, emptied in this variant$/);
    const badge = $(".sb-lane-head .sb-badge", lane);
    expect(text(badge)).toBe("Emptied");
    expect(badge.dataset.kind).toBe("emptied");
    expect(text($(".sb-lane-note", lane))).toBe("No steps left in this variant. Remove the branch too, or keep a step.");
    const rows = $$(".sb-ghost.is-row", lane);
    expect(rows.map((r) => r.dataset.ghost)).toEqual(["empty-1"]);
    expect(rows[0].getAttribute("aria-label")).toBe("Removed: Dana: Does empty-1 (picker)");
    expect($(".sb-lane-empty", lane)).toBeNull();
  });

  it("an emptied lane replaces the raw branch_empty warning with its note, and without a removed step it says why it is empty", () => {
    const warnings = [{ kind: "branch_empty", target: "/branch:empty", message: 'branch "empty" has no steps' }];
    mount({ ...variant, warnings });
    const lane = $(".sb-lane[data-branch=empty]");
    expect(lane.textContent).not.toContain("has no steps");
    expect($$(".uc-warn", lane).map(text)).toEqual(["The variant removes every step of this branch."]);
    expect($(".sb-ghost", lane)).toBeNull();
  });

  it("an emptied branch without the API's change flag is still emptied, not changed", () => {
    const branches = variant.use_case.branches.map((b) => (b.id === "empty" ? { ...b, change: undefined } : b));
    mount({ ...variant, use_case: { ...variant.use_case, branches } });
    expect($(".sb-lane[data-branch=empty]").dataset.change).toBe("emptied");
  });
});

describe("the summary line", () => {
  it("counts changed, new and removed steps and branches", () => {
    mount();
    const summary = $(".sb-diff-summary");
    expect(text($(".sb-diff-base", summary))).toBe("Compared with Base");
    expect($$(".sb-badge", summary).map((b) => [b.dataset.kind, text(b)])).toEqual([
      ["changed", "2 steps changed"],
      ["new", "3 steps new"],
      ["removed", "2 steps removed"],
      ["emptied", "1 branch emptied"],
      ["new", "1 branch new"],
      ["removed", "1 branch removed"],
    ]);
    expect(summary.parentElement.classList.contains("sb-flow-head")).toBe(true);
  });

  it("says so when the variant differs in nothing the flow shows, and leaves zero counts out", () => {
    mount({ ...variantBundle, use_case: { ...variantBundle.use_case, steps: baseBundle.use_case.steps }, removed_steps: [] });
    expect(text($(".sb-diff-summary"))).toContain("No differences");
    mount({ ...variantBundle, removed_steps: [] });
    expect($$(".sb-diff-summary .sb-badge").map(text)).toEqual(["1 step changed", "1 step new"]);
  });
});

describe("the brief band", () => {
  it("marks the cells the variant overrides, and only those", () => {
    mount(); // rawUseCase's variant "agent" overrides personas
    expect($("#sb-cell-who").dataset.change).toBe("changed");
    expect(text($("#sb-cell-who .sb-badge"))).toBe("Changed");
    for (const kind of ["when", "goal", "world"]) expect($(`#sb-cell-${kind}`).dataset.change).toBeUndefined();
    expect(text($("#sb-cell-who"))).toContain("Dex"); // the effective personas
  });

  it("a trigger, goal and world override each mark their own cell", () => {
    const source = { ...rawUseCase, variants: [{ ...rawUseCase.variants[0], personas: undefined, trigger: "Always", goal: "Else", constellations: ["x"] }] };
    mount(variant, { source });
    expect($$(".sb-cell[data-change=changed]").map((c) => c.dataset.cell)).toEqual(["when", "goal", "world"]);
  });
});

describe("the variant pill and menu", () => {
  it("shows Base for the base flow and the variant's title for a variant, also while it loads", () => {
    mount(base, { variantId: null });
    expect(text($("#sb-variant-trigger"))).toBe("Base");
    expect($("#sb-variant-trigger").getAttribute("aria-label")).toBe("Variant: Base");
    mount();
    expect(text($("#sb-variant-trigger"))).toBe("No human");
    expect($("#sb-variant-trigger").getAttribute("aria-label")).toBe("Variant: No human");
    mount(base, { variantId: "large" }); // picked from the Coverage panel, the new bundle is still on its way
    expect(text($("#sb-variant-trigger"))).toBe("Large project");
  });

  it("is a menu button: invoker, popover after it, a focusgroup, the options as menuitemradio in one group, hr separators", () => {
    mount();
    const trigger = $("#sb-variant-trigger");
    expect(trigger.getAttribute("aria-haspopup")).toBe("menu");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(trigger.getAttribute("commandfor")).toBe("sb-variant-menu");
    expect(trigger.getAttribute("command")).toBe("toggle-popover");
    const panel = trigger.nextElementSibling;
    expect(panel.id).toBe("sb-variant-menu");
    expect(panel.getAttribute("popover")).toBe("auto");
    const focusgroup = panel.firstElementChild;
    expect(focusgroup.getAttribute("focusgroup")).toBe("menu nomemory");
    const group = $("[role=group]", focusgroup);
    expect(group.getAttribute("aria-labelledby")).toBe("sb-variant-group-label");
    expect(text($("#sb-variant-group-label"))).toBe("Show the flow for");
    const options = $$("[role=menuitemradio]", focusgroup);
    expect(options.map((o) => o.parentElement)).toEqual([group, group, group]);
    expect(options.map((o) => o.getAttribute("aria-checked"))).toEqual(["false", "true", "false"]);
    expect(options.map((o) => $(".sb-vopt-title", o).textContent)).toEqual(["Base", "No human", "Large project"]);
    expect($$("hr", focusgroup)).toHaveLength(2);
    expect($$(":scope > hr", focusgroup)).toHaveLength(2);
  });

  it("each option names its Applies when, Base what covers when no variant matches", () => {
    mount();
    const [baseOption, agent] = $$("[role=menuitemradio]");
    expect(text($(".sb-vopt-meta", baseOption))).toBe("3 steps, 3 branches");
    expect(text($(".sb-vopt-when", baseOption))).toBe("Applies when no variant matches");
    expect(text($(".sb-vopt-meta", agent))).toBe("4 changes");
    expect(text($(".sb-vopt-when", agent))).toBe("Applies whenActor typeAgent");
  });

  it("picking a variant or Base calls the controller; the current one does nothing", () => {
    mount();
    $("#sb-variant-trigger").click();
    $$("[role=menuitemradio]")[2].click();
    expect(handlers.onVariant).toHaveBeenLastCalledWith("large");
    expect($("#sb-variant-trigger").getAttribute("aria-expanded")).toBe("false");
    $$("[role=menuitemradio]")[0].click();
    expect(handlers.onVariant).toHaveBeenLastCalledWith(null);
    handlers.onVariant.mockClear();
    $$("[role=menuitemradio]")[1].click();
    expect(handlers.onVariant).not.toHaveBeenCalled();
  });

  it("Show coverage carries the gap hint and opens the Coverage panel; Add variant adds one", () => {
    mount();
    const item = $("#sb-variant-coverage");
    expect(text(item)).toMatch(/^Show coverage\d+ trait values? (has|have) no variant$/);
    expect(item.getAttribute("aria-describedby")).toBe("sb-variant-coverage-hint");
    expect($("#sb-variant-coverage-hint").classList.contains("is-gap")).toBe(true);
    item.click();
    expect(handlers.onShowCoverage).toHaveBeenCalledTimes(1);
    $("#sb-variant-add").click();
    expect(handlers.onAddVariant).toHaveBeenCalledTimes(1);
  });

  it("without a Coverage panel to open the menu has no Show coverage; a paused project does not add", () => {
    handlers.onShowCoverage = undefined;
    mount(variant, { paused: "Pool unreadable" });
    expect($("#sb-variant-coverage")).toBeNull();
    $("#sb-variant-add").click();
    expect(handlers.onAddVariant).not.toHaveBeenCalled();
    expect($("#sb-variant-add").getAttribute("aria-disabled")).toBe("true");
  });

  it("keeps focus on the pill when a pick redraws the header", () => {
    const board = mount();
    $("#sb-variant-trigger").click();
    $$("[role=menuitemradio]")[2].focus();
    board.show({ project: "/p", bundle: base, base, source: rawUseCase, variantId: "large", pool: makePool(), paused: null, handlers });
    expect(document.activeElement).toBe($("#sb-variant-trigger"));
  });
});

describe("ghost positions follow the base order (CHR-1308 review)", () => {
  const s = (id) => ({ id, actor: "dana", action: `Does ${id}`, target: { screen: "picker" } });
  const baseCase = { ...baseBundle.use_case, steps: [s("s1"), s("s2"), s("s3"), s("s4")], branches: [{ id: "b", title: "B", from: "s3", when, steps: [s("b1"), s("b2"), s("b3")] }], variants: undefined };
  const baseOnly = { ...baseBundle, use_case: baseCase };
  const bundleFor = (ops, id = "v") => {
    const r = resolveUseCase({ ...baseCase, personas: ["dana"] }, { id, title: id, when: { actor: ["human"] }, steps: ops });
    return { ...baseBundle, use_case: r.use_case, variant: { id, title: id, when: {} }, removed_steps: r.removed_steps, removed_branches: r.removed_branches };
  };
  const trunk = () => $$(".sb-flow > .sb-step-item").map((li) => $("[data-step]", li)?.dataset.step ?? `ghost:${$("[data-ghost]", li).dataset.ghost}`);

  it("adjacent removals in reverse op order stay in base order on the trunk", () => {
    mount(bundleFor([{ op: "remove", step_id: "s2" }, { op: "remove", step_id: "s1" }]), { base: baseOnly, variantId: "v" });
    expect(trunk()).toEqual(["ghost:s1", "ghost:s2", "s3", "s4"]);
  });

  it("removals around a kept step keep their places", () => {
    mount(bundleFor([{ op: "remove", step_id: "s4" }, { op: "remove", step_id: "s3" }, { op: "remove", step_id: "s1" }]), { base: baseOnly, variantId: "v" });
    expect(trunk()).toEqual(["ghost:s1", "s2", "ghost:s3", "ghost:s4"]);
  });

  it("adjacent removals in reverse op order stay in base order in a branch lane", () => {
    mount(bundleFor([{ op: "remove", step_id: "b2" }, { op: "remove", step_id: "b1" }]), { base: baseOnly, variantId: "v" });
    const order = $$(".sb-lane[data-branch=b] .sb-lane-steps > *").map((el) => el.dataset.step ?? `ghost:${el.dataset.ghost}`);
    expect(order).toEqual(["ghost:b1", "ghost:b2", "b3"]);
  });

  it("a replace that gives the step a new id does not move the ghost behind it (trunk)", () => {
    mount(bundleFor([{ op: "replace", step_id: "s2", step: s("s2b") }, { op: "remove", step_id: "s3" }]), { base: baseOnly, variantId: "v" });
    expect(trunk()).toEqual(["s1", "s2b", "ghost:s3", "s4"]);
  });

  it("a replace that gives the step a new id does not move the ghost behind it (lane)", () => {
    mount(bundleFor([{ op: "replace", step_id: "b1", step: s("b1x") }, { op: "remove", step_id: "b2" }]), { base: baseOnly, variantId: "v" });
    const order = $$(".sb-lane[data-branch=b] .sb-lane-steps > *").map((el) => el.dataset.step ?? `ghost:${el.dataset.ghost}`);
    expect(order).toEqual(["b1x", "ghost:b2", "b3"]);
  });

  it("a removal chain behind a replaced step keeps its order", () => {
    mount(bundleFor([{ op: "replace", step_id: "s1", step: s("s1b") }, { op: "remove", step_id: "s3" }, { op: "remove", step_id: "s2" }]), { base: baseOnly, variantId: "v" });
    expect(trunk()).toEqual(["s1b", "ghost:s2", "ghost:s3", "s4"]);
  });
});

describe("a variant switch (A to B)", () => {
  it("draws no diff of A under the pill of B, and no brief-cell marks", () => {
    mount(variant, { variantId: "large" }); // the bundle of "agent" is still on screen while "large" loads
    expect(text($("#sb-variant-trigger"))).toBe("Large project");
    expect($(".sb-badge")).toBeNull();
    expect($(".sb-ghost")).toBeNull();
    expect($(".sb-diff-summary")).toBeNull();
    expect($$(".sb-cell[data-change]")).toEqual([]);
  });
});
