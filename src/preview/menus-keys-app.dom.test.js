// @vitest-environment jsdom
//
// CHR-920 end to end through app.js: the project menu as an ARIA menu with arrow keys and focus return, the dialogs' markup and focus round trip, the shortcut reference's focus trap.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import html from "./index.html?raw";
import { installDialogStubs, pressEscape } from "./dialog-stub.test-helper.js";

const bodyHtml = html.slice(html.indexOf("<body>") + 6, html.lastIndexOf('<script type="module"'));

const memoryStorage = new Map();
const storageStub = {
  getItem: (k) => memoryStorage.get(k) ?? null,
  setItem: (k, v) => void memoryStorage.set(k, String(v)),
  removeItem: (k) => void memoryStorage.delete(k),
  get length() { return memoryStorage.size; },
  key: (i) => [...memoryStorage.keys()][i] ?? null,
  clear: () => memoryStorage.clear(),
};

function stubDaemon() {
  vi.stubGlobal("localStorage", storageStub);
  Object.defineProperty(window, "localStorage", { configurable: true, value: storageStub });
  vi.stubGlobal("EventSource", class { close() {} });
  vi.stubGlobal("requestAnimationFrame", (cb) => cb());
  vi.stubGlobal("CSS", { escape: (s) => s });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("fetch", async (url) => {
    const path = String(url).split("?")[0];
    const json = (body) => ({ ok: true, status: 200, json: async () => body, text: async () => "" });
    if (path === "/api/projects") return json({ active: "/p", open: [{ root: "/p", name: "alpha" }, { root: "/q", name: "beta" }], recent: ["/r/gamma"] });
    if (path === "/api/tools/list_repos") return json({ workspace_root: "/ws", repos: [], recent: [], folders: [{ project: "/r/gamma", changed_at: null }], agents: [], warnings: [] });
    if (path === "/api/projects/open") return json({ active: "/r/gamma", open: [{ root: "/r/gamma", name: "gamma" }], recent: [] });
    if (path === "/api/screens") return json({ screens: [{ name: "one", tags: [], notes: "" }] });
    if (path === "/api/board-state") return json({ filter: null, pinned: [], expanded: [] });
    if (path === "/api/mockups") return json({ mockups: [] });
    if (path === "/api/tags") return json({ tags: [] });
    if (path === "/api/flows") return json({ flows: [] });
    if (path === "/api/comments") return json({ comments: [] });
    if (path === "/api/fs/dirs") return json({ path: "/home/u", parent: null, home: "/home/u", entries: [] });
    if (path.startsWith("/api/render/")) return { ok: true, status: 200, text: async () => `<div id="root"></div>` };
    return json({});
  });
}

const flush = async () => {
  for (let i = 0; i < 30; i++) await new Promise((r) => setTimeout(r, 0));
};
const $ = (sel) => document.querySelector(sel);
const keydown = (target, key, init = {}) => {
  const evt = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(evt);
  return evt;
};

let documentListeners = [];
const nativeAddEventListener = document.addEventListener.bind(document);

beforeEach(async () => {
  installDialogStubs();
  memoryStorage.clear();
  vi.resetModules();
  document.body.innerHTML = bodyHtml;
  documentListeners = [];
  document.addEventListener = (type, fn, opts) => {
    documentListeners.push([type, fn, opts]);
    nativeAddEventListener(type, fn, opts);
  };
  stubDaemon();
  await import("./app.js");
  await flush();
});
afterEach(() => {
  for (const [type, fn, opts] of documentListeners) document.removeEventListener(type, fn, opts);
  document.addEventListener = nativeAddEventListener;
  vi.unstubAllGlobals();
});

