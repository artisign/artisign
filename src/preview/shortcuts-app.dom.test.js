// @vitest-environment jsdom
//
// CHR-916 — the keyboard shortcuts wired in app.js end to end: the real index.html body, the real modules, a stubbed daemon. The mapping and the guards are unit-tested in shortcuts.test.js; this checks that a key runs the same code path as the click and that the guards hold in the real DOM.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import html from "./index.html?raw";
import { fakeSettings } from "./fake-settings.test-helper.js";
import { installDialogStubs, pressEscape } from "./dialog-stub.test-helper.js";

const bodyHtml = html.slice(html.indexOf("<body>") + 6, html.lastIndexOf('<script type="module"'));

const SCREENS = [
  { name: "one", tags: [], notes: "" },
  { name: "two", tags: [], notes: "" },
];

const memoryStorage = new Map();
const storageStub = {
  getItem: (k) => memoryStorage.get(k) ?? null,
  setItem: (k, v) => void memoryStorage.set(k, String(v)),
  removeItem: (k) => void memoryStorage.delete(k),
  get length() { return memoryStorage.size; },
  key: (i) => [...memoryStorage.keys()][i] ?? null,
  clear: () => memoryStorage.clear(),
};

let settings;
/** CHR-1526: whether the open project is a branch of a repository. */
let onBranch = false;
/** The project's folder is gone: its reads answer with an error body. */
let vanished = false;

function stubDaemon() {
  settings = fakeSettings();
  vi.stubGlobal("localStorage", storageStub);
  Object.defineProperty(window, "localStorage", { configurable: true, value: storageStub });
  vi.stubGlobal("EventSource", class { close() {} });
  vi.stubGlobal("requestAnimationFrame", (cb) => cb());
  vi.stubGlobal("CSS", { escape: (s) => s });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("fetch", async (url, init) => {
    const path = String(url).split("?")[0];
    const settingsRes = settings.handle(path, init);
    if (settingsRes) return settingsRes;
    const json = (body) => ({ ok: true, status: 200, json: async () => body, text: async () => "" });
    if (onBranch && path === "/api/tools/list_repos") return json({ workspace_root: "/", repos: [{ repo: "app", default_branch: "main" }], recent: [{ repo: "app", branch: "feature/loan", worktree: "/p", uncommitted: 0, ahead: 0, remote: true, local: true }] });
    if (onBranch && path === "/api/tools/get_branch_diff") return json({ repo: "app", branch: "feature/loan", head: "h1", base: "b1", items: [], other_files: 0, uncommitted_files: 0, ahead: 0, behind: 0, truncated: false });
    if (path === "/api/projects") return json({ active: "/p", open: [{ root: "/p", name: "p" }], recent: [] });
    if (path === "/api/screens") return json(vanished ? { code: "not_found", message: "no such project" } : { screens: SCREENS });
    if (path === "/api/board-state") return json({ filter: null, pinned: [], expanded: [] });
    if (path === "/api/mockups") return json({ mockups: [] });
    if (path === "/api/tags") return json({ tags: [] });
    if (path === "/api/flows") return json({ flows: [] });
    if (path === "/api/comments") return json({ comments: [] });
    if (path === "/api/tools/get_screen") return json({ nodes: [{ id: "root", tag: "div" }, { id: "child", tag: "div" }] });
    if (path === "/api/fs/dirs") return json({ path: "/home/u", parent: "/home", home: "/home/u", entries: [] });
    if (path.startsWith("/api/render/")) return { ok: true, status: 200, text: async () => `<div id="root" style="width:390px;height:844px"></div>` };
    return json({ entries: [], dirs: [] });
  });
}

// jsdom has no HTMLDialogElement.show()/close(); the comment popover is a non-modal <dialog>.
HTMLDialogElement.prototype.show ??= function () { this.setAttribute("open", ""); };
HTMLDialogElement.prototype.close ??= function () { this.removeAttribute("open"); };
Element.prototype.scrollIntoView ??= () => {}; // jsdom has none; the inspector model scrolls its (detached) row

