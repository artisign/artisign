// @vitest-environment jsdom
//
// The use-case storyboard (CHR-1302): header and brief band, the step cards with their live screens, a step without a screen,
// a missing screen, branch lanes with and without `from`, the outcome, selection, the world panel and the More menu.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createStoryboard } from "./usecases-storyboard.js";
import { makePool, baseBundle, rawUseCase } from "./usecases.test-helper.js";
import { USE_CASE_FREQUENCIES } from "../usecases/schema.ts";

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
// The visible text: the icon ligatures (Material Symbols names) are not text.
const text = (sel, root) => {
  const el = $(sel, root)?.cloneNode(true);
  if (!el) return undefined;
  for (const icon of el.querySelectorAll(".icon")) icon.remove();
  return el.textContent.replace(/\s+/g, " ").trim();
};

let fetchRender;
let handlers;
let board;
let root;

function ctxFor(bundle, over = {}) {
  return { project: "/p", bundle, base: bundle, source: rawUseCase, variantId: null, pool: makePool(), paused: null, handlers, ...over };
}

function mount(bundle = baseBundle, over = {}) {
  root = document.createElement("div");
  document.body.replaceChildren(root);
  board = createStoryboard({ root, fetchRender, handlers: { onSelect: handlers.onSelect } });
  board.show(ctxFor(bundle, over));
  return board;
}

