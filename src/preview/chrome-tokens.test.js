// CHR-1267 — the shell's new chrome tokens are the design system's, by value and by role name (the design project `design/design-system/tokens.json` is the source; style.css mirrors it as custom properties for light and dark).
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cwd } from "node:process";

const css = readFileSync(resolve(cwd(), "src/preview/style.css"), "utf8");
const tokens = JSON.parse(readFileSync(resolve(cwd(), "design/design-system/tokens.json"), "utf8"));

/** The declarations of the first rule whose selector is exactly `selector`. */
function declarations(selector) {
  const start = css.indexOf(`\n${selector} {`);
  expect(start, `rule ${selector}`).toBeGreaterThan(-1);
  const body = css.slice(css.indexOf("{", start) + 1, css.indexOf("\n}", start));
  const map = new Map();
  for (const match of body.matchAll(/^\s*(--[\w-]+):\s*(.+?);\s*$/gm)) map.set(match[1], match[2]);
  return map;
}
const norm = (value) => value.replaceAll(/\s+/g, " ").trim().toLowerCase();

const CHROME = ["workspace", "workspace-dot", "float", "shadow-card", "shadow-frame", "shadow-raised", "hint", "hint-text", "agent", "agent-subtle", "cluster", ...[1, 2, 3, 4, 5].flatMap((n) => [`agent-${n}`, `agent-${n}-on`])];

describe.each([
  ["light", ":root", "chrome-light"],
  ["dark", ':root[data-theme="dark"]', "chrome-dark"],
])("chrome tokens, %s", (_name, selector, group) => {
  const vars = declarations(selector);
  it.each(CHROME)("--chrome-%s mirrors %s.<role> by value", (role) => {
    expect(tokens[group][role], `${group}.${role} in the design system`).toBeDefined();
    expect(norm(vars.get(`--chrome-${role}`) ?? ""), `--chrome-${role}`).toBe(norm(tokens[group][role]));
  });
});

describe("themeless chrome scales", () => {
  const vars = declarations(":root");
  it.each(["card", "item", "frame", "inset"])("--radius-%s mirrors radius.%s", (role) => {
    expect(vars.get(`--radius-${role}`)).toBe(tokens.radius[role]);
  });
  it.each(["tool", "toolbar", "float-control", "field-lg", "tag", "nav-card", "agent-bar", "dot-grid", "presence"])("--size-%s mirrors size.%s", (role) => {
    expect(vars.get(`--size-${role}`)).toBe(tokens.size[role]);
  });
  // CHR-1342 — how an agent avatar moves (design `motion.agent-*`, `motion.ease-*`).
  it.each(["agent-glide", "agent-fade", "ease-glide", "ease-fade"])("--motion-%s mirrors motion.%s", (role) => {
    expect(tokens.motion[role], `motion.${role} in the design system`).toBeDefined();
    expect(norm(vars.get(`--motion-${role}`) ?? "")).toBe(norm(tokens.motion[role]));
  });
});

// CHR-1334 — comment colours by author (design CHR-1335): the setting is off by default. The base binds the neutral values; `:root.comment-colours` rebinds the same names to the themeless `comment.*` author colours.
describe("comment colours, setting off (the base)", () => {
  const OFF_CHROME = {
    human: "comment-off", agent: "comment-off", "human-resolved": "comment-off", "agent-resolved": "comment-off",
    "human-tint": "comment-off-tint", "agent-tint": "comment-off-tint", "resolved-tint": "comment-off-tint",
    "human-edge": "comment-off-edge", "agent-edge": "comment-off-edge", "resolved-edge": "comment-off-edge",
    "human-frame": "comment-off-frame", "agent-frame": "comment-off-frame", "resolved-frame": "comment-off-frame",
    text: "comment-off-text", icon: "comment-off-icon", "on-edge": "comment-off-on-edge",
    field: "comment-off-field", "field-border": "comment-off-field-border", placeholder: "comment-off-placeholder",
  };
  describe.each([
    ["light", ":root", "chrome-light"],
    ["dark", ':root[data-theme="dark"]', "chrome-dark"],
  ])("--chrome-comment-*, %s", (_name, selector, group) => {
    const vars = declarations(selector);
    it.each(Object.entries(OFF_CHROME))("--chrome-comment-%s mirrors the group's %s", (name, role) => {
      expect(tokens[group][role], `${group}.${role}`).toBeDefined();
      expect(norm(vars.get(`--chrome-comment-${name}`) ?? ""), `--chrome-comment-${name}`).toBe(norm(tokens[group][role]));
    });
  });

  const PINS_OFF = {
    "--comment-human": "off", "--comment-agent": "off", "--comment-human-edge": "off-edge", "--comment-agent-edge": "off-edge",
    "--comment-human-resolved": "off-resolved", "--comment-agent-resolved": "off-resolved",
    "--comment-human-resolved-edge": "off-resolved-edge", "--comment-agent-resolved-edge": "off-resolved-edge",
    "--comment-on": "on", "--comment-ring": "ring",
  };
  it.each(Object.entries(PINS_OFF))("%s mirrors comment.%s", (name, role) => {
    // The first `:root` rule is the chrome block; the pin variables are in the comment block further down.
    const pinRule = css.slice(css.indexOf("\n:root {\n  --comment-human:"));
    const value = pinRule.match(new RegExp(`${name}:\\s*(.+?);`))?.[1] ?? "";
    expect(norm(value), name).toBe(norm(tokens.comment[role]));
  });
});

describe("comment colours, setting on (:root.comment-colours)", () => {
  const vars = declarations(":root.comment-colours");
  const ON = {
    "--comment-human": "human", "--comment-agent": "agent", "--comment-human-edge": "human-edge", "--comment-agent-edge": "agent-edge",
    "--comment-human-resolved": "human-resolved", "--comment-agent-resolved": "agent-resolved",
    "--comment-human-resolved-edge": "human-resolved-edge", "--comment-agent-resolved-edge": "agent-resolved-edge",
    "--chrome-comment-human": "human", "--chrome-comment-agent": "agent",
    "--chrome-comment-human-tint": "human-tint", "--chrome-comment-agent-tint": "agent-tint",
    "--chrome-comment-human-edge": "human-edge", "--chrome-comment-agent-edge": "agent-edge",
    "--chrome-comment-human-frame": "human-frame", "--chrome-comment-agent-frame": "agent-frame",
    "--chrome-comment-human-resolved": "human-resolved", "--chrome-comment-agent-resolved": "agent-resolved",
    "--chrome-comment-resolved-tint": "resolved-tint", "--chrome-comment-resolved-edge": "human-resolved-edge",
    "--chrome-comment-resolved-frame": "resolved-frame", "--chrome-comment-text": "on", "--chrome-comment-icon": "icon",
    "--chrome-comment-on-edge": "on-edge", "--chrome-comment-field": "field", "--chrome-comment-field-border": "field-border",
    "--chrome-comment-placeholder": "placeholder",
  };
  it.each(Object.entries(ON))("%s mirrors comment.%s", (name, role) => {
    expect(tokens.comment[role], `comment.${role}`).toBeDefined();
    expect(norm(vars.get(name) ?? ""), name).toBe(norm(tokens.comment[role]));
  });

  it("is declared after the dark theme block, so equal specificity resolves to the author colours", () => {
    expect(css.indexOf("\n:root.comment-colours {")).toBeGreaterThan(css.indexOf('\n:root[data-theme="dark"] {'));
  });
});