const flush = async () => {
  for (let i = 0; i < 30; i++) await new Promise((r) => setTimeout(r, 0));
};
const $ = (sel) => document.querySelector(sel);
const pressed = (id) => document.getElementById(id).getAttribute("aria-pressed");
const modalOpen = (id) => /** @type {HTMLDialogElement} */ (document.getElementById(id)).open;
const zoomOpen = () => $("#zoom-menu").hasAttribute("data-open"); // jsdom has no Popover API, so the fallback toggles data-open
/** Inspect mode's selection shows as the outline over the canvas (the Elements list is gone, CHR-1267). */
const inspectFocused = () => !$("#inspect-overlay").hidden;

/** Dispatches a keydown on `target` and returns whether it was left un-prevented. */
function key(k, init = {}, target = document.body) {
  const evt = new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(evt);
  return !evt.defaultPrevented;
}
const shift = (k, code) => key(k, { shiftKey: true, code });

async function boot() {
  memoryStorage.set("artisign.last-screen:/p", "one");
  await import("./app.js");
  await flush();
}

// app.js registers document-level listeners on import; drop them between tests so a previous boot's handlers do not also react.
let documentListeners = [];
const nativeAddEventListener = document.addEventListener.bind(document);

beforeEach(() => {
  onBranch = false;
  vanished = false;
  installDialogStubs();
  memoryStorage.clear();
  vi.resetModules();
  history.replaceState(null, "", location.pathname); // the Use Cases route of an earlier test must not open the tab (CHR-1327)
  document.body.innerHTML = bodyHtml;
  documentListeners = [];
  document.addEventListener = (type, fn, opts) => {
    documentListeners.push([type, fn, opts]);
    nativeAddEventListener(type, fn, opts);
  };
  stubDaemon();
});
afterEach(() => {
  for (const [type, fn, opts] of documentListeners) document.removeEventListener(type, fn, opts);
  document.addEventListener = nativeAddEventListener;
  vi.unstubAllGlobals();
});

describe("hints", () => {
  it("fills the tooltip key slots and the menu hints from the mapping (non-mac strings)", async () => {
    await boot();
    expect($("#flow-mode-toggle").dataset.shortcut).toBe("F");
    expect($("#sidebar-screens-collapse").dataset.shortcut).toBe("[");
    expect($("#follow-label").dataset.shortcut).toBe("W");
    expect($("#follow-resume").dataset.shortcut).toBe("R");
    expect($("#agent-bar-fold").dataset.shortcut).toBe("]");
    expect($('#zoom-menu .zoom-button[data-zoom="fit"] .zoom-preset-hint').textContent).toBe("Shift+1");
    expect($("#zoom-out").dataset.shortcut).toBe("−");
    expect($("#zoom-in").dataset.shortcut).toBe("+");
    expect($("#project-button").dataset.shortcut).toBe("P");
  });
});

describe("modes", () => {
  it("F / C / I switch modes exclusively, the same key leaves, Esc leaves the active mode", async () => {
    await boot();
    key("f");
    expect(pressed("flow-mode-toggle")).toBe("true");
    key("c");
    expect([pressed("flow-mode-toggle"), pressed("comment-mode-toggle")]).toEqual(["false", "true"]);
    key("i");
    expect([pressed("comment-mode-toggle"), pressed("inspect-mode-toggle")]).toEqual(["false", "true"]);
    key("Escape");
    expect(pressed("inspect-mode-toggle")).toBe("false");
    key("f");
    key("f");
    expect(pressed("flow-mode-toggle")).toBe("false");
  });

  it("W toggles follow; S does nothing (no status bar any more)", async () => {
    await boot();
    expect(key("s")).toBe(true); // not handled: the key is left alone
    expect($("#status-bar-overlay")).toBeNull();
    key("w");
    expect($("#follow-switch").checked).toBe(true);
    key("r"); // not paused: nothing to resume
    expect($("#follow-switch").checked).toBe(true);
    key("w");
    expect($("#follow-switch").checked).toBe(false);
  });
});

