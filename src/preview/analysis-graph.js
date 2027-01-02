// CHR-1226 — the graph (designs `analysis-graph`, `analysis-graph-overview`): one use case or screen with what is next to it,
// or the top-level groups. It draws `part=graph` through analysis-graph-data.js and computes no finding of its own; the focus
// and the overview live in the route, so the view asks for a new one (`onNavigate`) and shows it at once.

import { h, icon, fill } from "./usecases-dom.js";
import { focusGraph, overviewGraph, searchNodes, startFocus } from "./analysis-graph-data.js";
import { basis, caseTarget, createPopover, keepFocus, openFinding, pageHeader, placeChip, plural, severityIcon, warningLine } from "./analysis-view-parts.js";

const SVG = "http://www.w3.org/2000/svg";
const NARROW = 900;
/** The room a line label takes, and the room beside the vertical lines of a gutter. */
const LABEL_W = 170;
const LABEL_H = 22;
const GUTTER_PAD = 16;
const SIZE = { focus: [260, 84], case: [210, 56], screen: [200, 44], more: [130, 36], group: [220, 96] };
const ZOOM_STEPS = [0.5, 0.67, 0.8, 1, 1.25, 1.5];
const KIND_LABELS = { provides: "Data", uses: "Screens", flow: "Flows" };
const SIDES = [
  ["upstream", "upstream", "Needs data from"],
  ["downstream", "downstream", "Provides data to"],
  ["screens", "screen", "Uses the screens"],
  ["sharing", "sharing", "Shares a screen with it"],
];
const SCREEN_SIDES = { upstream: "Comes from", downstream: "Goes to", screens: "Screens", sharing: "Used by" };

const isCase = (ref) => ref.startsWith("use_case:");
const nameOf = (ref) => ref.slice(ref.indexOf(":") + 1);

function svg(tag, attrs) {
  const el = document.createElementNS(SVG, tag);
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, String(value));
  return el;
}

/** Where a line leaves or reaches a box, by side. */
const port = (box, side) =>
  ({
    left: [box.x, box.y + box.h / 2],
    right: [box.x + box.w, box.y + box.h / 2],
    top: [box.x + box.w / 2, box.y],
    bottom: [box.x + box.w / 2, box.y + box.h],
  })[side];

/** A curve between two boxes and its middle, horizontal when they stand beside each other. */
function curve(a, b, { upright = false, t = 0.5 } = {}) {
  const beside = a.x + a.w <= b.x || b.x + b.w <= a.x;
  const stacked = a.y + a.h <= b.y || b.y + b.h <= a.y;
  const vertical = stacked && (upright || !beside);
  const [from, to] = vertical ? (a.y < b.y ? ["bottom", "top"] : ["top", "bottom"]) : a.x < b.x ? ["right", "left"] : ["left", "right"];
  const [x1, y1] = port(a, from);
  const [x2, y2] = port(b, to);
  const mid = vertical ? [x1, (y1 + y2) / 2, x2, (y1 + y2) / 2] : [(x1 + x2) / 2, y1, (x1 + x2) / 2, y2];
  const points = [[x1, y1], [mid[0], mid[1]], [mid[2], mid[3]], [x2, y2]];
  const weights = [(1 - t) ** 3, 3 * t * (1 - t) ** 2, 3 * t ** 2 * (1 - t), t ** 3];
  const at = [0, 1].map((axis) => points.reduce((sum, point, i) => sum + point[axis] * weights[i], 0));
  return { d: `M ${x1} ${y1} C ${mid[0]} ${mid[1]}, ${mid[2]} ${mid[3]}, ${x2} ${y2}`, at };
}

/**
 * @param {{ el: HTMLElement, onGo: (target: Record<string, any>) => void, onFilter: (filters: Record<string, any>) => void,
 *   onNavigate?: (filters: { focus?: string, view?: "overview" }, options?: { replace: boolean }) => void, labels?: Record<string, string> }} options
 */
