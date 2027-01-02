// CHR-1246 — the journey map's two side panels (design `analysis-journey-map-stage`, `-off-journey`). They draw what they
// are given; all state and every action stays with analysis-map.js. Server strings are text nodes only.

import { h, icon } from "./usecases-dom.js";
import { avatar } from "./usecases-parts.js";
import { placeTarget } from "./analysis-findings-data.js";
import { STATUS_LABELS } from "./analysis-map-data.js";

const LINK_LIMIT = 5;
export const LIST_LIMIT = 20;
const PROMPT_IDS = 5;

export const VALIDATION_ICONS = {
  pass: "check_circle",
  partial: "clock_loader_60",
  fail: "cancel",
  blocked: "back_hand",
  stale: "history",
  open: "radio_button_unchecked",
};
export const SEVERITY_ICONS = { inconsistency: "error", gap: "warning", hint: "lightbulb" };
const SEVERITY_WORDS = { inconsistency: "Inconsistency", gap: "Gap", hint: "Hint" };

const title = (titles, ref) => titles[ref] ?? ref.slice(ref.indexOf(":") + 1);

const button = (className, action, onClick, ...children) =>
  h("button", { type: "button", class: className, dataset: { action }, onClick }, ...children);

/** A link to the place of a ref; a ref without a place is named only. */
function refLink(ref, label, iconName, go) {
  const target = placeTarget(ref);
  const content = [icon(iconName), h("span", { class: "an-ref-label" }, label)];
  return target
    ? h("button", { type: "button", class: "an-ref", onClick: () => go(target) }, content)
    : h("span", { class: "an-ref" }, content);
}

/** The prompt a human pastes into their AI tool. */
export function promptBlock(text, copy) {
  return h(
    "div",
    { class: "an-code jm-code" },
    h("code", null, text),
    button("float-icon-btn", "copy-prompt", () => copy(text), icon("content_copy")),
  );
}

function section(name, heading, ...children) {
  return h(
    "section",
    { class: "jm-section", dataset: { section: name } },
    heading && h("h3", { class: "jm-section-title" }, heading),
    ...children,
  );
}

export function panelShell(heading, close, body, foot) {
  return [
    h(
      "header",
      { class: "float-card-head" },
      h(
        "h2",
        { class: "float-card-title jm-panel-title", tabindex: "-1", "data-panel-heading": "" },
        heading,
      ),
      button("float-icon-btn", "close-panel", close, icon("close")),
    ),
    h("div", { class: "jm-panel-body" }, body),
    foot && h("footer", { class: "jm-panel-foot" }, foot),
  ];
}

export function findingRow(finding, acknowledge, refs = null) {
  const severity = SEVERITY_ICONS[finding.severity] ? finding.severity : "hint";
  return h(
    "li",
    { class: "jm-finding", dataset: { finding: finding.id } },
    h(
      "div",
      { class: "jm-finding-top" },
      refs ??
        h(
          "span",
          { class: "an-severity", dataset: { severity } },
          icon(SEVERITY_ICONS[severity]),
          SEVERITY_WORDS[severity],
        ),
      button("jm-text-btn", "acknowledge", () => acknowledge(finding.id), "Acknowledge"),
    ),
    h("p", { class: "an-message" }, finding.message),
  );
}

export function validationChip(validation) {
  const status = VALIDATION_ICONS[validation.status] ? validation.status : "open";
  return h(
    "span",
    { class: "jm-validation-chip", dataset: { status } },
    icon(VALIDATION_ICONS[status]),
    STATUS_LABELS[status],
  );
}

/** The head facts of the stage panel. */
export function stageFacts(personas, validation) {
  return h(
    "div",
    { class: "jm-facts" },
    personas.map(({ av, name }) =>
      h("span", { class: "jm-person" }, avatar(av, "sm"), h("span", null, name)),
    ),
    validation && validationChip(validation),
    validation &&
      h(
        "span",
        { class: "jm-muted" },
        `${validation.counts.passed} of ${validation.counts.total} steps passed`,
      ),
  );
}