describe("guards", () => {
  it("does nothing while typing in a field, but the field keeps the key", async () => {
    await boot();
    const filter = $("#screen-filter-input");
    filter.focus();
    key("f", {}, filter);
    key("Escape", {}, filter);
    expect(pressed("flow-mode-toggle")).toBe("false");
  });

  it("does nothing with Ctrl, Cmd or Alt held", async () => {
    await boot();
    key("f", { ctrlKey: true });
    key("f", { metaKey: true });
    key("f", { altKey: true });
    expect(pressed("flow-mode-toggle")).toBe("false");
    expect(key("o", { metaKey: true })).toBe(true); // left to the browser
  });

  it("does nothing during IME composition", async () => {
    await boot();
    key("f", { isComposing: true });
    key("f", { keyCode: 229 });
    expect(pressed("flow-mode-toggle")).toBe("false");
  });

  it("does nothing while a dialog is open, except its own keys", async () => {
    await boot();
    $("#open-project-dialog").showModal();
    key("f");
    key("2");
    expect(pressed("flow-mode-toggle")).toBe("false");
    expect($('[data-view="board"]').getAttribute("aria-pressed")).toBe("false");
  });

  it("an open native popover menu (the Use Cases filter and sort menus) holds the keys, like any open menu", async () => {
    await boot();
    const menu = document.createElement("div");
    menu.className = "chrome-menu";
    menu.setAttribute("popover", "manual"); // closed popovers carry no `hidden`
    document.body.append(menu);
    let open = false;
    const matches = menu.matches.bind(menu);
    menu.matches = (selector) => (selector === ":popover-open" ? open : matches(selector)); // jsdom has no :popover-open
    key("f");
    expect(pressed("flow-mode-toggle")).toBe("true"); // closed: the key acts
    open = true;
    key("f");
    expect(pressed("flow-mode-toggle")).toBe("true"); // open: the key is the menu's, F does not turn the mode off
    open = false;
    key("f");
    expect(pressed("flow-mode-toggle")).toBe("false");
  });

  it("while the zoom menu is open only the zoom keys act", async () => {
    await boot();
    $("#zoom-trigger").click();
    key("f");
    expect(pressed("flow-mode-toggle")).toBe("false");
    shift("%", "Digit5");
    expect($("#zoom-label").textContent).toBe("50%");
  });
});

