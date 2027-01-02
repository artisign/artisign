// CHR-1343 — where an agent's avatar hangs when it works on something the open view does not show (design `agent-presence`,
// `agent-presence-follow`, `agent-presence-mockups`, `agent-presence-usecases`; tag note `chr-1340`, "Placement, Follow off").
// The first rule that matches wins, so an agent is in exactly one place:
//   1. the element in the open view  → the avatar layers of the canvas and the Board (CHR-1342), the open mockup, the Use Cases
//      cards and the Design System entries (CHR-1345) — `entryAnchor` answers `in-view` for all of them and draws nothing, so an
//      entry point never shows where the in-view anchor will;
//   2. an entry listed in the nav card or a sub-view bar → that row, the folded list button, or the sub-view tab;
//   3. otherwise under the top-bar tab of the target's view (or on the nav card's Screens / Mockups tab);
//   4. idle → the Agent bar (agent-bar.js).
// `entryAnchor` is the pure decision, `createEntryPresence` draws the avatars into the elements it names.
//
// An in-view anchor of a view CHR-1345 owns places the agent itself (agent-view-anchors.js, drawn by app.js) when
// `entryAnchor(...).place === "in-view"` and `.owner === "CHR-1345"`; this module draws nothing for those, and the Agent bar's roster says "in <view>" meanwhile.

import { createAvatarGroup, signature } from "./agent-presence.js";
import { buildSpots, describeStack } from "./agent-registry.js";
import { useCaseSubject } from "./activity.js";

export const VIEW_LABELS = { screens: "Screens", board: "Board", "design-system": "Design System", usecases: "Use Cases" };
export const SECTION_LABELS = { cases: "Use cases", personas: "Personas", world: "World", objects: "Data objects" };

/** The calls that have no target but belong to a view all the same (the daemon sends `target: null` for them). */
const TOOL_VIEW = {
  get_design_system: "design-system",
  set_tokens: "design-system",
  list_use_cases: "usecases",
  get_use_case: "usecases",
  set_use_cases: "usecases",
  suggest_use_case_variants: "usecases",
  generate_personas: "usecases",
};

/** The Use Cases view a target of this kind lives in. */
const KIND_SECTION = { use_case: "cases", persona: "personas", data_object: "objects" };

/**
 * The view an activity event belongs to: Screens (screens and mockups), the Design System, Use Cases; null for a call that is about no view (the project, the comments, the guide).
 * @param {{ tool: string, target: { kind: string } | null }} event
 * @returns {"screens" | "design-system" | "usecases" | null}
 */
export function viewOfEvent(event) {
  const kind = event.target?.kind;
  if (kind === "screen" || kind === "mockup") return "screens";
  if (kind === "component" || kind === "pattern" || kind === "token") return "design-system";
  if (kind === "use_case" || kind === "persona" || kind === "data_object") return "usecases";
  return TOOL_VIEW[event.tool] ?? null;
}

/**
 * @typedef {{
 *   view: "screens" | "board" | "design-system" | "usecases",
 *   navTab: "screens" | "mockups",
 *   currentScreen: string | null,
 *   currentMockup: string | null,
 *   screenNames: string[],
 *   mockupNames: string[],
 *   comparing?: boolean, // Compare is on: the canvas is not drawn, so the open screen shows nothing in view
 *   boardHasTile: (screen: string) => boolean,
 *   useCases: null | {
 *     section: "cases" | "personas" | "world" | "objects",
 *     openCaseId: string | null,
 *     listFolded: boolean,
 *     hasCaseRow: (id: string) => boolean,
 *     caseShows: (kind: "persona" | "data_object", id: string) => boolean,
 *   },
 * }} EntryContext what the shell shows right now
 *
 * @typedef {{ place: "in-view", owner: "CHR-1342" | "CHR-1345" }
 *   | { place: "screen-row", name: string }
 *   | { place: "mockup-row", name: string }
 *   | { place: "nav-tab", tab: "screens" | "mockups" }
 *   | { place: "view-tab", view: "screens" | "design-system" | "usecases" }
 *   | { place: "uc-row", id: string }
 *   | { place: "uc-list-button" }
 *   | { place: "uc-subtab", section: "cases" | "personas" | "world" | "objects" }} EntryAnchor
 */