export function useCaseSection(titles, useCase, go) {
  const ref = `use_case:${useCase}`;
  return section(
    "use-case",
    "Use case",
    h(
      "div",
      { class: "jm-usecase" },
      h("b", null, title(titles, ref)),
      button(
        "dialog-btn dialog-btn--confirm",
        "open-use-case",
        () => go(placeTarget(ref)),
        "Open use case",
      ),
    ),
  );
}

export function missingUseCase(prompt, copy) {
  return h(
    "section",
    { class: "jm-section" },
    h("h3", { class: "jm-section-title" }, "No use case yet"),
    h("p", { class: "jm-muted" }, "Ask an agent to write it."),
    promptBlock(prompt, copy),
  );
}

/**
 * Needs, provides and screens of one use case, from the graph part.
 * @param {{ graph: any, error: string | null, titles: Record<string, string>, useCase: string, expanded: boolean,
 *   go: (target: any) => void, retry: () => void, more: () => void, showInGraph: () => void }} args
 */
export function connectionsSection({
  graph,
  error,
  titles,
  useCase,
  expanded,
  go,
  retry,
  more,
  showInGraph,
}) {
  const heading = "How it connects";
  if (!graph) {
    return section(
      "connections",
      heading,
      error
        ? h(
            "p",
            { class: "jm-muted" },
            "The connections could not be loaded. ",
            button("jm-text-btn", "retry", retry, "Retry"),
          )
        : h("p", { class: "jm-muted", role: "status" }, "Loading"),
    );
  }
  const names = new Map((graph.nodes ?? []).map((node) => [node.ref, node.title]));
  const name = (ref) => names.get(ref) ?? title(titles, ref);
  const me = `use_case:${useCase}`;
  const edges = graph.edges ?? [];
  const provided = (mine, other) =>
    edges
      .filter((e) => e.kind === "provides" && e[mine] === me)
      .flatMap((e) =>
        (e.objects?.length ? e.objects : [null]).map((object) => ({ object, ref: e[other] })),
      );
  const row = (label, ...children) =>
    h(
      "div",
      { class: "jm-connection" },
      h("span", { class: "jm-muted" }, label),
      h("div", { class: "jm-connection-values" }, children),
    );
  const linkRows = (label, word, list) => {
    const objects = [...new Set(list.map(({ object }) => object))];
    return objects.map((object) => {
      const refs = [
        ...new Set(list.filter((link) => link.object === object).map(({ ref }) => ref)),
      ];
      const listed = expanded ? refs : refs.slice(0, LINK_LIMIT);
      return row(
        label,
        object && h("b", null, name(object)),
        h("span", { class: "jm-muted" }, word),
        listed.map((ref) => refLink(ref, name(ref), "list_alt", go)),
        refs.length > listed.length &&
          button("jm-text-btn", "more", more, `${refs.length - listed.length} more`),
      );
    });
  };
  const screens = [
    ...new Set(
      edges
        .filter((e) => e.kind === "uses" && e.from === me && e.to.startsWith("screen:"))
        .map((e) => e.to),
    ),
  ];
  const sharedBy = (screen) =>
    new Set(edges.filter((e) => e.kind === "uses" && e.to === screen).map((e) => e.from)).size;
  const listed = expanded ? screens : screens.slice(0, LINK_LIMIT);
  return section(
    "connections",
    heading,
    linkRows("Needs", "from", provided("to", "from")),
    linkRows("Provides", "to", provided("from", "to")),
    screens.length > 0 &&
      row(
        "Screens",
        listed.map((screen) => {
          const shared = sharedBy(screen);
          return h(
            "div",
            { class: "jm-screen" },
            refLink(screen, name(screen), "web_asset", go),
            shared > 1 && h("span", { class: "jm-muted" }, `shared with ${shared} use cases`),
          );
        }),
        screens.length > listed.length &&
          button("jm-text-btn", "more", more, `${screens.length - listed.length} more`),
      ),
    button("jm-text-btn", "show-in-graph", showInGraph, "Show in the graph"),
  );
}

export function findingsSection(findings, acknowledge) {
  return section(
    "findings",
    `${findings.length} open finding${findings.length === 1 ? "" : "s"}`,
    h(
      "ul",
      { class: "jm-findings" },
      findings.map((finding) => findingRow(finding, acknowledge)),
    ),
  );
}

