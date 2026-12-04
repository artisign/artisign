import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cwd } from "node:process";

const css = readFileSync(resolve(cwd(), "src/preview/style.css"), "utf8");

// Rules per selector, comments stripped.
const rules = [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selector: m[1].trim(), body: m[2] }));

describe("last-author colour in style.css (CHR-1359)", () => {
  it("sets --comment-last-edge / --comment-last-w only while the setting is on", () => {
    const setters = rules.filter((r) => /--comment-last-(edge|w)\s*:/.test(r.body));
    expect(setters.length).toBeGreaterThan(0);
    for (const r of setters) expect(r.selector.startsWith(":root.comment-colours")).toBe(true);
  });

  it("gives every agent palette slot its own rim, plus a human and a fallback agent rim", () => {
    const edge = (sel) => rules.find((r) => r.selector.includes(sel))?.body.match(/--comment-last-edge:\s*([^;]+)/)?.[1];
    expect(edge('[data-last]:not')).toBe("var(--comment-human-edge)");
    expect(edge('[data-last="agent"]:not')).toBe("var(--comment-agent-edge)");
    const slots = [1, 2, 3, 4, 5].map((n) => edge(`[data-last-slot="${n}"]`));
    expect(slots).toEqual([1, 2, 3, 4, 5].map((n) => `var(--comment-slot-${n})`));
    expect(new Set(slots).size).toBe(5);
  });

  it("pin, popover and rows read the variables with today's value as the fallback", () => {
    const body = (sel) => rules.find((r) => r.selector === sel)?.body ?? "";
    expect(body(".comment-pin")).toContain("border: 2px solid var(--comment-last-edge, var(--comment-human-edge))");
    expect(body(".comment-pin[data-kind=\"agent\"]")).toContain("var(--comment-last-edge, var(--comment-agent-edge))");
    expect(body(".comment-pin[data-state=\"resolved\"]")).toContain("var(--comment-last-edge, var(--comment-human-resolved-edge))");
    expect(body(".comment-popover")).toContain("border: var(--comment-last-w, 1px) solid var(--comment-last-edge, var(--cc-frame))");
    for (const sel of [".comment-row", ".board-comment-row"]) {
      expect(body(sel)).toContain("inset 0 0 0 var(--comment-last-w, 1px) var(--comment-last-edge, color-mix(");
      expect(body(`${sel}[data-state="resolved"]`)).toContain("inset 0 0 0 var(--comment-last-w, 0px) var(--comment-last-edge, transparent)");
    }
  });

  it("the slot colours are the avatars' light palette", () => {
    for (let n = 1; n <= 5; n++) {
      const avatar = css.match(new RegExp(`--chrome-agent-${n}:\\s*(#[0-9a-f]{6})`, "i"))?.[1];
      const slot = css.match(new RegExp(`--comment-slot-${n}:\\s*(#[0-9a-f]{6})`, "i"))?.[1];
      expect(slot).toBe(avatar);
    }
  });
});