describe("views, panels, filter, theme", () => {
  it("1 / 2 / 3 / 4 switch the view like the tabs, in the view bar's order", async () => {
    await boot();
    key("2");
    expect($('[data-view="board"]').getAttribute("aria-pressed")).toBe("true");
    expect($("#board-view").hidden).toBe(false);
    key("3");
    expect($('[data-view="design-system"]').getAttribute("aria-pressed")).toBe("true");
    key("4");
    expect($('[data-view="usecases"]').getAttribute("aria-pressed")).toBe("true");
    key("1");
    expect($('[data-view="screens"]').getAttribute("aria-pressed")).toBe("true");
  });

  it("[ folds the left card (and persists like the button)", async () => {
    await boot();
    key("[");
    expect($("#sidebar-screens").dataset.collapsed).toBe("true");
    await flush();
    expect(settings.prefs["artisign.sidebar-screens.collapsed"]).toBe("true");
    key("[");
    expect($("#sidebar-screens").dataset.collapsed).toBe("false");
    key("]"); // the Elements panel is gone: nothing to toggle
    key("\\");
    expect($("#sidebar-screens").dataset.collapsed).toBe("false");
  });

  it("CHR-1526: / on the Changed tab goes to the screens first, where the filter is", async () => {
    onBranch = true;
    await boot();
    expect($("#screen-filter").hidden).toBe(true);
    key("/");
    expect($("#screen-filter").hidden).toBe(false);
    expect($("#nav-tab-screens").getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe($("#screen-filter-input"));
  });

  it("/ focuses the screen filter (opening a collapsed Screens panel) without typing the slash", async () => {
    memoryStorage.set("artisign.sidebar-screens.collapsed", "true");
    await boot();
    const notPrevented = key("/");
    expect(notPrevented).toBe(false);
    expect(document.activeElement).toBe($("#screen-filter-input"));
    expect($("#sidebar-screens").dataset.collapsed).toBe("false");
  });

  it("T cycles System → Light → Dark (the settings menu's theme control, CHR-926)", async () => {
    await boot();
    const checked = () => $('.settings-seg-button[aria-checked="true"]')?.dataset.themePref;
    $("#settings-trigger").click();
    expect(checked()).toBe("system");
    $("#settings-trigger").click(); // close: while a menu is open only its own keys act
    key("t");
    await flush();
    expect(settings.prefs["artisign.theme"]).toBe("light");
    key("t");
    await flush();
    expect(settings.prefs["artisign.theme"]).toBe("dark");
    $("#settings-trigger").click();
    expect(checked()).toBe("dark");
  });
});

describe("zoom", () => {
  const fitPressed = () => $("#zoom-fit").getAttribute("aria-pressed");
  it("Screens: Shift+digits pick the presets, + / - step along the ladder", async () => {
    await boot();
    expect(fitPressed()).toBe("true");
    shift("%", "Digit5");
    expect($("#zoom-label").textContent).toBe("50%");
    expect(fitPressed()).toBe("false");
    key("+", { shiftKey: true });
    expect($("#zoom-label").textContent).toBe("75%");
    key("=");
    expect($("#zoom-label").textContent).toBe("100%");
    key("=");
    key("=");
    key("=");
    expect($("#zoom-label").textContent).toBe("200%");
    key("+", { shiftKey: true }); // already the largest
    expect($("#zoom-label").textContent).toBe("200%");
    key("-");
    expect($("#zoom-label").textContent).toBe("150%");
    shift("!", "Digit1");
    expect(fitPressed()).toBe("true");
    shift(")", "Digit0");
    expect($("#zoom-label").textContent).toBe("100%");
    shift("@", "Digit2");
    expect($("#zoom-label").textContent).toBe("200%");
  });

  it("is a no-op where there is no zoom control (Design System)", async () => {
    await boot();
    key("3");
    shift("%", "Digit5");
    key("1");
    expect($("#zoom-fit").getAttribute("aria-pressed")).toBe("true");
    expect($("#zoom-label").textContent).toBe("100%");
  });

  it("Board: E is the Flow tool (flow arrows), G toggles clusters, Shift+G collapses all, +/- and the presets drive the Board's zoom, Shift+1 is Fit all", async () => {
    await boot();
    key("2");
    await flush();
    expect(pressed("flow-mode-toggle")).toBe("true"); // the arrows are on
    key("e");
    expect(pressed("flow-mode-toggle")).toBe("false");
    key("e");
    expect(pressed("flow-mode-toggle")).toBe("true");
    key("f"); // F is the Flow tool of the Screens view: nothing here
    expect(pressed("flow-mode-toggle")).toBe("true");
    expect(pressed("board-clusters-toggle")).toBe("true");
    key("g");
    expect(pressed("board-clusters-toggle")).toBe("false");
    key("g");
    const before = Number($("#zoom-range").value);
    key("-");
    expect(Number($("#zoom-range").value)).toBeLessThan(before);
    shift("@", "Digit2");
    expect($("#zoom-label").textContent).toBe("200%");
    shift("%", "Digit5");
    expect($("#zoom-label").textContent).toBe("50%");
    shift(")", "Digit0");
    expect($("#zoom-label").textContent).toBe("100%");
    shift("!", "Digit1"); // Fit all computes its own value; the pill's Fit button reads it
    expect($("#zoom-fit-label").textContent).toBe("Fit all");
    // Board keys do nothing in Screens.
    key("1");
    expect($("#zoom-fit-label").textContent).toBe("Fit");
    key("e");
    expect(pressed("flow-mode-toggle")).toBe("false"); // E is not the Flow tool here, and nothing else took it
    key("f");
    expect(pressed("flow-mode-toggle")).toBe("true"); // F is
  });
});

describe("workspace", () => {
  it("P opens the workspace directly; the other tool keys do not act behind it, and Esc goes back", async () => {
    await boot();
    key("p");
    expect($("#workspace-view").hidden).toBe(false);
    expect($("#project-button").getAttribute("aria-current")).toBe("page");
    key("f");
    expect(pressed("flow-mode-toggle")).toBe("false");
    key("Escape");
    expect($("#workspace-view").hidden).toBe(true);
    expect($("#project-button").hasAttribute("aria-current")).toBe(false);
    expect(document.activeElement).toBe($("#project-button")); // the keyboard keeps its place
  });

  it("B opens no menu behind the workspace", async () => {
    await boot();
    key("p");
    $("#ws-branch-picker").hidden = false; // the project lies in a worktree: its picker shows
    const clicked = vi.fn();
    $("#ws-branch-trigger").addEventListener("click", clicked);
    key("b");
    expect(clicked).not.toHaveBeenCalled();
  });
});

describe("reference dialog", () => {
  it("? opens the list built from the mapping, ? or Esc closes it, and no other key acts meanwhile", async () => {
    await boot();
    expect(modalOpen("shortcuts-dialog")).toBe(false);
    key("?", { shiftKey: true });
    expect(modalOpen("shortcuts-dialog")).toBe(true);
    // One `kbd` per key: "Shift+1" is two caps, shown here joined.
    const rows = [...document.querySelectorAll("#shortcuts-dialog .shortcut-row")].map((r) => [r.querySelector("dt").textContent, [...r.querySelectorAll("kbd")].map((k) => k.textContent).join("+")]);
    for (const row of [["Comment", "C"], ["Inspect", "I"], ["Notes", "N"], ["Comments", "M"], ["Tool bar", "\\"]]) expect(rows).toContainEqual(row);
    // CHR-1283 / CHR-1284 / CHR-1288: the view a key belongs to is named in its row, and the Design system row is gone.
    expect(rows).toContainEqual(["Flow · Screens", "F"]);
    expect(rows.map((r) => r[0])).not.toContain("Design system");
    expect(rows).toContainEqual(["Fit", "Shift+1"]);
    expect(rows).toContainEqual(["Collapse all · Board", "Shift+G"]);
    expect(rows).toContainEqual(["Zoom in, out", "+ + −".replace(/ /g, "")]); // the two zoom keys are one row, as designed
    expect(rows).toContainEqual(["Find a screen", "/"]);
    // The groups are in the design's order, General spanning two columns.
    expect([...document.querySelectorAll("#shortcuts-dialog .shortcuts-group-title")].map((t) => t.textContent)).toEqual(["Canvas tools", "Panel tools", "Zoom", "Views", "Agent", "Fold cards", "Workspace", "General"]); // CHR-1288: canvas tools first, then panel tools
    expect(document.querySelector("#shortcuts-dialog .shortcuts-group--wide .shortcuts-group-title").textContent).toBe("General");
    expect(rows).toContainEqual(["Open the workspace", "P"]);
    expect(rows).toContainEqual(["Branches", "B"]);
    expect(rows).toContainEqual(["Back to the project", "Esc"]);
    expect(rows).toContainEqual(["Flow arrows · Board", "E"]);
    expect(rows).toContainEqual(["Show resolved comments", "Shift+M"]);
    expect(rows).toContainEqual(["Close, leave a tool", "Esc"]);
    key("f");
    expect(pressed("flow-mode-toggle")).toBe("false");
    expect(pressEscape($("#shortcuts-dialog"))).toBe(true);
    expect(modalOpen("shortcuts-dialog")).toBe(false);
    key("?", { shiftKey: true });
    key("?", { shiftKey: true });
    expect(modalOpen("shortcuts-dialog")).toBe(false);
  });
});

describe("Escape consumed by an overlay does not also leave the mode", () => {
  it("leaving the workspace with Escape keeps the active mode", async () => {
    await boot();
    key("f");
    key("p");
    key("Escape");
    expect($("#workspace-view").hidden).toBe(true);
    expect(pressed("flow-mode-toggle")).toBe("true");
  });

  it("closing a project dialog keeps the active mode", async () => {
    await boot();
    key("c");
    key("p");
    key("o");
    expect($("#workspace-view").hidden).toBe(false); // O opens the Open view; its Add folder… opens the folder browser
    $("#ws-add-folder").click();
    expect(modalOpen("open-project-dialog")).toBe(true);
    pressEscape($("#open-project-dialog")); // the browser closes a modal dialog on Escape; the mode must stay
    expect(modalOpen("open-project-dialog")).toBe(false);
    expect(pressed("comment-mode-toggle")).toBe("true");
  });

  it("a visible tooltip does not consume Escape: it hides and the same Escape leaves the mode", async () => {
    await boot();
    $("#flow-mode-toggle").click();
    // Chrome focuses a clicked toggle, so its tooltip is up while the mode is on.
    $("#zoom-out").dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 450)); // the open delay
    expect($("#chrome-tooltip").hidden).toBe(false);
    key("Escape");
    expect($("#chrome-tooltip").hidden).toBe(true);
    expect(pressed("flow-mode-toggle")).toBe("false");
  });

  it("closing the zoom menu keeps the active mode", async () => {
    await boot();
    key("i");
    $("#zoom-trigger").click();
    key("Escape");
    expect(zoomOpen()).toBe(false);
    expect(pressed("inspect-mode-toggle")).toBe("true");
  });
});

