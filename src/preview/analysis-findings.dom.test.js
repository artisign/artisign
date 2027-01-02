// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAnalysisView } from "./analysis.js";
import { clickScrim, installDialogStubs, pressEscape } from "./dialog-stub.test-helper.js";
import {
  accepted, destinations, empty, findingsData, flow, mapping, needed, nodeMapping, note,
  offCase, offScreen, open, openByUseCase, personaGap, project, readers, stage, stale, unused,
} from "./analysis.test-helper.js";

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const row = ({ id }) => $(`[data-finding="${id}"]`);
const rows = (root) => $$("[data-finding]", root).map((el) => el.dataset.finding);
const keys = () => $$("[data-section]").map((el) => el.dataset.section);
const action = (name, root) => $(`[data-action="${name}"]`, root);
const filter = (name) => $(`[data-filter="${name}"]`);
const labelOf = (control) => control.labels?.[0] ?? control.closest("label") ?? control;
const tab = () => $('[data-analysis-view="findings"]');
const dialog = () => $("#analysis-ack-dialog[open]");
const field = () => $("#analysis-ack-reason");
const confirm = () => action("confirm-acknowledge", dialog());
const status = () => $("[data-analysis-status]");
const text = (el) => el.textContent.replace(/\s+/g, " ").trim();
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const failure = { ok: false, status: 503, message: "The library is offline" };

function input(el, value) {
  el.value = value;
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

const pick = (name, value) => () => {
  filter(name).click();
  $(`.chrome-menu [data-value="${value}"]`).click();
};

function key(el, key, modifiers = {}) {
  el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...modifiers }));
}

let root, view, api, current, data, onGo, onRoute;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("CSS", { escape: (s) => s });
  Element.prototype.scrollIntoView = () => {};
  installDialogStubs();
  root = document.createElement("div");
  document.body.replaceChildren(root);
  current = project;
  onGo = vi.fn();
  onRoute = vi.fn();
  // A refresh after a successful write sees the change, just as it would over HTTP.
  api = {
    fetchAnalysis: vi.fn(async () => ({
      ok: true, data: structuredClone({ ...data, open_by_use_case: openByUseCase(data.findings) }), etag: '"r1"',
    })),
    acknowledgeFinding: vi.fn(async (_, id, reason) => {
      const entry = { reason, by: "human", at: new Date().toISOString() };
      const found = data.findings.find((f) => f.id === id);
      if (found) found.acknowledged = entry;
      else data.stale_acknowledgements.push({ id, ...entry });
      return { ok: true, data: { warnings: [] } };
    }),
    reopenFinding: vi.fn(async (_, id) => {
      const found = data.findings.find((f) => f.id === id);
      if (found) delete found.acknowledged;
      data.stale_acknowledgements = data.stale_acknowledgements.filter((a) => a.id !== id);
      return { ok: true, data: {} };
    }),
  };
  view = createAnalysisView({ rootEl: root, project: () => current, api, onGo, onRoute });
});