/** The words that stand on the map's ways from this stage, which may be cut or left out there. */
export function waysSection(ways) {
  if (!ways.length) return null;
  return section(
    "ways",
    "Ways on from here",
    h(
      "ul",
      { class: "jm-ways" },
      ways.map(({ name, word, to }) =>
        h("li", null, h("span", null, word), h("span", { class: "jm-muted" }, `${name}, to ${to}`)),
      ),
    ),
  );
}

export function agentSection(note, openThread) {
  return section(
    "agent",
    "What the agent makes of it",
    h(
      "blockquote",
      { class: "an-quote jm-note" },
      h("p", null, note.text),
      h("p", { class: "jm-muted" }, `Comment by ${note.by}, its interpretation, not computed.`),
    ),
    button("jm-text-btn", "open-thread", openThread, "Open the thread"),
  );
}

/**
 * The off-journey panel's body.
 * @param {{ findings: any[], titles: Record<string, string>, crossCutting: string[], project: string,
 *   go: (target: any) => void, acknowledge: (id: string) => void, copy: (text: string) => void }} args
 */
export function offJourneyBody({ findings, titles, crossCutting, project, go, acknowledge, copy }) {
  const open = (check) => findings.filter((f) => f.check === check && !f.acknowledged);
  const cases = open("journey.off_journey.use_case");
  const only = open("journey.off_journey.screen");
  const unused = open("screen.unused");
  const limited = (list, render) => [
    h("ul", { class: "jm-findings" }, list.slice(0, LIST_LIMIT).map(render)),
    list.length > LIST_LIMIT &&
      button(
        "jm-text-btn",
        "show-all-findings",
        () => go({ view: "analysis", section: "findings" }),
        "Show all in Findings",
      ),
  ];
  const screens = (name, list, why) =>
    list.length > 0 &&
    section(
      name,
      null,
      limited(list, (finding) =>
        h(
          "li",
          { class: "jm-screen" },
          refLink(finding.refs[0], title(titles, finding.refs[0]), "web_asset", go),
          h("span", { class: "jm-muted" }, why),
        ),
      ),
    );
  const count = only.length + unused.length;
  const ids = (cases.length ? cases : [...only, ...unused])
    .slice(0, PROMPT_IDS)
    .map((f) => f.refs[0].slice(f.refs[0].indexOf(":") + 1));
  const named = ids.length > 1 ? `${ids.slice(0, -1).join(", ")} and ${ids.at(-1)}` : ids[0];
  const nothing = !cases.length && !count;
  return {
    body: [
      h(
        "p",
        { class: "jm-muted" },
        nothing
          ? "Every use case is on a journey or cross-cutting"
          : "Nobody passes these on the way from start to end. Each one belongs on a journey, is cross-cutting, or is not needed.",
      ),
      cases.length > 0 &&
        section(
          "off-use-cases",
          `${cases.length} use case${cases.length === 1 ? "" : "s"}`,
          limited(cases, (finding) =>
            findingRow(
              finding,
              acknowledge,
              refLink(finding.refs[0], title(titles, finding.refs[0]), "list_alt", go),
            ),
          ),
        ),
      count > 0 &&
        h("h3", { class: "jm-section-title" }, `${count} screen${count === 1 ? "" : "s"}`),
      screens("off-screens", only, "Only used off any journey"),
      screens("unused-screens", unused, "No use case touches it"),
      crossCutting.length > 0 &&
        section(
          "cross-cutting",
          `${crossCutting.length} cross-cutting on purpose`,
          h(
            "div",
            { class: "an-refs" },
            crossCutting.map((id) =>
              refLink(`use_case:${id}`, title(titles, `use_case:${id}`), "list_alt", go),
            ),
          ),
        ),
    ],
    foot: !nothing && [
      h("p", { class: "jm-muted" }, "Ask an agent to place them."),
      promptBlock(
        `Put ${named} on a journey, or mark ${ids.length > 1 ? "them" : "it"} cross-cutting, in ${project}`,
        copy,
      ),
    ],
  };
}
