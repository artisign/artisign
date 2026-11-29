// @vitest-environment jsdom
//
// The step drawer (CHR-1303): a non-modal <dialog> opened with show(), "Step N of M", the actor, the screen as a live render with its chips,
// the sections (branches, state, data change, inputs and outputs), the stale mapping's two actions, the placeholder for a step without a
// screen, Previous / Next, pin and expand.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { createStepDrawer } from "./usecases-drawer.js";
import { installDialogStubs } from "./dialog-stub.test-helper.js";
import { makePool, baseBundle } from "./usecases.test-helper.js";

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
// The visible text: the icon ligatures are not text, and the gaps between flex items count as spaces.
const text = (sel, root) => {
  const el = $(sel, root)?.cloneNode(true);
  if (!el) return undefined;
  for (const icon of el.querySelectorAll(".icon")) icon.remove();
  const words = [];
  const walk = (node) => {
    if (node.nodeType === 3) words.push(node.textContent);
    else for (const child of node.childNodes) walk(child);
    if (node.nodeType === 1) words.push(" ");
  };
  walk(el);
  return words.join("").replace(/\s+/g, " ").trim();
};

let host;
let handlers;
let drawer;
let fetchRender;

const flowCase = {
  ...baseBundle.use_case,
  state: [{ subject: "dana", property: "mood", value: "calm" }],
  steps: [
    { id: "tap", actor: "dana", action: "Taps the step", target: { screen: "editor", node: "btn-map" }, data: [{ object: "mapping", before: { status: "draft" }, after: { status: "ready" } }] },
    { id: "pick", actor: "system", action: "Picks Pablo", target: { screen: "picker" } },
    { id: "notify", actor: "dana", action: "Dex gets a push" },
  ],
  branches: [{ id: "late", title: "Pablo is late", from: "pick", steps: [{ id: "late-1", actor: "system", action: "Asks again", target: { screen: "picker" } }], rejoin: "notify" }],
};
const bundleOf = (useCase = flowCase, screens = baseBundle.screens) => ({ ...baseBundle, use_case: useCase, screens });
const ctxOf = (bundle = bundleOf()) => ({ project: "/p", bundle, base: bundle, pool: makePool() });

beforeEach(() => {
  installDialogStubs();
  document.body.innerHTML = "";
  host = document.createElement("section");
  document.body.append(host);
  fetchRender = vi.fn(async () => ({ ok: true, html: "<main></main>" }));
  handlers = { onClose: vi.fn(), onStep: vi.fn(), onOpenScreen: vi.fn(), onPickTarget: vi.fn(), onUnmap: vi.fn() };
  drawer = createStepDrawer({ host, fetchRender, handlers });
});

describe("the dialog", () => {
  it("is a non-modal <dialog> opened with show(), labelled by the action, with a visible close button that has a name", () => {
    const show = vi.spyOn(HTMLDialogElement.prototype, "show");
    drawer.show(ctxOf(), "tap");
    expect(show).toHaveBeenCalledTimes(1);
    const dialog = $("dialog.sd");
    expect(dialog.hasAttribute("open")).toBe(true);
    expect(dialog.hasAttribute("data-modal")).toBe(false);
    expect(dialog.getAttribute("aria-labelledby")).toBe("sd-action");
    const close = $('[data-sd="close"]');
    expect(close.tagName).toBe("BUTTON");
    expect(close.getAttribute("aria-label")).toBe("Close step details");
    close.click();
    expect(handlers.onClose).toHaveBeenCalled();
    show.mockRestore();
  });

  it("redrawing for another step does not open it twice; hide() closes it and empties it", () => {
    drawer.show(ctxOf(), "tap");
    drawer.show(ctxOf(), "pick");
    expect(text("#sd-pos")).toBe("Step 2 of 3");
    drawer.hide();
    expect(drawer.isOpen()).toBe(false);
    expect($("dialog.sd").children.length).toBe(0);
  });

  it("a step that is not in the flow closes the drawer", () => {
    drawer.show(ctxOf(), "tap");
    drawer.show(ctxOf(), "gone");
    expect(drawer.isOpen()).toBe(false);
  });
});