afterEach(() => {
  view?.hide();
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function show(payload = findingsData(), filters = {}) {
  data = structuredClone(payload);
  view.setView("findings", structuredClone({ ...empty, ...filters }));
  view.show();
  await tick();
}

async function start(finding = flow) {
  action("acknowledge", row(finding)).click();
  await tick();
}

describe("Findings", () => {
  it("shows the selected tab, computed open count, severity sections and the exact engine text", async () => {
    await show(findingsData([...open, accepted], { stale_acknowledgements: [stale] }));
    expect(view.view()).toBe("findings");
    expect(tab().getAttribute("role")).toBe("tab");
    expect(tab().getAttribute("aria-selected")).toBe("true");
    expect(text(tab())).toContain("Findings");
    expect(text(tab())).toContain("5");
    expect(text(root)).toContain("Computed");
    expect(keys()).toEqual(["inconsistency", "gap", "hint"]);
    expect(rows()).toEqual(open.map((f) => f.id));
    for (const [section, label] of [["inconsistency", "Inconsistencies"], ["gap", "Gaps"], ["hint", "Hints"]]) {
      expect(text($(`[data-section="${section}"]`))).toContain(label);
    }
    for (const finding of open) expect(row(finding).textContent).toContain(finding.message);
    expect(text(root)).not.toContain(stale.reason);
    expect(text(root)).not.toContain(accepted.acknowledged.reason);
  });

  it("links both screens and the exact C12 steps, including the variant", async () => {
    await show();
    const links = $$("[data-place]", row(flow));
    expect(links.map((el) => el.dataset.place)).toEqual([...flow.refs, ...flow.related]);
    links[2].click();
    expect(onGo).toHaveBeenCalledWith({ view: "usecases", useCase: "join", variant: "guest", step: "select" });
    links[3].click();
    expect(onGo).toHaveBeenLastCalledWith({ view: "usecases", useCase: "reserve", step: "choose" });
  });

  it.each(destinations)("opens %s in one click", async (ref, target, finding) => {
    await show(findingsData([finding]));
    $(`[data-place="${ref}"]`, row(finding)).click();
    expect(onGo).toHaveBeenCalledTimes(1);
    expect(onGo).toHaveBeenCalledWith(target);
  });

  it("limits a row to four unique places and counts the rest", async () => {
    const related = [...flow.related, "use_case:reserve/review", "use_case:reserve/view"];
    await show(findingsData([{ ...flow, related }]));
    expect($$("[data-place]", row(flow)).map((el) => el.dataset.place)).toEqual([...flow.refs, ...flow.related]);
    expect(text(row(flow))).toContain("2 more");
  });

  it.each([
    ["shelf", mapping],
    ["cover--title", nodeMapping],
  ])("shows the missing target %s without linking it", async (name, finding) => {
    await show(findingsData([finding]));
    const item = row(finding);
    expect(text(item)).toContain(finding.message);
    expect(text(item).replace(finding.message, "")).toContain(name);
    expect($$("[data-place]", item).map((el) => el.dataset.place)).toEqual([finding.refs[0]]);
  });

  it("renders untrusted messages, titles, reasons, authors and file names as text", async () => {
    const markup = '<img src="book" data-library>';
    const file = `usecases/${markup}.json`;
    await show(findingsData([{ ...stage, message: markup }, {
      ...accepted, acknowledged: { ...accepted.acknowledged, reason: markup, by: markup },
    }], {
      titles: { ...findingsData().titles, "stage:answer-late": markup },
      stale_acknowledgements: [{ ...stale, reason: markup }],
      warnings: [{ kind: "invalid_file", target: file, message: `${file} is not loaded` }],
    }), { acknowledged: true });
    expect(row(stage).textContent).toContain(markup);
    expect(row(accepted).textContent).toContain(markup);
    expect(root.textContent).toContain(file);
    expect($("[data-library]")).toBeNull();
  });
});

describe("filters and routes", () => {
  it("applies the incoming filters together, with the unfiltered count on the tab", async () => {
    const filters = { persona: "volunteer", onJourney: true };
    await show(findingsData(), filters);
    expect(view.filters()).toEqual({ ...empty, ...filters });
    expect(rows()).toEqual([stage.id]);
    expect(keys()).toEqual(["gap"]);
    expect(text(tab())).toContain("5");
    expect(text(root)).toContain("1 of 5");
    expect(text(action("clear-filters"))).toContain("Clear filters");
    for (const name of Object.keys(empty)) expect(filter(name), name).not.toBeNull();
  });

  it("searches locally 150 ms after the last input, replaces the route and keeps the card at zero matches", async () => {
    await show();
    const requests = api.fetchAnalysis.mock.calls.length;
    expect(action("clear-filters")).toBeNull();
    input(filter("q"), "shelf");
    await tick(100);
    input(filter("q"), "Catalog");
    await tick(149);
    expect(rows()).toHaveLength(5);
    await tick(1);
    expect(rows()).toEqual([flow.id]);
    expect(onRoute).toHaveBeenLastCalledWith("#/analysis/findings?q=Catalog", { replace: true });
    input(filter("q"), "no copies left");
    await tick(150);
    expect(rows()).toEqual([]);
    expect(text($('[data-analysis-empty="no-match"]'))).toContain("No finding matches these filters");
    expect(filter("q").value).toBe("no copies left");
    action("clear-filters").click();
    await tick();
    expect(view.filters()).toEqual(empty);
    expect(rows()).toEqual(open.map((f) => f.id));
    expect(onRoute).toHaveBeenLastCalledWith("#/analysis/findings", { replace: true });
    expect(api.fetchAnalysis).toHaveBeenCalledTimes(requests);
  });

  it.each([
    ["severity", pick("severity", "gap"), { severity: ["gap"] }, [flow]],
    ["group", pick("group", "Lending"), { group: "Lending" }, [flow]],
    ["persona", pick("persona", "volunteer"), { persona: "volunteer" }, []],
    ["journey", () => filter("onJourney").click(), { onJourney: true }, [flow]],
    ["check", () => $(`[title="${stage.check}"]`).click(), { check: [stage.check] }, []],
    ["acknowledged", () => filter("acknowledged").click(), { acknowledged: true }, [flow]],
  ])("applies a pending search with the %s filter but discards it on Clear filters", async (_, change, selection, matches) => {
    const findings = [mapping, flow, stage];
    await show(findingsData([...findings, accepted]), { q: "shelf" });
    input(filter("q"), "catalog");
    action("clear-filters").click();
    await tick(150);
    expect(filter("q").value).toBe("");
    expect(view.filters()).toEqual(empty);
    expect(rows()).toEqual(findings.map((f) => f.id));

    input(filter("q"), "catalog");
    change();
    await tick();
    expect(view.filters()).toEqual({ ...empty, ...selection, q: "catalog" });
    expect(rows()).toEqual(matches.map((f) => f.id));
    const [hash, options] = onRoute.mock.lastCall;
    expect(options).toEqual({ replace: true });
    expect(new URLSearchParams(hash.split("?")[1]).get("q")).toBe("catalog");
    await tick(150);
    expect(view.filters()).toEqual({ ...empty, ...selection, q: "catalog" });
  });

  it("combines the journey toggle with the other filters and writes them to the URL", async () => {
    const transition = {
      id: "journey.transition_without_flow|journey:guest/join|journey:guest/reserve",
      check: "journey.transition_without_flow", severity: "gap", on_journey: true,
      refs: ["journey:guest/join", "journey:guest/reserve"],
      related: ["persona:guest", "screen:book-detail", "screen:catalog", "use_case:join", "use_case:reserve"],
      message: 'no way from "catalog" to "book-detail" between visits "join" and "reserve"',
    };
    const findings = [mapping, flow, stage, transition, note, unused("index")];
    const filters = {
      q: "book", severity: ["gap"], check: [transition.check], group: "Circles", persona: "guest",
    };
    await show(findingsData(findings), filters);
    filter("onJourney").click();
    await tick();
    expect(rows()).toEqual([transition.id]);
    expect(view.filters()).toEqual({ ...empty, ...filters, onJourney: true });
    const [hash, options] = onRoute.mock.lastCall;
    expect(options).toEqual({ replace: true });
    expect(Object.fromEntries(new URLSearchParams(hash.split("?")[1]))).toEqual({
      q: "book", severity: "gap", check: transition.check, group: "Circles", persona: "guest", on_journey: "1",
    });
    action("clear-filters").click();
    await tick();
    expect(view.filters()).toEqual(empty);
    expect(onRoute).toHaveBeenLastCalledWith("#/analysis/findings", { replace: true });
    expect(rows()).toEqual(findings.map((f) => f.id));
  });

  it("lists checks by their plain names and allows several selections", async () => {
    await show();
    const check = (id) => $(`[title="${id}"]`);
    expect(text(check(flow.check))).toContain("Missing flow");
    check(flow.check).click();
    await tick();
    expect(rows()).toEqual([flow.id]);
    check(note.check).click();
    await tick();
    expect(rows()).toEqual([flow.id, note.id]);
    const [hash, options] = onRoute.mock.lastCall;
    expect(options).toEqual({ replace: true });
    expect(new URLSearchParams(hash.split("?")[1]).get("check").split(",").sort()).toEqual([flow.check, note.check]);
  });

  it("filters both kinds of off-journey findings with the shared entry", async () => {
    await show(findingsData([flow, offCase, offScreen]));
    const controls = $$('[data-filter="check"]').map(labelOf);
    const labels = [...new Set(controls.flatMap((el) => [el, ...$$("*", el)]))].filter((el) => text(el).includes("On no journey") &&
      ![...el.children].some((child) => text(child).includes("On no journey")));
    expect(labels).toHaveLength(1);
    labels[0].click();
    await tick();
    expect(rows()).toEqual([offCase.id, offScreen.id]);
    expect(view.filters().check.slice().sort()).toEqual([offScreen.check, offCase.check]);
  });
});

describe("large lists", () => {
  it("switches from checks back to severity at 50 filtered open rows", async () => {
    await show(findingsData([...readers(50), accepted, unused("shelf")]));
    expect(keys()).toEqual(["coverage.persona", "screen.unused"]);
    expect(text(root)).toContain("Grouped by check, worst first.");
    input(filter("q"), "reader");
    await tick(150);
    expect(keys()).toEqual(["gap"]);
    expect(rows()).toHaveLength(50);
  });

  it("shows two per check and expands and collapses sections independently", async () => {
    const gaps = readers(48);
    const hints = [unused("atlas"), unused("index"), unused("shelf")];
    await show(findingsData([...gaps, ...hints]));
    const more = (id) => action("show-all", $(`[data-section="${id}"]`));
    expect(rows()).toEqual([gaps[0].id, gaps[1].id, hints[0].id, hints[1].id]);
    expect(text(more("coverage.persona"))).toContain("Show all 48");
    expect(more("coverage.persona").getAttribute("aria-expanded")).toBe("false");
    more("coverage.persona").click();
    await tick();
    expect(text(more("coverage.persona"))).toContain("Show fewer");
    expect(more("coverage.persona").getAttribute("aria-expanded")).toBe("true");
    more("screen.unused").click();
    await tick();
    expect(rows()).toEqual([...gaps, ...hints].map((f) => f.id));
    more("coverage.persona").click();
    await tick();
    expect(rows()).toEqual([...gaps.slice(0, 2), ...hints].map((f) => f.id));
    view.hide();
    view.show();
    await tick();
    expect(rows()).toEqual([...gaps.slice(0, 2), ...hints].map((f) => f.id));
  });

  it("opens a selected check in full and keeps the two off-journey headings distinct", async () => {
    const gaps = readers(51);
    await show(findingsData([...gaps, offCase, offScreen]));
    expect(text($('[data-section="journey.off_journey.use_case"]'))).toContain("Use cases on no journey");
    expect(text($('[data-section="journey.off_journey.screen"]'))).toContain("Screens on no journey");
    $('[title="coverage.persona"]').click();
    await tick();
    expect(rows()).toEqual(gaps.map((f) => f.id));
  });

  it("keeps an expanded section of 1,000 findings virtual", async () => {
    await show(findingsData(readers(1000)));
    expect(rows()).toHaveLength(2);
    action("show-all").click();
    await tick();
    expect(action("show-all").getAttribute("aria-expanded")).toBe("true");
    expect(rows().length).toBeGreaterThan(2);
    expect(rows().length).toBeLessThan(1000);
  });
});

const noScreens = [
  { level: "screens", reason: "no_screens" },
  { level: "flows", reason: "no_screens" },
];

describe("checks without enough information", () => {
  it("counts places separately, expands a group into links and offers no acknowledgement for it", async () => {
    await show(findingsData([stage], { not_checkable: needed }));
    expect(text(tab())).toContain("1");
    expect(text(action("show-needed"))).toContain("Show what is needed");
    expect(text(root)).toContain("2");
    action("show-needed").click();
    await tick();
    expect(root.textContent.split(needed[0].data_needed)).toHaveLength(2);
    expect(root.textContent).toMatch(/Data nobody creates|lifecycle\.data_object\.never_created/);
    for (const { ref } of needed) expect($(`[data-place="${ref}"]`)).not.toBeNull();
    $('[data-place="use_case:borrow/pick"]').click();
    expect(onGo).toHaveBeenCalledWith({ view: "usecases", useCase: "borrow", step: "pick" });
    expect(rows()).toEqual([stage.id]);
    expect($$('[data-action="acknowledge"]')).toEqual([action("acknowledge", row(stage))]);
  });

  it("shows a single explanation for both skipped levels without hiding plan findings", async () => {
    const message = "Screens and click flows are not checked. This project has no screens yet.";
    await show(findingsData([note], { skipped: noScreens }));
    expect($('[data-analysis-empty="no-screens"]')).not.toBeNull();
    expect(text(root).split(message)).toHaveLength(2);
    expect(rows()).toEqual([note.id]);
  });

  it("keeps all skipped reasons and unchecked places visible with nothing open", async () => {
    await show(findingsData([], { not_checkable: needed, skipped: [
      { level: "flows", reason: "no_flows" }, { level: "journeys", reason: "no_journeys" },
    ] }));
    expect(text(root)).toContain("Click flows are not checked. No screen has a flow yet.");
    expect(text(root)).toContain("Journeys are not checked. There are none yet.");
    expect(action("show-needed")).not.toBeNull();
    expect(rows()).toEqual([]);
  });

  it("has a distinct state for no use cases and no count on the tab", async () => {
    const skipped = ["plan", "screens", "flows", "journeys"].map((level) => ({ level, reason: "no_use_cases" }));
    await show(findingsData([], { skipped, titles: {}, groups: {} }));
    expect($('[data-analysis-empty="no-use-cases"]')).not.toBeNull();
    expect(text(tab())).not.toMatch(/\d/);
    expect($('[data-analysis-empty="none"]')).toBeNull();
  });

  it("leaves out the filter card and foot when every check ran and nothing is open or acknowledged", async () => {
    await show(findingsData([]));
    expect($('[data-analysis-empty="none"]')).not.toBeNull();
    expect(filter("q")).toBeNull();
    expect(filter("acknowledged")).toBeNull();
    expect(action("show-needed")).toBeNull();
  });
});

describe("loading and live updates", () => {
  it("shows the header at once and the loading message only after 300 ms", async () => {
    const pending = Promise.withResolvers();
    api.fetchAnalysis.mockReturnValueOnce(pending.promise);
    await show();
    expect(tab()).not.toBeNull();
    expect(filter("q")).not.toBeNull();
    await tick(299);
    expect(rows()).toEqual([]);
    expect(text(root)).not.toContain("Analysing the plan");
    await tick(1);
    expect(text(root)).toContain("Analysing the plan");
    pending.resolve({ ok: true, data, etag: '"r1"' });
    await tick();
    expect(text(root)).not.toContain("Analysing the plan");
    expect(rows()).toHaveLength(5);
  });

  it("offers a retry on an initial error", async () => {
    api.fetchAnalysis.mockResolvedValueOnce(failure);
    await show();
    expect(text($('[data-analysis-empty="error"]'))).toContain("The analysis could not be loaded");
    action("retry").click();
    await tick();
    expect($('[data-analysis-empty="error"]')).toBeNull();
    expect(rows()).toHaveLength(5);
  });

  it("sends the last etag and leaves the DOM and focus untouched on a 304", async () => {
    await show();
    const before = row(flow);
    const search = filter("q");
    search.focus();
    const html = root.innerHTML;
    api.fetchAnalysis.mockResolvedValueOnce({ ok: true, notModified: true });
    view.refresh();
    await tick();
    expect(api.fetchAnalysis).toHaveBeenLastCalledWith(project, "findings", '"r1"');
    expect(root.innerHTML).toBe(html);
    expect(row(flow)).toBe(before);
    expect(document.activeElement).toBe(search);
  });

  it("keeps the previous result on failure, then replaces it and its etag on retry", async () => {
    await show();
    api.fetchAnalysis.mockResolvedValueOnce(failure);
    view.refresh();
    await tick();
    expect(text(root)).toContain(failure.message);
    expect(rows()).toEqual(open.map((f) => f.id));
    api.fetchAnalysis.mockResolvedValueOnce({ ok: true, data: findingsData([stage], { revision: "r2" }), etag: '"r2"' });
    action("retry").click();
    await tick();
    expect(rows()).toEqual([stage.id]);
    expect(text(root)).not.toContain(failure.message);
    api.fetchAnalysis.mockResolvedValueOnce({ ok: true, notModified: true });
    view.refresh();
    await tick();
    expect(api.fetchAnalysis).toHaveBeenLastCalledWith(project, "findings", '"r2"');
  });

  it("keeps the active search and its focus through a changed result", async () => {
    await show(findingsData(), { q: "book" });
    filter("q").focus();
    data = findingsData([flow, personaGap("book-club")], { revision: "r2" });
    view.refresh();
    await tick();
    expect(rows()).toHaveLength(2);
    expect(filter("q").value).toBe("book");
    expect(document.activeElement).toBe(filter("q"));
  });

  it("resets data, filters and tag, and discards a late result for another project", async () => {
    const pending = Promise.withResolvers();
    await show(findingsData(), { q: "catalog" });
    api.fetchAnalysis.mockReturnValueOnce(pending.promise);
    view.refresh();
    await tick();
    view.hide();
    current = "/town-library";
    view.reset();
    expect(view.filters()).toEqual(empty);
    data = findingsData([note]);
    view.show();
    await tick();
    const [requestedProject, part, tag] = api.fetchAnalysis.mock.lastCall;
    expect([requestedProject, part]).toEqual([current, "findings"]);
    expect(tag).toBeFalsy();
    expect(rows()).toEqual([note.id]);
    pending.resolve({ ok: true, data: findingsData([flow]), etag: '"old"' });
    await tick();
    expect(rows()).toEqual([note.id]);
  });
});

describe("acknowledging one finding", () => {
  const alert = () => $$('[role="alert"]', dialog()).find((el) => !el.closest("[hidden]") && text(el));

  it.each(["", "   \n "])("reports %j only after confirming and clears the alert on the first character", async (reason) => {
    await show();
    await start();
    expect(dialog()).toBeInstanceOf(HTMLDialogElement);
    expect(dialog().getAttribute("closedby")).toBe("any");
    expect(document.activeElement).toBe(field());
    input(field(), reason);
    expect(alert()).toBeUndefined();
    expect(confirm().disabled).toBe(false);
    confirm().focus();
    confirm().click();
    await tick();
    expect(api.acknowledgeFinding).not.toHaveBeenCalled();
    expect(alert()).toBeDefined();
    expect(document.activeElement).toBe(field());
    input(field(), "x");
    expect(alert()).toBeUndefined();
    confirm().click();
    await tick();
    expect(api.acknowledgeFinding).toHaveBeenCalledWith(project, flow.id, "x");
  });

  it("allows typing 501 characters, reports the excess, and accepts 500", async () => {
    await show();
    await start();
    const reason = "a".repeat(500);
    input(field(), reason + "b");
    expect(field().value).toHaveLength(501);
    expect(field().hasAttribute("maxlength") && field().maxLength <= 500).toBe(false);
    expect(confirm().disabled).toBe(false);
    confirm().click();
    await tick();
    expect(text(dialog())).toMatch(/Shorten it by 1 characters?\b/);
    expect(api.acknowledgeFinding).not.toHaveBeenCalled();
    input(field(), reason);
    confirm().click();
    await tick();
    expect(api.acknowledgeFinding).toHaveBeenCalledWith(project, flow.id, reason);
    expect(dialog()).toBeNull();
  });

  it("measures the limit after trimming", async () => {
    await show();
    await start();
    input(field(), "  " + "x".repeat(500) + "  ");
    confirm().click();
    await tick();
    expect(api.acknowledgeFinding).toHaveBeenCalledTimes(1);
    expect(dialog()).toBeNull();
  });

  it.each(["metaKey", "ctrlKey"])("confirms with %s + Enter, removes the row and updates the total", async (modifier) => {
    await show();
    await start();
    input(field(), "Handled by the librarian");
    key(field(), "Enter", { [modifier]: true });
    await tick();
    expect(api.acknowledgeFinding).toHaveBeenCalledWith(project, flow.id, "Handled by the librarian");
    expect(dialog()).toBeNull();
    expect(row(flow)).toBeNull();
    expect(text(tab())).toContain("4");
  });

  it("ignores repeat clicks while saving and preserves the reason and error on failure", async () => {
    const pending = Promise.withResolvers();
    api.acknowledgeFinding.mockReturnValueOnce(pending.promise);
    await show();
    await start();
    input(field(), "Only used in winter");
    confirm().click();
    await tick();
    expect(text(confirm())).toContain("Acknowledging");
    confirm().click();
    expect(api.acknowledgeFinding).toHaveBeenCalledTimes(1);
    const message = 'Cannot save <b data-server>now</b>';
    pending.resolve({ ...failure, message });
    await tick();
    expect(dialog().textContent).toContain(message);
    expect($("[data-server]")).toBeNull();
    expect(field().value).toBe("Only used in winter");
    expect(row(flow)).not.toBeNull();
    confirm().click();
    await tick();
    expect(dialog()).toBeNull();
    expect(api.acknowledgeFinding).toHaveBeenCalledTimes(2);
  });

  const cancel = () => $$("button", dialog()).find((button) => text(button) === "Cancel");
  const close = () => $('button[aria-label="Close"]', dialog());

  it.each([
    ["Cancel", () => cancel().click(), cancel],
    ["Close", () => close().click(), close],
    ["Escape", () => pressEscape(dialog())],
    ["a click outside", () => clickScrim(dialog())],
  ])("blocks %s only while the acknowledgement is saving", async (_, dismiss, button) => {
    await show();
    await start();
    dismiss();
    expect(dialog()).toBeNull();
    expect(api.acknowledgeFinding).not.toHaveBeenCalled();

    api.acknowledgeFinding.mockResolvedValueOnce(failure);
    await start();
    input(field(), "Handled by the librarian");
    confirm().click();
    await tick();
    expect(text(dialog())).toContain(failure.message);
    if (button) expect(button().disabled).toBe(false);
    dismiss();
    expect(dialog()).toBeNull();

    const pending = Promise.withResolvers();
    api.acknowledgeFinding.mockReturnValueOnce(pending.promise);
    await start();
    const opened = dialog();
    input(field(), "Collected at the desk");
    confirm().click();
    await tick();
    expect(api.acknowledgeFinding).toHaveBeenLastCalledWith(project, flow.id, "Collected at the desk");
    if (button) expect.soft(button().disabled).toBe(true);
    dismiss();
    expect.soft(opened.open).toBe(true);
    pending.resolve(failure);
    await tick();
  });

  it("keeps an unsaved draft only for that finding when closed", async () => {
    await show();
    await start();
    input(field(), "Awaiting new opening hours");
    pressEscape(dialog());
    await tick();
    expect(dialog()).toBeNull();
    await start(note);
    expect(field().value).toBe("");
    pressEscape(dialog());
    await tick();
    await start();
    expect(field().value).toBe("Awaiting new opening hours");
    expect(api.acknowledgeFinding).not.toHaveBeenCalled();
  });

  it("offers only Close when the finding disappears during editing", async () => {
    await show();
    await start();
    input(field(), "Check with the host");
    data = findingsData([note], { revision: "r2" });
    view.refresh();
    await tick();
    expect(text(dialog())).toContain("This finding no longer occurs");
    const buttons = $$("button", dialog()).filter((el) => !el.closest("[hidden]"));
    expect(buttons).toHaveLength(1);
    expect(buttons[0].getAttribute("aria-label") ?? text(buttons[0])).toContain("Close");
    buttons[0].click();
    await tick();
    expect(dialog()).toBeNull();
    expect(api.acknowledgeFinding).not.toHaveBeenCalled();
  });

  it("moves by arrow, opens with A, then focuses the next row and announces success", async () => {
    await show();
    row(flow).focus();
    key(document.activeElement, "ArrowDown");
    expect(document.activeElement.closest("[data-finding]")).toBe(row(stage));
    key(document.activeElement, "ArrowUp");
    expect(document.activeElement.closest("[data-finding]")).toBe(row(flow));
    key(document.activeElement, "a");
    await tick();
    expect(document.activeElement).toBe(field());
    input(field(), "The books are collected in person");
    confirm().click();
    await tick();
    expect(api.acknowledgeFinding).toHaveBeenCalledWith(project, flow.id, "The books are collected in person");
    expect(document.activeElement.closest("[data-finding]")).toBe(row(stage));
    expect(text(status())).not.toBe("");
    expect(status().matches('[role="status"], [aria-live="polite"], [aria-live="assertive"]')).toBe(true);
  });
});

describe("acknowledged and outdated findings", () => {
  const payload = () => findingsData([flow, accepted], { stale_acknowledgements: [stale] });

  it("counts both on the toggle and shows both before open findings, with credit and reason", async () => {
    await show(payload());
    expect(text(tab())).toContain("1");
    expect(text(labelOf(filter("acknowledged")))).toContain("2");
    filter("acknowledged").click();
    await tick();
    expect(onRoute).toHaveBeenLastCalledWith("#/analysis/findings?acknowledged=1", { replace: true });
    expect(rows().slice(0, 2).sort()).toEqual([accepted.id, stale.id].sort());
    expect(rows().at(-1)).toBe(flow.id);
    expect(text(row(stale))).toContain(stale.id);
    expect(text(row(stale))).toContain(stale.reason);
    expect(text(row(stale))).toContain(stale.by);
    expect(text(row(accepted))).toContain(accepted.acknowledged.reason);
    expect(text(row(accepted))).toContain("Human");
    expect(text(tab())).toContain("1");
  });

  it.each([
    ["reopen", accepted, accepted.acknowledged.reason],
    ["remove", stale, stale.reason],
  ])("%s deletes at once and Undo restores the original reason", async (name, entry, reason) => {
    await show(payload(), { acknowledged: true });
    action(name, row(entry)).click();
    await tick();
    expect(dialog()).toBeNull();
    expect(api.reopenFinding).toHaveBeenCalledWith(project, entry.id);
    if (name === "reopen") {
      expect(action("acknowledge", row(entry))).not.toBeNull();
      expect(text(tab())).toContain("2");
    } else {
      expect(row(entry)).toBeNull();
      expect(text(tab())).toContain("1");
    }
    await tick(7999);
    action("undo").click();
    await tick();
    expect(api.acknowledgeFinding).toHaveBeenCalledWith(project, entry.id, reason);
    expect(text(row(entry))).toContain(reason);
    expect(action(name, row(entry))).not.toBeNull();
  });

  it.each(["reopen", "remove"])("expires undo for %s at eight seconds", async (name) => {
    await show(payload(), { acknowledged: true });
    action(name).click();
    await tick();
    expect(action("undo")).not.toBeNull();
    await tick(8000);
    expect(action("undo")).toBeNull();
    expect(api.acknowledgeFinding).not.toHaveBeenCalled();
  });
});

describe("the use case and finding filters", () => {
  const chip = (name) => filter(name)?.closest(".uc-filter-chip");
  const noMatch = () => $('[data-analysis-empty="no-match"]');

  /** As the other views and the shell's links do it: only the one filter is passed. */
  async function set(filters) {
    view.setView("findings", filters);
    view.show();
    await tick();
  }

  it("leaves filters, chips, rows and URL as they are without them", async () => {
    await show();
    expect(view.filters()).toStrictEqual({ ...empty });
    expect(filter("use-case")).toBeNull();
    expect(filter("finding")).toBeNull();
    expect([...new Set($$("[data-filter]").map((el) => el.dataset.filter))].sort()).toEqual(Object.keys(empty).sort());
    expect(rows()).toEqual(open.map((f) => f.id));
    expect(action("clear-filters")).toBeNull();
    filter("onJourney").click();
    await tick();
    expect(onRoute).toHaveBeenLastCalledWith("#/analysis/findings?on_journey=1", { replace: true });
  });

  it.each([
    ["borrow", "Take a book home", [mapping, note]],
    ["join", "Enter a reading circle", [flow]],
    ["reserve", "Hold a copy", [flow]],
  ])("shows the findings of %s, named on a chip", async (useCase, title, matches) => {
    await show();
    await set({ useCase });
    expect(rows()).toEqual(matches.map((f) => f.id));
    expect(rows()).toHaveLength(openByUseCase(open)[useCase]);
    expect(text(chip("use-case"))).toContain(`Use case: ${title}`);
    expect(filter("finding")).toBeNull();
    expect(text(root)).toContain(`${matches.length} of ${open.length}`);
    expect(action("clear-filters")).not.toBeNull();
  });

  it.each([
    ["a use case", { useCase: "borrow" }],
    ["a finding", { finding: flow.id }],
  ])("drops every other filter when %s is set from outside", async (_, filters) => {
    await show(findingsData(), { q: "catalog", severity: ["gap"], check: [flow.check], group: "Circles", persona: "guest", onJourney: true, acknowledged: true });
    await set(filters);
    expect(view.filters()).toEqual({ ...empty, ...filters });
    expect(filter("q").value).toBe("");
  });

  it("drops the finding when a use case is set, and the use case when a finding is set", async () => {
    await show();
    await set({ finding: flow.id });
    await set({ useCase: "borrow" });
    expect(view.filters()).toEqual({ ...empty, useCase: "borrow" });
    expect(filter("finding")).toBeNull();
    await set({ finding: flow.id });
    expect(view.filters()).toEqual({ ...empty, finding: flow.id });
    expect(filter("use-case")).toBeNull();
  });

  it("combines the use case with other filters and writes them to the URL", async () => {
    await show();
    await set({ useCase: "borrow" });
    filter("severity").click();
    $('.chrome-menu [data-value="gap"]').click();
    await tick();
    expect(rows()).toEqual([note.id]);
    expect(view.filters()).toEqual({ ...empty, useCase: "borrow", severity: ["gap"] });
    expect(filter("use-case")).not.toBeNull();
    const [hash, options] = onRoute.mock.lastCall;
    expect(options).toEqual({ replace: true });
    expect(Object.fromEntries(new URLSearchParams(hash.split("?")[1]))).toEqual({ use_case: "borrow", severity: "gap" });
  });

  it.each([
    ["search", async () => { input(filter("q"), "note"); await tick(150); }, { q: "note" }, [note]],
    ["severity", pick("severity", "gap"), { severity: ["gap"] }, [flow, stage, note]],
    ["group", pick("group", "Lending"), { group: "Lending" }, [mapping, flow, note]],
    ["persona", pick("persona", "volunteer"), { persona: "volunteer" }, [stage]],
    ["journey", () => filter("onJourney").click(), { onJourney: true }, [flow, stage]],
    ["check", () => $(`[title="${flow.check}"]`).click(), { check: [flow.check] }, [flow]],
    ["acknowledged", () => filter("acknowledged").click(), { acknowledged: true }, open],
  ])("drops the finding when the %s filter changes", async (_, change, filters, matches) => {
    await show();
    await set({ finding: flow.id });
    await change();
    await tick();
    expect(view.filters()).toEqual({ ...empty, ...filters });
    expect(filter("finding")).toBeNull();
    expect(rows()).toEqual(matches.map((f) => f.id));
    expect(onRoute.mock.lastCall[0]).not.toContain("finding=");
  });

  it.each([
    ["before the data is there", false],
    ["on the loaded list", true],
  ])("shows only the named finding, scrolled into view and focused, set %s", async (_, loaded) => {
    const scrolled = [];
    Element.prototype.scrollIntoView = function () { scrolled.push(this.dataset.finding); };
    if (loaded) await show();
    else data = findingsData();
    await set({ finding: note.id });
    expect(rows()).toEqual([note.id]);
    expect(text(chip("finding"))).toContain("One finding");
    expect(document.activeElement).toBe(row(note));
    expect(scrolled).toContain(note.id);
  });

  it.each([
    ["use-case", { useCase: "borrow" }],
    ["finding", { finding: flow.id }],
  ])("removes the %s filter with its chip", async (name, filters) => {
    await show();
    await set(filters);
    $(".uc-filter-clear", chip(name)).click();
    await tick();
    expect(view.filters()).toEqual(empty);
    expect(filter(name)).toBeNull();
    expect(rows()).toEqual(open.map((f) => f.id));
    expect(onRoute).toHaveBeenLastCalledWith("#/analysis/findings", { replace: true });
  });

  it.each([
    ["use-case", { useCase: "borrow" }],
    ["finding", { finding: flow.id }],
  ])("removes the %s filter with Clear filters", async (name, filters) => {
    await show();
    await set(filters);
    action("clear-filters").click();
    await tick();
    expect(view.filters()).toEqual(empty);
    expect(filter(name)).toBeNull();
    expect(rows()).toEqual(open.map((f) => f.id));
    expect(onRoute).toHaveBeenLastCalledWith("#/analysis/findings", { replace: true });
  });

  it.each([
    ["a use case", { useCase: "withdrawn" }],
    ["a finding", { finding: "screen.unused|screen:withdrawn" }],
  ])("shows no match for %s that no longer exists, and recovers", async (_, filters) => {
    await show();
    await set(filters);
    expect(rows()).toEqual([]);
    expect(noMatch()).not.toBeNull();
    action("clear-filters", noMatch()).click();
    await tick();
    expect(rows()).toEqual(open.map((f) => f.id));
    expect(view.filters()).toEqual(empty);
  });
});

describe("the persona filter with the daemon's actors", () => {
  it.each([
    ["member", [mapping, note]],
    ["guest", [flow]],
    ["organiser", []],
  ])("shows the findings of the cases %s acts in", async (persona, matches) => {
    await show(findingsData(open, { actors: { borrow: ["member"], reserve: ["guest"] } }), { persona });
    expect(rows()).toEqual(matches.map((f) => f.id));
  });
});

describe("the filter menus", () => {
  const items = () => $$(".chrome-menu [data-value]");
  const checked = () => items().filter((el) => el.getAttribute("aria-checked") === "true").map((el) => el.dataset.value);
  const chip = (name) => filter(name).closest(".uc-filter-chip");

  async function pick(name, value) {
    filter(name).click();
    $(`.chrome-menu [data-value="${value}"]`).click();
    await tick();
  }

  it.each([
    ["severity", ["gap", "hint", "inconsistency"]],
    ["group", ["Circles", "Lending"]],
    ["persona", ["guest", "member", "organiser", "reader", "volunteer"]],
  ])("offers every %s once, with nothing checked", async (name, values) => {
    await show();
    filter(name).click();
    expect(items().map((el) => el.dataset.value).sort()).toEqual(values);
    expect(checked()).toEqual([]);
  });

  it.each([
    ["severity", "gap", "Gap", { severity: ["gap"] }, [flow, stage, note]],
    ["group", "Lending", "Lending", { group: "Lending" }, [mapping, flow, note]],
    ["persona", "volunteer", "Olive", { persona: "volunteer" }, [stage]],
  ])("picks a %s, names it on the chip and drops it again", async (name, value, label, filters, matches) => {
    await show();
    await pick(name, value);
    expect(view.filters()).toEqual({ ...empty, ...filters });
    expect(rows()).toEqual(matches.map((f) => f.id));
    expect(text(chip(name))).toContain(label);
    filter(name).click();
    expect(checked()).toEqual([value]);
    $(".uc-filter-clear", chip(name)).click();
    await tick();
    expect(view.filters()).toEqual(empty);
    expect(rows()).toEqual(open.map((f) => f.id));
    expect(onRoute).toHaveBeenLastCalledWith("#/analysis/findings", { replace: true });
  });

  it("adds a second severity and takes one away when it is picked again", async () => {
    await show();
    await pick("severity", "gap");
    await pick("severity", "inconsistency");
    expect(rows()).toEqual([mapping, flow, stage, note].map((f) => f.id));
    await pick("severity", "gap");
    expect(view.filters().severity).toEqual(["inconsistency"]);
    expect(rows()).toEqual([mapping.id]);
  });
});

describe("what the list says besides its rows", () => {
  const broken = ["usecases/cases/join.json", "usecases/personas.json"];
  const warnings = broken.map((target) => ({ kind: "invalid_file", target, message: `${target} is not loaded` }));

  it.each([
    ["with findings", open],
    ["with nothing open", []],
  ])("names the files that were not loaded, %s", async (_, findings) => {
    await show(findingsData(findings, { warnings }));
    expect(text(root)).toContain("not loaded");
    for (const file of broken) expect(text(root)).toContain(file);
  });

  it("says nothing about files when all are loaded", async () => {
    await show();
    expect(text(root)).not.toContain("not loaded");
  });

  it("shows the other places of one row when its count is clicked", async () => {
    const related = [...flow.related, "use_case:reserve/review", "use_case:reserve/view"];
    await show(findingsData([{ ...flow, related }, mapping]));
    $$("button", row(flow)).find((el) => text(el) === "2 more").click();
    await tick();
    expect($$("[data-place]", row(flow)).map((el) => el.dataset.place)).toEqual([...flow.refs, ...related]);
    expect(text(row(flow))).not.toContain("2 more");
    // Only the row that was asked: the other one still links its one existing place.
    expect($$("[data-place]", row(mapping))).toHaveLength(1);
  });
});

describe("with no use case yet", () => {
  const none = () => findingsData([], {
    titles: {}, groups: {},
    skipped: ["plan", "screens", "flows", "journeys"].map((level) => ({ level, reason: "no_use_cases" })),
  });
  const state = () => $('[data-analysis-empty="no-use-cases"]');
  const copy = () => $('[aria-label="Copy the prompt"]', state());

  it("copies the prompt it shows, and offers to copy it again", async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    await show(none());
    const prompt = $("code", state()).textContent;
    expect(prompt).toContain("reading-circles");
    copy().click();
    await tick();
    expect(writeText.mock.calls).toEqual([[prompt]]);
    expect(text(copy())).toMatch(/Copied|check/);
    await tick(1500);
    // The glyph is an icon again, not its ligature name in the text font.
    expect($(".icon", copy())?.textContent).toBe("content_copy");
  });

  it("opens Use Cases", async () => {
    await show(none());
    $$("button", state()).find((el) => text(el) === "Open Use Cases").click();
    expect(onGo.mock.calls).toEqual([[{ view: "usecases" }]]);
  });
});

describe("the two outside filters and acknowledged findings", () => {
  const section = (key) => $(`[data-section="${key}"]`);

  it.each([
    ["among open findings", [...open, accepted]],
    ["with nothing open", [accepted]],
  ])("shows a named acknowledged finding with its reason and Reopen, the toggle off, %s", async (_, findings) => {
    await show(findingsData(findings));
    view.setView("findings", { finding: accepted.id });
    view.show();
    await tick();
    expect(view.filters()).toEqual({ ...empty, finding: accepted.id });
    expect(rows()).toEqual([accepted.id]);
    expect(rows(section("acknowledged"))).toEqual([accepted.id]);
    expect(text(row(accepted))).toContain(accepted.acknowledged.reason);
    expect(action("reopen", row(accepted))).not.toBeNull();
  });

  it("shows no match for the id of an outdated acknowledgement", async () => {
    await show(findingsData(open, { stale_acknowledgements: [stale] }), { finding: stale.id });
    expect(rows()).toEqual([]);
    expect($(`[data-analysis-empty="no-match"]`)).not.toBeNull();
  });

  it("narrows the acknowledged section to the use case and leaves out the outdated one, like the persona filter", async () => {
    const decided = { ...note, id: `${note.id}|decided`, acknowledged: accepted.acknowledged };
    const payload = findingsData([...open, accepted, decided], { stale_acknowledgements: [stale] });
    await show(payload, { useCase: "borrow", acknowledged: true });
    expect(rows(section("acknowledged"))).toEqual([decided.id]);
    expect(section("outdated")).toBeNull();
    expect(rows().sort()).toEqual([decided.id, mapping.id, note.id].sort());
  });
});
