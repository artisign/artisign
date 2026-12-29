// The DOM tests see the `hidden` attribute only: a class with its own `display` would still draw the element.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cwd } from "node:process";

const css = readFileSync(resolve(cwd(), "src/preview/style.css"), "utf8");

describe("hidden tabs", () => {
  it("review 1: a hidden tab is not drawn", () => {
    expect(css).toMatch(/\.seg-tab\[hidden\]\s*\{\s*display:\s*none;/);
  });
});
