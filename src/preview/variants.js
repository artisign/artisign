// CHR-732 — the screen view's variant context: a breadcrumb pill floating above the frame (CHR-1267: the variant tree map and its toggle are gone, the nav tree carries the variants). Everything is derived from /api/screens (the stored `variant_of` chain — never the flow arrival path) and /api/flows. The pure functions come first (flowCounts / alsoReachedFrom feed the inspector slice), the DOM wiring (createVariantUI) last.

import { buildScreenTree, createKindIcon } from "./screens.js";
import { canCompare } from "./compare-data.js";
import { icon } from "./icons.js";
import { setRovingTabindex, wireMenu } from "./menu-keys.js";

/** The screen part of a flow ref — "screen" or "screen.node-id". */
export function screenOfRef(ref) {
  const dot = ref.indexOf(".");
  return dot === -1 ? ref : ref.slice(0, dot);
}

/**
 * The variant cluster context of `name`, or null for a plain screen (no
 * parent, no variants) or an unknown name. A dangling parent never reaches
 * here — buildScreenTree already treats it as a root.
 * @param {ReturnType<typeof buildScreenTree>} tree
 * @param {string | null} name
 */
export function variantContext(tree, name) {
  const node = name ? tree.nodes.get(name) : undefined;
  if (!node || (!node.parent && node.children.length === 0)) return null;
  const chain = [];
  for (let n = node; n; n = n.parent) chain.unshift(n);
  return {
    node,
    chain,
    root: chain[0],
    parent: node.parent,
    kind: node.screen.variant_kind,
    /** 1-based: the number of crumbs, so a direct variant of the root is depth 2. */
    depth: chain.length,
    children: node.children,
    siblings: node.parent ? node.parent.children.filter((c) => c !== node) : [],
  };
}

/**
 * Distinct screens with a flow edge into `name` (screen- or node-targeted),
 * in first-seen order. Excludes `name` itself and its variant_of parent —
 * the "home" is already the breadcrumb.
 * @param {{ from: string, to: string }[]} flows
 * @param {string} name
 * @param {string | null} parentName
 * @returns {string[]}
 */
export function alsoReachedFrom(flows, name, parentName) {
  const sources = [];
  for (const flow of flows) {
    if (screenOfRef(flow.to) !== name) continue;
    const from = screenOfRef(flow.from);
    if (from === name || from === parentName || sources.includes(from)) continue;
    sources.push(from);
  }
  return sources;
}

/** Edge counts into / out of `name`, self-loops excluded. */
export function flowCounts(flows, name) {
  let into = 0;
  let out = 0;
  for (const flow of flows) {
    const from = screenOfRef(flow.from);
    const to = screenOfRef(flow.to);
    if (from === to) continue;
    if (to === name) into += 1;
    if (from === name) out += 1;
  }
  return { in: into, out };
}

/** The stages of the breadcrumb pill, widest first (CHR-1365): all named, then ancestors icon-only with one kind+depth chip, then ancestors folded into a path crumb. */
export const STAGES = /** @type {const} */ (["wide", "medium", "narrow"]);

/** The open-crumb key of the path crumb (the folded ancestors); no screen is ever named like this. */
const PATH_KEY = "@path";

/**
 * The first stage whose required width fits the free width: wide, else medium, else narrow (which is the last resort and always wins). An unknown free width (no `--bar-max` yet) or an unmeasured stage (width 0: the bar is not laid out) keeps the widest stage.
 * @param {{ wide?: number, medium?: number }} required measured widths of the stages that were measured
 * @param {number} free the free width in px (Infinity while unknown)
 * @returns {"wide" | "medium" | "narrow"}
 */
export function pickStage(required, free) {
  if (!Number.isFinite(free)) return "wide";
  for (const stage of /** @type {const} */ (["wide", "medium"])) {
    const width = required[stage] ?? 0;
    if (width <= 0) return "wide";
    if (width <= free) return stage;
  }
  return "narrow";
}

/**
 * What the pill shows as ancestors in a stage. Narrow folds every ancestor into one path crumb; otherwise at most the root and the parent stay as crumbs and whatever lies between them is folded (root › … › parent › current).
 * @param {{ node: object }[]} chain root … current
 * @param {"wide" | "medium" | "narrow"} stage
 * @returns {({ node: object } | { path: object[] })[]} the items before the current crumb
 */
