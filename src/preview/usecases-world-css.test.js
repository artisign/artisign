// CHR-1313 — the World pool's stylesheet. jsdom lays nothing out, so these tests hold what the geometry rests on: the file is linked, it
// takes its colours from the chrome variables, and the tables scroll sideways instead of cutting a column.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cwd } from "node:process";

const read = (file) => readFileSync(resolve(cwd(), "src/preview", file), "utf8");
const css = read("usecases-world.css");

function rule(selector) {
  const start = css.lastIndexOf(`\n${selector} {`);
  expect(start, `rule ${selector}`).toBeGreaterThan(-1);
  return css.slice(css.indexOf("{", start) + 1, css.indexOf("\n}", start));
}

describe("world pool stylesheet (CHR-1313)", () => {
  it("is linked from the page, after the main stylesheet", () => {
    const html = read("index.html");
    expect(html.indexOf('href="/usecases-world.css"')).toBeGreaterThan(html.indexOf('href="/style.css"'));
  });

  it("uses the chrome variables only: no hex or rgb colour of its own", () => {
    const withoutUris = css.replaceAll(/url\("data:[^"]*"\)/g, "");
    expect(withoutUris).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(withoutUris).not.toMatch(/\brgba?\(/);
  });

  it("lets a table scroll sideways inside its card and keeps the row header readable", () => {
    expect(rule(".uc-ps-table")).toMatch(/overflow-x:\s*auto/);
    expect(rule(".uc-ps-table tbody th")).toMatch(/white-space:\s*normal/); // the row header wraps (CHR-1325)
    expect(rule(".uc-ps-table tbody th")).toMatch(/position:\s*sticky/);
  });

  it("gives the wide dialog its width through the dialog's own variable", () => {
    expect(rule("dialog.uc-float-dialog.is-wide")).toMatch(/--fd-width:\s*820px/);
  });

  it("paints a warning entry and its second row with one amber fill", () => {
    const block = css.slice(css.indexOf(".uc-ps-table .uc-pool-row.has-warning > *,"));
    expect(block.slice(0, block.indexOf("}"))).toContain(".uc-ps-table .is-warning-row td");
    expect(block).toContain("var(--chrome-warning-subtle)");
  });
});
