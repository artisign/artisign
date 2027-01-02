// @vitest-environment jsdom
// CHR-1226 — "not modified" means the daemon has nothing new, not that every view has drawn what it last sent.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createAnalysisView } from "./analysis.js";
import { findingsData, flow, note, project, stage } from "./analysis.test-helper.js";

const noCosts = {
  revision: "r1", metrics: { use_cases: [], journeys: [] }, frequency: {}, limits: { frequent_steps: 5 }, factors: {},
  titles: {}, groups: {}, warnings: [],
};
let root, view, findings;
const rows = () => [...root.querySelectorAll("[data-finding]")].map((el) => el.dataset.finding);
const tick = () => vi.advanceTimersByTimeAsync(0);
const open = async (id) => {
  root.querySelector(`[data-analysis-view="${id}"]`).click();
  await tick();
};

beforeEach(async () => {
  vi.useFakeTimers();
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("CSS", { escape: (s) => s });
  root = document.createElement("div");
  document.body.replaceChildren(root);
  findings = findingsData([flow, stage], { revision: "r1" });
  const fetchAnalysis = vi.fn(async (_root, part, tag) => {
    const data = part === "findings" ? findings : noCosts;
    const etag = `"${data.revision}"`;
    return tag === etag ? { ok: true, notModified: true } : { ok: true, data: structuredClone(data), etag };
  });
  view = createAnalysisView({ rootEl: root, project: () => project, api: { fetchAnalysis }, onGo: vi.fn(), onRoute: vi.fn() });
  await view.show();
});

afterEach(() => {
  view.hide();
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("shows the findings another view has fetched meanwhile, though the daemon answers not modified", async () => {
  expect(rows()).toEqual([flow.id, stage.id]);
  await open("cost");
  findings = findingsData([note], { revision: "r2" });
  await view.refresh();
  await open("findings");
  expect(rows()).toEqual([note.id]);
});

it("leaves a view alone that has drawn the last answer", async () => {
  const first = root.querySelector("[data-finding]");
  await open("cost");
  await open("findings");
  expect(root.querySelector("[data-finding]")).toBe(first);
});
