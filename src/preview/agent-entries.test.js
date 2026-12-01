// CHR-1343 — where an agent's avatar hangs (agent-entries.js `entryAnchor`): the first rule that matches wins, so an agent is in one place only.
import { describe, it, expect } from "vitest";
import { entryAnchor, placeLabel, viewOfEvent, anchorWhere } from "./agent-entries.js";

const ev = (tool, target) => ({ tool, target, kind: "read", nodes: [], ok: true, at: 1 });
const screen = (name) => ev("get_screen", { kind: "screen", name });
const mockup = (name) => ev("get_mockup", { kind: "mockup", name });
const uc = (kind, name) => ev("get_use_case", { kind, name });

const base = {
  view: "screens",
  navTab: "screens",
  currentScreen: "home",
  currentMockup: null,
  screenNames: ["home", "cart", "checkout"],
  mockupNames: ["onboarding", "nav"],
  boardHasTile: () => false,
  useCases: null,
};
const ucCtx = (over = {}, ucOver = {}) => ({
  ...base,
  view: "usecases",
  useCases: { section: "cases", openCaseId: "open", listFolded: false, hasCaseRow: (id) => id === "listed", caseShows: (kind, id) => id === "shown", ...ucOver },
  ...over,
});

describe("viewOfEvent", () => {
  it("names the view of a target, and of the calls that have none", () => {
    expect(viewOfEvent(screen("a"))).toBe("screens");
    expect(viewOfEvent(mockup("a"))).toBe("screens");
    expect(viewOfEvent(ev("get_node", { kind: "component", name: "btn" }))).toBe("design-system");
    expect(viewOfEvent(ev("get_node", { kind: "pattern", name: "p" }))).toBe("design-system");
    expect(viewOfEvent(ev("set_tokens", { kind: "token", name: "color.accent" }))).toBe("design-system");
    expect(viewOfEvent(uc("use_case", "x"))).toBe("usecases");
    expect(viewOfEvent(uc("persona", "x"))).toBe("usecases");
    expect(viewOfEvent(uc("data_object", "x"))).toBe("usecases");
    expect(viewOfEvent(ev("get_design_system", null))).toBe("design-system");
    expect(viewOfEvent(ev("set_tokens", null))).toBe("design-system");
    expect(viewOfEvent(ev("list_use_cases", null))).toBe("usecases");
    expect(viewOfEvent(ev("get_project", null))).toBeNull();
  });
});

describe("entryAnchor in the Screens view", () => {
  it("the open screen is the canvas's (CHR-1342): no entry", () => {
    expect(entryAnchor(screen("home"), base)).toEqual({ place: "in-view", owner: "CHR-1342" });
  });

  it("with Compare on the canvas is not drawn: the open screen is on its row", () => {
    expect(entryAnchor(screen("home"), { ...base, comparing: true })).toEqual({ place: "screen-row", name: "home" });
    expect(entryAnchor(screen("home"), { ...base, comparing: true, navTab: "mockups" })).toEqual({ place: "nav-tab", tab: "screens" });
  });

  it("another screen is on its row of the Screens list", () => {
    expect(entryAnchor(screen("cart"), base)).toEqual({ place: "screen-row", name: "cart" });
  });

  it("a screen the list does not have (deleted) is on the card's Screens tab", () => {
    expect(entryAnchor(screen("gone"), base)).toEqual({ place: "nav-tab", tab: "screens" });
  });

  it("with the Mockups list open, a screen is on the card's Screens tab; a mockup is on its row, or on the Mockups tab when the row is not there", () => {
    const mockups = { ...base, navTab: "mockups" };
    expect(entryAnchor(screen("cart"), mockups)).toEqual({ place: "nav-tab", tab: "screens" });
    expect(entryAnchor(mockup("nav"), mockups)).toEqual({ place: "mockup-row", name: "nav" });
    expect(entryAnchor(mockup("gone"), mockups)).toEqual({ place: "nav-tab", tab: "mockups" });
  });

  it("with the Screens list open, a mockup is on the card's Mockups tab", () => {
    expect(entryAnchor(mockup("nav"), base)).toEqual({ place: "nav-tab", tab: "mockups" });
  });

  it("the open mockup is the open view's (CHR-1345): no entry — and a screen call while a mockup is open is not on the canvas", () => {
    const open = { ...base, navTab: "mockups", currentScreen: null, currentMockup: "nav" };
    expect(entryAnchor(mockup("nav"), open)).toEqual({ place: "in-view", owner: "CHR-1345" });
    expect(entryAnchor(screen("home"), { ...open, navTab: "screens" })).toEqual({ place: "screen-row", name: "home" });
    expect(entryAnchor(screen("home"), { ...base, currentScreen: "home", currentMockup: "nav" })).toEqual({ place: "screen-row", name: "home" });
  });

  it("the other views' targets hang under their top-bar tab", () => {
    expect(entryAnchor(ev("get_node", { kind: "component", name: "btn" }), base)).toEqual({ place: "view-tab", view: "design-system" });
    expect(entryAnchor(ev("get_design_system", null), base)).toEqual({ place: "view-tab", view: "design-system" });
    expect(entryAnchor(uc("use_case", "x"), base)).toEqual({ place: "view-tab", view: "usecases" });
    expect(entryAnchor(uc("persona", "x"), base)).toEqual({ place: "view-tab", view: "usecases" });
  });

  it("a call about no view has no place", () => {
    expect(entryAnchor(ev("get_project", null), base)).toBeNull();
  });
});

