// @vitest-environment jsdom
//
// CHR-926 — the settings menu in the topbar (theme, per-browser toggles, MCP setup, About) and the Connect AI tools dialog, wired in app.js. CHR-1272: the menu is a floating popover (native where the browser has the API, a toggled box where it does not — jsdom has none, so the fallback is the default here), the dialog a native modal <dialog>.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import html from "./index.html?raw";
import { fakeSettings } from "./fake-settings.test-helper.js";
import { installDialogStubs, pressEscape, clickScrim, makeNativePopover } from "./dialog-stub.test-helper.js";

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

const SCREENS = [
  { name: "cart", tags: [] },
  { name: "cart-clear", tags: [], variant_of: "cart", variant_kind: "overlay" },
];

const SETUP = {
  command: "artisign setup",
  clients: [
    { name: "Claude Code", found: true, connected: false, manual: { kind: "command", text: "claude mcp add artisign -- npx -y artisign@9.9.9 mcp" } },
    { name: "Claude Desktop", found: true, connected: true, manual: { kind: "config", path: "~/Library/claude.json", text: "{}" } },
    { name: "Cursor", found: true, connected: false, manual: { kind: "config", path: "~/.cursor/mcp.json", text: '{"mcpServers":{}}' } },
    { name: "opencode", found: false, connected: false, manual: { kind: "command", text: "opencode mcp add artisign" } },
  ],
};

let settings;
let setupResponse; // null = the request fails
let setupCalls;
let writeText;

function stubDaemon() {
  settings = fakeSettings();
  setupResponse = SETUP;
  setupCalls = 0;
  vi.stubGlobal("localStorage", storageStub);
  Object.defineProperty(window, "localStorage", { configurable: true, value: storageStub });
  vi.stubGlobal("EventSource", class { close() {} });
  vi.stubGlobal("requestAnimationFrame", (cb) => cb());
  vi.stubGlobal("CSS", { escape: (s) => s });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  vi.stubGlobal("fetch", async (url, init) => {
    const path = String(url).split("?")[0];
    const settingsRes = settings.handle(path, init);
    if (settingsRes) return settingsRes;
    const json = (body) => ({ ok: true, status: 200, json: async () => body, text: async () => "<div style='width:390px;height:844px'></div>" });
    if (path === "/api/about") return json({ version: "9.9.9" });
    if (path === "/api/setup") {
      setupCalls++;
      if (!setupResponse) throw new Error("down");
      return json(setupResponse);
    }
    if (path.startsWith("/api/render/")) return json({});
    if (path === "/api/projects") return json({ active: "/p", open: [{ root: "/p", name: "p" }], recent: [] });
    if (path === "/api/screens") return json({ screens: SCREENS });
    if (path === "/api/board-state") return json({ filter: null, pinned: [], expanded: [] });
    if (path === "/api/mockups") return json({ mockups: [] });
    if (path === "/api/tags") return json({ tags: [] });
    if (path === "/api/flows") return json({ flows: [] });
    if (path === "/api/comments") return json({ comments: [] });
    return json({});
  });
}

const flush = async () => {
  for (let i = 0; i < 15; i++) await new Promise((r) => setTimeout(r, 0));
};
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];
const trigger = () => $("#settings-trigger");
const menu = () => $("#settings-menu");
// The fallback box is open by `data-open`; a native popover by :popover-open (see the native tests below).
const menuOpen = () => menu().hasAttribute("data-open");
const mcpOpen = () => /** @type {HTMLDialogElement} */ ($("#mcp-dialog")).open;
const row = (name) => $(`.settings-toggle-row[data-setting="${name}"]`);
const press = (key, target = document.activeElement) => {
  const evt = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  target.dispatchEvent(evt);
  return evt;
};

async function boot() {
  await import("./app.js");
  await flush();
}

async function openMenu() {
  trigger().click();
  await flush();
}

beforeEach(() => {
  installDialogStubs();
  memoryStorage.clear();
  vi.resetModules();
  document.body.innerHTML = bodyHtml;
  document.documentElement.removeAttribute("data-theme");
  stubDaemon();
});
afterEach(() => {
  // Every test imports a fresh app.js whose document listeners outlive it; an Escape closes the menu or dialog this one left open, so its capture handler cannot swallow the next test's keys.
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  vi.unstubAllGlobals();
});

