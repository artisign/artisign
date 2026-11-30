import { describe, it, expect } from "vitest";
import { stackLayout, CARD_MIN_HEIGHT } from "./right-column.js";

const metrics = { foldedHeight: 48, foldedGap: 8 };
const open = { folded: false };
const folded = { folded: true };
const H = 806; // the column at 1440x900

describe("stackLayout (CHR-1321)", () => {
  it("one pane takes the whole column", () => {
    expect(stackLayout(H, [open], metrics)).toEqual([{ top: 0, height: H }]);
  });

  it("two panes: the newest 58 % at the bottom, the older 38 % on top, 4 % gap", () => {
    const [older, newest] = stackLayout(H, [open, open], metrics);
    expect(older).toEqual({ top: 0, height: 306 });
    expect(newest.height).toBe(468);
    expect(newest.top).toBe(306 + 32);
    expect(newest.top + newest.height).toBe(H);
  });

  it("three panes: the newest 58 %, the two older ones share the rest in opening order", () => {
    const [a, b, c] = stackLayout(H, [open, open, open], metrics);
    expect(a.height).toBe(137);
    expect(b.height).toBe(137);
    expect(c.height).toBe(468);
    expect(b.top).toBe(137 + 32);
    expect(c.top + c.height).toBe(H);
  });

  it("an older pane never gets below the minimum: the newest gives up the difference", () => {
    const [a, b, c, d] = stackLayout(H, [open, open, open, open], metrics);
    expect([a.height, b.height, c.height]).toEqual([CARD_MIN_HEIGHT, CARD_MIN_HEIGHT, CARD_MIN_HEIGHT]);
    expect(d.height).toBeLessThan(468);
    expect(d.top + d.height).toBe(H);
    const small = stackLayout(600, [open, open, open], metrics);
    expect(small[0].height).toBe(CARD_MIN_HEIGHT);
    expect(small[2].top + small[2].height).toBe(600);
  });

  it("a folded pane is only its head and not part of the split", () => {
    const [head, panel] = stackLayout(H, [folded, open], metrics);
    expect(head).toEqual({ top: 0, height: 48 });
    expect(panel).toEqual({ top: 56, height: H - 56 });
    const [, a, b] = stackLayout(H, [folded, open, open], metrics);
    expect(a.top).toBe(56);
    expect(b.top + b.height).toBe(H);
    expect(a.height).toBeGreaterThan(b.height * 0.5);
  });
});
