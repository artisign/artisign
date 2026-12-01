// CHR-1268 — which tools apply where (the old mode-toggle rules, plus the panels).
import { describe, it, expect } from "vitest";
import { TOOLS, toolShown, toolStates } from "./tool-states.js";
import { readFileSync } from "node:fs";

const where = (over = {}) => ({ view: "screens", showMockup: false, comparing: false, hasScreen: true, ...over });
// Coverage (CHR-1311) has its own tests below: outside the Use Cases view it is always greyed, which the lists of the other tools leave out.
const disabled = (states) => Object.entries(states).filter(([id, s]) => s.disabled && id !== "coverage").map(([id]) => id);

describe("toolStates", () => {
  it("everything applies to an open screen in the Screens view", () => {
    expect(disabled(toolStates(where()))).toEqual([]);
  });

  it("comparing: comment, inspect and comments are off with the reason; notes and flow (leaves Compare) stay", () => {
    const states = toolStates(where({ comparing: true }));
    expect(disabled(states)).toEqual(["comment", "inspect", "comments", "showResolved"]);
    expect(states.comment.reason).toBe("Not available while comparing variants");
    expect(states.notes).toEqual({ disabled: false, reason: "" });
  });

  it("a mockup: only comment, comments and show resolved apply (CHR-1263, CHR-1270)", () => {
    const states = toolStates(where({ showMockup: true }));
    expect(disabled(states)).toEqual(["inspect", "notes", "flow"]);
    expect(states.inspect.reason).toBe("Not available for mockups");
  });

  describe("the Board (design `board-view*`, `board-comments*`)", () => {
    const board = (over = {}) => toolStates(where({ view: "board", board: { commentsOn: true, tileCount: 5, openCount: 6, edgesOn: true, clustersOn: true, anyExpanded: true, ...over } }));

    it("comment and inspect apply (CHR-1295, CHR-1296); notes alone is greyed, in the design's words", () => {
      const states = board();
      expect(disabled(states)).toEqual(["notes"]);
      expect(states.comment).toEqual({ disabled: false, reason: "" });
      expect(states.inspect).toEqual({ disabled: false, reason: "" });
      expect(states.notes.name).toBe("Notes, not available on the Board");
    });

    it("comment and inspect need a tile: with nothing on the board they say so", () => {
      const states = board({ tileCount: 0, openCount: 0 });
      expect(states.comment.name).toBe("Comment, nothing on the board");
      expect(states.inspect.name).toBe("Inspect, nothing on the board");
      expect(states.comment.hint).toBe("Nothing on the board");
    });

    it("comments, show resolved, flow arrows, clusters and collapse all apply, named as the design names them", () => {
      const states = board();
      expect(states.comments).toEqual({ disabled: false, reason: "", name: "Comments, 6 open" });
      expect(states.showResolved.name).toBe("Show resolved comments");
      expect(states.flow.name).toBe("Flow arrows");
      expect(states.clusters.name).toBe("Clusters");
      expect(states.collapseAll.name).toBe("Collapse all clusters");
      expect(board({ openCount: 0 }).comments.name).toBe("Comments");
    });

    it("Show resolved is a switch on its own (CHR-1292): never greyed by the data, with the comments off or nothing on the board", () => {
      expect(board({ commentsOn: false }).showResolved.disabled).toBe(false);
      expect(board({ tileCount: 0, openCount: 0 }).showResolved.disabled).toBe(false);
    });

    it("nothing on the board: comments and collapse all are greyed and say so", () => {
      const states = board({ tileCount: 0 });
      expect(disabled(states)).toEqual(["comment", "inspect", "notes", "comments", "collapseAll"]);
      expect(states.comments.name).toBe("Comments, nothing on the board");
      expect(states.comments.hint).toBe("Nothing on the board");
      expect(states.collapseAll.name).toBe("Collapse all clusters, nothing on the board");
      expect(states.flow.disabled).toBe(false);
      expect(states.clusters.disabled).toBe(false);
    });

    it("collapse all is greyed while every cluster is collapsed, and while clusters are off", () => {
      const collapsed = board({ anyExpanded: false });
      expect(collapsed.collapseAll.name).toBe("Collapse all clusters, all are collapsed");
      expect(collapsed.collapseAll.hint).toBe("All clusters are collapsed");
      expect(board({ clustersOn: false }).collapseAll.disabled).toBe(true);
    });
  });

  it("the design system: nothing in the bar applies (the bar itself is hidden there)", () => {
    expect(disabled(toolStates(where({ view: "design-system" })))).toEqual(["comment", "inspect", "notes", "comments", "flow"]);
  });

  it("Use Cases (CHR-1328): Comment and Comments apply to the cards; Inspect, Notes and Flow are greyed out with the hint; the views are no tools (CHR-1327)", () => {
    const states = toolStates(where({ view: "usecases" }));
    expect(disabled(states)).toEqual(["inspect", "notes", "flow"]);
    expect(states.comment).toEqual({ disabled: false, reason: "" });
    expect(states.comments).toEqual({ disabled: false, reason: "" });
    for (const key of ["inspect", "notes", "flow"]) expect(states[key].reason).toBe("Not available in this view");
    for (const key of ["personas", "world", "objects"]) expect(states[key]).toBeUndefined();
    expect(states.showResolved).toBeUndefined();
  });

  describe("Coverage (CHR-1311)", () => {
    it("applies in Use Cases while a case is open in the storyboard", () => {
      expect(toolStates(where({ view: "usecases", coverageAvailable: true })).coverage).toEqual({ disabled: false, reason: "" });
    });

    it("is greyed in Use Cases without an open case: unfolded list, a pool, nothing selected", () => {
      const state = toolStates(where({ view: "usecases", coverageAvailable: false })).coverage;
      expect(state).toMatchObject({ disabled: true, reason: "Coverage, open a use case first", name: "Coverage, open a use case first" });
    });

    it("is greyed on Screens, the Board and the design system: only on Use Cases", () => {
      for (const view of ["screens", "board", "design-system"]) {
        expect(toolStates(where({ view, coverageAvailable: true })).coverage).toMatchObject({ disabled: true, reason: "Coverage, only on Use Cases", hint: "Coverage, only on Use Cases" });
      }
    });

    it("is a panel tool, after Show resolved, and shows in every view (greyed where it cannot act)", () => {
      for (const view of ["screens", "board", "design-system", "usecases"]) expect(toolShown("coverage", view)).toBe(true);
    });
  });

  it("no screen open: the screen tools say so", () => {
    const states = toolStates(where({ hasScreen: false }));
    expect(disabled(states)).toEqual(["comment", "inspect", "notes", "comments", "flow", "showResolved"]);
    expect(states.flow.reason).toBe("No screen is open");
  });
});