const withSteps = (steps, extra = {}) => ({ ...baseBundle, use_case: { ...baseBundle.use_case, steps, ...extra } });
const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  document.body.innerHTML = "";
  fetchRender = vi.fn(async () => ({ ok: true, html: "<main></main>" }));
  handlers = { onEdit: vi.fn(), onCopyId: vi.fn(), onDelete: vi.fn(), onOpenWorld: vi.fn(), onSelect: vi.fn() };
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("a case with screens", () => {
  it("shows the header: group crumb, title, status, tags and Edit", () => {
    mount(withSteps(baseBundle.use_case.steps, { tags: ["actor", "chr-1"] }));
    expect(text(".sb-crumb")).toBe("mapping/elements");
    expect(text(".sb-title")).toBe("Map a step to an element");
    expect($(".sb-chips .uc-status").dataset.status).toBe("ready");
    expect($$(".sb-chips .uc-chip").map((c) => c.textContent)).toEqual(["actor", "chr-1"]);
    $("#sb-edit").click();
    expect(handlers.onEdit).toHaveBeenCalled();
  });

  it("the brief band names Who (avatar, role), When, Goal and World", () => {
    mount();
    const cells = $$(".sb-cell").map((c) => c.dataset.cell);
    expect(cells).toEqual(["who", "when", "goal", "world"]);
    expect(text("#sb-cell-who")).toContain("Dana");
    expect(text("#sb-cell-who")).toContain("Designer");
    expect($("#sb-cell-who .uc-avatar")).not.toBeNull();
    expect(text("#sb-cell-when")).toContain("Step has no target");
    expect(text("#sb-cell-goal")).toContain("Map it");
    expect(text("#sb-cell-world")).toContain("No constellations");
  });

  it("When shows the actor and `via` of an action trigger, or the conditions and date of a state trigger", () => {
    mount({ ...baseBundle, use_case: { ...baseBundle.use_case, trigger: { actor: "dana", text: "Dana opens the editor", via: "browser" } } });
    expect(text("#sb-cell-when")).toContain("Dana");
    expect(text("#sb-cell-when")).toContain("Dana opens the editor");
    expect(text("#sb-cell-when .sb-via")).toBe("via browser");
    mount({ ...baseBundle, use_case: { ...baseBundle.use_case, trigger: { text: "The renewal is due", state: [{ subject: "system", property: "days_left", op: "lte", value: 30 }], at: "2027-01-01" } } });
    expect(text("#sb-cell-when .uc-cond")).toBe("system.days_left≤30");
    expect(text("#sb-cell-when .uc-cond-time")).toContain("2027-01-01");
  });

  it.each(USE_CASE_FREQUENCIES)("shows the %s frequency beside the trigger", (frequency) => {
    const trigger = { text: "A reading circle opens" };
    mount(withSteps([], { trigger, frequency }));
    const when = text("#sb-cell-when");
    expect(when).toContain(trigger.text);
    expect(when.toLowerCase()).toContain(frequency);
  });

  it("leaves the trigger without a frequency or placeholder when none is set", () => {
    const trigger = { text: "A reading circle opens" };
    mount(withSteps([], { trigger }));
    const when = text("#sb-cell-when");
    expect(when).toContain(trigger.text);
    expect(when).not.toMatch(/how often|not set|frequency/i);
    for (const frequency of USE_CASE_FREQUENCIES) expect(when.toLowerCase()).not.toContain(frequency);
  });

  it("every main step is a focusable article in reading order: number, actor, via, action, screen chip", () => {
    const steps = baseBundle.use_case.steps.map((s, i) => (i === 0 ? { ...s, via: "MCP" } : s));
    mount(withSteps(steps));
    const cards = $$("article.sb-step");
    expect(cards.map((c) => c.dataset.step)).toEqual(["tap", "pick", "notify"]);
    expect(cards.every((c) => c.tabIndex === 0)).toBe(true);
    expect(cards[0].getAttribute("aria-label")).toBe("Step 1, Dana: Taps the step"); // CHR-1307: the full action text is the accessible name (the card clamps it at small sizes)
    expect(text(".sb-n", cards[1])).toBe("2");
    expect(text(".sb-actor", cards[2])).toBe("System");
    expect(text(".sb-via", cards[0])).toBe("via MCP");
    expect(text(".sb-action", cards[1])).toBe("Picks Pablo");
    expect(cards[0].querySelector(".uc-target").dataset.scope).toBe("element");
    expect(text(".uc-target", cards[0])).toContain("btn-map");
    expect(text(".uc-target", cards[1])).toContain("picker");
    expect(text(".sb-flow-meta")).toBe("3 steps, 3 screens (1 missing)");
  });

  it("renders the mapped screen live in a sandboxed iframe, with the ring on an element target", async () => {
    mount();
    await flush();
    expect(fetchRender.mock.calls).toEqual(expect.arrayContaining([["editor", "/p"], ["picker", "/p"]]));
    const shot = $(".sb-step[data-step=tap] .sb-shot");
    expect(shot.dataset.state).toBe("ready");
    const iframe = $("iframe", shot);
    expect(iframe.getAttribute("sandbox")).toBe("allow-same-origin");
    expect(iframe.srcdoc).toBe("<main></main>");
    expect($(".sb-ring", shot)).not.toBeNull(); // the element target
    expect($(".sb-step[data-step=pick] .sb-ring")).toBeNull(); // a screen target has none
  });

  it("a render that fails says so on the card instead of staying blank", async () => {
    fetchRender = vi.fn(async () => ({ ok: false, message: "render failed" }));
    mount();
    await flush();
    const shot = $(".sb-step[data-step=tap] .sb-shot");
    expect(shot.dataset.state).toBe("error");
    expect(shot.textContent).toContain("Could not render");
  });

  it("loads renders lazily: nothing is fetched until the card nears the viewport", async () => {
    const watched = [];
    let notify;
    vi.stubGlobal("IntersectionObserver", class {
      constructor(callback) {
        notify = callback;
      }
      observe(el) {
        watched.push(el);
      }
      unobserve() {}
      disconnect() {}
    });
    mount();
    await flush();
    expect(fetchRender).not.toHaveBeenCalled();
    expect(watched).toHaveLength(2); // editor and picker; the missing screen has nothing to load
    notify([{ target: watched[0], isIntersecting: true }]);
    await flush();
    expect(fetchRender).toHaveBeenCalledTimes(1);
  });

  it("the outcome card closes the main flow and lists what the case produces", () => {
    mount();
    const items = $$(".sb-flow > li");
    expect(items.at(-1).classList.contains("sb-outcome-item")).toBe(true);
    expect(text(".sb-outcome-title")).toBe("Outcome");
    expect(text(".sb-outcome-text")).toBe("Mapped");
    expect(text(".sb-produces-name")).toContain("Mapping");
    expect($$(".sb-hit").map((c) => c.textContent)).toEqual(["status: ready", "owner: Pablo"]);
  });
});

describe("a step without a screen", () => {
  it("shows the dashed placeholder with its data change", () => {
    const steps = [{ id: "set", actor: "dana", action: "Changes the mapping", data: [{ object: "mapping", before: { status: "draft" }, after: { status: "ready" } }] }];
    mount(withSteps(steps));
    const none = $(".sb-step[data-step=set] .sb-no-shot");
    expect(none.dataset.kind).toBe("none");
    expect(none.textContent).toContain("No screen, changes Mapping");
    expect($$(".sb-pill", none).map((p) => p.textContent)).toEqual(["status: draft", "status: ready"]);
    expect($(".sb-step[data-step=set] iframe")).toBeNull();
    expect($(".sb-step[data-step=set] .uc-target")).toBeNull();
  });

  it("says there is no data change when there is none", () => {
    mount(withSteps([{ id: "think", actor: "dana", action: "Thinks" }]));
    expect(text(".sb-no-shot")).toBe("No screenno data change");
  });
});

