// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { revealInScrollParents } from "./usecases-shot.js";

describe("revealInScrollParents", () => {
  it("scrolls an overflow container (also overflow:hidden) so the element is in view, and nothing else", () => {
    document.body.innerHTML = `<div id="box" style="overflow:hidden"><div id="el"></div></div>`;
    const box = document.getElementById("box");
    const el = document.getElementById("el");
    Object.defineProperty(box, "scrollHeight", { value: 800, configurable: true });
    Object.defineProperty(box, "clientHeight", { value: 200, configurable: true });
    box.getBoundingClientRect = () => ({ top: 0, bottom: 200 });
    el.getBoundingClientRect = () => ({ top: 500, bottom: 560 });
    revealInScrollParents(el);
    expect(box.scrollTop).toBe(372);
  });
});