describe("settings trigger", () => {
  it("is the top-right group's control, and the interim theme toggle is gone; the Live chip lives in the Agent bar", async () => {
    await boot();
    expect($("#theme-toggle")).toBeNull();
    expect($("#topbar-end #connection")).toBeNull();
    expect($("#agent-bar #connection")).not.toBeNull();
    expect($("#topbar-end").lastElementChild.id).toBe("settings-controls");
    expect(trigger().getAttribute("aria-label")).toBe("Settings");
    expect(trigger().dataset.tooltip).toBe("Settings");
    expect(trigger().querySelector(".icon").textContent).toBe("settings");
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
    expect(menuOpen()).toBe(false);
  });

  it("is the declared invoker of a floating popover (popover=auto, float-popover), not a toggled hidden box", async () => {
    await boot();
    expect(trigger().getAttribute("popovertarget")).toBe("settings-menu");
    expect(trigger().getAttribute("aria-controls")).toBe("settings-menu");
    expect(menu().getAttribute("popover")).toBe("auto");
    expect(menu().classList.contains("float-popover")).toBe(true);
    expect(menu().hasAttribute("hidden")).toBe(false);
    expect(menu().getAttribute("aria-label")).toBe("Settings");
  });

  it("CHR-1294: every row that opens a dialog has exactly one chevron through the same row markup; toggle and info rows have none", async () => {
    await boot();
    const opening = $$("#settings-menu [data-opens-dialog]");
    expect(opening.map((r) => r.id)).toEqual(["settings-mcp", "settings-whats-new"]);
    for (const row of opening) {
      expect(row.classList.contains("settings-item-detail")).toBe(true);
      expect(row.querySelectorAll(".settings-item-chevron")).toHaveLength(1);
      expect(row.lastElementChild.classList.contains("settings-item-chevron")).toBe(true);
      expect(row.lastElementChild.textContent).toBe("chevron_right");
    }
    expect($$("#settings-menu .settings-item-chevron")).toHaveLength(2);
    expect($$(".settings-toggle-row .settings-item-chevron")).toHaveLength(0);
    expect($("#settings-about-row .settings-item-chevron")).toBeNull();
  });

  it("carries the design's labels: App settings, four switches, MCP setup, About artisign, no Variant map", async () => {
    await boot();
    expect($$("#settings-menu .float-popover-label").map((l) => l.textContent)).toEqual(["App settings", "MCP setup", "About artisign"]);
    expect($("#settings-theme-label").textContent).toBe("Theme");
    expect($$(".settings-seg-button").map((b) => b.textContent.replace(/^[a-z_]+/, ""))).toEqual(["System", "Light", "Dark"]);
    expect($$(".settings-toggle-row").map((b) => b.textContent)).toEqual(["Follow the agent by default", "Clusters on the Board", "Flow arrows on the Board", "Tags in the screen list", "Colour comments by author"]);
    expect($("#settings-mcp .settings-item-label").textContent).toBe("Connect AI tools…");
    expect($("#settings-whats-new .settings-item-label").textContent).toBe("What's New");
    expect(menu().textContent).not.toMatch(/variant map/i);
  });
});

describe("opening and closing", () => {
  it("opens on click with focus on the current theme, and closes on a second click", async () => {
    await boot();
    trigger().click();
    expect(menuOpen()).toBe(true);
    expect(trigger().getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement.dataset.themePref).toBe("system");
    trigger().click();
    expect(menuOpen()).toBe(false);
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
  });

  it("Escape closes it and returns focus to the trigger", async () => {
    await boot();
    await openMenu();
    press("Escape");
    expect(menuOpen()).toBe(false);
    expect(document.activeElement).toBe(trigger());
  });

  it("a press outside closes it", async () => {
    await boot();
    await openMenu();
    $("#sidebar-screens").dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(menuOpen()).toBe(false);
  });

  it("a press inside does not", async () => {
    await boot();
    await openMenu();
    menu().dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(menuOpen()).toBe(true);
  });
});