describe("a main step with a screen", () => {
  beforeEach(() => drawer.show(ctxOf(), "tap"));

  it("says Step N of M, names the actor with role and kind, and shows the action as the heading", () => {
    expect(text("#sd-pos")).toBe("Step 1 of 3");
    expect(text(".sd-actor-text")).toContain("Dana");
    expect(text(".sd-actor-text")).toContain("Designer");
    expect($(".sd-actor .uc-avatar")).not.toBeNull();
    expect(text("h2.sd-action")).toBe("Taps the step");
  });

  it("renders the mapped screen large and live, with the ring on an element target", async () => {
    const shot = $(".sd-media .sb-shot");
    expect(shot.dataset.size).toBe("drawer");
    expect(shot.style.width).toBe("408px");
    expect(shot.style.height).toBe("230px");
    expect($(".sb-ring", shot)).not.toBeNull();
    await new Promise((r) => setTimeout(r, 0));
    expect(fetchRender).toHaveBeenCalledWith("editor", "/p");
    expect($("iframe", shot).srcdoc).toBe("<main></main>");
  });

  it("the screen chip, the element chip in place of Whole screen, and Open screen with the node", () => {
    expect(text(".sd-target .uc-target[data-scope='screen']")).toContain("editor");
    expect(text(".sd-element")).toContain("btn-map");
    expect($("#sd-scope")).toBeNull();
    $('[data-sd="open"]').click();
    expect(handlers.onOpenScreen).toHaveBeenCalledWith("editor", "btn-map");
  });
});

describe("a step that maps to the whole screen", () => {
  it("says Whole screen and opens the screen without a node", () => {
    drawer.show(ctxOf(), "pick");
    expect(text("#sd-scope")).toBe("Whole screen");
    expect($(".sd-element")).toBeNull();
    $('[data-sd="open"]').click();
    expect(handlers.onOpenScreen).toHaveBeenCalledWith("picker", null);
  });
});

describe("a step without a screen", () => {
  it("shows the dashed placeholder at the drawer's size instead of a render, and no Open screen", () => {
    drawer.show(ctxOf(), "notify");
    expect($(".sd-media .sb-shot")).toBeNull();
    const placeholder = $(".sd-media .sb-no-shot");
    expect(placeholder.style.width).toBe("408px");
    expect(placeholder.style.height).toBe("230px");
    expect($('[data-sd="open"]')).toBeNull();
    expect(text(".sd-target")).toBe("Not mapped to a screen");
  });
});

describe("stale and unstable mappings", () => {
  const staleBundle = () => bundleOf({ ...flowCase, steps: [...flowCase.steps.slice(0, 2), { id: "gone", actor: "dana", action: "Goes", target: { screen: "gone-screen" } }] }, [...baseBundle.screens.slice(0, 2), { screen: "gone-screen", exists: false, mappings: [{ step: "gone", scope: "screen", stale: true }] }]);

  it("a missing screen shows the warning with Pick new target and Leave unmapped, which call the controller's writes", () => {
    drawer.show(ctxOf(staleBundle()), "gone");
    expect(text("#sd-attention-h")).toBe("Mapping needs attention");
    expect(text("#sd-attention .sd-warn")).toBe("The screen gone-screen is not in this project. Pick a new target, or leave the step unmapped.");
    expect($(".sd-media .sb-no-shot").dataset.kind).toBe("missing");
    expect($('[data-sd="open"]').disabled).toBe(true);
    $('[data-sd="pick"]').click();
    expect(handlers.onPickTarget).toHaveBeenCalledWith("gone");
    $('[data-sd="unmap"]').click();
    expect(handlers.onUnmap).toHaveBeenCalledWith("gone");
  });

  it("a stale element names the element and marks its chip Stale", () => {
    const bundle = bundleOf({ ...flowCase, steps: [{ id: "tap", actor: "dana", action: "Taps", target: { screen: "editor", node: "cluster" } }] }, [{ screen: "editor", exists: true, mappings: [{ step: "tap", scope: "element", stale: true }] }]);
    drawer.show(ctxOf(bundle), "tap");
    expect(text("#sd-attention .sd-warn")).toBe("The element cluster is no longer on editor. Pick a new target, or leave the step unmapped.");
    expect(text(".sd-element")).toContain("Stale");
    expect($(".sb-ring").dataset.stale).toBe("true");
  });

  it("a generated node id warns with the same two actions", () => {
    const bundle = bundleOf({ ...flowCase, steps: [{ id: "tap", actor: "dana", action: "Taps", target: { screen: "editor", node: "n-3" } }] }, [{ screen: "editor", exists: true, mappings: [{ step: "tap", scope: "element", unstable: true }] }]);
    drawer.show(ctxOf(bundle), "tap");
    expect(text("#sd-attention .sd-warn")).toContain("generated id");
    expect($('[data-sd="pick"]')).not.toBeNull();
  });

  it("a generated node id puts the warning variant on the drawer's ring", () => {
    const bundle = bundleOf({ ...flowCase, steps: [{ id: "tap", actor: "dana", action: "Taps", target: { screen: "editor", node: "n-3" } }] }, [{ screen: "editor", exists: true, mappings: [{ step: "tap", scope: "element", unstable: true }] }]);
    drawer.show(ctxOf(bundle), "tap");
    expect($(".sd-media .sb-ring").dataset.stale).toBe("true");
    expect($(".sd-media .sb-ring").getAttribute("aria-label")).toBe("n-3 (generated id)");
    expect(text(".sd-element")).toContain("n-3"); // the element's name, not "Whole screen"
    expect($("#sd-scope")).toBeNull();
  });

  it("a healthy mapping has no warning", () => {
    drawer.show(ctxOf(), "tap");
    expect($("#sd-attention")).toBeNull();
  });
});

