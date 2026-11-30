// CHR-1327 — the view switch's routes and the stylesheet's geometry (jsdom lays nothing out, so the CSS rules are pinned as text).
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { routeFor, sectionFromRoute, VIEWS } from "./usecases-view-switch.js";

describe("routes", () => {
  it("round-trips every view through its URL fragment", () => {
    expect(VIEWS.map((v) => routeFor(v.id))).toEqual(["#/usecases", "#/usecases/personas", "#/usecases/world", "#/usecases/data-objects"]);
    for (const v of VIEWS) expect(sectionFromRoute(routeFor(v.id))).toBe(v.id);
  });

  it("reads nothing into other fragments", () => {
    for (const hash of ["", "#", "#/usecases/nope", "#/other", "#usecases", "#/usecases/personas/x"]) expect(sectionFromRoute(hash)).toBeNull();
    expect(sectionFromRoute("#/usecases/")).toBe("cases");
  });
});

describe("stylesheet", () => {
  const css = readFileSync(new URL("./usecases-view-switch.css", import.meta.url), "utf8");
  const html = readFileSync(new URL("./index.html", import.meta.url), "utf8");

  it("is linked after style.css", () => {
    expect(html.indexOf("/usecases-view-switch.css")).toBeGreaterThan(html.indexOf("/style.css"));
  });

  it("sits 66px from the top, centred on the window, and the main column starts at 122px", () => {
    expect(css).toMatch(/\.uc-view-switch-anchor\s*\{[^}]*top:\s*66px[^}]*left:\s*50%/);
    expect(css).toMatch(/--content-top-view-switch:\s*122px/);
    expect(css).toMatch(/#app\[data-shell-view="usecases"\] #usecases-view\s*\{\s*padding-top:\s*var\(--content-top-view-switch\)/);
  });

  it("shows the pool title (the h1 is no longer visually hidden)", () => {
    expect(css).toMatch(/\.uc-pool-title\s*\{[^}]*position:\s*static/);
  });
});