describe("zoom popover (CHR-1267)", () => {
  const open = () => $("#zoom-menu").hasAttribute("data-open"); // jsdom has no Popover API, so the fallback toggles data-open
  const presets = () => [...document.querySelectorAll("#zoom-menu .zoom-button")];

  it("is a labelled dialog off the % value: opening focuses the slider, Escape and a press outside close it, the trigger keeps focus", () => {
    const trigger = $("#zoom-trigger");
    expect($("#zoom-menu").getAttribute("role")).toBe("dialog");
    expect($("#zoom-menu").getAttribute("aria-label")).toBe("Zoom");
    expect(trigger.getAttribute("aria-haspopup")).toBe("dialog");
    expect(trigger.getAttribute("aria-controls")).toBe("zoom-menu");
    trigger.focus();
    trigger.click();
    expect(open()).toBe(true);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe($("#zoom-range"));
    keydown(document.activeElement, "Escape");
    expect(open()).toBe(false);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger);
    trigger.click();
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(open()).toBe(false);
  });

  it("the slider is continuous from 5% to 200% and its value reads as a percentage", () => {
    const range = $("#zoom-range");
    expect([range.min, range.max, range.step]).toEqual(["5", "200", "1"]);
    expect(range.getAttribute("aria-label")).toBe("Zoom");
    range.value = "64";
    range.dispatchEvent(new Event("input", { bubbles: true }));
    expect($("#zoom-label").textContent).toBe("64%");
    expect(range.getAttribute("aria-valuetext")).toBe("64%");
  });

  it("picking a preset marks it, closes the popover and returns focus to the % value", () => {
    $("#zoom-trigger").click();
    presets()[2].click(); // 100%
    expect(open()).toBe(false);
    expect(presets()[2].getAttribute("aria-pressed")).toBe("true");
    expect(document.activeElement).toBe($("#zoom-trigger"));
  });
});

describe("project dialogs", () => {
  it("are native modal dialogs with a name; the focus round trip starts and ends on the trigger", async () => {
    for (const id of ["open-project-dialog", "init-project-dialog"]) {
      const dialog = document.getElementById(id);
      expect(dialog.tagName).toBe("DIALOG"); // showModal() makes it modal and traps Tab; no role / aria-modal by hand
      expect(dialog.getAttribute("closedby")).toBe("any");
      expect(document.getElementById(dialog.getAttribute("aria-labelledby")).textContent).toMatch(/add folder|new project/i);
    }
    const trigger = $("#project-button");
    trigger.focus();
    trigger.click(); // the workspace; its Add folder… opens the folder browser and the dialog remembers it
    await flush();
    const addFolder = $("#ws-add-folder");
    addFolder.focus();
    addFolder.click();
    await flush();
    expect(document.activeElement).toBe($("#open-project-dialog .quick-chip"));
    expect(pressEscape($("#open-project-dialog"))).toBe(true);
    expect($("#open-project-dialog").open).toBe(false);
    expect(document.activeElement).toBe(addFolder);
    trigger.focus();
    const newProject = $("#ws-new-project");
    newProject.focus();
    newProject.click();
    await flush();
    const dialog = $("#ws-project-dialog");
    expect(dialog.tagName).toBe("DIALOG");
    expect(document.activeElement).toBe(dialog.querySelector("select"));
    expect(pressEscape(dialog)).toBe(true);
    expect(dialog.open).toBe(false);
    expect(document.activeElement).toBe(newProject);
  });
});

describe("shortcut reference focus restore", () => {
  it("falls back to the project button when the element that opened it is hidden by then", () => {
    const flow = $("#flow-mode-toggle");
    flow.focus();
    keydown(document.body, "?", { shiftKey: true });
    flow.hidden = true;
    pressEscape($("#shortcuts-dialog"));
    expect($("#shortcuts-dialog").open).toBe(false);
    expect(document.activeElement).toBe($("#project-button"));
  });
});

describe("shortcut reference", () => {
  it("is a native modal dialog (the browser traps Tab); Escape closes it and focus goes back to the opener", () => {
    const flow = $("#flow-mode-toggle");
    flow.focus();
    keydown(document.body, "?", { shiftKey: true });
    const dialog = $("#shortcuts-dialog");
    expect(dialog.tagName).toBe("DIALOG");
    expect(dialog.hasAttribute("data-modal")).toBe(true); // opened with showModal(), not show()
    expect(document.activeElement).toBe(dialog);
    pressEscape(dialog);
    expect(dialog.open).toBe(false);
    expect(document.activeElement).toBe(flow);
  });
});