describe("the sections", () => {
  it("Branches at this step: a fork step names its branch, the rejoin step says so, a branch step names its branch", () => {
    drawer.show(ctxOf(), "pick");
    expect(text("#sd-branches .sd-branch")).toBe("2A Pablo is late forks here");
    drawer.show(ctxOf(), "notify");
    expect(text("#sd-branches .sd-branch")).toBe("2A Pablo is late rejoins here");
    drawer.show(ctxOf(), "late-1");
    expect(text("#sd-branches .sd-branch")).toBe("2A Pablo is late this step is in this branch");
    expect(text("#sd-branches")).toContain("Then continues at step 3.");
    drawer.show(ctxOf(), "tap");
    expect(text("#sd-branches .sd-none")).toBe("No branch forks or rejoins here.");
  });

  it("State when this step runs: the starting state, then what earlier steps set with the step that set it", () => {
    drawer.show(ctxOf(), "pick");
    const rows = $$("#sd-state .sd-row");
    expect(rows.map((r) => r.dataset.kind)).toEqual(["start", "object"]);
    expect(text("#sd-state .sd-row[data-kind='start']")).toBe("Dana mood: calm at the start");
    expect(text("#sd-state .sd-row[data-kind='object']")).toBe("Mapping status: ready set in step 1");
  });

  it("a branch step's state names its path", () => {
    drawer.show(ctxOf(), "late-1");
    expect(text("#sd-state .sd-path")).toBe("Main flow up to step 2, then branch 2A.");
  });

  it("says so when nothing is set before the step", () => {
    drawer.show(ctxOf(bundleOf({ ...flowCase, state: [] })), "tap");
    expect(text("#sd-state .sd-none")).toBe("Nothing is set before this step.");
  });

  it("Data change: this step's fields before to after, or None in this step", () => {
    drawer.show(ctxOf(), "tap");
    expect(text("#sd-change .sd-field")).toBe("status draft ready");
    expect($("#sd-change .sb-pill[data-side='after']")).not.toBeNull();
    drawer.show(ctxOf(), "pick");
    expect(text("#sd-change .sd-none")).toBe("None in this step.");
  });

  it("Inputs and outputs of the case: object, source or target, example values; changed outputs stand out", () => {
    drawer.show(ctxOf(), "tap");
    const rows = $$("#sd-io .sd-io");
    expect(rows.map((r) => r.dataset.kind)).toEqual(["input", "output"]);
    expect(text("#sd-io .sd-io[data-kind='input']")).toBe("Mapping from mapping status: draft");
    expect(text("#sd-io .sd-io[data-kind='output']")).toContain("to mapping");
    expect($$("#sd-io .sb-hit").map((c) => c.textContent)).toEqual(["status: ready", "owner: Pablo"]);
  });

  it("a case without inputs and outputs has no such section", () => {
    drawer.show(ctxOf(bundleOf({ ...flowCase, inputs: [], outputs: [] })), "tap");
    expect($("#sd-io")).toBeNull();
  });
});