/** The screen frame's document with an element to click, as after a render (jsdom does not load srcdoc itself). */
function frameDoc() {
  const doc = $("#screen-frame").contentDocument;
  doc.body.innerHTML = '<div id="root" style="width:390px"><div id="child">child</div><input id="field"></div>';
  $("#screen-frame").dispatchEvent(new Event("load"));
  return doc;
}
function frameKey(doc, k, init = {}, target = doc.body) {
  const evt = new doc.defaultView.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(evt);
  return evt;
}

describe("keys pressed inside the screen frame", () => {
  it("run the same shortcuts, but not while typing in a field of the screen", async () => {
    await boot();
    const doc = frameDoc();
    frameKey(doc, "f");
    expect(pressed("flow-mode-toggle")).toBe("true");
    frameKey(doc, "f", {}, doc.getElementById("field"));
    expect(pressed("flow-mode-toggle")).toBe("true"); // typing guard on the frame's own target
    frameKey(doc, "f", { ctrlKey: true });
    expect(pressed("flow-mode-toggle")).toBe("true");
    frameKey(doc, "f");
    expect(pressed("flow-mode-toggle")).toBe("false");
  });

  it("inspect's own Escape (deselect) has priority; a second Escape leaves the mode", async () => {
    await boot();
    const doc = frameDoc();
    await flush(); // entries
    key("i");
    doc.getElementById("child").click();
    expect(inspectFocused()).toBe(true);
    frameKey(doc, "Escape");
    expect(inspectFocused()).toBe(false);
    expect(pressed("inspect-mode-toggle")).toBe("true");
    frameKey(doc, "Escape");
    expect(pressed("inspect-mode-toggle")).toBe("false");
  });
});

