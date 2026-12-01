// CHR-1342 — the stylesheet's side of the avatar rules that jsdom cannot show.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cwd } from "node:process";

const css = readFileSync(resolve(cwd(), "src/preview/style.css"), "utf8");
/** The body of the first rule whose selector is exactly `selector` (at any nesting level). */
const rule = (selector) => {
  const start = css.indexOf(`${selector} {`);
  expect(start, `rule ${selector}`).toBeGreaterThan(-1);
  return css.slice(css.indexOf("{", start) + 1, css.indexOf("}", start));
};

describe("avatar movement", () => {
  it("the glide exists only where the user has not asked for reduced motion; the fade is always there", () => {
    const media = css.indexOf("@media (prefers-reduced-motion: no-preference) {\n  .agent-presence[data-glide]");
    expect(media).toBeGreaterThan(-1);
    expect(css.slice(media, css.indexOf("\n}\n", media))).toContain("translate var(--motion-agent-glide) var(--motion-ease-glide)");
    expect(rule(".agent-presence")).toContain("transition: opacity var(--motion-agent-fade) var(--motion-ease-fade)");
    expect(rule(".agent-presence")).not.toContain("translate var(--motion-agent-glide)");
  });

  it("has an identity translate, so the stacking context never changes when it moves", () => {
    expect(rule(".agent-presence")).toContain("translate: 0px;");
  });

  it("never takes a click", () => {
    expect(rule(".agent-presence")).toContain("pointer-events: none;");
    expect(rule(".agent-layer")).toContain("pointer-events: none;");
  });
});

describe("over a user's screen", () => {
  it("keeps the light ring, the light stack flag and its text in dark chrome", () => {
    const body = rule(".agent-layer-frame");
    for (const name of ["--chrome-raised", "--chrome-text", "--chrome-field", "--chrome-shadow-raised"]) expect(body).toContain(`${name}:`);
    expect(body).toContain("--chrome-raised: #ffffff;");
  });
});
