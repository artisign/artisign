import { readdir, readFile } from "node:fs/promises";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { CHECK_IDS } from "./engine.js";

// Pins the check table of docs/agent-guide.md: one row per check with id, severity, what it needs and an example.
const GUIDE_URL = new URL("../../docs/agent-guide.md", import.meta.url);
const CHECKS_URL = new URL("./checks/", import.meta.url);

/** The severities a check can report, read from the sources: every object literal that names a `check` and a `severity`. */
async function reportedSeverities(): Promise<Map<string, Set<string>>> {
  const found = new Map<string, Set<string>>();
  const files = (await readdir(CHECKS_URL)).filter(
    (name) => name.endsWith(".ts") && !name.endsWith(".test.ts"),
  );
  for (const file of files) {
    const text = await readFile(new URL(file, CHECKS_URL), "utf8");
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    const constants = new Map<string, string>();
    const literals = (node: ts.Node): string[] => {
      if (ts.isStringLiteral(node)) return [node.text];
      if (ts.isConditionalExpression(node))
        return [...literals(node.whenTrue), ...literals(node.whenFalse)];
      throw new Error(`${file}: cannot read the severity "${node.getText()}"`);
    };
    const visit = (node: ts.Node): void => {
      if (
        ts.isVariableDeclaration(node) &&
        node.initializer &&
        ts.isStringLiteral(node.initializer)
      )
        constants.set(node.name.getText(), node.initializer.text);
      if (ts.isObjectLiteralExpression(node)) {
        const properties = new Map(
          node.properties
            .filter((p) => ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p))
            .map((p) => [p.name.getText(), ts.isPropertyAssignment(p) ? p.initializer : p.name]),
        );
        const check = properties.get("check");
        const severity = properties.get("severity");
        if (check && severity) {
          const id = constants.get(check.getText());
          if (id === undefined) throw new Error(`${file}: unknown check "${check.getText()}"`);
          const values = found.get(id) ?? new Set<string>();
          for (const value of literals(severity)) values.add(value);
          found.set(id, values);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return found;
}

/** The cells of a Markdown table row; `\|` inside a cell (finding ids have pipes) is not a separator. */
const cellsOf = (line: string): string[] =>
  line
    .trim()
    .replace(/^\||\|$/g, "")
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim());
const idOf = (cells: string[]): string => cells[0]!.replaceAll("`", "");

/** The body rows of every table of the guide that lists at least one check. */
async function checkRows(): Promise<string[][]> {
  const tables: string[][][] = [[]];
  for (const line of (await readFile(GUIDE_URL, "utf8")).split("\n")) {
    if (line.trim().startsWith("|")) tables.at(-1)!.push(cellsOf(line));
    else if (tables.at(-1)!.length) tables.push([]);
  }
  return tables
    .filter((table) => table.some((cells) => CHECK_IDS.includes(idOf(cells))))
    .flatMap((table) => table.slice(2)); // header and divider
}

describe("the check table of the agent guide", () => {
  it("can read the severity of every check from the sources", async () => {
    const severities = await reportedSeverities();
    expect([...severities.keys()].sort()).toEqual([...CHECK_IDS].sort());
  });

  it("names no check that does not exist", async () => {
    const ids = (await checkRows()).map(idOf);
    expect(ids.filter((id) => !CHECK_IDS.includes(id))).toEqual([]);
  });

  it.each(CHECK_IDS)("has one complete row for %s", async (id) => {
    const rows = (await checkRows()).filter((cells) => idOf(cells) === id);
    expect(rows).toHaveLength(1);
    const cells = rows[0]!;
    expect(cells).toHaveLength(4);
    expect(cells.filter((cell) => cell === "" || cell === "-")).toEqual([]);
    const listed = new Set(cells[1]!.toLowerCase().match(/inconsistency|gap|hint/g) ?? []);
    expect([...listed].sort()).toEqual([...(await reportedSeverities()).get(id)!].sort());
  });
});