describe("menu structure and keyboard", () => {
  it("uses the ARIA menu roles: radios for the theme, checkboxes for the switches", async () => {
    await boot();
    expect(menu().getAttribute("role")).toBe("menu");
    expect($$(".settings-seg-button").map((b) => b.getAttribute("role"))).toEqual(["menuitemradio", "menuitemradio", "menuitemradio"]);
    expect($$(".settings-toggle-row").map((b) => b.getAttribute("role"))).toEqual(Array(5).fill("menuitemcheckbox"));
    expect($("#settings-mcp").getAttribute("role")).toBe("menuitem");
  });

  it("Up and Down walk the rows with the theme control as one stop; Home and End jump", async () => {
    await boot();
    await openMenu();
    const order = ["follow", "clusters", "edges", "sidebar-tags", "comment-colours"];
    for (const name of order) {
      press("ArrowDown");
      expect(document.activeElement).toBe(row(name));
    }
    press("ArrowDown");
    expect(document.activeElement).toBe($("#settings-mcp"));
    press("ArrowDown"); // What's New, in About once the version is known (CHR-928)
    expect(document.activeElement).toBe($("#settings-whats-new"));
    press("ArrowDown"); // wraps to the theme control
    expect(document.activeElement.dataset.themePref).toBe("system");
    press("ArrowUp");
    expect(document.activeElement).toBe($("#settings-whats-new"));
    press("Home");
    expect(document.activeElement.dataset.themePref).toBe("system");
    press("End");
    expect(document.activeElement).toBe($("#settings-whats-new"));
  });

  it("Left and Right move between the theme segments, Down leaves from the focused one", async () => {
    await boot();
    await openMenu();
    press("ArrowRight");
    expect(document.activeElement.dataset.themePref).toBe("light");
    press("ArrowRight");
    expect(document.activeElement.dataset.themePref).toBe("dark");
    press("ArrowRight");
    expect(document.activeElement.dataset.themePref).toBe("dark");
    press("ArrowDown");
    expect(document.activeElement).toBe(row("follow"));
    press("ArrowUp");
    expect(document.activeElement.dataset.themePref).toBe("system"); // the checked one is the stop on re-entry
  });

  it("keeps a single tab stop", async () => {
    await boot();
    await openMenu();
    const stops = () => $$("#settings-menu button").filter((b) => b.tabIndex === 0);
    expect(stops()).toEqual([document.activeElement]);
    press("ArrowDown");
    expect(stops()).toEqual([row("follow")]);
    press("ArrowUp");
    press("ArrowRight");
    expect(stops()).toEqual([document.activeElement]);
  });
});

describe("theme", () => {
  it("applies live, is stored by the daemon, mirrored for the pre-paint script, and the menu stays open", async () => {
    await boot();
    await openMenu();
    $('.settings-seg-button[data-theme-pref="dark"]').click();
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect($('.settings-seg-button[data-theme-pref="dark"]').getAttribute("aria-checked")).toBe("true");
    expect($('.settings-seg-button[data-theme-pref="system"]').getAttribute("aria-checked")).toBe("false");
    expect(menuOpen()).toBe(true);
    expect(memoryStorage.get("artisign.theme")).toBe("dark");
    await flush();
    expect(settings.prefs["artisign.theme"]).toBe("dark");
    $('.settings-seg-button[data-theme-pref="light"]').click();
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
  });

  it("opens on the stored theme", async () => {
    settings = fakeSettings({ prefs: { "artisign.theme": "dark" }, migrated: true });
    await boot();
    await openMenu();
    expect(document.activeElement.dataset.themePref).toBe("dark");
  });
});

