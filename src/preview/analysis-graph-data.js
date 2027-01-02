// Analysis tab, Graph — the part of `part=graph` that is drawn (CHR-1226). Pure data, no DOM. It never draws the whole project:
// one node with its neighbourhood, or the top-level groups. Every walk goes over an index of the edges, never over all of
// them per node, so 1,000 use cases and thousands of edges stay fast.

/** @typedef {{ ref: string, title: string }} GraphNode */
/** @typedef {{ from: string, to: string, kind: "provides" | "uses" | "flow", objects?: string[], count?: number }} GraphEdge */
/** @typedef {"upstream" | "downstream" | "screens" | "sharing"} GraphSide */
/**
 * @typedef {{ focus: GraphNode, upstream: GraphNode[], downstream: GraphNode[], screens: GraphNode[], sharing: GraphNode[],
 *   edges: GraphEdge[], more: Record<GraphSide, string[]> }} FocusGraph
 */
/**
 * @typedef {{ key: string, label: string, useCases: string[], inside: number,
 *   findings: { inconsistency: number, gap: number, hint: number }, column: number }} GroupNode
 */
/** @typedef {{ from: string, to: string, objects: string[], count: number, shared: number }} GroupEdge */

export const GRAPH_CAPS = { upstream: 6, downstream: 6, screens: 5, sharing: 6 };
const KINDS = new Set(["provides", "uses", "flow"]);
const GROUP_CAP = 20;

/** @param {string} a @param {string} b */
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
/** By name, the cases without a group last. @param {string} a @param {string} b */
const compareGroups = (a, b) => Number(a === "") - Number(b === "") || compare(a, b);

const isCase = (ref) => ref.startsWith("use_case:");
const linksOf = (edge) => (edge.kind === "provides" ? edge.objects.length : 1);

/** @param {GraphEdge[]} edges */
function indexEdges(edges) {
  const out = new Map();
  const into = new Map();
  const add = (map, key, edge) => {
    const list = map.get(key);
    if (list) list.push(edge);
    else map.set(key, [edge]);
  };
  for (const edge of edges) {
    add(out, edge.from, edge);
    add(into, edge.to, edge);
  }
  return { out: (ref) => out.get(ref) ?? [], into: (ref) => into.get(ref) ?? [] };
}

/**
 * A use case or a screen with what is next to it. A node appears once: data wins over a shared screen, and what is on both
 * sides stands upstream with both edges.
 * @param {{ nodes: GraphNode[], edges: GraphEdge[] }} data the response of `part=graph`
 * @param {string} ref
 * @param {{ kinds?: Set<string> }} [options] the kinds of edges that are shown
 * @returns {FocusGraph}
 */
export function focusGraph(data, ref, { kinds = KINDS } = {}) {
  const nodes = new Map(data.nodes.map((node) => [node.ref, node]));
  const node = (id) => nodes.get(id) ?? { ref: id, title: id };
  const index = indexEdges(data.edges.filter((edge) => kinds.has(edge.kind)));
  /** @type {Record<GraphSide, Map<string, number>>} ref to number of links */
  const sides = { upstream: new Map(), downstream: new Map(), screens: new Map(), sharing: new Map() };
  const count = (side, id, links) => sides[side].set(id, (sides[side].get(id) ?? 0) + links);

  const dataKind = isCase(ref) ? "provides" : "flow";
  for (const edge of index.into(ref)) {
    if (edge.kind === dataKind) count("upstream", edge.from, linksOf(edge));
    else if (edge.kind === "uses") count("sharing", edge.from, 1);
  }
  for (const edge of index.out(ref)) {
    if (edge.kind === dataKind) {
      count(sides.upstream.has(edge.to) ? "upstream" : "downstream", edge.to, linksOf(edge));
    } else if (edge.kind === "uses") count("screens", edge.to, 1);
  }
  if (isCase(ref)) {
    for (const screen of sides.screens.keys()) {
      for (const edge of index.into(screen)) {
        const other = edge.from;
        if (edge.kind !== "uses" || other === ref || sides.upstream.has(other) || sides.downstream.has(other)) continue;
        count("sharing", other, 1);
      }
    }
  }

  const shown = new Set([ref]);
  const view = { focus: node(ref), upstream: [], downstream: [], screens: [], sharing: [], edges: [], more: {} };
  for (const side of /** @type {GraphSide[]} */ (Object.keys(sides))) {
    const ordered = [...sides[side]]
      .map(([id, links]) => ({ links, node: node(id) }))
      .sort((a, b) => b.links - a.links || compare(a.node.title, b.node.title) || compare(a.node.ref, b.node.ref))
      .map((entry) => entry.node);
    view[side] = ordered.slice(0, GRAPH_CAPS[side]);
    view.more[side] = ordered.slice(GRAPH_CAPS[side]).map((entry) => entry.ref);
    for (const entry of view[side]) shown.add(entry.ref);
  }
  for (const id of shown) {
    for (const edge of index.out(id)) if (shown.has(edge.to)) view.edges.push(edge);
  }
  return view;
}

/**
 * The use case to start with: the last one if it still exists, otherwise the one with the most open findings, then the first.
 * @param {{ nodes: GraphNode[] }} data
 * @param {Record<string, number>} openByUseCase
 * @param {string | null} [last]
 */
export function startFocus(data, openByUseCase, last) {
  const cases = data.nodes.map((node) => node.ref).filter(isCase).sort(compare);
  if (!cases.length) return null;
  if (last && data.nodes.some((node) => node.ref === last)) return last;
  const open = (ref) => openByUseCase[ref.slice("use_case:".length)] ?? 0;
  return cases.reduce((best, ref) => (open(ref) > open(best) ? ref : best));
}