describe("a missing screen", () => {
  it("shows 'Screen not found' on the card, never a broken render", async () => {
    mount();
    await flush();
    const card = $(".sb-step[data-step=notify]");
    const none = $(".sb-no-shot", card);
    expect(none.dataset.kind).toBe("missing");
    expect(none.textContent).toContain("Screen not found");
    expect(none.textContent).toContain("gone-screen");
    expect($("iframe", card)).toBeNull();
    expect(fetchRender.mock.calls.map((c) => c[0])).not.toContain("gone-screen");
    expect(card.dataset.attention).toBe("true"); // the mapping needs attention
    expect($(".sb-attention", card).getAttribute("aria-label")).toContain("gone-screen");
  });
});

const branch = (over = {}) => ({ id: "late", title: "The user is late", when: [{ subject: "system", property: "minutes_late", op: "gt", value: 5 }], steps: [{ id: "late-1", actor: "system", action: "Shows the late notice", target: { screen: "picker" } }], ...over });

describe("a branch with `from`", () => {
  it("sits under its fork step as a lane: letter, title, conditions, steps and where it continues", () => {
    mount(withSteps(baseBundle.use_case.steps, { branches: [branch({ from: "pick", rejoin: "notify" })] }));
    const fork = $(".sb-fork");
    expect(fork.dataset.fork).toBe("step");
    expect(fork.style.gridColumn).toBe("2"); // the column of step 2
    expect(fork.style.gridRow).toBe("2");
    const lane = $(".sb-lane", fork);
    expect(lane.getAttribute("aria-label")).toBe("Branch 2A, The user is late");
    expect(text(".sb-branch-chip", lane)).toBe("2A");
    expect(text(".sb-lane-title", lane)).toBe("The user is late");
    expect(text(".uc-cond", lane)).toBe("system.minutes_late>5");
    expect($$("article.sb-lane-step", lane).map((a) => a.dataset.step)).toEqual(["late-1"]);
    expect(text(".uc-branch-end", lane)).toContain("Continues at step 3");
  });

  it("the fork card says how many branches fork there, the rejoin step marks the branch", () => {
    mount(withSteps(baseBundle.use_case.steps, { branches: [branch({ from: "pick", rejoin: "notify" }), branch({ id: "gone", title: "Gone", from: "pick" })] }));
    expect(text(".sb-step[data-step=pick] .sb-fork-hint")).toBe("2 branches fork here");
    expect(text(".sb-step[data-step=tap] .sb-fork-hint")).toBeUndefined();
    expect(text(".sb-step[data-step=notify] .sb-rejoin-hint")).toBe("2A rejoins");
    expect($$(".sb-lane").map((l) => l.dataset.label)).toEqual(["2A", "2B"]);
  });

  it("keeps the reading order: a fork's lanes follow their step, the outcome comes last", () => {
    mount(withSteps(baseBundle.use_case.steps, { branches: [branch({ from: "pick" })] }));
    const order = $$("[data-step], .sb-outcome").map((el) => el.dataset.step ?? "outcome");
    expect(order).toEqual(["tap", "pick", "late-1", "notify", "outcome"]);
  });

  it("a lane with several steps shows them side by side with the step numbers of the lane", () => {
    const steps = [...branch().steps, { id: "late-2", actor: "dana", action: "Waits", target: { screen: "editor" } }];
    mount(withSteps(baseBundle.use_case.steps, { branches: [branch({ from: "tap", steps })] }));
    expect($$(".sb-lane-step").map((a) => a.dataset.number)).toEqual(["1A.1", "1A.2"]);
    expect($(".sb-lane-step").classList.contains("is-wide")).toBe(false);
  });

  it("a branch that never rejoins ends with its outcome", () => {
    mount(withSteps(baseBundle.use_case.steps, { branches: [branch({ from: "pick", outcome: "Nothing changes" })] }));
    expect(text(".sb-lane .uc-branch-end")).toBe("Ends: Nothing changes");
  });
});