export function createGraphView({ el, onGo, onFilter, onNavigate = () => {} }) {
  const root = h("div", { class: "an-page an-page--graph" });
  el.append(root);
  const popover = createPopover(root);
  const kinds = { focus: new Set(["provides", "uses", "flow"]), overview: new Set(["provides", "uses"]) };
  let mode = "focus";
  let wanted = null; // the focus the route names
  let focusRef = null;
  let lastFocus = null;
  let roving = null;
  let zoom = 1;
  let centred = null; // the focus the canvas was last scrolled to
  let narrow = false;
  let data = null;
  let findings = null;
  let boxes = new Map(); // node key → its box on the stage

  // The header stays across redraws, so typing in the search field survives a live update.
  const search = h("input", { type: "search", class: "chrome-field an-graph-search-input", placeholder: "Find a use case or screen", "aria-label": "Find a use case or screen", autocomplete: "off", dataset: { graphSearch: "", focus: "search" } });
  const results = h("ul", { class: "an-search-results", hidden: true });
  const head = h("div", { class: "an-page-top" });
  const stage = h("div", { class: "an-graph-stage" });
  const sizer = h("div", { class: "an-graph-sizer" }, stage);
  const note = h("p", { class: "an-graph-note", hidden: true });
  const canvas = h("div", { class: "an-graph-canvas", dataset: { scroll: "" } }, note, sizer);
  const lists = h("div", { class: "an-graph-lists" });
  const zoomBar = h("div", { class: "an-zoom", role: "group", "aria-label": "Zoom" });
  const searchBox = h("div", { class: "an-graph-search" }, icon("search"), search, results);
  root.append(head, canvas, lists, zoomBar);

  const observer = new ResizeObserver(([entry]) => {
    const next = (entry?.contentRect.width ?? root.clientWidth) < NARROW;
    if (next === narrow) return;
    narrow = next;
    if (data) keepFocus(root, draw);
  });
  observer.observe(root);

  search.addEventListener("input", () => drawResults());
  search.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !search.value) return;
    event.preventDefault();
    search.value = "";
    drawResults();
  });

  const titleOf = (ref) => data.titles[ref] ?? data.nodes.find((n) => n.ref === ref)?.title ?? nameOf(ref);
  const groupOf = (ref) => data.groups[nameOf(ref)] ?? "";

  function drawResults() {
    const text = search.value.trim();
    const found = text && data ? searchNodes(data, text) : [];
    results.hidden = !found.length;
    fill(
      results,
      found.map((n) =>
        h(
          "li",
          null,
          h(
            "button",
            {
              type: "button",
              class: "an-search-result",
              dataset: { searchResult: n.ref },
              onClick: () => {
                search.value = "";
                drawResults();
                focus(n.ref);
              },
            },
            icon(isCase(n.ref) ? "list_alt" : "web_asset"),
            n.title,
          ),
        ),
      ),
    );
  }

  /** Redraws with a short move of the nodes where the browser can. */
  function transition(change) {
    const still = root.ownerDocument.defaultView.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (!still && root.ownerDocument.startViewTransition) root.ownerDocument.startViewTransition(change);
    else change();
  }

  function focus(ref) {
    popover.close(false);
    mode = "focus";
    wanted = ref;
    onNavigate({ focus: ref });
    transition(() => {
      draw();
      stage.querySelector('[data-role="focus"]')?.focus({ preventScroll: true });
    });
  }

  function setMode(next) {
    if (next === mode) return;
    popover.close(false);
    mode = next;
    centred = null;
    canvas.scrollLeft = 0;
    if (next === "overview") onNavigate({ view: "overview" });
    else {
      wanted = lastFocus;
      onNavigate(lastFocus ? { focus: lastFocus } : {});
    }
    keepFocus(root, draw);
  }

  const open = (ref) => onGo(isCase(ref) ? caseTarget(ref) : { view: "screens", screen: nameOf(ref) });

  function drawHeader(sentence) {
    const modeButton = (id, label) =>
      h("button", { type: "button", class: "an-segment", "aria-pressed": String(mode === id), dataset: { graphMode: id, focus: `mode|${id}` }, onClick: () => setMode(id) }, label);
    const kindToggle = (kind) => {
      const on = kinds[mode].has(kind);
      return h(
        "button",
        {
          type: "button",
          class: "an-toggle an-kind",
          "aria-pressed": String(on),
          // The groups carry data and shared screens only: there is no flow between two groups to show.
          disabled: mode === "overview" && kind === "flow",
          dataset: { graphKind: kind, focus: `kind|${kind}` },
          onClick: () => {
            if (!kinds[mode].delete(kind)) kinds[mode].add(kind);
            keepFocus(root, draw);
          },
        },
        icon(on ? "check_box" : "check_box_outline_blank"),
        KIND_LABELS[kind],
      );
    };
    const header = pageHeader("Graph", sentence, h("div", { class: "an-segmented", role: "group", "aria-label": "Graph of" }, modeButton("focus", "One use case"), modeButton("overview", "All groups")), basis("Computed"));
    const tools = h("div", { class: "an-graph-tools" }, searchBox, Object.keys(KIND_LABELS).map(kindToggle));
    header.append(tools);
    fill(head, header, warningLine(findings));
  }

  /* ---- The stage ---- */

  /** Places a box on the stage; returns the element with its position set. */
  function place(key, element, box) {
    boxes.set(key, box);
    element.style.left = `${box.x}px`;
    element.style.top = `${box.y}px`;
    element.style.width = `${box.w}px`;
    element.style.minHeight = `${box.h}px`;
    return element;
  }

  function finishStage(elements, lines, labels) {
    const spots = labels.map((l) => [parseFloat(l.style.left), parseFloat(l.style.top)]);
    const width = Math.max(0, ...[...boxes.values()].map((b) => b.x + b.w), ...spots.map(([x]) => x + LABEL_W / 2)) + 24;
    const height = Math.max(0, ...[...boxes.values()].map((b) => b.y + b.h), ...lines.map((l) => l.bottom ?? 0), ...spots.map(([, y]) => y + LABEL_H / 2)) + 40;
    const drawing = svg("svg", { class: "an-graph-lines", width, height, "aria-hidden": "true" });
    const defs = svg("defs", {});
    for (const kind of ["provides", "flow", "missing"]) {
      const marker = svg("marker", { id: `an-arrow-${kind}`, viewBox: "0 0 10 10", refX: 9, refY: 5, markerWidth: 8, markerHeight: 8, markerUnits: "userSpaceOnUse", orient: "auto-start-reverse" });
      marker.append(svg("path", { d: "M 0 0 L 10 5 L 0 10 z", class: `an-arrow an-arrow--${kind}` }));
      defs.append(marker);
    }
    drawing.append(defs);
    for (const line of lines) {
      const path = svg("path", { d: line.d, class: `an-line-path an-line-path--${line.style ?? line.kind}` });
      path.dataset.graphLine = "";
      Object.assign(path.dataset, { from: line.from, to: line.to, kind: line.kind });
      if (line.width) path.style.strokeWidth = `${line.width}px`;
      if (line.arrow) path.setAttribute("marker-end", `url(#an-arrow-${line.arrow})`);
      drawing.append(path);
    }
    stage.style.width = `${width}px`;
    stage.style.height = `${height}px`;
    fill(stage, drawing, elements, labels);
    applyZoom();
  }

  function applyZoom() {
    stage.style.transform = `scale(${zoom})`;
    sizer.style.width = `${parseFloat(stage.style.width) * zoom}px`;
    sizer.style.height = `${parseFloat(stage.style.height) * zoom}px`;
  }

  function drawZoom() {
    const step = (direction) => {
      const next = direction > 0 ? ZOOM_STEPS.find((z) => z > zoom + 0.001) : [...ZOOM_STEPS].reverse().find((z) => z < zoom - 0.001);
      if (next) setZoom(next);
    };
    const button = (label, iconName, onClick, text) =>
      h("button", { type: "button", class: "chrome-icon-btn", "aria-label": label, dataset: { focus: `zoom|${label}` }, onClick }, icon(iconName), text);
    fill(
      zoomBar,
      button("Zoom out", "remove", () => step(-1)),
      h("span", { class: "an-zoom-value" }, `${Math.round(zoom * 100)}%`),
      button("Zoom in", "add", () => step(1)),
      h("button", { type: "button", class: "an-zoom-fit", dataset: { focus: "zoom|fit" }, onClick: () => setZoom(fitZoom()) }, icon("fit_screen"), "Fit"),
    );
  }

  function fitZoom() {
    const width = parseFloat(stage.style.width);
    const height = parseFloat(stage.style.height);
    if (!width || !height || !canvas.clientWidth) return 1;
    return Math.max(0.25, Math.min(1, canvas.clientWidth / width, canvas.clientHeight / height));
  }

  function setZoom(next) {
    zoom = next;
    applyZoom();
    keepFocus(root, drawZoom);
  }

  /* ---- Nodes, the one tab stop and the arrows ---- */

  function nodeButton(key, role, onClick, ...content) {
    return h(
      "button",
      {
        type: "button",
        class: `an-graph-node an-graph-node--${role}`,
        tabindex: "-1",
        dataset: { graphNode: key, role, focus: `node|${key}` },
        style: { "view-transition-name": `an-node-${key.replace(/[^a-zA-Z0-9-]/g, "_") || "no-group"}` },
        onClick,
      },
      content,
    );
  }

  function applyRoving() {
    const nodes = [...stage.querySelectorAll("[data-graph-node]")];
    const target = nodes.find((n) => n.dataset.graphNode === roving) ?? nodes.find((n) => n.dataset.role === "focus") ?? nodes[0];
    if (target) target.tabIndex = 0;
  }

  const centre = (box) => [box.x + box.w / 2, box.y + box.h / 2];

  /** The nearest node that way: distance along the arrow counts once, distance across it three times. */
  function nearest(from, key) {
    const [dx, dy] = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[key];
    const [x, y] = centre(boxes.get(from));
    let best = null;
    let score = Infinity;
    for (const node of stage.querySelectorAll("[data-graph-node]")) {
      if (node.dataset.graphNode === from) continue;
      const [nx, ny] = centre(boxes.get(node.dataset.graphNode));
      const along = (nx - x) * dx + (ny - y) * dy;
      if (along <= 0) continue;
      const across = Math.abs((nx - x) * dy) + Math.abs((ny - y) * dx);
      if (along + 3 * across < score) {
        score = along + 3 * across;
        best = node;
      }
    }
    return best;
  }

  stage.addEventListener("focusin", (event) => {
    const key = event.target.dataset?.graphNode;
    if (key === undefined) return;
    for (const other of stage.querySelectorAll('[data-graph-node][tabindex="0"]')) other.tabIndex = -1;
    event.target.tabIndex = 0;
    roving = key;
  });

  stage.addEventListener("keydown", (event) => {
    const key = event.target.dataset?.graphNode;
    if (key === undefined) return;
    if (event.key.toLowerCase() === "o" && !event.ctrlKey && !event.metaKey && !event.altKey && mode === "focus") {
      event.preventDefault();
      open(key);
      return;
    }
    if (!event.key.startsWith("Arrow")) return;
    event.preventDefault();
    const next = nearest(key, event.key);
    if (!next) return;
    next.focus();
    next.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  });

  /* ---- One use case or screen ---- */

  function secondLine(ref, isFocus) {
    const group = groupOf(ref);
    const open = findings.open_by_use_case?.[nameOf(ref)] ?? 0;
    const parts = [group, open ? plural(open, isFocus ? "open finding" : "finding") : ""].filter(Boolean);
    return parts.join(", ");
  }

  function screenLine(ref, focus) {
    const users = new Set(data.edges.filter((e) => e.kind === "uses" && e.to === ref && e.from !== focus).map((e) => e.from));
    const deadEnd = openFinding(findings, (f) => f.check === "flow.dead_end" && f.refs.includes(ref));
    // "only here" speaks of the focused use case; beside a screen in focus a screen nobody uses is in no use case.
    const used = isCase(focus)
      ? users.size ? `in ${plural(users.size, "other use case")}` : "only here"
      : users.size ? `in ${plural(users.size, "use case")}` : "in no use case";
    return deadEnd ? `${used}, no way out` : used;
  }

  function caseOrScreen(ref, role, onClick) {
    const title = isCase(ref) ? titleOf(ref) : nameOf(ref);
    const line = isCase(ref) ? secondLine(ref, role === "focus") : screenLine(ref, focusRef);
    return nodeButton(
      ref,
      role,
      onClick,
      !isCase(ref) && icon("web_asset"),
      h("span", { class: "an-node-text" }, h("span", { class: isCase(ref) ? "an-node-title" : "an-node-title an-node-screen" }, title), h("span", { class: "an-node-line" }, line)),
    );
  }

  function moreButton(group, refs, label, key = "more") {
    return h(
      "button",
      {
        type: "button",
        class: "an-graph-more",
        dataset: { graphMore: group, focus: `${key}|${group}` },
        onClick: (event) =>
          popover.open(
            event.currentTarget,
            label,
            refs.map((ref) => placeChip(ref, titleOf(ref), () => focus(ref), isCase(ref) ? "list_alt" : "web_asset")),
          ),
      },
      `${refs.length} more`,
    );
  }

  /** The missing flows between two screens that are drawn, each between the families of its screens, one per pair. */
  function missingFlows(shown) {
    const family = (ref) => data.families?.[ref] ?? ref;
    const pairs = new Map();
    for (const finding of findings.findings) {
      if (finding.acknowledged || finding.check !== "flow.missing_edge") continue;
      const [from, to] = finding.refs.map(family);
      if (from !== to && shown.has(from) && shown.has(to) && !pairs.has(`${from}|${to}`)) pairs.set(`${from}|${to}`, { from, to, finding });
    }
    return [...pairs.values()];
  }

  /** The titles of an edge's objects, in their order. */
  const objectTitles = (objects = []) => objects.map((id) => titleOf(`data_object:${id}`)).sort((a, b) => a.localeCompare(b));
  const objectsText = (titles) => (titles.length === 1 ? titles[0] : `${titles.length} objects`);

  function label(edge, at, content, onClick, title) {
    const element = h(
      onClick ? "button" : "span",
      {
        type: onClick ? "button" : null,
        class: `an-link-label an-link-label--${edge.kind}`,
        dataset: { graphEdge: "", from: edge.from, to: edge.to, kind: edge.kind, focus: onClick ? `edge|${edge.from}|${edge.to}` : undefined },
        onClick,
      },
      content,
    );
    element.style.left = `${at[0]}px`;
    element.style.top = `${at[1]}px`;
    if (title) element.title = title; // set directly: `h` would turn it into the shared tooltip
    return element;
  }

  /** Where a label can stand: at `at`, else the nearest place above, below or beside that covers no box and no label. */
  function freeSpot(at, taken) {
    const hits = ([x, y]) =>
      [...boxes.values()].some((b) => x - LABEL_W / 2 < b.x + b.w && b.x < x + LABEL_W / 2 && y - LABEL_H / 2 < b.y + b.h && b.y < y + LABEL_H / 2) ||
      taken.some(([tx, ty]) => Math.abs(x - tx) < LABEL_W && Math.abs(y - ty) < LABEL_H);
    for (let ring = 0; ring < 100; ring++) {
      for (const [dx, dy] of [[0, ring], [0, -ring], [ring, 0], [-ring, 0]]) {
        const spot = [at[0] + dx * 24, at[1] + dy * 24];
        if (spot[0] >= LABEL_W / 2 && spot[1] >= LABEL_H / 2 && !hits(spot)) return spot;
      }
    }
    return at;
  }

  /**
   * The line between the focus and a neighbour beside it, level at the neighbour, where its label stands.
   * `shift` sets the two lines of a neighbour linked both ways apart.
   */
  function sideways(edge, { focusBox, box, incoming, shift }) {
    const left = box.x < focusBox.x;
    const way = left ? 1 : -1;
    const near = [left ? box.x + box.w : box.x, box.y + box.h / 2 + shift * 14];
    const far = [left ? focusBox.x : focusBox.x + focusBox.w, focusBox.y + focusBox.h / 2 + shift * 10];
    const mid = near[0] + way * (LABEL_W / 2 + 12);
    const out = `C ${mid + way * 50} ${near[1]}, ${far[0] - way * 50} ${far[1]}, ${far[0]} ${far[1]}`;
    const back = `C ${far[0] - way * 50} ${far[1]}, ${mid + way * 50} ${near[1]}, ${mid} ${near[1]}`;
    const d = incoming ? `M ${near[0]} ${near[1]} H ${mid} ${out}` : `M ${far[0]} ${far[1]} ${back} H ${near[0]}`;
    return { d, at: [mid, near[1]] };
  }

  function drawFocus() {
    const view = focusGraph(data, focusRef, { kinds: kinds.focus });
    const screenFocus = !isCase(focusRef);
    const [nw, nh] = SIZE.case;
    const step = nh + 26;
    const count = (side) => view[side].length + (view.more[side].length ? 1 : 0);
    const rowsBeside = Math.max(count("upstream"), count("downstream"), 1);
    const besideHeight = rowsBeside * step;
    const columnX = { upstream: 0, downstream: 2 * nw + 440 };
    const centreX = columnX.downstream / 2 + nw / 2;
    const elements = [];
    const caption = (text, x, y) => {
      const p = h("p", { class: "an-graph-caption" }, text);
      p.style.left = `${x}px`;
      p.style.top = `${y}px`;
      elements.push(p);
    };
    const [fw, fh] = SIZE.focus;
    elements.push(place(focusRef, caseOrScreen(focusRef, "focus", () => open(focusRef)), { x: centreX - fw / 2, y: 28 + Math.max(0, (besideHeight - step) / 2), w: fw, h: fh }));

    const below = 28 + Math.max(besideHeight, fh) + 80;
    let rowY = below;
    for (const [side, role, text] of SIDES) {
      const shown = view[side];
      if (!shown.length) continue;
      const captionText = screenFocus ? SCREEN_SIDES[side] : text;
      const beside = side === "upstream" || side === "downstream";
      const [w, height] = role === "screen" || (screenFocus && beside) ? SIZE.screen : SIZE.case;
      const total = shown.length + (view.more[side].length ? 1 : 0);
      const gap = 30;
      const boxAt = (i) =>
        beside
          ? { x: columnX[side], y: 28 + i * step, w, h: height }
          : { x: centreX - (total * (w + gap) - gap) / 2 + i * (w + gap), y: rowY, w, h: height };
      caption(captionText, boxAt(0).x, boxAt(0).y - 22);
      shown.forEach((n, i) => elements.push(place(n.ref, caseOrScreen(n.ref, role, () => focus(n.ref)), boxAt(i))));
      if (view.more[side].length) {
        const box = { ...boxAt(shown.length), w: SIZE.more[0], h: SIZE.more[1] };
        elements.push(place(`more|${side}`, moreButton(side, view.more[side], captionText), box));
      }
      if (!beside) rowY += 150;
    }
    // A row wider than the stage would start left of it: everything moves right.
    const shift = Math.max(0, -Math.min(...[...boxes.values()].map((b) => b.x)));
    if (shift) {
      for (const box of boxes.values()) box.x += shift;
      for (const element of elements) element.style.left = `${parseFloat(element.style.left) + shift}px`;
    }

    const lines = [];
    const labels = [];
    const dataKind = screenFocus ? "flow" : "provides";
    const beside = new Set([...view.upstream, ...view.downstream].map((n) => n.ref));
    // A neighbour linked both ways has two lines: each its own height at both ends.
    const both = new Set(
      view.edges.filter((e) => e.kind === dataKind && e.from === focusRef && view.edges.some((back) => back.kind === dataKind && back.from === e.to && back.to === focusRef)).map((e) => e.to),
    );
    for (const edge of view.edges) {
      const from = boxes.get(edge.from);
      const to = boxes.get(edge.to);
      if (!from || !to) continue;
      // The drawing shows what runs to and from the focus, its screens and who shares them. What else runs between two
      // neighbours is not drawn: it would cross the whole picture.
      const atFocus = edge.from === focusRef || edge.to === focusRef;
      const drawnEdge = atFocus || edge.kind === "flow" || (edge.kind === "uses" && view.sharing.some((n) => n.ref === edge.from));
      const incoming = edge.to === focusRef;
      const neighbour = incoming ? edge.from : edge.to;
      let path;
      if (atFocus && edge.kind === dataKind && beside.has(neighbour)) {
        path = sideways(edge, { focusBox: boxes.get(focusRef), box: boxes.get(neighbour), incoming, shift: both.has(neighbour) ? (incoming ? -1 : 1) : 0 });
      } else {
        path = curve(from, to, { upright: edge.kind === "uses" });
      }
      if (drawnEdge) lines.push({ d: path.d, from: edge.from, to: edge.to, kind: edge.kind, arrow: edge.kind === "uses" ? null : edge.kind });
      let content = [];
      let title;
      if (edge.kind === "provides") {
        const titles = objectTitles(edge.objects);
        const words = `${incoming ? "Needs" : "Provides"} ${objectsText(titles)}`;
        content = [icon("database"), h("span", null, words)];
        title = titles.length > 1 ? titles.join(", ") : words;
      }
      const element = label(edge, path.at, content, undefined, title);
      element.hidden = !drawnEdge;
      labels.push(element);
    }
    const shownRefs = new Set(boxes.keys());
    if (kinds.focus.has("flow")) {
      const taken = labels.filter((l) => !l.hidden && l.textContent).map((l) => [parseFloat(l.style.left), parseFloat(l.style.top)]);
      for (const { from, to, finding } of missingFlows(shownRefs)) {
        const path = curve(boxes.get(from), boxes.get(to));
        lines.push({ d: path.d, from, to, kind: "missing", arrow: "missing" });
        const at = freeSpot([path.at[0], path.at[1] + 24], taken);
        taken.push(at);
        labels.push(label({ from, to, kind: "missing" }, at, [severityIcon("gap"), "No flow"], () => onFilter({ finding: finding.id })));
      }
    }
    finishStage(elements, lines, labels);
    // A wide row of screens or cases below must not push the focus out of sight: a new focus is scrolled to the middle.
    if (centred !== focusRef && canvas.clientWidth) {
      centred = focusRef;
      const box = boxes.get(focusRef);
      canvas.scrollLeft = (box.x + box.w / 2) * zoom - canvas.clientWidth / 2;
      canvas.scrollTop = 0;
    }
    const alone = !SIDES.some(([side]) => view[side].length);
    note.hidden = !alone;
    note.textContent = alone ? (screenFocus ? "Nothing is next to this screen." : "No other use case shares data or a screen with this one.") : "";

    // In a narrow window the lists stand for the drawing: they say what they are about, and reach what it reaches.
    const about = narrow && [
      h(
        "button",
        { type: "button", class: "an-graph-about", dataset: { graphNode: focusRef, role: "focus", focus: "list|focus" }, onClick: () => open(focusRef) },
        h("strong", null, isCase(focusRef) ? titleOf(focusRef) : nameOf(focusRef)),
        h("span", null, isCase(focusRef) ? "Open in Use Cases" : "Open in Screens"),
      ),
      alone && h("p", { class: "an-graph-note" }, note.textContent),
    ];
    /** What runs between the focus and a neighbour, both directions named. */
    const linksWith = (ref) =>
      [
        ["Needs", ref, focusRef],
        ["Provides", focusRef, ref],
      ].flatMap(([word, from, to]) => {
        const edge = view.edges.find((e) => e.kind === "provides" && e.from === from && e.to === to);
        return edge ? [h("span", { class: "an-list-links" }, ` ${word} ${objectTitles(edge.objects).join(", ")}`)] : [];
      });
    fill(
      lists,
      about,
      SIDES.map(([side, , text]) =>
        h(
          "section",
          { class: "an-graph-list", hidden: !view[side].length },
          h("h2", { class: "an-section-title" }, screenFocus ? SCREEN_SIDES[side] : text),
          h(
            "ul",
            { dataset: { graphList: side } },
            view[side].map((n) =>
              h("li", null, h("button", { type: "button", class: "an-ref", tabindex: narrow ? "0" : "-1", dataset: { focus: `list|${n.ref}` }, onClick: () => focus(n.ref) }, isCase(n.ref) ? titleOf(n.ref) : nameOf(n.ref), side === "upstream" || side === "downstream" ? linksWith(n.ref) : null)),
            ),
          ),
          narrow && view.more[side].length > 0 && moreButton(side, view.more[side], screenFocus ? SCREEN_SIDES[side] : text, "list-more"),
        ),
      ),
    );
  }

  /* ---- All groups ---- */

  function groupCases(group) {
    const bySubgroup = new Map();
    for (const ref of group.useCases) {
      const path = groupOf(ref).split("/").slice(1).join("/");
      if (!bySubgroup.has(path)) bySubgroup.set(path, []);
      bySubgroup.get(path).push(ref);
    }
    // Subgroups first, the cases of the group itself last.
    const paths = [...bySubgroup.keys()].sort((a, b) => Number(a === "") - Number(b === "") || (a < b ? -1 : 1));
    return paths.map((path) =>
      h(
        "div",
        { class: "an-popover-group" },
        path && h("p", { class: "an-popover-subgroup" }, path),
        bySubgroup.get(path).map((ref) => placeChip(ref, titleOf(ref), () => focus(ref))),
      ),
    );
  }

  function findingCounts(counts) {
    return ["inconsistency", "gap", "hint"]
      .filter((severity) => counts[severity])
      .map((severity) =>
        h("span", { class: "an-severity", dataset: { severity } }, severityIcon(severity), h("span", null, String(counts[severity])), h("span", { class: "visually-hidden" }, ` ${severity}`)),
      );
  }

  /** The lines between the groups, as they are shown: data, and shared screens. */
  function groupLines(view) {
    return view.edges.flatMap((edge) => [
      ...(kinds.overview.has("provides") && edge.count ? [{ edge, kind: "provides" }] : []),
      ...(kinds.overview.has("uses") && edge.shared ? [{ edge, kind: "uses" }] : []),
    ]);
  }

  /** Data to the next column runs straight; everything else goes down beside the columns and runs under the boxes. */
  function runsUnder(columns, { edge, kind }) {
    return kind !== "provides" || columns.get(edge.to) - columns.get(edge.from) !== 1;
  }

  /**
   * Where the columns of boxes start. The gutter left of a column is wide enough for a label and for one vertical part of
   * each line that runs down in it.
   */
  function groupColumns(view) {
    const columns = new Map(view.nodes.map((n) => [n.key, n.column]));
    const verticals = new Map();
    for (const line of groupLines(view)) {
      if (!runsUnder(columns, line)) continue;
      for (const gutter of [columns.get(line.edge.from) + 1, columns.get(line.edge.to)]) verticals.set(gutter, (verticals.get(gutter) ?? 0) + 1);
    }
    const last = Math.max(0, ...columns.values());
    const starts = [];
    for (let column = 0, x = 0; column <= last + 1; column++) {
      const room = verticals.has(column) ? 2 * GUTTER_PAD + 8 * verticals.get(column) : 0;
      x += column ? Math.max(LABEL_W + 30, room) : room;
      starts.push(x);
      x += SIZE.group[0];
    }
    return Object.assign((column) => starts[column], { gutter: (column) => starts[column] - (verticals.has(column) ? 2 * GUTTER_PAD + 8 * verticals.get(column) : 0) });
  }

  /**
   * Every line has its own way: it leaves a box on the right and arrives on the left at a height of its own, and its
   * vertical parts stand in a gutter at an x of their own.
   */
  function routeGroups(view) {
    const columns = new Map(view.nodes.map((n) => [n.key, n.column]));
    const columnStart = groupColumns(view);
    const all = groupLines(view);
    const ends = new Map();
    for (const line of all) {
      for (const key of [`out|${line.edge.from}`, `in|${line.edge.to}`]) {
        if (!ends.has(key)) ends.set(key, []);
        ends.get(key).push(line);
      }
    }
    const port = (side, key, line) => {
      const box = boxes.get(key);
      const list = ends.get(`${side}|${key}`);
      const gap = Math.min(16, (box.h - 8) / Math.max(1, list.length - 1));
      const top = box.y + (box.h - gap * (list.length - 1)) / 2;
      return [side === "out" ? box.x + box.w : box.x, top + gap * list.indexOf(line)];
    };
    const used = new Map();
    const lane = (gutter) => {
      const n = used.get(gutter) ?? 0;
      used.set(gutter, n + 1);
      return columnStart.gutter(gutter) + GUTTER_PAD + 8 * n;
    };
    const below = Math.max(0, ...[...boxes.values()].map((b) => b.y + b.h));
    const largest = Math.max(2, ...view.edges.map((e) => e.count));
    const lines = [];
    const labels = [];
    const taken = [];
    const straight = [];
    let bottom = below;
    for (const line of all) {
      const { edge, kind } = line;
      const [x1, y1] = port("out", edge.from, line);
      const [x2, y2] = port("in", edge.to, line);
      const drawn = { from: edge.from, to: edge.to, kind, ...(kind === "provides" ? { arrow: "provides", width: 2 + (4 * Math.log(edge.count)) / Math.log(largest) } : { style: "shared" }) };
      if (!runsUnder(columns, line)) {
        const middle = (x1 + x2) / 2;
        lines.push({ ...drawn, d: `M ${x1} ${y1} C ${middle} ${y1}, ${middle} ${y2}, ${x2} ${y2}` });
        straight.push({ edge, kind, at: [middle, (y1 + y2) / 2] });
        continue;
      }
      const down = lane(columns.get(edge.from) + 1);
      const up = lane(columns.get(edge.to));
      bottom += 30;
      lines.push({ ...drawn, d: `M ${x1} ${y1} H ${down} V ${bottom} H ${up} V ${y2} H ${x2}`, bottom });
      const at = [Math.max(LABEL_W / 2, (down + up) / 2), bottom];
      taken.push(at);
      labels.push(groupLabel(edge, kind, at));
    }
    for (const { edge, kind, at } of straight) {
      const spot = freeSpot(at, taken);
      taken.push(spot);
      bottom = Math.max(bottom, spot[1]);
      labels.push(groupLabel(edge, kind, spot));
    }
    return { lines, labels, bottom };
  }

  /** A data label says its direction to who cannot see the line and its arrowhead. */
  function groupLabel(edge, kind, at) {
    const ends = { from: edge.from, to: edge.to, kind };
    if (kind === "uses") return label(ends, at, [icon("web_asset"), h("span", null, plural(edge.shared, "shared screen"))]);
    const names = objectsText(objectTitles(edge.objects));
    const words = `${names}, ${edge.count}`;
    const direction = `${edge.from || "No group"} to ${edge.to || "No group"}: `;
    return label(ends, at, [icon("database"), h("span", { class: "an-edge-words" }, h("span", { class: "visually-hidden" }, direction), h("span", { class: "an-edge-name" }, names), `, ${edge.count}`)], undefined, direction + words);
  }

  function drawOverview() {
    const view = overviewGraph(data, findings);
    const [w, height] = SIZE.group;
    const taken = new Map();
    const elements = [];
    const columnStart = groupColumns(view);
    for (const group of view.nodes) {
      const row = taken.get(group.column) ?? 0;
      taken.set(group.column, row + 1);
      const button = nodeButton(
        group.key,
        "group",
        (event) => popover.open(event.currentTarget, group.label, groupCases(group)),
        h(
          "span",
          { class: "an-node-text" },
          h("span", { class: "an-node-title" }, icon("folder"), group.label),
          h("span", { class: "an-node-line" }, `${plural(group.useCases.length, "use case")}, ${plural(group.inside, "link")} inside`),
          h("span", { class: "an-node-findings" }, findingCounts(group.findings)),
        ),
      );
      elements.push(place(group.key, button, { x: columnStart(group.column), y: 24 + row * (height + 60), w, h: height }));
    }
    const moreGroups = (key) =>
      h(
        "button",
        {
          type: "button",
          class: "an-graph-more",
          dataset: { graphMore: "groups", focus: `${key}|groups` },
          onClick: (event) => {
            const refs = data.nodes.map((n) => n.ref).filter((ref) => isCase(ref) && view.more.includes(groupOf(ref).split("/")[0]));
            popover.open(event.currentTarget, "More groups", refs.map((ref) => placeChip(ref, `${groupOf(ref) || "No group"}: ${titleOf(ref)}`, () => focus(ref))));
          },
        },
        plural(view.more.length, "more group"),
      );
    const { lines, labels, bottom } = routeGroups(view);
    if (view.more.length) {
      elements.push(place("more|groups", moreGroups("more"), { x: 0, y: bottom + 40, w: 160, h: SIZE.more[1] }));
    }
    finishStage(elements, lines, labels);
    note.hidden = true;
    fill(
      lists,
      h(
        "section",
        { class: "an-graph-list" },
        h("h2", { class: "an-section-title" }, "Groups"),
        h(
          "ul",
          null,
          view.nodes.map((g) =>
            h("li", null, h("button", { type: "button", class: "an-ref", tabindex: narrow ? "0" : "-1", dataset: { focus: `list|${g.key}` }, onClick: (event) => popover.open(event.currentTarget, g.label, groupCases(g)) }, `${g.label}, ${plural(g.useCases.length, "use case")}`)),
          ),
        ),
        narrow && view.more.length > 0 && moreGroups("list-more"),
      ),
    );
    return view;
  }

  function draw() {
    boxes = new Map();
    root.dataset.mode = mode;
    root.toggleAttribute("data-narrow", narrow);
    if (mode === "overview") {
      const view = drawOverview();
      const cases = data.nodes.filter((n) => isCase(n.ref)).length;
      drawHeader(`${plural(view.nodes.length + view.more.length, "group")}, ${plural(cases, "use case")}. A thicker line means more links. Computed from data, screens and flows.`);
    } else {
      focusRef = wanted && data.nodes.some((n) => n.ref === wanted) ? wanted : startFocus(data, findings.open_by_use_case ?? {}, lastFocus);
      drawHeader("One use case and everything one step away from it. Computed from data, screens and flows.");
      if (focusRef && focusRef !== wanted) {
        wanted = focusRef;
        onNavigate({ focus: focusRef }, { replace: true });
      }
      if (focusRef) {
        lastFocus = focusRef;
        drawFocus();
      } else {
        fill(stage);
        fill(lists);
        note.hidden = true;
      }
    }
    applyRoving();
    drawZoom();
  }

  return {
    render(nextData, nextFindings) {
      data = nextData;
      findings = nextFindings;
      const result = root.ownerDocument.activeElement?.dataset?.searchResult;
      // The header takes the search field and its list with it, and an element that moves forgets where it was scrolled to.
      const scrolled = [results];
      for (let e = root; e; e = e.parentElement) scrolled.push(e);
      const tops = scrolled.map((e) => e.scrollTop);
      popover.survive(() => keepFocus(root, draw));
      drawResults();
      scrolled.forEach((e, i) => {
        if (e.scrollTop !== tops[i]) e.scrollTop = tops[i];
      });
      if (result === undefined) return;
      const again = [...results.querySelectorAll("[data-search-result]")].find((e) => e.dataset.searchResult === result);
      (again ?? search).focus({ preventScroll: true });
    },
    /** What the route says: a focus, the overview, or neither (the start). */
    setState({ focus: ref = null, view = null } = {}) {
      const next = view === "overview" ? "overview" : "focus";
      if (next === mode && (ref === null || ref === wanted)) return;
      mode = next;
      wanted = ref;
      centred = null;
      popover.close(false);
      if (data) keepFocus(root, draw);
    },
    state: () => (mode === "overview" ? { view: "overview" } : wanted ? { focus: wanted } : {}),
    destroy() {
      observer.disconnect();
      popover.close(false);
      root.remove();
    },
  };
}