/** The longest path to each group along the data edges; an edge that would close a loop is ignored. */
function columnsOf(keys, edges) {
  const next = new Map(keys.map((key) => [key, []]));
  function reaches(from, to) {
    const seen = new Set([from]);
    for (const key of seen) for (const following of next.get(key)) seen.add(following);
    return seen.has(to);
  }
  for (const { from, to, count } of edges) if (count && !reaches(to, from)) next.get(from).push(to);
  const column = new Map(keys.map((key) => [key, 0]));
  const waiting = new Map(keys.map((key) => [key, 0]));
  for (const targets of next.values()) for (const to of targets) waiting.set(to, waiting.get(to) + 1);
  const ready = keys.filter((key) => !waiting.get(key));
  for (const key of ready) {
    for (const to of next.get(key)) {
      column.set(to, Math.max(column.get(to), column.get(key) + 1));
      waiting.set(to, waiting.get(to) - 1);
      if (!waiting.get(to)) ready.push(to);
    }
  }
  return column;
}

/**
 * The top-level groups and what runs between them: data (`provides`) and screens both use. At most 20 groups, by links.
 * @param {{ nodes: GraphNode[], edges: GraphEdge[], groups: Record<string, string> }} data
 * @param {object} findings the response of `part=findings`
 * @returns {{ nodes: GroupNode[], edges: GroupEdge[], more: string[] }}
 */
export function overviewGraph(data, findings) {
  const groupOf = (ref) => (data.groups[ref.slice("use_case:".length)] ?? "").split("/")[0];
  /** @type {Map<string, GroupNode>} */
  const groups = new Map();
  const caseGroup = new Map();
  for (const { ref } of data.nodes) {
    if (!isCase(ref)) continue;
    const key = groupOf(ref);
    caseGroup.set(ref, key);
    let group = groups.get(key);
    if (!group) {
      group = { key, label: key || "No group", useCases: [], inside: 0, findings: { inconsistency: 0, gap: 0, hint: 0 }, column: 0 };
      groups.set(key, group);
    }
    group.useCases.push(ref);
  }

  /** @type {Map<string, { from: string, to: string, objects: Set<string>, count: number, shared: number }>} */
  const pairs = new Map();
  function pair(from, to) {
    const id = JSON.stringify([from, to]);
    let entry = pairs.get(id);
    if (!entry) {
      entry = { from, to, objects: new Set(), count: 0, shared: 0 };
      pairs.set(id, entry);
    }
    return entry;
  }
  const screens = new Map();
  for (const edge of data.edges) {
    const from = caseGroup.get(edge.from);
    if (from === undefined) continue;
    if (edge.kind === "uses") {
      if (!screens.has(edge.to)) screens.set(edge.to, new Set());
      screens.get(edge.to).add(from);
    } else if (edge.kind === "provides") {
      const to = caseGroup.get(edge.to);
      if (to === undefined) continue;
      if (from === to) {
        groups.get(from).inside++;
        continue;
      }
      const entry = pair(from, to);
      entry.count++;
      for (const object of edge.objects) entry.objects.add(object);
    }
  }
  for (const users of screens.values()) {
    const keys = [...users].sort(compareGroups);
    for (const [i, a] of keys.entries()) {
      for (const b of keys.slice(i + 1)) {
        // A screen is shared without a direction: it goes on the data edge there is.
        const against = !pairs.has(JSON.stringify([a, b])) && pairs.has(JSON.stringify([b, a]));
        pair(...(against ? [b, a] : [a, b])).shared++;
      }
    }
  }

  const links = new Map([...groups.keys()].map((key) => [key, 0]));
  for (const { from, to, count, shared } of pairs.values()) {
    links.set(from, links.get(from) + count + shared);
    links.set(to, links.get(to) + count + shared);
  }
  const ranked = [...groups.keys()].sort((a, b) => links.get(b) - links.get(a) || compareGroups(a, b));
  const kept = ranked.slice(0, GROUP_CAP).sort(compareGroups);
  const isKept = new Set(kept);
  const edges = [...pairs.values()]
    .filter(({ from, to }) => isKept.has(from) && isKept.has(to))
    .sort((a, b) => compareGroups(a.from, b.from) || compareGroups(a.to, b.to))
    .map(({ objects, ...edge }) => ({ ...edge, objects: [...objects].sort(compare) }));
  const column = columnsOf(kept, edges);

  for (const { severity, refs, related, acknowledged } of findings.findings) {
    if (acknowledged) continue;
    // The case is the owner of a ref: what stands before a variant or a step (ADR-019 §3).
    const owners = new Set([...refs, ...related].map((ref) => caseGroup.get(ref.split(/[/#]/, 1)[0])));
    for (const key of owners) if (key !== undefined) groups.get(key).findings[severity]++;
  }

  return {
    nodes: kept.map((key) => ({ ...groups.get(key), column: column.get(key) })),
    edges,
    more: ranked.slice(GROUP_CAP),
  };
}

/**
 * Use cases and screens whose title or id contains the text, those that start with it first.
 * @param {{ nodes: GraphNode[] }} data
 * @param {string} text
 * @param {number} [limit]
 * @returns {GraphNode[]}
 */
export function searchNodes(data, text, limit = 20) {
  const wanted = text.toLowerCase();
  const found = [];
  for (const node of data.nodes) {
    const names = [node.title.toLowerCase(), node.ref.slice(node.ref.indexOf(":") + 1).toLowerCase()];
    if (!names.some((name) => name.includes(wanted))) continue;
    found.push({ node, starts: names.some((name) => name.startsWith(wanted)) });
  }
  return found
    .sort((a, b) => Number(b.starts) - Number(a.starts) || compare(a.node.title, b.node.title) || compare(a.node.ref, b.node.ref))
    .slice(0, limit)
    .map((entry) => entry.node);
}