/**
 * Where the avatar of an agent whose latest call is `event` hangs. `in-view` means the open view shows the target, so another module draws it there (the canvas and the Board: CHR-1342; the rest: CHR-1345); null means the call is about no view (it is only in the Agent bar's roster).
 * `inViewShown: false` is the CHR-1345 owner saying it could not draw the in-view anchor after all (the element is not rendered, the frame has not loaded): the call falls through to the entry point that leads there, like a screen under Compare.
 * @param {{ tool: string, target: { kind: string, name: string } | null }} event
 * @param {EntryContext} ctx
 * @param {{ inViewShown?: boolean }} [options]
 * @returns {EntryAnchor | null}
 */
export function entryAnchor(event, ctx, { inViewShown = true } = {}) {
  const wanted = viewOfEvent(event);
  if (wanted === null) return null;
  const target = event.target;
  const inShell = ctx.view === "screens" || ctx.view === "board";
  /** @type {EntryAnchor} */
  const mine = { place: "in-view", owner: "CHR-1345" };

  if (wanted === "screens") {
    if (!inShell) return { place: "view-tab", view: "screens" }; // another view: under the Screens tab (a mockup too — Mockups is no top-bar view)
    if (target?.kind === "mockup") {
      if (inViewShown && ctx.view === "screens" && ctx.currentMockup === target.name) return mine;
      if (ctx.navTab !== "mockups") return { place: "nav-tab", tab: "mockups" };
      return ctx.mockupNames.includes(target.name) ? { place: "mockup-row", name: target.name } : { place: "nav-tab", tab: "mockups" };
    }
    const name = target?.name ?? "";
    if (ctx.view === "screens" ? ctx.currentMockup === null && !ctx.comparing && name === ctx.currentScreen : ctx.boardHasTile(name)) return { place: "in-view", owner: "CHR-1342" };
    if (ctx.navTab !== "screens") return { place: "nav-tab", tab: "screens" };
    return ctx.screenNames.includes(name) ? { place: "screen-row", name } : { place: "nav-tab", tab: "screens" };
  }

  if (wanted === "design-system") return ctx.view === "design-system" && inViewShown ? mine : { place: "view-tab", view: "design-system" };

  // Use Cases
  const uc = ctx.useCases;
  if (ctx.view !== "usecases" || !uc) return { place: "view-tab", view: "usecases" };
  // A write of several items has no target: it is about the first pane it changed (CHR-1349).
  const subject = useCaseSubject(event);
  if (!subject) return inViewShown ? mine : { place: "view-tab", view: "usecases" }; // a call on the use cases in general: it hangs at the open case's header, else under the tab
  const { kind } = subject;
  const section = KIND_SECTION[kind];
  if (kind === "use_case") {
    if (uc.section !== "cases") return { place: "uc-subtab", section: "cases" };
    if (inViewShown && subject.name === uc.openCaseId) return mine;
    if (uc.listFolded) return { place: "uc-list-button" };
    return uc.hasCaseRow(subject.name) ? { place: "uc-row", id: subject.name } : { place: "uc-subtab", section: "cases" };
  }
  if (inViewShown && uc.section === section) return mine; // the pool page shows it
  if (inViewShown && uc.section === "cases" && uc.caseShows(kind, subject.name)) return mine; // the open case shows it
  return { place: "uc-subtab", section };
}

/**
 * Where an agent is, in the words of the roster's seat ("ux, on the canvas"): `anchor` as `entryAnchor` answered, `view` the open view.
 * @param {EntryAnchor | null} anchor
 * @param {EntryContext["view"]} view
 * @returns {string}
 */
export function placeLabel(anchor, view) {
  if (anchor === null) return "working";
  switch (anchor.place) {
    case "in-view": return anchor.owner === "CHR-1345" && view === "screens" ? "in the open mockup" : view === "screens" || view === "board" ? "on the canvas" : `in ${VIEW_LABELS[view]}`;
    case "screen-row": return "in the screen list";
    case "mockup-row": return "in Mockups";
    case "nav-tab": return anchor.tab === "mockups" ? "in Mockups" : "in Screens";
    case "view-tab": return `in ${VIEW_LABELS[anchor.view]}`;
    default: return "in Use Cases";
  }
}

/** Where several agents on one host are, in words ("the Design System tab", "the screen list"): the stack's label names them all. @param {EntryAnchor} anchor */
export function anchorWhere(anchor) {
  switch (anchor.place) {
    case "screen-row": return `${anchor.name} in the screen list`;
    case "mockup-row": return `mockup ${anchor.name} in the mockup list`;
    case "nav-tab": return `the ${anchor.tab === "mockups" ? "Mockups" : "Screens"} tab of the list`;
    case "view-tab": return `the ${VIEW_LABELS[anchor.view]} tab`;
    case "uc-row": return `use case ${anchor.id} in the list`;
    case "uc-list-button": return "the folded use case list";
    case "uc-subtab": return `the ${SECTION_LABELS[anchor.section]} tab`;
    default: return "the open view";
  }
}