describe("a branch without `from`", () => {
  it("hangs above the first step as its own start", () => {
    mount(withSteps(baseBundle.use_case.steps, { branches: [branch({ outcome: "Starts again" })] }));
    const items = $$(".sb-flow > li");
    expect(items[0].classList.contains("sb-fork")).toBe(true);
    expect(items[0].dataset.fork).toBe("start");
    expect(items[0].style.gridRow).toBe("1");
    expect($(".sb-step-item").style.gridRow).toBe("2"); // the main row moves down
    expect(text(".sb-fork-note")).toBe("1 branch starts before the first step");
    expect(text(".sb-branch-chip")).toBe("A");
    expect($$("[data-step]").map((el) => el.dataset.step)).toEqual(["late-1", "tap", "pick", "notify"]);
    expect(text(".sb-lane .uc-branch-end")).toBe("Ends: Starts again");
  });
});

describe("selection", () => {
  it("a click selects the card (aria-current, ring) and tells the controller", () => {
    mount();
    const card = $(".sb-step[data-step=pick]");
    card.click();
    expect(card.classList.contains("is-selected")).toBe(true);
    expect(card.getAttribute("aria-current")).toBe("step");
    expect($$("[aria-current=step]")).toHaveLength(1);
    expect(handlers.onSelect).toHaveBeenLastCalledWith("pick");
    $(".sb-step[data-step=tap]").click();
    expect(card.hasAttribute("aria-current")).toBe(false);
  });

  it("Enter on a focused card selects it", () => {
    mount();
    const card = $(".sb-step[data-step=notify]");
    card.focus();
    card.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(board.selected).toBe("notify");
    expect(card.getAttribute("aria-current")).toBe("step");
  });

  it("a lane step is selectable too", () => {
    mount(withSteps(baseBundle.use_case.steps, { branches: [branch({ from: "pick" })] }));
    $(".sb-lane-step").click();
    expect(board.selected).toBe("late-1");
  });

  it("a reload of the case keeps the selected step, and a step that is gone selects nothing", async () => {
    mount();
    $(".sb-step[data-step=pick]").click();
    const reloaded = { ...baseBundle, use_case: { ...baseBundle.use_case } };
    board.show(ctxFor(reloaded)); // an SSE `usecases` event: a new bundle of the same case
    expect($(".sb-step[data-step=pick]").getAttribute("aria-current")).toBe("step");
    expect(board.selected).toBe("pick");
    board.show(ctxFor({ ...reloaded, use_case: { ...reloaded.use_case, steps: reloaded.use_case.steps.filter((s) => s.id !== "pick") } }));
    expect(board.selected).toBeNull();
    expect($$("[aria-current=step]")).toHaveLength(0);
  });

  it("another case starts without a selection", () => {
    mount();
    $(".sb-step[data-step=pick]").click();
    board.show(ctxFor({ ...baseBundle, use_case: { ...baseBundle.use_case, id: "other" } }));
    expect(board.selected).toBeNull();
  });

  it("a reload fetches each render again, a re-render of the same bundle does not", async () => {
    mount();
    await flush();
    const first = fetchRender.mock.calls.length;
    board.show(ctxFor(baseBundle)); // same bundle: the pool or the list changed
    await flush();
    expect(fetchRender.mock.calls.length).toBe(first);
    board.show(ctxFor({ ...baseBundle })); // a new bundle: the case was reloaded
    await flush();
    expect(fetchRender.mock.calls.length).toBe(first * 2);
  });
});