describe("entryAnchor on the Board", () => {
  const board = { ...base, view: "board", boardHasTile: (name) => name === "cart" };
  it("a screen with a tile is the Board's (CHR-1342); another is on its row", () => {
    expect(entryAnchor(screen("cart"), board)).toEqual({ place: "in-view", owner: "CHR-1342" });
    expect(entryAnchor(screen("checkout"), board)).toEqual({ place: "screen-row", name: "checkout" });
  });
});

describe("entryAnchor in the Design System view", () => {
  const ds = { ...base, view: "design-system" };
  it("screens and mockups hang under the Screens tab; its own targets are CHR-1345's", () => {
    expect(entryAnchor(screen("cart"), ds)).toEqual({ place: "view-tab", view: "screens" });
    expect(entryAnchor(mockup("nav"), ds)).toEqual({ place: "view-tab", view: "screens" });
    expect(entryAnchor(ev("get_node", { kind: "component", name: "btn" }), ds)).toEqual({ place: "in-view", owner: "CHR-1345" });
    expect(entryAnchor(ev("set_tokens", null), ds)).toEqual({ place: "in-view", owner: "CHR-1345" });
    expect(entryAnchor(uc("use_case", "x"), ds)).toEqual({ place: "view-tab", view: "usecases" });
  });
});

describe("entryAnchor in the Use Cases view", () => {
  it("another view's targets hang under their tab", () => {
    expect(entryAnchor(screen("cart"), ucCtx())).toEqual({ place: "view-tab", view: "screens" });
    expect(entryAnchor(ev("get_node", { kind: "component", name: "btn" }), ucCtx())).toEqual({ place: "view-tab", view: "design-system" });
  });

  it("the open case is the view's (CHR-1345)", () => {
    expect(entryAnchor(uc("use_case", "open"), ucCtx())).toEqual({ place: "in-view", owner: "CHR-1345" });
  });

  it("another case is on its list row, or on the list button while the list is folded, or on the Use cases tab when it has no row", () => {
    expect(entryAnchor(uc("use_case", "listed"), ucCtx())).toEqual({ place: "uc-row", id: "listed" });
    expect(entryAnchor(uc("use_case", "listed"), ucCtx({}, { listFolded: true }))).toEqual({ place: "uc-list-button" });
    expect(entryAnchor(uc("use_case", "other"), ucCtx())).toEqual({ place: "uc-subtab", section: "cases" });
  });

  it("a case while a pool shows is on the Use cases sub-view tab", () => {
    expect(entryAnchor(uc("use_case", "listed"), ucCtx({}, { section: "personas" }))).toEqual({ place: "uc-subtab", section: "cases" });
  });

  it("a persona or data object the open case shows, or the pool on screen shows, is the view's (CHR-1345); otherwise it is on its sub-view tab", () => {
    expect(entryAnchor(uc("persona", "shown"), ucCtx())).toEqual({ place: "in-view", owner: "CHR-1345" });
    expect(entryAnchor(uc("persona", "elsewhere"), ucCtx())).toEqual({ place: "uc-subtab", section: "personas" });
    expect(entryAnchor(uc("data_object", "elsewhere"), ucCtx())).toEqual({ place: "uc-subtab", section: "objects" });
    expect(entryAnchor(uc("persona", "elsewhere"), ucCtx({}, { section: "personas" }))).toEqual({ place: "in-view", owner: "CHR-1345" });
    expect(entryAnchor(uc("persona", "elsewhere"), ucCtx({}, { section: "objects" }))).toEqual({ place: "uc-subtab", section: "personas" });
    expect(entryAnchor(uc("persona", "shown"), ucCtx({}, { section: "objects" }))).toEqual({ place: "uc-subtab", section: "personas" });
  });

  it("a call on the use cases in general has nothing to point at: it is the view's", () => {
    expect(entryAnchor(ev("list_use_cases", null), ucCtx())).toEqual({ place: "in-view", owner: "CHR-1345" });
  });
});