// --- DOM ----------------------------------------------------------------------------------------------------------

/**
 * @typedef {{
 *   navScreensTab: HTMLElement, navMockupsTab: HTMLElement,
 *   screenListEl: HTMLElement, mockupListEl: HTMLElement,
 *   viewTab: (view: string) => HTMLElement | null,
 *   ucSubTab: (section: string) => HTMLElement | null,
 *   ucListButton: () => HTMLElement | null,
 *   ucRow: (id: string) => HTMLElement | null,
 *   parentOfScreen: (name: string) => string | null,
 * }} EntryHosts the elements an avatar group hangs on
 */

/** @param {HTMLElement} listEl @param {string} name */
function screenRowOf(listEl, name, parentOfScreen) {
  // A variant whose parent is folded has no row of its own: the avatar hangs on the nearest row that shows.
  for (let current = name, hops = 0; current !== null && hops < 50; current = parentOfScreen(current), hops++) {
    const row = [...listEl.querySelectorAll("li[data-screen]")].find((li) => /** @type {HTMLElement} */ (li).dataset.screen === current);
    if (row) return /** @type {HTMLElement} */ (row);
  }
  return null;
}

/**
 * The element an anchor hangs on and how it hangs there: `row` at the right end of a list row, `under` centred under a tab, `corner` on a seg tab's corner of the nav card, `button` on the folded list button.
 * @param {EntryAnchor} anchor
 * @param {EntryHosts} hosts
 * @returns {{ el: HTMLElement, mode: "row" | "under" | "corner" | "button", mount?: HTMLElement } | null}
 */
export function hostOf(anchor, hosts) {
  switch (anchor.place) {
    case "screen-row": {
      const row = screenRowOf(hosts.screenListEl, anchor.name, hosts.parentOfScreen);
      return row ? { el: row, mode: "row" } : { el: hosts.navScreensTab, mode: "corner" };
    }
    case "mockup-row": {
      const row = [...hosts.mockupListEl.querySelectorAll("button[data-mockup-name]")].find((b) => /** @type {HTMLElement} */ (b).dataset.mockupName === anchor.name)?.closest("li");
      return row ? { el: /** @type {HTMLElement} */ (row), mode: "row" } : { el: hosts.navMockupsTab, mode: "corner" };
    }
    case "nav-tab": return { el: anchor.tab === "mockups" ? hosts.navMockupsTab : hosts.navScreensTab, mode: "corner" };
    case "view-tab": {
      const tab = hosts.viewTab(anchor.view);
      // Centred under the label, not under the whole tab (Use Cases has its Beta badge after it).
      return tab ? { el: tab, mode: "under", mount: /** @type {HTMLElement | null} */ (tab.querySelector(".view-tab-label")) ?? tab } : null;
    }
    case "uc-row": {
      const row = hosts.ucRow(anchor.id);
      return row ? { el: row, mode: "row" } : null;
    }
    case "uc-list-button": {
      const button = hosts.ucListButton();
      return button ? { el: button, mode: "button" } : null;
    }
    case "uc-subtab": {
      const tab = hosts.ucSubTab(anchor.section);
      return tab ? { el: tab, mode: "under" } : null;
    }
    default: return null;
  }
}

/** The container of the visually hidden descriptions (outside every host, so no host's name includes them). @param {string} id */
function descriptions(id) {
  let box = document.getElementById(id);
  if (!box) {
    box = document.createElement("div");
    box.id = id;
    document.body.append(box);
  }
  return box;
}

let nextEntryId = 1;
/** @type {WeakMap<HTMLElement, number>} */
const hostIds = new WeakMap();
const hostId = (el) => {
  if (!hostIds.has(el)) hostIds.set(el, nextEntryId++);
  return hostIds.get(el);
};

/**
 * The avatars of the entry points. One element per host (`.agent-entry`, a child of the row, tab or button); `render` is called with everything that should show and takes away what no longer should. A tab that carries an avatar also carries a tooltip below it (the shared one, `data-tooltip-anchor`) and `aria-describedby` to the group.
 * @param {EntryHosts} hosts
 */