describe("the world panel", () => {
  const world = {
    ...baseBundle,
    use_case: { ...baseBundle.use_case, constellations: ["family", "ghost"], state: [{ subject: "system", property: "connectivity", value: "online" }] },
    constellations: [{ id: "family", name: "Two parents", traits: {}, relationships: [] }],
    warnings: [{ kind: "unknown_constellation", target: "use_case:map-step", message: 'Constellation "ghost" is not in the world pool.' }],
  };

  it("the World cell toggles a non-modal dialog and says so with aria-expanded", () => {
    mount(world);
    const cell = $("#sb-cell-world");
    expect(cell.tagName).toBe("BUTTON");
    expect(cell.getAttribute("aria-expanded")).toBe("false");
    expect(text("#sb-cell-world")).toContain("2 constellations, 1 not in the pool");
    const panel = $("#sb-world-panel");
    expect(panel.hidden).toBe(true);
    expect(panel.getAttribute("role")).toBe("dialog");
    expect(panel.hasAttribute("aria-modal")).toBe(false);
    cell.click();
    expect(cell.getAttribute("aria-expanded")).toBe("true");
    expect(panel.hidden).toBe(false);
    cell.click();
    expect(cell.getAttribute("aria-expanded")).toBe("false");
    expect(panel.hidden).toBe(true);
  });

  it("holds the World card, the Starting state, the world warnings and the constellations the pool lacks", () => {
    mount(world);
    $("#sb-cell-world").click();
    const panel = $("#sb-world-panel");
    expect(text(".uc-cst-name", panel)).toBe("Two parents");
    expect($(".uc-cst.is-unknown", panel).dataset.constellation).toBe("ghost");
    expect(text("table.uc-state", panel)).toContain("connectivity");
    expect(text(".uc-case-warnings", panel)).toContain("ghost");
    expect(text(".sb-world-sub", panel)).toBe("2 constellations, the case holds in any of them");
  });

  it("the warnings chip in the header opens it too; Close and Escape close it and focus returns to the cell", () => {
    mount(world);
    expect(text(".sb-warn-chip")).toContain("2 warnings");
    $(".sb-warn-chip").click();
    expect($("#sb-world-panel").hidden).toBe(false);
    $("#sb-world-close").click();
    expect($("#sb-world-panel").hidden).toBe(true);
    expect(document.activeElement).toBe($("#sb-cell-world"));
    $("#sb-cell-world").click();
    $("#sb-world-panel").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect($("#sb-world-panel").hidden).toBe(true);
  });

  it("stays open over a reload of the same case, and Open in World goes to the pool", () => {
    mount(world);
    $("#sb-cell-world").click();
    board.show(ctxFor({ ...world }));
    expect($("#sb-world-panel").hidden).toBe(false);
    expect($("#sb-cell-world").getAttribute("aria-expanded")).toBe("true");
    $("#sb-world-open").click();
    expect(handlers.onOpenWorld).toHaveBeenCalled();
  });
});

describe("the More menu", () => {
  it("is a menu button: command invoker, popover right after it, a focusgroup with the items, an hr as separator", () => {
    mount();
    const trigger = $("#sb-more-trigger");
    expect(trigger.getAttribute("aria-haspopup")).toBe("menu");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(trigger.getAttribute("commandfor")).toBe("sb-more-menu");
    expect(trigger.getAttribute("command")).toBe("toggle-popover");
    expect(trigger.hasAttribute("popovertarget")).toBe(false);
    const panel = trigger.nextElementSibling;
    expect(panel.id).toBe("sb-more-menu");
    expect(panel.getAttribute("popover")).toBe("auto");
    const group = panel.firstElementChild;
    expect(group.getAttribute("focusgroup")).toBe("menu nomemory");
    expect(group.getAttribute("aria-labelledby")).toBe("sb-more-trigger");
    expect([...group.children].map((el) => el.tagName)).toEqual(["BUTTON", "HR", "BUTTON"]);
    expect($$("button", group).map((b) => text(".sb-menu-label", b))).toEqual(["Copy id", "Delete use case"]);
    expect(text(".sb-menu-hint", group)).toBe("map-step");
  });

  it("opens from the trigger and runs Copy id and Delete use case", () => {
    mount();
    $("#sb-more-trigger").click(); // jsdom has no popover: the fallback toggles it
    expect($("#sb-more-trigger").getAttribute("aria-expanded")).toBe("true");
    $$(".sb-menu-item", $("#sb-more-menu"))[0].click();
    expect(handlers.onCopyId).toHaveBeenCalledTimes(1);
    expect($("#sb-more-trigger").getAttribute("aria-expanded")).toBe("false");
    $("#sb-more-trigger").click();
    $$(".sb-menu-item", $("#sb-more-menu"))[1].click();
    expect(handlers.onDelete).toHaveBeenCalledTimes(1);
  });
});

