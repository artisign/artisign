// CHR-1226 — a library's reading circles. The preview receives the engine's ids and messages.
export const project = "/library/reading-circles";
export const empty = { q: "", severity: [], check: [], group: null, persona: null, onJourney: false, acknowledged: false };

export const mapping = {
  id: "mapping.missing_screen|use_case:borrow/pick|screen:shelf",
  check: "mapping.missing_screen", severity: "inconsistency",
  refs: ["use_case:borrow/pick", "screen:shelf"], related: [],
  message: 'step "pick" of "borrow" points to "shelf", which does not exist',
};

export const nodeMapping = {
  id: "mapping.missing_screen|use_case:borrow/pick|catalog.cover--title",
  check: "mapping.missing_screen", severity: "inconsistency",
  refs: ["use_case:borrow/pick", "catalog.cover--title"], related: [],
  message: 'step "pick" of "borrow" points to "catalog.cover--title", which does not exist',
};

export const needed = ["use_case:borrow/pick", "use_case:reserve/choose"].map((ref) => ({
  ref, check: "lifecycle.data_object.never_created", data_needed: 'data (before/after) for "loan"',
}));

export const flow = {
  id: "flow.missing_edge|screen:catalog|screen:book-detail",
  check: "flow.missing_edge", severity: "gap", on_journey: true,
  refs: ["screen:catalog", "screen:book-detail"],
  related: ["use_case:join#guest/select", "use_case:reserve/choose"],
  message: 'no flow from "catalog" to "book-detail", needed by 2 use case(s)',
};

export const stage = {
  id: "journey.stage_without_use_case|stage:answer-late",
  check: "journey.stage_without_use_case", severity: "gap", on_journey: true,
  refs: ["stage:answer-late"], related: ["journey:volunteer/late-yes", "persona:volunteer"],
  message: 'stage "answer-late" has no use case',
};

export const note = {
  id: "lifecycle.data_object.never_read|data_object:note",
  check: "lifecycle.data_object.never_read", severity: "gap",
  refs: ["data_object:note"], related: ["use_case:borrow"],
  message: 'data object "note" is created but never read',
};

export const membership = {
  id: "coverage.dimension|dimension:membership/child",
  check: "coverage.dimension", severity: "hint",
  refs: ["dimension:membership/child"], related: [],
  message: 'no persona or constellation carries "child" of dimension "membership"',
};

export function unused(screen) {
  return {
    id: `screen.unused|screen:${screen}`, check: "screen.unused", severity: "hint",
    refs: [`screen:${screen}`], related: [`screen:${screen}`],
    message: `no use case touches screen "${screen}" or its variants`,
  };
}

export function personaGap(id) {
  return {
    id: `coverage.persona|persona:${id}`, check: "coverage.persona", severity: "gap",
    refs: [`persona:${id}`], related: [],
    message: `persona "${id}" appears in no use case`,
  };
}

export function readers(count) {
  return Array.from({ length: count }, (_, i) => personaGap(`reader-${String(i).padStart(4, "0")}`));
}

export const offCase = {
  id: "journey.off_journey.use_case|use_case:archive",
  check: "journey.off_journey.use_case", severity: "gap",
  refs: ["use_case:archive"], related: [],
  message: '"archive" is on no journey and not marked cross-cutting',
};

export const offScreen = {
  id: "journey.off_journey.screen|screen:history",
  check: "journey.off_journey.screen", severity: "hint",
  refs: ["screen:history"], related: ["use_case:archive"],
  message: '"history" is only used off any journey',
};

export const accepted = {
  ...unused("notice"),
  acknowledged: { reason: "Reserved for next season", by: "human", at: "2026-10-12T12:00:00Z" },
};

export const stale = {
  id: "coverage.persona|persona:host", reason: "Hosts join in spring",
  by: "library-agent", at: "2026-11-18T12:00:00Z",
};

export const open = [mapping, flow, stage, note, unused("index")];

