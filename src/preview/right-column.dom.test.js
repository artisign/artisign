// @vitest-environment jsdom
//
// CHR-1321 — the right column in a stub DOM: docked panes get their share of the column, a pane dropped on the column docks as the newest, free panes elsewhere stay free.
import { describe, it, expect, beforeEach } from "vitest";
import { createRightColumn } from "./right-column.js";
import { makeCardDraggable, CARD_PLACED_EVENT } from "./float-card.js";

let app, agent, panel, second, column;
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
  document.body.innerHTML = '<div id="app"><aside id="agent-bar" class="float-card" data-collapsed="false"><button class="float-grip"></button></aside><aside id="tool-panel" class="float-card tool-shell" hidden><button class="float-grip"></button></aside><aside id="second" class="float-card tool-shell" hidden><button class="float-grip"></button></aside></div>';
  app = document.getElementById("app");
  agent = document.getElementById("agent-bar");
  panel = document.getElementById("tool-panel");
  second = document.getElementById("second");
  Object.defineProperty(app, "clientHeight", { value: 900 });
  app.getBoundingClientRect = () => ({ left: 0, top: 0, right: 1440, bottom: 900, width: 1440, height: 900 });
  app.style.setProperty("--shell-top", "76px");
  for (const el of [agent, panel, second]) el.getBoundingClientRect = rectOf(el);
  window.innerWidth = 1440;
  window.innerHeight = 900;
  column = createRightColumn({ appEl: app, agentEl: agent, panelEls: [panel, second] });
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

  it("a pane that opens onto a free pane docks for display only: the stored place stays", () => {
    const store = storage();
    makeCardDraggable({ cardEl: panel, gripEl: panel.firstChild, storage: store, key: "k", label: "P" });
    agent.style.left = "300px";
    agent.style.top = "100px";
    store.map.set("k", "300,100");
    panel.hidden = false;
    panel.style.left = "320px"; // what restore() does for a stored place
    panel.style.top = "150px";
    column.sync();
    expect(panel.style.left).toBe("");
    expect(agent.style.left).toBe("300px");
    expect(store.map.get("k")).toBe("300,100");
  });

  it("a column that widens onto a free Agent bar docks the bar for display only", () => {
    const store = storage();
    makeCardDraggable({ cardEl: agent, gripEl: agent.firstChild, storage: store, key: "a", label: "Agent bar" });
    agent.style.left = "920px";
    agent.style.top = "200px";
    store.map.set("a", "920,200");
    panel.hidden = false;
    column.sync();
    expect(agent.style.left).toBe("920px");
    panel.getBoundingClientRect = () => ({ left: 972, top: 76, right: 1424, bottom: 882, width: 452, height: 806 }); // Coverage opens
    panel.dataset.panel = "coverage";
    column.sync();
    expect(agent.style.left).toBe("");
    expect(store.map.get("a")).toBe("920,200");
  });

  it("a resize that pushes a free pane onto the column docks it for display only", () => {
    const store = storage();
    makeCardDraggable({ cardEl: panel, gripEl: panel.firstChild, storage: store, key: "k", label: "P" });
    panel.hidden = false;
    panel.style.left = "900px";
    panel.style.top = "200px";
    store.map.set("k", "900,200");
    column.sync();
    expect(panel.style.left).toBe("900px");
    agent.getBoundingClientRect = () => ({ left: 1024, top: 76, right: 1424, bottom: 882, width: 400, height: 806 });
    window.dispatchEvent(new Event("resize"));
    expect(panel.style.left).toBe("");
    expect(store.map.get("k")).toBe("900,200");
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

  it("a pane that widens over a moved tool bar makes the bar step aside, without storing it", () => {
    const store = storage();
    document.getElementById("app").insertAdjacentHTML("beforeend", '<div id="tool-bar" data-orientation="vertical"><button class="float-grip"></button></div>');
    const bar = document.getElementById("tool-bar");
    bar.style.left = "1000px";
    bar.style.top = "300px";
    bar.getBoundingClientRect = () => {
      const left = parseFloat(bar.style.left);
      return { left, top: 300, right: left + 52, bottom: 600, width: 52, height: 300 };
    };
    makeCardDraggable({ cardEl: bar, gripEl: bar.firstChild, storage: store, key: "t", label: "Tool bar" });
    panel.hidden = false;
    panel.getBoundingClientRect = () => ({ left: 972, top: 414, right: 1424, bottom: 882, width: 452, height: 468 }); // Coverage
    column.sync();
    expect(parseFloat(bar.style.left) + 52).toBeLessThanOrEqual(972);
    expect(store.map.has("t")).toBe(false);
  });

  it("a free Agent bar that unfolds over a moved tool bar makes the bar step aside", () => {
    document.getElementById("app").insertAdjacentHTML("beforeend", '<div id="tool-bar" data-orientation="vertical"><button class="float-grip"></button></div>');
    const bar = document.getElementById("tool-bar");
    bar.style.left = "800px";
    bar.style.top = "400px";
    bar.getBoundingClientRect = () => {
      const left = parseFloat(bar.style.left);
      const top = parseFloat(bar.style.top);
      return { left, top, right: left + 52, bottom: top + 300, width: 52, height: 300 };
    };
    makeCardDraggable({ cardEl: bar, gripEl: bar.firstChild, storage: storage(), key: "t", label: "Tool bar" });
    agent.dataset.collapsed = "true";
    agent.style.left = "700px";
    agent.style.top = "100px";
    agent.getBoundingClientRect = () => {
      const left = parseFloat(agent.style.left);
      const top = parseFloat(agent.style.top);
      const bottom = agent.dataset.collapsed === "true" ? top + 48 : 882;
      return { left, top, right: left + 248, bottom, width: 248, height: bottom - top };
    };
    column.sync();
    expect(bar.style.left).toBe("800px");
    agent.dataset.collapsed = "false";
    column.sync();
    const left = parseFloat(bar.style.left);
    expect(left + 52 <= 700 || left >= 948).toBe(true);
  });

  it("when a panel opens onto a free panel, the newest one docks and the older one stays", () => {
    panel.hidden = false;
    panel.style.left = "300px";
    panel.style.top = "100px";
    column.sync(); // the first panel is on screen, free
    second.hidden = false;
    second.style.left = "320px"; // restored onto the first one
    second.style.top = "150px";
    column.sync();
    expect(second.style.left).toBe("");
    expect(panel.style.left).toBe("300px");
  });
});