describe("entryAnchor when the in-view anchor could not be drawn (CHR-1345)", () => {
  const no = { inViewShown: false };

  it("an open mockup's call falls through to its list row, or the Mockups tab while the Screens tab shows", () => {
    const open = { ...base, currentMockup: "nav", navTab: "mockups" };
    expect(entryAnchor(mockup("nav"), open)).toEqual({ place: "in-view", owner: "CHR-1345" });
    expect(entryAnchor(mockup("nav"), open, no)).toEqual({ place: "mockup-row", name: "nav" });
    expect(entryAnchor(mockup("nav"), { ...open, navTab: "screens" }, no)).toEqual({ place: "nav-tab", tab: "mockups" });
  });

  it("a Design System call falls through to the Design System tab", () => {
    const ds = { ...base, view: "design-system" };
    expect(entryAnchor(ev("get_node", { kind: "component", name: "btn" }), ds, no)).toEqual({ place: "view-tab", view: "design-system" });
    expect(entryAnchor(ev("set_tokens", null), ds, no)).toEqual({ place: "view-tab", view: "design-system" });
  });

  it("the open case falls through to its row or the folded list button; a persona or data object to its sub-view tab; a general call to the Use Cases tab", () => {
    expect(entryAnchor(uc("use_case", "open"), ucCtx({}, { hasCaseRow: () => true }), no)).toEqual({ place: "uc-row", id: "open" });
    expect(entryAnchor(uc("use_case", "open"), ucCtx({}, { listFolded: true }), no)).toEqual({ place: "uc-list-button" });
    expect(entryAnchor(uc("persona", "shown"), ucCtx(), no)).toEqual({ place: "uc-subtab", section: "personas" });
    expect(entryAnchor(uc("data_object", "x"), ucCtx({}, { section: "objects" }), no)).toEqual({ place: "uc-subtab", section: "objects" });
    expect(entryAnchor(ev("list_use_cases", null), ucCtx(), no)).toEqual({ place: "view-tab", view: "usecases" });
  });

  it("the canvas's and the Board's anchors are not affected", () => {
    expect(entryAnchor(screen("home"), base, no)).toEqual({ place: "in-view", owner: "CHR-1342" });
  });
});

describe("words", () => {
  it("placeLabel says where the roster's dashed seat is", () => {
    expect(placeLabel({ place: "in-view", owner: "CHR-1342" }, "screens")).toBe("on the canvas");
    expect(placeLabel({ place: "in-view", owner: "CHR-1345" }, "design-system")).toBe("in Design System");
    expect(placeLabel({ place: "in-view", owner: "CHR-1345" }, "screens")).toBe("in the open mockup");
    expect(placeLabel({ place: "in-view", owner: "CHR-1345" }, "usecases")).toBe("in Use Cases");
    expect(placeLabel({ place: "screen-row", name: "a" }, "screens")).toBe("in the screen list");
    expect(placeLabel({ place: "nav-tab", tab: "mockups" }, "screens")).toBe("in Mockups");
    expect(placeLabel({ place: "view-tab", view: "usecases" }, "screens")).toBe("in Use Cases");
    expect(placeLabel({ place: "uc-list-button" }, "usecases")).toBe("in Use Cases");
    expect(placeLabel(null, "screens")).toBe("working");
  });

  it("anchorWhere says where a stack is", () => {
    expect(anchorWhere({ place: "view-tab", view: "design-system" })).toBe("the Design System tab");
    expect(anchorWhere({ place: "uc-subtab", section: "objects" })).toBe("the Data objects tab");
    expect(anchorWhere({ place: "screen-row", name: "cart" })).toBe("cart in the screen list");
  });
});

describe("the use cases in the Use Cases view (CHR-1349)", () => {
  const inView = { place: "in-view", owner: "CHR-1345" };

  it("generate_personas belongs to the Use Cases view and hangs where a call on the use cases in general does", () => {
    const gen = ev("generate_personas", null);
    expect(viewOfEvent(gen)).toBe("usecases");
    expect(entryAnchor(gen, ucCtx())).toEqual(inView);
    expect(entryAnchor(gen, base)).toEqual({ place: "view-tab", view: "usecases" });
    expect(entryAnchor(gen, ucCtx(), { inViewShown: false })).toEqual({ place: "view-tab", view: "usecases" });
  });

  it("a write of several items is about the first pane it changed", () => {
    const write = (nodes) => ({ ...ev("set_use_cases", null), kind: "write", nodes });
    expect(entryAnchor(write(["use_case:open.step:s1", "use_case:listed.goal"]), ucCtx())).toEqual(inView);
    expect(entryAnchor(write(["use_case:listed.goal", "use_case:open.header"]), ucCtx())).toEqual({ place: "uc-row", id: "listed" });
    expect(entryAnchor(write(["use_case:listed.goal"]), ucCtx({}, { listFolded: true }))).toEqual({ place: "uc-list-button" });
    expect(entryAnchor(write(["persona:shown"]), ucCtx())).toEqual(inView);
    expect(entryAnchor(write(["persona:other"]), ucCtx())).toEqual({ place: "uc-subtab", section: "personas" });
    expect(entryAnchor(write([]), ucCtx())).toEqual(inView);
  });
});