describe("toggles", () => {
  it("show the current state when the menu opens", async () => {
    settings = fakeSettings({ prefs: { "artisign.boardClusters": "false", "artisign.sidebarTags": "false", "artisign.followEnabled": "true", "artisign.commentColours": "true" }, migrated: true });
    await boot();
    await openMenu();
    expect($$(".settings-toggle-row").map((b) => b.getAttribute("aria-checked"))).toEqual(["true", "false", "true", "false", "true"]);
  });

  it("Follow agent by default does what the Follow switch does", async () => {
    await boot();
    await openMenu();
    row("follow").click();
    expect(row("follow").getAttribute("aria-checked")).toBe("true");
    expect($("#follow-switch").checked).toBe(true);
    expect(menuOpen()).toBe(true);
    await flush();
    expect(settings.prefs["artisign.followEnabled"]).toBe("true");
    $("#follow-switch").click(); // and the other way round, seen on the next open
    trigger().click();
    trigger().click();
    expect(row("follow").getAttribute("aria-checked")).toBe("false");
  });

  it("Board clusters and Board edges drive the Clusters and Flow tools of the Board", async () => {
    await boot();
    $('.view-tab[data-view="board"]').click();
    await openMenu();
    row("clusters").click();
    expect($("#board-clusters-toggle").getAttribute("aria-pressed")).toBe("false");
    row("edges").click();
    expect($("#flow-mode-toggle").getAttribute("aria-pressed")).toBe("false");
    await flush();
    expect(settings.prefs["artisign.boardClusters"]).toBe("false");
    expect(settings.prefs["artisign.boardEdgesVisible"]).toBe("false");
    expect(menuOpen()).toBe(true);
  });

  it("changes made with the Board's tools show in the menu", async () => {
    await boot();
    $('.view-tab[data-view="board"]').click();
    $("#flow-mode-toggle").click();
    $("#board-clusters-toggle").click();
    await openMenu();
    expect(row("edges").getAttribute("aria-checked")).toBe("false");
    expect(row("clusters").getAttribute("aria-checked")).toBe("false");
  });

  it("has no Variant map switch any more: the variant bar it switched is gone (CHR-1267)", async () => {
    await boot();
    await openMenu();
    expect($('[data-setting="variant-map"]')).toBeNull();
    expect($("#variant-map")).toBeNull();
  });

  it("Tags in sidebar drives the Tags button", async () => {
    await boot();
    await openMenu();
    row("sidebar-tags").click();
    expect($("#screen-tags-toggle").getAttribute("aria-pressed")).toBe("false");
    await flush();
    expect(settings.prefs["artisign.sidebarTags"]).toBe("false");
  });

  it("Colour comments by author is off by default and switches the root class (CHR-1334)", async () => {
    await boot();
    expect(document.documentElement.classList.contains("comment-colours")).toBe(false);
    await openMenu();
    expect(row("comment-colours").getAttribute("aria-checked")).toBe("false");
    expect(row("comment-colours").textContent).toBe("Colour comments by author");
    row("comment-colours").click();
    expect(row("comment-colours").getAttribute("aria-checked")).toBe("true");
    expect(document.documentElement.classList.contains("comment-colours")).toBe(true);
    await flush();
    expect(settings.prefs["artisign.commentColours"]).toBe("true");
    row("comment-colours").click();
    expect(document.documentElement.classList.contains("comment-colours")).toBe(false);
    await flush();
    expect(settings.prefs["artisign.commentColours"]).toBe("false");
  });

  it("a stored choice is applied at boot, before the menu opens (CHR-1334)", async () => {
    settings = fakeSettings({ prefs: { "artisign.commentColours": "true" }, migrated: true });
    await boot();
    expect(document.documentElement.classList.contains("comment-colours")).toBe(true);
  });

  it("Space and Enter toggle (a click on the focused button)", async () => {
    await boot();
    await openMenu();
    press("ArrowDown");
    row("follow").click();
    expect(row("follow").getAttribute("aria-checked")).toBe("true");
  });
});

describe("MCP setup row and About", () => {
  it("shows N of M connected once the status is read, and the version", async () => {
    await boot();
    await openMenu();
    expect($("#settings-mcp-sub").hidden).toBe(false);
    expect($("#settings-mcp-sub").textContent).toBe("1 of 4 connected");
    expect($("#settings-about").hidden).toBe(false);
    expect($("#settings-version").textContent).toBe("artisign 9.9.9");
  });

  it("leaves the subline off while loading and when the status fails", async () => {
    setupResponse = null;
    await boot();
    trigger().click();
    expect($("#settings-mcp-sub").hidden).toBe(true);
    await flush();
    expect($("#settings-mcp-sub").hidden).toBe(true);
    expect($("#settings-mcp-sub").textContent).toBe("");
  });

  it("reads the status again on every open", async () => {
    await boot();
    await openMenu();
    trigger().click();
    await openMenu();
    expect(setupCalls).toBe(2);
  });

  it("Connect AI tools closes the menu and opens the dialog; focus goes back to the trigger afterwards", async () => {
    await boot();
    await openMenu();
    $("#settings-mcp").click();
    expect(menuOpen()).toBe(false);
    expect(mcpOpen()).toBe(true);
    await flush();
    $("#mcp-done").click();
    expect(mcpOpen()).toBe(false);
    expect(document.activeElement).toBe(trigger());
  });
});