describe("Escape in a text field", () => {
  it("clears inspect's focused element but does not leave the mode", async () => {
    await boot();
    const doc = frameDoc();
    await flush();
    key("i");
    doc.getElementById("child").click();
    expect(inspectFocused()).toBe(true);
    const filter = $("#screen-filter-input");
    filter.focus();
    key("Escape", {}, filter);
    expect(inspectFocused()).toBe(false);
    expect(pressed("inspect-mode-toggle")).toBe("true");
  });

  it("does nothing to comment mode or the new-comment popover", async () => {
    await boot();
    const doc = frameDoc();
    key("c");
    doc.getElementById("child").click();
    const input = $(".comment-popover-input");
    expect($(".comment-popover").open).toBe(true);
    input.focus();
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "c", bubbles: true, cancelable: true }));
    expect(pressed("comment-mode-toggle")).toBe("true"); // C while typing is a letter, not the shortcut
  });
});

describe("zoom steps", () => {
  it("step from the effective Fit scale and never zoom the wrong way", async () => {
    await boot();
    const holder = $("#screen-holder");
    holder.style.setProperty("--zoom", "0.04");
    key("-");
    expect($("#zoom-fit").getAttribute("aria-pressed")).toBe("true"); // already below the smallest step: out does nothing
    key("+", { shiftKey: true });
    expect($("#zoom-label").textContent).toBe("5%");
    shift("!", "Digit1");
    holder.style.setProperty("--zoom", "0.8");
    key("-");
    expect($("#zoom-label").textContent).toBe("75%");
    shift("!", "Digit1");
    holder.style.setProperty("--zoom", "0.8");
    $("#zoom-in").click(); // the pill button takes the same path
    expect($("#zoom-label").textContent).toBe("100%");
  });

  it("a preset key does not move keyboard focus", async () => {
    await boot();
    const flow = $("#flow-mode-toggle");
    flow.focus();
    shift("%", "Digit5");
    expect($("#zoom-label").textContent).toBe("50%");
    await flush();
    expect(settings.prefs["artisign.zoom"]).toBe("0.5");
    expect(document.activeElement).toBe(flow);
  });
});

