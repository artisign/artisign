// CHR-1327 — the Use Cases view switch (design `sub-view-bar` with four `sub-view-tab`s, tag note `chr-1330` section 1): a second floating pill right under the
// view tabs of the top bar, on the Use Cases tab only. Use cases · Personas · World · Data objects, each with its live count; the current one is selected. The
// tabs are the one way between the four views: one tab stop (the selected tab), arrow keys move, Enter and Space activate, the selected tab does nothing.
// Each view keeps its own state because the views stay mounted and only change which one shows (usecases.js). Text always goes in through `h`.

import { h, icon } from "./usecases-dom.js";
import { formatCount } from "./usecases-data.js";

/** The views in the order of the switch; `id` is the section id of usecases.js, `route` the segment of the URL (`#/usecases/<route>`). */
export const VIEWS = /** @type {const} */ ([
  { id: "cases", label: "Use cases", icon: "format_list_bulleted", route: "" },
  { id: "personas", label: "Personas", icon: "group", route: "personas" },
  { id: "world", label: "World", icon: "public", route: "world" },
  { id: "objects", label: "Data objects", icon: "database", route: "data-objects" },
]);

/** The URL fragment of a Use Cases view: `#/usecases` for the case list and the storyboard, `#/usecases/personas` and so on for the pools. */
export function routeFor(sectionId) {
  const view = VIEWS.find((v) => v.id === sectionId) ?? VIEWS[0];
  return view.route ? `#/usecases/${view.route}` : "#/usecases";
}

/** The section a URL fragment names, or null when it is not a Use Cases route. */
export function sectionFromRoute(hash) {
  const match = /^#\/usecases(?:\/([a-z-]+))?\/?$/.exec(hash ?? "");
  if (!match) return null;
  return VIEWS.find((v) => v.route === (match[1] ?? ""))?.id ?? null;
}

/** What the switch counts: the use cases, and the pools (usecases-pool-shell.js `poolCounts`). */
export function viewCounts(casesCount, pools) {
  return { cases: casesCount, personas: pools.personas, world: pools.world, objects: pools.objects };
}

/** CHR-1365 — what the left column (nav card and tool bar end at 336px, plus a 16px gap) and the right column (the Agent bar, 264px from the window's edge, plus a 16px gap) keep from the centred switch. */
export const SWITCH_LEFT_RESERVE = 352;
export const SWITCH_RIGHT_RESERVE = 280;

/**
 * Whether the switch has to go compact: its full width does not fit symmetrically between the columns (it stays centred on the window, so the tighter side sets the room on both).
 * @param {number} fullWidth the measured width of the switch with every label
 * @param {number} windowWidth the width it is centred on
 * @returns {boolean} false while either is unknown (0)
 */
export function switchNeedsCompact(fullWidth, windowWidth) {
  if (!(fullWidth > 0) || !(windowWidth > 0)) return false;
  return fullWidth > windowWidth - 2 * Math.max(SWITCH_LEFT_RESERVE, SWITCH_RIGHT_RESERVE);
}

/**
 * @param {{ parent: HTMLElement, before?: Node | null, onGo: (section: "cases" | "personas" | "world" | "objects") => void }} args `parent` is where the switch floats (the app shell: it centres on the window like the view tabs, not on the view); `before` puts it in the tab order right after the top bar
 */
export function createViewSwitch({ parent, before = null, onGo }) {
  let current = "cases";
  /** @type {Record<string, HTMLElement>} */
  const tabs = {};
  /** @type {Record<string, HTMLElement>} */
  const countEls = {};
  const roving = !("focusGroup" in HTMLElement.prototype);

  const barEl = h(
    "div",
    { class: "uc-view-switch", id: "uc-view-switch", role: "tablist", "aria-label": "Use Cases views", focusgroup: "tablist inline nomemory" },
    VIEWS.map((view) => {
      const countEl = h("span", { class: "uc-view-tab-count" }, "0");
      const tab = h(
        "button",
        { type: "button", class: "uc-view-tab", role: "tab", id: `uc-view-tab-${view.id}`, "aria-selected": "false", dataset: { view: view.id }, onClick: () => select(view.id) },
        icon(view.icon),
        h("span", { class: "uc-view-tab-label" }, view.label),
        countEl,
      );
      tabs[view.id] = tab;
      countEls[view.id] = countEl;
      return tab;
    }),
  );
  const el = h("div", { class: "uc-view-switch-anchor", id: "uc-view-switch-anchor", hidden: true }, barEl);
  parent.insertBefore(el, before);

  // CHR-1365 — compact: the selected view keeps icon, label and count, the others are their icon alone (name and count in the tooltip and the accessible name). Measured with every label, again on a change of counts or window width.
  function layout() {
    if (el.hidden) return;
    barEl.classList.remove("is-compact");
    const full = barEl.getBoundingClientRect().width;
    const compact = switchNeedsCompact(full, parent.clientWidth || window.innerWidth);
    barEl.classList.toggle("is-compact", compact);
    for (const view of VIEWS) {
      const tab = tabs[view.id];
      // A tab that is its icon alone gets the shared tooltip with its name and count.
      if (compact && tab.getAttribute("aria-selected") !== "true") tab.dataset.tooltip = tab.getAttribute("aria-label") ?? view.label;
      else delete tab.dataset.tooltip;
    }
  }
  window.addEventListener("resize", layout);
  document.fonts?.ready?.then(layout); // the icon font changes the widths once loaded

  function select(id) {
    if (id === current) return; // the selected tab does nothing
    onGo(id);
  }

  if (roving) {
    barEl.addEventListener("keydown", (evt) => {
      const order = VIEWS.map((v) => tabs[v.id]);
      const index = order.indexOf(/** @type {HTMLElement} */ (evt.target));
      if (index === -1 || evt.ctrlKey || evt.metaKey || evt.altKey) return;
      const next = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: order.length - 1 }[evt.key];
      if (next === undefined) return;
      evt.preventDefault();
      order[(next + order.length) % order.length].focus();
    });
  }

  return {
    el,
    tabs,
    /** @param {boolean} shown the Use Cases tab is on screen */
    setShown(shown) {
      el.hidden = !shown;
      layout();
    },
    /** @param {{ section: string, counts: Record<string, number> }} state */
    update({ section, counts }) {
      current = section;
      for (const view of VIEWS) {
        const selected = view.id === section;
        const count = counts[view.id] ?? 0;
        tabs[view.id].setAttribute("aria-selected", String(selected));
        tabs[view.id].toggleAttribute("focusgroupstart", selected); // the one tab stop is the selected tab (guide `tabs`: `nomemory` + `focusgroupstart`)
        if (roving) tabs[view.id].tabIndex = selected ? 0 : -1; // one tab stop (a browser with focusgroup keeps the tab stop and the arrow keys itself; a tabindex of ours would stop them)
        tabs[view.id].setAttribute("aria-label", `${view.label}, ${count}`);
        countEls[view.id].textContent = formatCount(count);
      }
      layout();
    },
  };
}