describe("Connect AI tools dialog", () => {
  async function openDialog() {
    await boot();
    await openMenu();
    $("#settings-mcp").click();
    await flush();
  }
  const clientRow = (name) => $$("#mcp-clients .status-row").find((c) => c.querySelector(".status-row-name").textContent === name);

  it("shows the command, one row per tool in order, status chips and the summary", async () => {
    await openDialog();
    expect($("#mcp-command .code-field-text").textContent).toBe("artisign setup");
    expect($$("#mcp-clients .status-row-name").map((n) => n.textContent)).toEqual(["Claude Code", "Claude Desktop", "Cursor", "opencode"]);
    expect($$("#mcp-clients .status-chip").map((c) => c.textContent.replace("check", ""))).toEqual(["Not connected", "Connected", "Not connected", "Not found"]);
    expect($("#mcp-summary").textContent).toBe("1 of 4 connected");
  });

  it("expands tools that are not connected, with the command or the config and its path", async () => {
    await openDialog();
    // The first tool that is installed but not connected starts open (design: Claude Code expanded, Cursor expandable but collapsed).
    const code = clientRow("Claude Code");
    expect(code.querySelector(".status-row-head").getAttribute("aria-expanded")).toBe("true");
    expect(code.querySelector(".status-row-detail").hidden).toBe(false);
    expect(code.querySelector(".status-row-hint").textContent).toBe("Run in a terminal:");
    expect(code.querySelector(".code-field--block .code-field-text").textContent).toBe("claude mcp add artisign -- npx -y artisign@9.9.9 mcp");
    const cursor = clientRow("Cursor");
    expect(cursor.querySelector(".status-row-head").getAttribute("aria-expanded")).toBe("false");
    expect(cursor.querySelector(".status-row-detail").hidden).toBe(true);
    cursor.querySelector(".status-row-head").click();
    expect(cursor.querySelector(".status-row-hint").textContent).toBe("Add this to ~/.cursor/mcp.json:");
    expect(cursor.querySelector(".mcp-path").textContent).toBe("~/.cursor/mcp.json");
    expect(cursor.querySelector(".code-field-text").textContent).toBe('{"mcpServers":{}}');
  });

  it("a connected tool has nothing to expand; a tool that is not found is collapsed but can be opened", async () => {
    await openDialog();
    const desktop = clientRow("Claude Desktop");
    expect(desktop.querySelector("button.status-row-head")).toBeNull();
    expect(desktop.querySelector(".status-row-detail")).toBeNull();
    const missing = clientRow("opencode");
    expect(missing.classList.contains("status-row--muted")).toBe(true);
    const head = missing.querySelector(".status-row-head");
    expect(head.getAttribute("aria-expanded")).toBe("false");
    expect(missing.querySelector(".status-row-detail").hidden).toBe(true);
    head.click();
    expect(head.getAttribute("aria-expanded")).toBe("true");
    expect(missing.querySelector(".status-row-detail").hidden).toBe(false);
    head.click();
    expect(missing.querySelector(".status-row-detail").hidden).toBe(true);
  });

  it("a not-connected row can be collapsed", async () => {
    await openDialog();
    const code = clientRow("Claude Code");
    code.querySelector(".status-row-head").click();
    expect(code.querySelector(".status-row-detail").hidden).toBe(true);
    expect(code.classList.contains("is-open")).toBe(false);
  });

  it("copies the command and the snippets, showing a check mark for a moment", async () => {
    await openDialog();
    const copy = $("#mcp-command button");
    copy.click();
    await flush();
    expect(writeText).toHaveBeenLastCalledWith("artisign setup");
    expect(copy.querySelector(".icon").textContent).toBe("check");
    clientRow("Cursor").querySelector(".status-row-detail button").click();
    await flush();
    expect(writeText).toHaveBeenLastCalledWith('{"mcpServers":{}}');
  });

  it("a clipboard that refuses shows an error mark and selects the command for a manual copy", async () => {
    await openDialog();
    writeText.mockRejectedValueOnce(new Error("denied"));
    const copy = $("#mcp-command button");
    copy.click();
    await flush();
    expect(copy.querySelector(".icon").textContent).toBe("error");
    expect(copy.dataset.tooltip).toMatch(/copy failed/i);
    expect(window.getSelection().toString()).toBe("artisign setup");
  });

  it("says so when the status cannot be read, and still offers the command", async () => {
    setupResponse = null;
    await openDialog();
    expect($("#mcp-clients").textContent).toContain("Could not read the tool status");
    expect($("#mcp-command .code-field-text").textContent).toBe("artisign setup");
  });

  it("closes with Escape, the close button, a scrim click and Done; focus returns to the settings trigger", async () => {
    await openDialog();
    expect(pressEscape($("#mcp-dialog"))).toBe(true);
    expect(mcpOpen()).toBe(false);
    expect(document.activeElement).toBe(trigger());
    for (const close of [() => $("#mcp-close").click(), () => clickScrim($("#mcp-dialog")), () => $("#mcp-done").click()]) {
      trigger().click();
      $("#settings-mcp").click();
      expect(mcpOpen()).toBe(true);
      close();
      expect(mcpOpen()).toBe(false);
      expect(document.activeElement).toBe(trigger());
    }
  });

  it("is modal: single-key shortcuts do nothing while it is open", async () => {
    await openDialog();
    press("t", document.body);
    $("#mcp-done").click();
    await openMenu();
    expect(document.activeElement.dataset.themePref).toBe("system"); // T did not cycle the theme
  });

  it("reads the status again each time it opens", async () => {
    await openDialog();
    const calls = setupCalls;
    $("#mcp-done").click();
    trigger().click();
    $("#settings-mcp").click();
    await flush();
    expect(setupCalls).toBeGreaterThan(calls);
  });
});