describe("orphan marks", () => {
  const gone = (kind, message) => ({ kind, target: "use_case:map-step", message });
  const objectWarning = gone("unknown_data_object", 'Data object "ghost-obj" is not in the data-object pool.');
  const personaWarning = gone("unknown_persona", 'Persona "ghost" is not in the persona pool.');

  it("a lane step whose actor is missing is marked like a main step, with text", () => {
    const laneSteps = [{ id: "late-1", actor: "ghost", action: "Haunts the lane", target: { screen: "picker" } }];
    mount({ ...baseBundle, warnings: [personaWarning], use_case: { ...baseBundle.use_case, branches: [branch({ from: "pick", steps: laneSteps })] } });
    const card = $(".sb-lane-step");
    expect($(".sb-actor.is-orphan", card).dataset.orphan).toBe("actor");
    expect(text(".sb-orphan-note", card)).toBe("Missing from the persona pool");
    expect(card.dataset.attention).toBe("true");
    expect($(".sb-attention", card).getAttribute("aria-label")).toContain("ghost is missing from the persona pool");
  });

  it("a main step whose actor is missing is marked as before", () => {
    mount({ ...baseBundle, warnings: [personaWarning], use_case: { ...baseBundle.use_case, steps: [{ id: "boo", actor: "ghost", action: "Haunts" }] } });
    expect($(".sb-step .sb-actor.is-orphan").dataset.orphan).toBe("actor");
    expect($(".sb-step").dataset.attention).toBe("true");
  });

  it("a step whose data names a missing data object says so on the card, main flow and lane alike", () => {
    const data = [{ object: "ghost-obj", before: { a: 1 }, after: { a: 2 } }];
    const steps = [{ id: "set", actor: "dana", action: "Changes it", data }];
    const laneSteps = [{ id: "late-1", actor: "dana", action: "Changes it later", data }];
    mount({ ...baseBundle, warnings: [objectWarning], use_case: { ...baseBundle.use_case, steps, branches: [branch({ from: "set", steps: laneSteps })] } });
    for (const sel of [".sb-step[data-step=set]", ".sb-lane-step[data-step=late-1]"]) {
      const card = $(sel);
      expect(text(".sb-orphan-note", card)).toBe('Data object "ghost-obj" is missing from the pool');
      expect($(".sb-orphan-note", card).dataset.orphan).toBe("data_object");
      expect(card.dataset.attention).toBe("true");
    }
  });

  it("a data object the pool has is not marked", () => {
    mount();
    expect($(".sb-orphan-note")).toBeNull();
  });
});

describe("states of the flow", () => {
  it("a case without steps says so", () => {
    mount(withSteps([]));
    expect(text(".sb-flow-empty")).toBe("No steps yet.");
    expect($(".sb-outcome")).toBeNull();
  });

  it("a persona the pool lacks is marked on the card and in Who", () => {
    const warnings = [{ kind: "unknown_persona", target: "use_case:map-step", message: 'Persona "ghost" is not in the persona pool.' }];
    mount({ ...baseBundle, warnings, use_case: { ...baseBundle.use_case, personas: ["dana", "ghost"], steps: [{ id: "boo", actor: "ghost", action: "Haunts" }] } });
    expect($(".sb-person.is-orphan").dataset.orphan).toBe("persona");
    expect($(".sb-step .sb-actor.is-orphan")).not.toBeNull();
  });
});

describe("the More menu in other browsers", () => {
  afterEach(() => {
    Reflect.deleteProperty(HTMLElement.prototype, "popover");
    vi.resetModules();
  });

  async function freshHead() {
    vi.resetModules();
    return import("./usecases-storyboard-head.js");
  }

  it("uses popovertarget where popover exists but invoker commands do not", async () => {
    Object.defineProperty(HTMLElement.prototype, "popover", { value: null, configurable: true, writable: true });
    const { moreMenu } = await freshHead();
    const box = document.createElement("div");
    box.append(moreMenu({ useCaseId: "x", onCopyId() {}, onDelete() {} }));
    const trigger = box.querySelector("#sb-more-trigger");
    expect(trigger.getAttribute("popovertarget")).toBe("sb-more-menu");
    expect(trigger.hasAttribute("commandfor")).toBe(false);
    expect(trigger.hasAttribute("command")).toBe(false);
  });

  it("without popover the fallback toggle keeps one outside-click listener across redraws", async () => {
    const add = vi.spyOn(document, "addEventListener");
    const remove = vi.spyOn(document, "removeEventListener");
    const { moreMenu } = await freshHead();
    moreMenu({ useCaseId: "x", onCopyId() {}, onDelete() {} });
    moreMenu({ useCaseId: "x", onCopyId() {}, onDelete() {} });
    moreMenu({ useCaseId: "x", onCopyId() {}, onDelete() {} });
    const adds = add.mock.calls.filter((c) => c[0] === "pointerdown").length;
    const removes = remove.mock.calls.filter((c) => c[0] === "pointerdown").length;
    expect(adds - removes).toBe(1);
    add.mockRestore();
    remove.mockRestore();
  });
});