describe("the tool bar config (CHR-1283, CHR-1288)", () => {
  it("lists the canvas tools first (Comment, Inspect, Flow), then the panel tools, the section tool (Coverage) last", () => {
    expect(TOOLS.filter((t) => t.group === "canvas").slice(0, 3).map((t) => t.key)).toEqual(["comment", "inspect", "flow"]);
    expect(TOOLS.filter((t) => t.group === "panel").map((t) => t.key)).toEqual(["notes", "comments", "showResolved"]);
    const groups = TOOLS.map((t) => t.group);
    expect(groups.indexOf("panel")).toBeGreaterThan(groups.lastIndexOf("canvas")); // the divider sits between two blocks, not inside one
  });

  it("Clusters and Collapse all show on the Board only; Show resolved in the Screens view and on the Board; the rest everywhere", () => {
    for (const key of ["clusters", "collapseAll"]) {
      expect(toolShown(key, "board")).toBe(true);
      for (const view of ["screens", "design-system", "usecases"]) expect(toolShown(key, view)).toBe(false);
    }
    expect(["screens", "board", "design-system", "usecases"].filter((v) => toolShown("showResolved", v))).toEqual(["screens", "board"]);
    for (const key of ["comment", "inspect", "flow", "notes", "comments"]) expect(["screens", "board"].every((v) => toolShown(key, v))).toBe(true);
  });

  it("Coverage is the section tool: the last group, after the panel tools; the Use Cases views are no tools (CHR-1327); the Board-only tools stay hidden on Use Cases", () => {
    expect(TOOLS.filter((t) => t.group === "section").map((t) => t.key)).toEqual(["coverage"]);
    expect(TOOLS.map((t) => t.group).lastIndexOf("panel")).toBeLessThan(TOOLS.map((t) => t.group).indexOf("section"));
    expect(TOOLS.map((t) => t.key)).not.toContain("personas");
    for (const key of ["clusters", "collapseAll", "showResolved"]) expect(toolShown(key, "usecases")).toBe(false);
    for (const key of ["comment", "inspect", "flow", "notes", "comments"]) expect(toolShown(key, "usecases")).toBe(true);
  });

  it("has no Design system tool (the view tab and key 3 switch views)", () => {
    expect(TOOLS.map((t) => t.key)).not.toContain("designSystem");
  });

  it("the stylesheet lets `hidden` win over the tool's display, so a hidden tool leaves no gap in the bar", () => {
    const css = readFileSync(new URL("./style.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.tool-btn\[hidden\],\s*\.tool-sep\[hidden\]\s*\{\s*display:\s*none;/);
  });
});