export function ancestorItems(chain, stage) {
  const ancestors = chain.slice(0, -1);
  if (ancestors.length === 0) return [];
  if (stage === "narrow") return [{ path: ancestors }];
  if (ancestors.length <= 2) return ancestors.map((node) => ({ node }));
  return [{ node: ancestors[0] }, { path: ancestors.slice(1, -1) }, { node: ancestors[ancestors.length - 1] }];
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(className, text, onClick) {
  const b = el("button", className, text);
  b.type = "button";
  b.addEventListener("click", onClick);
  return b;
}

/**
 * @param {{
 *   barEl: HTMLElement,
 *   onSelect: (screen: string) => void,
 *   compare?: {
 *     state: () => { on: boolean, selected: string[], cap: number },
 *     onMode: (on: boolean) => void,
 *     onPick: (screen: string) => void,
 *   },
 * }} els CHR-738 — `compare` adds the Single | Compare toggle to the bar and a
 *   checkbox per popover row while compare is on; without it the bar is as before.
 * @returns {{
 *   update: (screens: object[], flows: object[], currentScreen: string | null) => boolean,
 *   openPopover: (screen: string) => void,
 * }}
 *   `update` re-renders the bar and returns whether it is showing,
 *   so the caller can re-fit the canvas when that changes. `openPopover` opens
 *   the variants popover of one crumb (the compare chip row's "add" chip).
 */
export function createVariantUI({ barEl, onSelect, compare }) {
  let openCrumb = null;
  let last = { screens: [], flows: [], currentScreen: null };
  // Where keyboard focus goes after the next render instead of the element
  // that had it: the popover's first row on open, the crumb's toggle on close.
  let focusNext = null;
  // CHR-1365 — the stage the bar is drawn in, chosen by fit. `widths` caches the measured required width per stage until the data changes; `lastFree` is the free width the stage was chosen for; `incomplete` marks a choice made without a known free width or a laid-out bar, which the next `refit` redoes.
  let stage = "wide";
  let widths = {};
  let lastFree = Number.NaN;
  let incomplete = false;
  let lastCtx = null;

  const rerender = () => render(last.screens, last.flows, last.currentScreen, true);
  const go = (name) => {
    openCrumb = null;
    onSelect(name);
  };

  document.addEventListener("click", (evt) => {
    if (openCrumb && !evt.target.closest?.(".crumb-group, .variant-pop")) {
      openCrumb = null;
      rerender();
    }
  });
  document.addEventListener("keydown", (evt) => {
    if (evt.key === "Escape" && openCrumb) {
      // Closing the popover is this Escape's whole job — app.js's
      // inspect-mode Escape (registered later) must not also fire.
      evt.stopImmediatePropagation();
      focusNext = { cls: openCrumb === PATH_KEY ? "crumb" : "crumb-toggle", screen: openCrumb };
      openCrumb = null;
      rerender();
    }
  });

  /** A render replaces every control, so focus is remembered by role + screen and put back. */
  function focusKey() {
    const active = document.activeElement;
    if (!active || !barEl.contains(active)) return null;
    return { cls: active.classList[0], screen: active.dataset.screen ?? active.closest("[data-screen]")?.dataset.screen };
  }

  function restoreFocus(key) {
    if (!key) return;
    for (const candidate of barEl.querySelectorAll(`.${key.cls}`)) {
      const screen = candidate.dataset.screen ?? candidate.closest("[data-screen]")?.dataset.screen;
      if (screen === key.screen) {
        candidate.focus();
        return;
      }
    }
  }

  /** The popover row plus, while compare is on, its checkbox as a sibling (a button can't hold one). */
  function popoverEntry(name, current) {
    const row = popoverRow(name, current);
    const state = compare?.state();
    if (!state?.on) return row;
    const picked = state.selected.includes(name);
    const box = document.createElement("input");
    box.type = "checkbox";
    box.className = "variant-pop-check";
    box.dataset.screen = name;
    box.checked = picked;
    box.disabled = !picked && state.selected.length >= state.cap;
    box.setAttribute("aria-label", `Compare ${name}`);
    box.setAttribute("role", "menuitemcheckbox");
    box.addEventListener("change", () => compare.onPick(name));
    const wrap = el("div", "variant-pop-entry");
    wrap.setAttribute("role", "none");
    wrap.append(box, row);
    return wrap;
  }

  function popoverRow(name, current) {
    const row = button("variant-pop-row chrome-menu-item", "", () => go(name));
    row.setAttribute("role", "menuitem");
    row.dataset.screen = name;
    const kind = last.tree.nodes.get(name)?.screen.variant_kind;
    const kindIcon = createKindIcon(kind);
    if (kindIcon) row.appendChild(kindIcon);
    row.appendChild(el("span", "variant-pop-name", name));
    if (name === current) {
      row.classList.add("current", "is-current");
      row.appendChild(el("span", "variant-pop-current chrome-menu-hint", "current"));
    }
    row.dataset.tooltip = name;
    return row;
  }

  /** CHR-1365 — the narrow stage moves the kind and depth chips (or a root's variant count) into the current crumb's popover, as its first row. */
  function popoverMeta(ctx) {
    const meta = el("div", "variant-pop-meta");
    meta.setAttribute("role", "presentation");
    if (ctx.parent) {
      if (ctx.kind) meta.appendChild(el("span", `variant-chip variant-chip-${ctx.kind} chrome-chip`, ctx.kind));
      meta.appendChild(el("span", "variant-chip chrome-chip", `depth ${ctx.depth}`));
    } else {
      meta.appendChild(el("span", "variant-chip chrome-chip", `${ctx.node.total} variant${ctx.node.total === 1 ? "" : "s"}`));
    }
    const rule = el("div", "variant-pop-rule");
    rule.setAttribute("role", "separator");
    return [meta, rule];
  }

  /** The arrow keys, the roving tab stop and the Tab-out close of a popover, shared by the crumb popovers and the path popover. */
  function wirePopover(pop) {
    // Every control the arrows visit, in DOM order: a compare checkbox, then its row (a disabled checkbox cannot take focus).
    const rows = () => /** @type {HTMLElement[]} */ ([...pop.querySelectorAll(".variant-pop-row, .variant-pop-check:not(:disabled)")]);
    const all = rows();
    setRovingTabindex(all, all.find((row) => row.classList.contains("current")) ?? all[0]);
    wireMenu(pop, rows, {
      // A keyboard Tab out of the popover closes it like an outside click; the focus move has already happened, update() keeps focus on the equivalent control after the rebuild.
      onTabOut: () => {
        if (!openCrumb) return;
        openCrumb = null;
        rerender();
      },
    });
  }

  /** CHR-1365 — the folded ancestors, root first; a click opens that screen. */
  function renderPathPopover(nodes, current) {
    const pop = el("div", "variant-pop chrome-menu");
    pop.setAttribute("role", "menu");
    pop.setAttribute("aria-label", "Path");
    for (const node of nodes) {
      const entry = popoverEntry(node.name, current);
      if (!node.parent) (entry.classList.contains("variant-pop-row") ? entry : entry.querySelector(".variant-pop-row")).prepend(icon("home", "crumb-home"));
      pop.appendChild(entry);
    }
    wirePopover(pop);
    return pop;
  }

  function renderPopover(node, current, ctx) {
    const pop = el("div", "variant-pop chrome-menu");
    // An ARIA menu (CHR-920): rows are menuitems with a roving tab stop, ↑/↓/Home/End move between them, Escape closes (above) and returns focus to the crumb's toggle. The compare checkboxes stay native controls (menuitemcheckbox) reached with Tab.
    pop.setAttribute("role", "menu");
    pop.setAttribute("aria-label", `Variants around ${node.name}`);
    if (ctx && stage === "narrow" && node.name === current) pop.append(...popoverMeta(ctx));
    if (node.children.length > 0) {
      pop.appendChild(popoverLabel(`Inside ${node.name} · ${node.children.length}`));
      for (const child of node.children) pop.appendChild(popoverEntry(child.name, current));
    }
    const siblings = node.parent ? node.parent.children.filter((c) => c !== node) : [];
    if (siblings.length > 0) {
      pop.appendChild(popoverLabel(`Siblings in ${node.parent.name} · ${siblings.length}`));
      for (const sibling of siblings) pop.appendChild(popoverEntry(sibling.name, current));
    }
    const itself = button("variant-pop-row chrome-menu-item variant-pop-itself", `Open ${node.name} itself`, () => go(node.name));
    itself.setAttribute("role", "menuitem");
    if (node.name === current) itself.classList.add("current", "is-current");
    pop.appendChild(itself);
    wirePopover(pop);
    return pop;
  }

  /** A section label inside the menu: presentation only (the menu itself carries the name). */
  function popoverLabel(text) {
    const label = el("h4", "chrome-menu-label chrome-menu-label--caps", text);
    label.setAttribute("role", "presentation");
    return label;
  }

  /** One crumb: its button, its popover toggle and, while open, the popover. `iconOnly` (medium stage) drops the name; the name stays in the accessible name and the tooltip. */
  function renderCrumbGroup(ctx, node, current, iconOnly, measuring) {
    const group = el("span", "crumb-group");
    group.dataset.screen = node.name;
    group.classList.toggle("on", node.name === current);
    group.classList.toggle("open", openCrumb === node.name);
    const crumb = button("crumb", "", () => go(node.name));
    crumb.setAttribute("aria-current", String(node.name === current));
    crumb.dataset.tooltip = node.name;
    if (!node.parent) crumb.appendChild(icon("home", "crumb-home"));
    else {
      const kindIcon = createKindIcon(node.screen.variant_kind);
      if (kindIcon) crumb.appendChild(kindIcon);
    }
    if (iconOnly) {
      crumb.classList.add("crumb--icon");
      crumb.setAttribute("aria-label", node.name);
    } else {
      const name = el("span", "crumb-name");
      // Long names truncate from the left (the distinguishing suffix stays);
      // <bdi> keeps the characters in reading order under direction: rtl.
      const text = document.createElement("bdi");
      text.textContent = node.name;
      name.appendChild(text);
      crumb.appendChild(name);
    }
    const toggle = button("crumb-toggle", "", (evt) => {
      evt.stopPropagation();
      openCrumb = openCrumb === node.name ? null : node.name;
      focusNext = openCrumb ? { cls: "variant-pop-row", screen: null } : { cls: "crumb-toggle", screen: node.name };
      rerender();
    });
    toggle.appendChild(icon("expand_more"));
    toggle.setAttribute("aria-expanded", String(openCrumb === node.name));
    toggle.setAttribute("aria-label", `Variants around ${node.name}`);
    group.append(crumb, toggle);
    if (!measuring && openCrumb === node.name) group.appendChild(renderPopover(node, current, ctx));
    return group;
  }

  /** CHR-1365 — the path crumb: the folded ancestors behind one button that opens a list of them (root first). */
  function renderPathGroup(nodes, current, measuring) {
    const group = el("span", "crumb-group crumb-group--path");
    group.dataset.screen = PATH_KEY;
    group.classList.toggle("open", openCrumb === PATH_KEY);
    const names = nodes.map((n) => n.name);
    const crumb = button("crumb crumb-path", "", (evt) => {
      evt.stopPropagation();
      openCrumb = openCrumb === PATH_KEY ? null : PATH_KEY;
      focusNext = openCrumb ? { cls: "variant-pop-row", screen: null } : { cls: "crumb", screen: PATH_KEY };
      rerender();
    });
    crumb.append(icon("more_horiz"), icon("expand_more", "crumb-path-more"));
    crumb.setAttribute("aria-haspopup", "menu");
    crumb.setAttribute("aria-expanded", String(openCrumb === PATH_KEY));
    crumb.setAttribute("aria-label", `Path: ${names.join(", ")}`);
    crumb.dataset.tooltip = names.join(" › ");
    group.appendChild(crumb);
    if (!measuring && openCrumb === PATH_KEY) group.appendChild(renderPathPopover(nodes, current));
    return group;
  }

  /** Draws the bar in `forStage`; `measuring` draws it at its natural width without popovers, only to read the width. */
  function renderBar(ctx, current, forStage, measuring = false) {
    stage = forStage;
    barEl.innerHTML = "";
    barEl.dataset.stage = forStage;
    barEl.classList.toggle("is-measuring", measuring);
    const items = [...ancestorItems(ctx.chain, forStage), { node: ctx.node }];
    let hasPath = false;
    items.forEach((item, i) => {
      if (i > 0) barEl.appendChild(icon("chevron_right", "crumb-sep"));
      if (item.path) {
        hasPath = true;
        // A popover that was open on a screen this stage folds away opens on the path crumb instead.
        if (!measuring && openCrumb && item.path.some((n) => n.name === openCrumb)) openCrumb = PATH_KEY;
        barEl.appendChild(renderPathGroup(item.path, current, measuring));
      } else {
        barEl.appendChild(renderCrumbGroup(ctx, item.node, current, forStage === "medium" && item.node !== ctx.node, measuring));
      }
    });
    if (!measuring && openCrumb === PATH_KEY && !hasPath) openCrumb = null;
    barEl.appendChild(el("span", "variant-bar-spacer"));
    if (ctx.parent) {
      if (forStage === "wide") {
        barEl.appendChild(el("span", "variant-chip chrome-chip", `depth ${ctx.depth}`));
        if (ctx.kind) barEl.appendChild(el("span", `variant-chip variant-chip-${ctx.kind} chrome-chip`, ctx.kind));
      } else if (forStage === "medium") {
        barEl.appendChild(renderKindDepthChip(ctx));
      }
      const iconOnly = forStage === "narrow";
      const back = button("variant-back chrome-btn chrome-btn--ghost chrome-btn--compact", "", () => go(ctx.root.name));
      back.prepend(icon("arrow_back"));
      if (iconOnly) {
        back.classList.add("variant-back--icon");
        back.setAttribute("aria-label", `Back to ${ctx.root.name}`);
        back.dataset.tooltip = `Back to ${ctx.root.name}`;
      } else back.append(`Back to ${ctx.root.name}`);
      barEl.appendChild(back);
    } else if (forStage !== "narrow") {
      barEl.appendChild(el("span", "variant-chip chrome-chip", `${ctx.node.total} variant${ctx.node.total === 1 ? "" : "s"}`));
    }
    if (compare) barEl.appendChild(renderModeToggle(current, forStage === "narrow"));
  }

  /** CHR-1365 — medium stage: the kind and the depth in one chip, "Overlay, depth 2" for assistive tech and the tooltip, the kind's icon and the number on screen. */
  function renderKindDepthChip(ctx) {
    const kind = ctx.kind ? ctx.kind.charAt(0).toUpperCase() + ctx.kind.slice(1) : "";
    const chip = el("span", `variant-chip variant-chip-kind-depth chrome-chip${ctx.kind ? ` variant-chip-${ctx.kind}` : ""}`);
    chip.dataset.tooltip = kind ? `${kind}, depth ${ctx.depth}` : `Depth ${ctx.depth}`;
    const kindIcon = ctx.kind ? createKindIcon(ctx.kind) : null;
    if (kindIcon) chip.appendChild(kindIcon);
    chip.appendChild(el("span", "visually-hidden", kind ? `${kind}, depth ` : "Depth "));
    chip.appendChild(document.createTextNode(String(ctx.depth)));
    return chip;
  }

  /** CHR-738 — Single | Compare · N; Compare is disabled when the family has nothing to compare. CHR-1365: `iconOnly` (narrow stage) shows the two icons, the labels stay as visually hidden text and tooltips, the pressed state still shows. */
  function renderModeToggle(current, iconOnly = false) {
    const state = compare.state();
    const group = el("span", "compare-seg chrome-seg");
    group.classList.toggle("compare-seg--icons", iconOnly);
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", "Screen view mode");
    const compareLabel = state.on ? `Compare · ${1 + state.selected.length}` : "Compare";
    const segment = (mode, label, glyph, onClick) => {
      const seg = button("compare-seg-button", iconOnly ? "" : label, onClick);
      if (iconOnly) {
        seg.append(icon(glyph), el("span", "visually-hidden", label));
        seg.dataset.tooltip = label;
      }
      seg.dataset.mode = mode;
      seg.setAttribute("aria-pressed", String(mode === "single" ? !state.on : state.on));
      return seg;
    };
    const single = segment("single", "Single", "rectangle", () => state.on && compare.onMode(false));
    const both = segment("compare", compareLabel, "view_column_2", () => !state.on && compare.onMode(true));
    if (!canCompare(last.tree, current)) {
      both.disabled = true;
      both.dataset.tooltip = "No variants to compare";
    }
    group.append(single, both);
    return group;
  }

  /** The free width the bar fits: the `--bar-max` app.js keeps (the space between the left column and the Agent bar), Infinity while it is not set. */
  function freeWidth() {
    const px = parseFloat(barEl.style.getPropertyValue("--bar-max"));
    return Number.isFinite(px) ? px : Number.POSITIVE_INFINITY;
  }

  /** The width a stage needs: the bar at its natural width, the current name at its 64px floor. 0 when the bar is not laid out (hidden view). */
  function requiredWidth(ctx, current, forStage) {
    if (widths[forStage] === undefined) {
      renderBar(ctx, current, forStage, true);
      const width = Math.ceil(barEl.getBoundingClientRect().width);
      if (width <= 0) return 0;
      widths[forStage] = width;
    }
    return widths[forStage];
  }

  /** The stage for the free width: measures wide, then medium, only as far as needed. */
  function chooseStage(ctx, current) {
    const free = freeWidth();
    lastFree = free;
    const required = {};
    let unmeasured = false;
    for (const candidate of /** @type {const} */ (["wide", "medium"])) {
      required[candidate] = requiredWidth(ctx, current, candidate);
      if (required[candidate] <= 0) unmeasured = true;
      if (required[candidate] <= 0 || required[candidate] <= free) break;
    }
    incomplete = unmeasured || !Number.isFinite(free);
    return pickStage(required, free);
  }

  /**
   * CHR-1365 — app.js calls this whenever it has set `--bar-max`: when the free width changed (or the last choice was made blind), the stage is chosen again and the bar redrawn. A repeat call with the same width does nothing.
   */
  function refit() {
    if (!lastCtx || barEl.hidden) return;
    if (freeWidth() === lastFree && !incomplete) return;
    rerender();
  }

  /** The popover aligns with the left edge of the crumb that opened it; one that would cross the bar's right edge shifts left (the bar itself stays inside the free width). */
  function placePopover() {
    const pop = barEl.querySelector(".variant-pop");
    if (!pop) return;
    pop.style.left = "0px";
    const bar = barEl.getBoundingClientRect();
    const box = pop.getBoundingClientRect();
    if (box.width <= 0) return;
    const shift = Math.max(Math.min(0, bar.right - box.right), bar.left - box.left);
    if (shift !== 0) pop.style.left = `${shift}px`;
  }

  function update(screens, flows, currentScreen) {
    return render(screens, flows, currentScreen, false);
  }

  function render(screens, flows, currentScreen, keepWidths) {
    const key = focusNext ?? focusKey();
    focusNext = null;
    if (!keepWidths) widths = {};
    const shown = draw(screens, flows, currentScreen);
    // Opening a popover focuses its tab stop: the current screen's row, else the first.
    if (key?.cls === "variant-pop-row" && key.screen === null) (barEl.querySelector('.variant-pop-row[tabindex="0"]') ?? barEl.querySelector(".variant-pop-row"))?.focus();
    else restoreFocus(key);
    if (shown) placePopover();
    return shown;
  }

  function draw(screens, flows, currentScreen) {
    const tree = buildScreenTree(screens);
    last = { screens, flows, currentScreen, tree };
    const ctx = variantContext(tree, currentScreen);
    if (!ctx) {
      openCrumb = null;
      lastCtx = null;
      barEl.hidden = true;
      barEl.innerHTML = "";
      return false;
    }
    if (openCrumb && openCrumb !== PATH_KEY && !ctx.chain.some((n) => n.name === openCrumb)) openCrumb = null;
    lastCtx = ctx;
    barEl.hidden = false; // measured while shown
    renderBar(ctx, currentScreen, chooseStage(ctx, currentScreen));
    return true;
  }

  /** Opens `screen`'s popover (no-op for a screen that is not in the bar). */
  function openPopover(screen) {
    if (!last.tree?.nodes.has(screen)) return;
    openCrumb = screen;
    focusNext = { cls: "variant-pop-row", screen: null };
    rerender();
  }

  // The icon font changes every width once it is loaded: measure again then.
  document.fonts?.ready?.then(() => {
    if (!lastCtx) return;
    widths = {};
    rerender();
  });

  return { update, openPopover, refit };
}