export function openByUseCase(findings) {
  const counts = {};
  for (const finding of findings) {
    if (finding.acknowledged) continue;
    const cases = new Set([...finding.refs, ...finding.related]
      .filter((ref) => ref.startsWith("use_case:"))
      .map((ref) => ref.slice("use_case:".length).split(/[#/]/)[0]));
    for (const id of cases) counts[id] = (counts[id] ?? 0) + 1;
  }
  return counts;
}

export function findingsData(findings = open, extra = {}) {
  const personas = findings.filter((f) => f.check === "coverage.persona")
    .map(({ refs }) => [refs[0], refs[0].slice("persona:".length)]);
  return {
    revision: "r1", warnings: [], findings, open_by_use_case: openByUseCase(findings),
    skipped: [], not_checkable: [], stale_acknowledgements: [],
    titles: {
      ...Object.fromEntries(personas),
      "use_case:borrow": "Take a book home", "use_case:join": "Enter a reading circle",
      "use_case:reserve": "Hold a copy", "persona:volunteer": "Olive",
      "use_case:archive": "Archive a circle", "persona:reader": "Sam",
      "persona:guest": "Guest reader", "persona:member": "Member", "persona:organiser": "Organiser",
      "dimension:membership/child": "Child", "data_object:loan": "Loan",
      "stage:answer-late": "Say yes later", "data_object:note": "Borrowing slip",
    },
    groups: { join: "Circles", borrow: "Lending", reserve: "Lending" },
    ...extra,
  };
}

export const destinations = [
  ["use_case:borrow", { view: "usecases", useCase: "borrow" }, note],
  ["use_case:borrow/pick", { view: "usecases", useCase: "borrow", step: "pick" }, mapping],
  ["use_case:join#guest/select", { view: "usecases", useCase: "join", variant: "guest", step: "select" }, flow],
  ["screen:catalog", { view: "screens", screen: "catalog" }, flow],
  ["stage:answer-late", { view: "analysis", section: "journey", stage: "answer-late" }, stage],
  ["journey:volunteer/late-yes", { view: "analysis", section: "journey", journey: "volunteer", visit: "late-yes" }, stage],
  ["data_object:note", { view: "analysis", section: "objects", object: "note" }, note],
  ["persona:volunteer", { view: "analysis", section: "coverage", persona: "volunteer" }, stage],
  ["dimension:membership/child", { view: "analysis", section: "coverage", dimension: "membership", value: "child" }, membership],
];

/**
 * jsdom keeps a scroll position while an element is moved or taken out; a browser does not. This makes every DOM
 * method that moves an element reset the scroll positions inside it first. Returns the undo.
 */
export function resetScrollOnMove() {
  const reset = (nodes) => {
    for (const node of nodes) {
      if (!(node instanceof Element) || !node.isConnected) continue;
      for (const el of [node, ...node.querySelectorAll("*")]) {
        if (el.scrollTop) el.scrollTop = 0;
        if (el.scrollLeft) el.scrollLeft = 0;
      }
    }
  };
  const moved = {
    appendChild: (self, [node]) => [node],
    insertBefore: (self, [node]) => [node],
    removeChild: (self, [node]) => [node],
    replaceChild: (self, [node, old]) => [node, old],
    append: (self, nodes) => nodes,
    prepend: (self, nodes) => nodes,
    before: (self, nodes) => nodes,
    after: (self, nodes) => nodes,
    remove: (self) => [self],
    replaceWith: (self, nodes) => [self, ...nodes],
    replaceChildren: (self, nodes) => [...self.children, ...nodes],
  };
  const undo = [];
  for (const [name, nodesOf] of Object.entries(moved)) {
    const proto = name.endsWith("Child") || name === "insertBefore" ? Node.prototype : Element.prototype;
    const original = proto[name];
    proto[name] = function (...args) {
      reset(nodesOf(this, args));
      return original.apply(this, args);
    };
    undo.push(() => (proto[name] = original));
  }
  return () => undo.forEach((restore) => restore());
}