describe("reference dialog focus", () => {
  it("opens without focusing the close button (no tooltip pops up)", async () => {
    await boot();
    key("?", { shiftKey: true });
    expect(document.activeElement).toBe($("#shortcuts-dialog"));
    expect($("#chrome-tooltip").hidden).toBe(true);
    pressEscape($("#shortcuts-dialog"));
  });
});

describe("zoom preset keys and the zoom menu", () => {
  it("close an open zoom menu like the button click (focus to the trigger), but leave focus alone when it was closed", async () => {
    await boot();
    $("#zoom-trigger").click();
    expect(zoomOpen()).toBe(true);
    shift("@", "Digit2");
    expect($("#zoom-label").textContent).toBe("200%");
    expect(zoomOpen()).toBe(false);
    expect(document.activeElement).toBe($("#zoom-trigger"));
    const flow = $("#flow-mode-toggle");
    flow.focus();
    shift("%", "Digit5");
    expect(document.activeElement).toBe(flow);
  });
});

describe("IME in a text field", () => {
  it("Escape during composition does not clear inspect's focused element", async () => {
    await boot();
    const doc = frameDoc();
    await flush();
    key("i");
    doc.getElementById("child").click();
    const filter = $("#screen-filter-input");
    filter.focus();
    key("Escape", { isComposing: true }, filter);
    key("Escape", { keyCode: 229 }, filter);
    expect(inspectFocused()).toBe(true);
    key("Escape", {}, filter);
    expect(inspectFocused()).toBe(false);
  });
});

describe("a top-document overlay and the screen frame", () => {
  it("a click inside the frame closes an open zoom menu like an outside click", async () => {
    await boot();
    const doc = frameDoc();
    $("#zoom-trigger").click();
    expect(zoomOpen()).toBe(true);
    doc.getElementById("child").dispatchEvent(new doc.defaultView.Event("pointerdown", { bubbles: true }));
    expect(zoomOpen()).toBe(false);
  });

  it("a press inside the frame closes the zoom popover on the native path too", async () => {
    const menu = $("#zoom-menu");
    let open = false;
    menu.showPopover = () => {
      open = true;
      menu.dispatchEvent(new Event("toggle"));
    };
    menu.hidePopover = () => {
      open = false;
      menu.dispatchEvent(new Event("toggle"));
    };
    const matches = menu.matches.bind(menu);
    menu.matches = (selector) => (selector === ":popover-open" ? open : matches(selector));
    await boot();
    const doc = frameDoc();
    $("#zoom-trigger").dispatchEvent(new Event("click", { bubbles: true })); // the browser's invoker opens it
    menu.showPopover();
    expect(open).toBe(true);
    doc.getElementById("child").dispatchEvent(new doc.defaultView.Event("pointerdown", { bubbles: true }));
    expect(open).toBe(false);
    expect($("#zoom-trigger").getAttribute("aria-expanded")).toBe("false");
  });

  it("Escape from the frame closes the open overlay and nothing else", async () => {
    await boot();
    const doc = frameDoc();
    key("f");
    $("#zoom-trigger").click();
    frameKey(doc, "Escape");
    expect(zoomOpen()).toBe(false);
    expect(pressed("flow-mode-toggle")).toBe("true");
    frameKey(doc, "Escape"); // nothing open: leaves the mode
    expect(pressed("flow-mode-toggle")).toBe("false");
  });

  it("CHR-1526: a project whose screens cannot be read shows an empty list, not an exception", async () => {
    vanished = true;
    memoryStorage.set("artisign.last-screen:/p", "one");
    await import("./app.js");
    await flush();
    expect($("#empty-guide").hidden).toBe(false);
  });
});