export function createEntryPresence(hosts) {
  const instance = Math.random().toString(36).slice(2, 7); // ids stay unique even when two of these ever share a document
  const boxId = `agent-entry-descriptions-${instance}`;
  /** @type {Map<HTMLElement, { el: HTMLElement, sig: string, desc: HTMLElement, target: HTMLElement }>} */
  let drawn = new Map();

  function release(host, rec) {
    rec.el.remove();
    if (host.dataset.agentTip === "own") {
      host.removeAttribute("data-tooltip");
      host.removeAttribute("data-tooltip-anchor");
      delete host.dataset.agentTip;
    }
    rec.desc?.remove();
    const target = rec.target ?? host;
    const described = (target.getAttribute("aria-describedby") ?? "").split(" ").filter((id) => id && id !== rec.desc?.id);
    if (described.length > 0) target.setAttribute("aria-describedby", described.join(" "));
    else target.removeAttribute("aria-describedby");
    host.removeAttribute("data-agent-entry");
    host.style.removeProperty("--agent-entry-w");
  }

  return {
    /**
     * @param {{ view: import("./agent-registry.js").AgentView, anchor: EntryAnchor, where: string }[]} items the working agents that are not in the open view
     */
    render(items) {
      /** @type {{ view: object, surface: string, anchorId: string, x: number, y: number, where: string }[]} */
      const placements = [];
      /** @type {Map<string, { el: HTMLElement, mode: string, where: string, mount?: HTMLElement }>} */
      const byHost = new Map();
      for (const { view, anchor, where } of items) {
        const host = hostOf(anchor, hosts);
        if (!host) continue;
        const id = `host:${hostId(host.el)}`;
        byHost.set(id, { ...host, where: anchorWhere(anchor) });
        placements.push({ view, surface: "entry", anchorId: id, x: 0, y: 0, where });
      }
      const wanted = new Map();
      for (const spot of buildSpots(placements)) {
        const host = byHost.get(spot.anchorId);
        if (!host) continue;
        if (spot.agents.length > 1) Object.assign(spot, describeStack(spot.agents, host.where));
        wanted.set(host.el, { spot, mode: host.mode, mount: host.mount ?? host.el });
      }
      for (const [host, rec] of drawn) {
        if (!wanted.has(host) || !host.isConnected) {
          release(host, rec);
          drawn.delete(host);
        }
      }
      for (const [host, { spot, mode, mount }] of wanted) {
        const sig = signature(spot);
        let rec = drawn.get(host);
        // A list re-render replaced the row: the old element is gone with it, the host is a new one; a surviving host keeps its element.
        if (rec && !host.contains(rec.el)) {
          release(host, rec); // its description goes with it
          rec = undefined;
        }
        if (rec && rec.sig === sig) continue;
        const el = rec?.el ?? document.createElement("span");
        // The group is a picture: out of the accessibility tree, so it never becomes part of the name of the tab or row it hangs on. Its words are a visually hidden description outside the host, which the host's `aria-describedby` points at (a row's button, since the row itself has no role).
        const target = rec?.target ?? (host.matches("li") ? (host.querySelector("button.screen-item") ?? host.querySelector("button") ?? host) : host);
        let desc = rec?.desc;
        if (!rec) {
          el.className = "agent-entry";
          el.id = `agent-entry-${instance}-${hostId(host)}`;
          el.setAttribute("aria-hidden", "true");
          mount.append(el);
          desc = document.createElement("span");
          desc.id = `${el.id}-desc`;
          desc.className = "visually-hidden";
          descriptions(boxId).append(desc);
          const described = new Set((target.getAttribute("aria-describedby") ?? "").split(" ").filter(Boolean));
          described.add(desc.id);
          target.setAttribute("aria-describedby", [...described].join(" "));
        }
        desc.textContent = spot.label;
        el.dataset.mode = mode;
        el.replaceChildren(...createAvatarGroup(spot, { flag: false }));
        host.dataset.agentEntry = mode;
        if (mode === "row") host.style.setProperty("--agent-entry-w", `${el.offsetWidth || 24}px`); // the name makes room for the group
        if (mode === "under" || mode === "corner") {
          if (!host.dataset.tooltip || host.dataset.agentTip === "own") {
            host.dataset.tooltip = spot.label;
            host.dataset.tooltipAnchor = el.id;
            host.dataset.agentTip = "own";
          }
        }
        drawn.set(host, { el, sig, desc, target });
      }
    },
    /** Takes every avatar away (the project changed). */
    clear() {
      for (const [host, rec] of drawn) release(host, rec);
      drawn = new Map();
    },
  };
}
