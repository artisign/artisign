// @vitest-environment jsdom
//
// CHR-1321 — the right column in a stub DOM: docked panes get their share of the column, a pane dropped on the column docks as the newest, free panes elsewhere stay free.
import { describe, it, expect, beforeEach } from "vitest";
import { createRightColumn } from "./right-column.js";
import { makeCardDraggable, CARD_PLACED_EVENT } from "./float-card.js";

let app, agent, panel, column;
const rectOf = (el) => () => {
  const left = parseFloat(el.style.left || "1176");
  const top = parseFloat(el.style.top || "76");
  return { left, top, right: left + 248, bottom: top + 300, width: 248, height: 300 };
};
const storage = () => {
  const map = new Map();
  return { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, String(v)), map };
};

beforeEach(() => {
  document.body.innerHTML = '<div id="app"><aside id="agent-bar" data-collapsed="false"><button class="float-grip"></button></aside><aside id="tool-panel" hidden><button class="float-grip"></button></aside></div>';
  app = document.getElementById("app");
  agent = document.getElementById("agent-bar");
  panel = document.getElementById("tool-panel");
  Object.defineProperty(app, "clientHeight", { value: 900 });
  app.getBoundingClientRect = () => ({ left: 0, top: 0, right: 1440, bottom: 900, width: 1440, height: 900 });
  app.style.setProperty("--shell-top", "76px");
  for (const el of [agent, panel]) el.getBoundingClientRect = rectOf(el);
  window.innerWidth = 1440;
  window.innerHeight = 900;
  column = createRightColumn({ appEl: app, agentEl: agent, panelEl: panel });
});

const pos = (el) => [el.style.getPropertyValue("--pane-top"), el.style.getPropertyValue("--pane-bottom")];

describe("right column", () => {
  it("one pane takes the column; a second splits it 38 / 58 and closing gives the full column back", () => {
    expect(pos(agent)).toEqual(["76px", "18px"]);
    panel.hidden = false;
    column.sync();
    expect(app.dataset.stack).toBe("2");
    expect(pos(agent)).toEqual(["76px", `${18 + 806 - 306}px`]);
    expect(pos(panel)).toEqual([`${76 + 338}px`, "18px"]);
    panel.hidden = true;
    column.sync();
    expect(pos(agent)).toEqual(["76px", "18px"]);
  });

  it("a folded Agent bar is only its head; the panel starts under it", () => {
    agent.dataset.collapsed = "true";
    panel.hidden = false;
    column.sync();
    expect(pos(panel)[0]).toBe(`${76 + 48 + 8}px`);
  });

  it("a pane dropped on the column docks as the newest and forgets its place", async () => {
    const store = storage();
    makeCardDraggable({ cardEl: panel, gripEl: panel.firstChild, storage: store, key: "k", label: "P" });
    panel.hidden = false;
    panel.style.left = "1100px";
    panel.style.top = "200px";
    panel.dispatchEvent(new CustomEvent(CARD_PLACED_EVENT));
    expect(panel.style.left).toBe("");
    expect(app.dataset.stack).toBe("2");
    expect(store.map.get("k")).toBe("");
  });

  it("a pane placed away from the column stays free and is not part of the split", () => {
    panel.hidden = false;
    panel.style.left = "400px";
    panel.style.top = "200px";
    column.sync();
    expect(panel.style.left).toBe("400px");
    expect(app.dataset.stack).toBe("1");
    expect(pos(panel)).toEqual(["", ""]);
  });

  it("a pane dropped on another free pane docks, the other one stays where it is", () => {
    agent.style.left = "300px";
    agent.style.top = "100px";
    panel.hidden = false;
    panel.style.left = "320px";
    panel.style.top = "150px";
    panel.dispatchEvent(new CustomEvent(CARD_PLACED_EVENT));
    expect(panel.style.left).toBe("");
    expect(agent.style.left).toBe("300px");
  });

  it("a pane being dragged is not docked on the way: only the drop docks", async () => {
    const store = storage();
    makeCardDraggable({ cardEl: panel, gripEl: panel.firstChild, storage: store, key: "k", label: "P" });
    panel.hidden = false;
    column.sync();
    panel.firstChild.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true, clientX: 1200, clientY: 400 }));
    window.dispatchEvent(new MouseEvent("pointermove", { clientX: 1190, clientY: 400 }));
    await new Promise((r) => setTimeout(r, 0)); // the observer
    expect(panel.style.left).not.toBe("");
    expect(app.dataset.stack).toBe("1");
    window.dispatchEvent(new MouseEvent("pointerup", { clientX: 1190, clientY: 400 }));
    expect(panel.style.left).toBe(""); // dropped on the column
  });

  it("a resize or a wider column never docks a free pane or erases its place", () => {
    const store = storage();
    makeCardDraggable({ cardEl: panel, gripEl: panel.firstChild, storage: store, key: "k", label: "P" });
    panel.hidden = false;
    panel.style.left = "1000px";
    panel.style.top = "200px";
    store.map.set("k", "1000,200");
    window.dispatchEvent(new Event("resize"));
    column.sync();
    expect(panel.style.left).toBe("1000px");
    expect(store.map.get("k")).toBe("1000,200");
  });

  it("an arrow key takes a docked pane out of the column, even when the column is wider than the pane", () => {
    const store = storage();
    makeCardDraggable({ cardEl: agent, gripEl: agent.firstChild, storage: store, key: "a", label: "Agent bar" });
    panel.hidden = false;
    panel.getBoundingClientRect = () => ({ left: 972, top: 414, right: 1424, bottom: 882, width: 452, height: 468 }); // Coverage is wider than the column
    column.sync();
    for (const key of ["ArrowLeft", "ArrowUp", "ArrowDown", "ArrowRight"]) {
      agent.style.left = "";
      agent.style.top = "";
      agent.firstChild.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
      expect(agent.style.left).toBe(`${1424 - 452 - 16 - 248}px`);
      expect(store.map.get("a")).toBe(`${1424 - 452 - 16 - 248},76`);
    }
  });
});