describe("Previous / Next, pin and expand", () => {
  it("Previous and Next hand the neighbour in flow order to the controller, across the branch; disabled at the ends", () => {
    drawer.show(ctxOf(), "pick");
    $('[data-sd="next"]').click();
    expect(handlers.onStep).toHaveBeenLastCalledWith("late-1");
    $('[data-sd="prev"]').click();
    expect(handlers.onStep).toHaveBeenLastCalledWith("tap");
    drawer.show(ctxOf(), "tap");
    expect($('[data-sd="prev"]').disabled).toBe(true);
    drawer.show(ctxOf(), "notify");
    expect($('[data-sd="next"]').disabled).toBe(true);
    drawer.show(ctxOf(), "late-1");
    expect($('[data-sd="prev"]').disabled).toBe(false);
    expect($('[data-sd="next"]').disabled).toBe(false);
  });

  it("keeps the focus on Next across the redraw, and hands it to Previous when Next runs out", () => {
    drawer.show(ctxOf(), "pick");
    $('[data-sd="next"]').focus();
    drawer.show(ctxOf(), "late-1");
    expect(document.activeElement.dataset.sd).toBe("next");
    $('[data-sd="next"]').focus();
    drawer.show(ctxOf(), "notify");
    expect(document.activeElement.dataset.sd).toBe("prev");
  });

  it("Pin toggles aria-pressed and is remembered across redraws", () => {
    drawer.show(ctxOf(), "tap");
    expect(drawer.pinned()).toBe(false);
    $('[data-sd="pin"]').click();
    expect(drawer.pinned()).toBe(true);
    expect($('[data-sd="pin"]').getAttribute("aria-pressed")).toBe("true");
    drawer.show(ctxOf(), "pick");
    expect($('[data-sd="pin"]').getAttribute("aria-pressed")).toBe("true");
  });

  it("Expand opens it full width: the dialog says so and the shot grows with the width", () => {
    drawer.show(ctxOf(), "tap");
    $('[data-sd="expand"]').click();
    expect(drawer.expanded()).toBe(true);
    expect($("dialog.sd").dataset.expanded).toBe("true");
    expect($('[data-sd="expand"]').getAttribute("aria-pressed")).toBe("true");
    expect(parseFloat($(".sd-media .sb-shot").style.width)).toBeGreaterThan(408);
    $('[data-sd="expand"]').click();
    expect($(".sd-media .sb-shot").style.width).toBe("408px");
  });
});

describe("the data of the case is rendered as text", () => {
  it("an action or a value with markup never becomes markup", () => {
    const evil = "<img src=x onerror=alert(1)>";
    const bundle = bundleOf({ ...flowCase, steps: [{ id: "tap", actor: "dana", action: evil, data: [{ object: "mapping", after: { status: evil } }] }] });
    drawer.show(ctxOf(bundle), "tap");
    expect($("dialog.sd img")).toBeNull();
    expect(text("h2.sd-action")).toBe(evil);
  });
});

describe("a variant's step (CHR-1308)", () => {
  const variantBundle = () => {
    const steps = [{ ...flowCase.steps[0] }, { ...flowCase.steps[1], action: "Picks the agent", change: "changed" }, { ...flowCase.steps[2], change: "added" }];
    return { ...bundleOf({ ...flowCase, steps }), variant: { id: "v", title: "V", when: {} } };
  };
  it("shows the effective step with its change badge, a base step without one", () => {
    const ctx = { ...ctxOf(variantBundle()), variantId: "v" };
    drawer.show(ctx, "pick");
    expect(text("h2.sd-action")).toBe("Picks the agent");
    expect(text(".sd-actor .sb-badge")).toBe("Changed");
    drawer.show(ctx, "notify");
    expect(text(".sd-actor .sb-badge")).toBe("New");
    drawer.show(ctx, "tap");
    expect($(".sd-actor .sb-badge")).toBeNull();
  });
  it("the base flow shows no badge", () => {
    drawer.show(ctxOf(variantBundle()), "pick");
    expect($(".sd-actor .sb-badge")).toBeNull();
  });
});