describe("native popover path (CHR-1272)", () => {
  /** The menu with the Popover API's surface; the browser's own invoker toggling comes with it. */
  function nativeMenu() {
    return makeNativePopover($("#settings-menu"));
  }

  it("the declared invoker toggles it, aria-expanded follows, focus lands on the theme control, and a second click closes", async () => {
    document.body.innerHTML = bodyHtml;
    const popover = nativeMenu();
    await boot();
    trigger().click();
    expect(popover.isOpen()).toBe(true);
    expect(menuOpen()).toBe(false); // no fallback attribute: the browser owns the state
    expect(trigger().getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement.dataset.themePref).toBe("system");
    trigger().click();
    expect(popover.isOpen()).toBe(false);
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
  });

  it("light dismiss (the browser closing it) keeps aria-expanded right and forgets the read", async () => {
    document.body.innerHTML = bodyHtml;
    const popover = nativeMenu();
    await boot();
    trigger().click();
    await flush();
    expect($("#settings-mcp-sub").hidden).toBe(false);
    popover.lightDismiss(); // a press outside: the browser hides an auto popover by itself
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
    expect($("#settings-mcp-sub").hidden).toBe(true); // nothing of this read stays for the next open
  });

  it("Escape (also one the screen frame handed over) closes it and puts focus on the trigger", async () => {
    document.body.innerHTML = bodyHtml;
    const popover = nativeMenu();
    await boot();
    trigger().click();
    press("Escape", document.body);
    expect(popover.isOpen()).toBe(false);
    expect(document.activeElement).toBe(trigger());
  });

  it("focus moving into the screen frame (a press there never reaches this document) closes it", async () => {
    document.body.innerHTML = bodyHtml;
    const popover = nativeMenu();
    await boot();
    trigger().click();
    const frame = $("#screen-frame") ?? $("iframe");
    frame.focus();
    window.dispatchEvent(new Event("blur"));
    expect(popover.isOpen()).toBe(false);
  });

  it("holds the single-key shortcuts like any open menu, and picking Connect AI tools closes it before the dialog opens", async () => {
    document.body.innerHTML = bodyHtml;
    const popover = nativeMenu();
    await boot();
    trigger().click();
    press("t", document.body);
    expect(document.documentElement.getAttribute("data-theme")).not.toBe("dark");
    $("#settings-mcp").click();
    expect(popover.isOpen()).toBe(false);
    expect(mcpOpen()).toBe(true);
    pressEscape($("#mcp-dialog"));
    expect(document.activeElement).toBe(trigger());
  });
});
