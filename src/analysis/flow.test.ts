import { describe, expect, it } from "vitest";
import {
  analysisSnapshot,
  analysisStep,
  findingsOf,
  notCheckableOf,
  type CaseSpec,
  type SnapshotSpec,
} from "../tools/test-fixtures.js";
import { analyzeSnapshot } from "./engine.js";
import type { Edge, ScreenInfo, Snapshot } from "./types.js";

const MISSING = "flow.missing_edge";
const UNREACHABLE = "flow.unreachable";
const DEAD_END = "flow.dead_end";

const personas = [{ id: "reader" }, { id: "librarian" }, { id: "robot", kind: "agent" }];
const analyze = (spec: SnapshotSpec) => analyzeSnapshot(analysisSnapshot({ personas, ...spec }));

const screen = (name: string, extra: Partial<ScreenInfo> = {}): ScreenInfo => ({ name, ...extra });
const variantOf = (
  name: string,
  parent: string,
  kind: ScreenInfo["variant_kind"] = "overlay",
): ScreenInfo => screen(name, { variant_of: parent, variant_kind: kind });
const start = (name: string): ScreenInfo => screen(name, { flow_role: "start" });
const screens = (...names: string[]): ScreenInfo[] => names.map((name) => screen(name));
/** "a>b" is an edge from screen a to screen b. */
const edges = (...pairs: string[]): Edge[] =>
  pairs.map((pair, i) => {
    const [from_screen, to_screen] = pair.split(">") as [string, string];
    return { from_screen, from_node: `node-${i}`, event: "tap", to_screen };
  });
/** An edge somewhere else, so that the flows level runs although the screens under test have none. */
const elsewhere = edges("x>y");
const spare = screens("x", "y");

const by = (actor: string, id: string, target?: string) =>
  analysisStep(id, { actor, ...(target ? { target: { screen: target } } : {}) });
const user = (id: string, target?: string) => by("reader", id, target);
const system = (id: string, target?: string) => by("system", id, target);
const late = (extra: Record<string, unknown>) => ({
  id: "late",
  title: "Late",
  when: [{ subject: "system", property: "late", value: true }],
  ...extra,
});
const kid = (steps: unknown[]) => ({ id: "kid", title: "Kid", when: { age: ["child"] }, steps });

describe(MISSING, () => {
  const run = (useCases: CaseSpec[], spec: SnapshotSpec = {}) =>
    findingsOf(
      analyze({
        screens: [...screens("catalog", "detail", "loans", "done"), ...spare],
        edges: elsewhere,
        ...spec,
        useCases,
      }),
      MISSING,
    );
  const pairs = (useCases: CaseSpec[], spec?: SnapshotSpec) =>
    run(useCases, spec).map((f) => f.refs.map((r) => r.replace("screen:", "")).join(">"));
  const path = (...targets: string[]): CaseSpec => ({
    id: "borrow",
    steps: targets.map((t, i) => user(`s${i}`, t)),
  });

  it("reports a gap between two screens of different families", () => {
    expect(run([path("catalog", "detail")])).toEqual([
      {
        id: `${MISSING}|screen:catalog|screen:detail`,
        check: MISSING,
        severity: "gap",
        refs: ["screen:catalog", "screen:detail"],
        related: ["use_case:borrow/s1"],
        message: 'no flow from "catalog" to "detail", needed by 1 use case(s)',
      },
    ]);
  });

  it("is quiet with a direct edge", () => {
    const spec = { edges: edges("catalog>detail") };
    expect(run([path("catalog", "detail")], spec)).toEqual([]);
  });

  it("respects the direction of an edge", () => {
    const spec = { edges: edges("detail>catalog") };
    expect(pairs([path("catalog", "detail")], spec)).toEqual(["catalog>detail"]);
  });

  it("is quiet when two steps stay on one screen", () => {
    expect(run([path("catalog", "catalog")])).toEqual([]);
  });

  describe("families", () => {
    const list = [
      screen("catalog"),
      variantOf("catalog-filter", "catalog"),
      variantOf("catalog-sort", "catalog-filter", "step"),
      variantOf("catalog-empty", "catalog", "state"),
      screen("detail"),
      variantOf("detail-sheet", "detail"),
      ...spare,
    ];

    it.each([
      ["the roots", "catalog>detail"],
      ["a variant of each", "catalog-sort>detail-sheet"],
    ])("hints when an edge exists only between %s", (_what, edge) => {
      const spec = { screens: list, edges: edges(edge) };
      const needed =
        edge === "catalog>detail" ? ["catalog-filter", "detail"] : ["catalog", "detail"];
      expect(run([path(...needed)], spec)).toMatchObject([
        {
          severity: "hint",
          refs: needed.map((n) => `screen:${n}`),
          message: `the flow from "${needed[0]}" to "${needed[1]}" exists only between variants`,
        },
      ]);
    });

    it("stays a gap when the only edge between the families points the other way", () => {
      const spec = { screens: list, edges: edges("detail-sheet>catalog-filter") };
      expect(run([path("catalog", "detail")], spec)).toMatchObject([{ severity: "gap" }]);
    });

    it.each([
      ["catalog", "catalog-filter"],
      ["catalog-filter", "catalog"],
      ["catalog-sort", "catalog"],
    ])("hints at a missing flow inside one family: %s to %s", (from, to) => {
      expect(run([path(from, to)], { screens: list })).toMatchObject([
        {
          severity: "hint",
          message: `no flow from "${from}" to "${to}" inside one screen family`,
        },
      ]);
    });

    it.each([
      ["catalog", "catalog-empty"],
      ["catalog-empty", "catalog-sort"],
    ])("is quiet inside a family when a state variant is involved: %s to %s", (from, to) => {
      expect(run([path(from, to)], { screens: list })).toEqual([]);
    });

    it("is quiet inside a family with a direct edge", () => {
      const spec = { screens: list, edges: edges("catalog>catalog-filter") };
      expect(run([path("catalog", "catalog-filter")], spec)).toEqual([]);
    });
  });

  describe("viewer walk", () => {
    it("joins mapped steps across steps without a target", () => {
      const steps = [user("a", "catalog"), system("b"), system("c"), user("d", "detail")];
      expect(run([{ id: "borrow", steps }])).toMatchObject([
        { refs: ["screen:catalog", "screen:detail"], related: ["use_case:borrow/d"] },
      ]);
    });

    it("gives a system step to the viewer before it", () => {
      const steps = [user("a", "catalog"), system("b", "detail")];
      expect(pairs([{ id: "borrow", steps }])).toEqual(["catalog>detail"]);
    });

    it("sees a handoff between two operators, not a missing edge", () => {
      const steps = [user("a", "catalog"), by("librarian", "b", "detail")];
      expect(run([{ id: "borrow", steps }])).toEqual([]);
    });

    it("reports what each operator needs on their own device", () => {
      const steps = [
        user("a", "catalog"),
        by("librarian", "b", "loans"),
        by("librarian", "c", "done"),
      ];
      expect(pairs([{ id: "borrow", steps }])).toEqual(["loans>done"]);
    });

    const trigger = { text: "Opens the app", actor: "reader" };

    it("is quiet between two system steps nobody taps between", () => {
      const steps = [system("a", "catalog"), system("b", "detail")];
      expect(run([{ id: "borrow", trigger, steps }])).toEqual([]);
    });

    it("is quiet between two steps of an agent", () => {
      const steps = [by("robot", "a", "catalog"), by("robot", "b", "detail")];
      expect(run([{ id: "borrow", trigger, steps }])).toEqual([]);
    });

    it("reports two system steps with a step of their viewer between them", () => {
      const steps = [system("a", "catalog"), user("b", "catalog"), system("c", "detail")];
      expect(pairs([{ id: "borrow", trigger, steps }])).toEqual(["catalog>detail"]);
    });
  });

  describe("paths, variants and related", () => {
    it("walks a branch from its fork to the rejoin step and never combines branches", () => {
      const found = run([
        {
          id: "borrow",
          steps: [user("a", "catalog"), user("b", "catalog"), user("c", "done")],
          branches: [
            late({ from: "a", rejoin: "c", steps: [user("d", "detail")] }),
            { ...late({ from: "a", rejoin: "c", steps: [user("e", "loans")] }), id: "lost" },
          ],
        },
      ]);
      expect(found.map((f) => [...f.refs, ...f.related])).toEqual([
        ["screen:catalog", "screen:detail", "use_case:borrow/d"],
        ["screen:catalog", "screen:done", "use_case:borrow/c"],
        ["screen:catalog", "screen:loans", "use_case:borrow/e"],
        ["screen:detail", "screen:done", "use_case:borrow/c"],
        ["screen:loans", "screen:done", "use_case:borrow/c"],
      ]);
    });

    it("ends a branch without rejoin after its steps", () => {
      const steps = [user("a", "catalog"), user("b", "done")];
      const branches = [late({ from: "a", steps: [user("c", "detail")] })];
      expect(pairs([{ id: "borrow", steps, branches }])).toEqual([
        "catalog>detail",
        "catalog>done",
      ]);
    });

    it("lists the inherited step of a variant only under the base", () => {
      const found = run([{ ...path("catalog", "detail"), variants: [kid([])] }]);
      expect(found).toMatchObject([
        {
          related: ["use_case:borrow/s1"],
          message: 'no flow from "catalog" to "detail", needed by 1 use case(s)',
        },
      ]);
    });

    it("lists the steps of a variant for transitions the base does not have", () => {
      const variants = [kid([{ op: "insert_after", step_id: "s0", step: user("x", "loans") }])];
      const found = run([{ ...path("catalog", "detail"), variants }]);
      expect(found.map((f) => [...f.refs, ...f.related])).toEqual([
        ["screen:catalog", "screen:detail", "use_case:borrow/s1"],
        ["screen:catalog", "screen:loans", "use_case:borrow#kid/x"],
        ["screen:loans", "screen:detail", "use_case:borrow#kid/s1"],
      ]);
    });
  });

  it("counts every pair once, in each direction, with distinct use cases", () => {
    const walk = (id: string, ...targets: string[]): CaseSpec => ({
      ...path(...targets),
      id,
    });
    const found = run(
      [
        walk("c1", "catalog", "detail", "loans"),
        walk("c2", "catalog", "detail", "catalog", "detail"),
        walk("c3", "loans", "detail", "catalog"),
        walk("c4", "detail", "done"),
        walk("c5", "detail", "done", "detail"),
        { ...walk("c6", "catalog", "detail"), variants: [kid([])] },
      ],
      {
        edges: [...edges("catalog>detail", "catalog>detail"), ...edges("loans>detail")],
      },
    );
    expect(found.map((f) => [f.refs.join(" "), f.message.match(/needed by (\d+)/)?.[1]])).toEqual([
      ["screen:detail screen:catalog", "2"],
      ["screen:detail screen:done", "2"],
      ["screen:detail screen:loans", "1"],
      ["screen:done screen:detail", "1"],
    ]);
    expect(found[0]!.related).toEqual(["use_case:c2/s2", "use_case:c3/s2"]);
  });

  it("still runs when a file is invalid", () => {
    const spec = { invalid: ["usecases/x.json"] };
    expect(run([path("catalog", "detail")], spec)).toHaveLength(1);
  });
});

describe(UNREACHABLE, () => {
  const check = (useCases: CaseSpec[], spec: SnapshotSpec) => {
    const result = analyze({ useCases, ...spec });
    return {
      found: findingsOf(result, UNREACHABLE),
      open: notCheckableOf(result, UNREACHABLE),
    };
  };
  const enter = (id: string, target: string): CaseSpec => ({ id, steps: [user("a", target)] });
  const project = {
    screens: [start("home"), ...screens("catalog", "detail", "orphan")],
    edges: edges("home>catalog", "catalog>detail", "orphan>home"),
  };

  it("reports an entry no path from a start reaches", () => {
    const { found, open } = check([enter("b", "orphan"), enter("a", "orphan")], project);
    expect(open).toEqual([]);
    expect(found).toMatchObject([
      {
        id: `${UNREACHABLE}|screen:orphan`,
        severity: "gap",
        refs: ["screen:orphan"],
        related: ["use_case:a", "use_case:b"],
        message: '"orphan" starts 2 use case(s) but cannot be reached from a start screen',
      },
    ]);
  });

  it.each(["home", "detail"])("is quiet for the reachable entry %s", (target) => {
    expect(check([enter("a", target)], project).found).toEqual([]);
  });

  it("looks only at the first mapped step of the main path", () => {
    const steps = [user("a"), user("b", "catalog"), user("c", "orphan")];
    expect(check([{ id: "a", steps }], project).found).toEqual([]);
  });

  it("does not take a branch step as an entry", () => {
    const useCase = {
      ...enter("a", "home"),
      branches: [late({ steps: [user("x", "orphan")] })],
    };
    expect(check([useCase], project).found).toEqual([]);
  });

  it("searches over families", () => {
    const list = [
      screen("home"),
      variantOf("home-new", "home"),
      screen("catalog"),
      variantOf("catalog-filter", "catalog"),
      screen("detail"),
      variantOf("detail-sheet", "detail"),
    ];
    // The start role sits on a variant, and the path enters and leaves catalog through different members.
    list[1] = { ...list[1]!, flow_role: "start" };
    const spec = { screens: list, edges: edges("home>catalog-filter", "catalog>detail") };
    expect(check([enter("a", "detail-sheet")], spec).found).toEqual([]);
  });

  it("is not checkable without a start screen", () => {
    const { found, open } = check([enter("a", "orphan")], {
      screens: screens("home", "orphan"),
      edges: edges("orphan>home"),
    });
    expect(found).toEqual([]);
    expect(open).toEqual([
      {
        check: UNREACHABLE,
        ref: "project",
        data_needed: 'flow_role "start" on at least one screen',
      },
    ]);
  });

  it("is not checkable when a file is invalid", () => {
    const { found, open } = check([enter("a", "orphan")], {
      ...project,
      invalid: ["usecases/x.json"],
    });
    expect(found).toEqual([]);
    expect(open).toEqual([
      { check: UNREACHABLE, ref: "project", data_needed: "readable files: usecases/x.json" },
    ]);
  });
});

describe(DEAD_END, () => {
  const run = (list: ScreenInfo[], links: string[], useCases: CaseSpec[] = [{ id: "a" }]) =>
    findingsOf(
      analyze({ screens: [...list, ...spare], edges: edges("x>y", "y>x", ...links), useCases }),
      DEAD_END,
    );
  const touch = (target: string): CaseSpec[] => [{ id: "a", steps: [user("a", target)] }];

  it("reports a used family without a way out", () => {
    expect(run(screens("detail"), [], touch("detail"))).toMatchObject([
      {
        id: `${DEAD_END}|screen:detail`,
        severity: "gap",
        refs: ["screen:detail"],
        related: ["use_case:a/a"],
        message: '"detail" has no way out and is not marked terminal',
      },
    ]);
  });

  it("reports a family another family leads to, even when no use case touches it", () => {
    const found = run(screens("home", "detail"), ["home>detail", "home>x"]);
    expect(found.map((f) => f.refs[0])).toEqual(["screen:detail"]);
    expect(found[0]!.related).toEqual([]);
  });

  it("is quiet for a family nothing touches and nothing leads to", () => {
    expect(run(screens("detail"), [])).toEqual([]);
  });

  const family = [screen("detail"), variantOf("detail-sheet", "detail")];

  it.each([["detail>detail-sheet"], ["detail>detail"]])(
    "does not count %s as a way out",
    (link) => {
      expect(run(family, [link], touch("detail-sheet")).map((f) => f.refs[0])).toEqual([
        "screen:detail",
      ]);
    },
  );

  it("lists the steps of every case that lead to the family, sorted (C26)", () => {
    const found = run(
      screens("detail", "home"),
      ["home>x"],
      [
        {
          id: "b",
          steps: [user("open", "detail"), user("leave", "home")],
          branches: [late({ steps: [user("retry", "detail")] })],
        },
        { id: "a", steps: [user("look", "detail")] },
      ],
    );
    const detail = found.find((f) => f.refs[0] === "screen:detail")!;
    expect(detail.related).toEqual(["use_case:a/look", "use_case:b/open", "use_case:b/retry"]);
  });

  it("lists a step that targets a variant of the screen under the family (C26)", () => {
    expect(run(family, [], touch("detail-sheet"))).toMatchObject([
      { id: `${DEAD_END}|screen:detail`, related: ["use_case:a/a"] },
    ]);
  });

  it("lists a variant's step only when its base case does not have it (C26)", () => {
    const found = run(
      screens("detail"),
      [],
      [
        {
          id: "a",
          steps: [user("open", "detail")],
          variants: [kid([{ op: "append", step: user("again", "detail") }])],
        },
      ],
    );
    expect(found[0]!.related).toEqual(["use_case:a#kid/again", "use_case:a/open"]);
  });

  it("does not count edges inside the family as incoming", () => {
    expect(run(family, ["detail>detail-sheet"])).toEqual([]);
  });

  it("is quiet when any member leads to another family", () => {
    expect(run(family, ["detail-sheet>x"], touch("detail"))).toEqual([]);
  });

  it("counts an edge of a component instance", () => {
    const result = analyze({
      useCases: touch("detail"),
      screens: screens("detail", "home"),
      edges: [
        { from_screen: "detail", from_node: "tab-bar--home", event: "tap", to_screen: "home" },
      ],
    });
    expect(findingsOf(result, DEAD_END, "screen:detail")).toEqual([]);
  });

  it("is quiet when a member is terminal", () => {
    const list = [screen("detail"), { ...family[1]!, flow_role: "terminal" as const }];
    expect(run(list, [], touch("detail"))).toEqual([]);
  });

  it("is not checkable when a file is invalid", () => {
    const result = analyze({
      invalid: ["usecases/x.json"],
      useCases: touch("x"),
      screens: spare,
      edges: elsewhere,
    });
    expect(findingsOf(result, DEAD_END)).toEqual([]);
    expect(notCheckableOf(result, DEAD_END)).toEqual([
      { check: DEAD_END, ref: "project", data_needed: "readable files: usecases/x.json" },
    ]);
  });
});

describe("level flows", () => {
  const useCases: CaseSpec[] = [{ id: "a", steps: [user("a", "catalog"), user("b", "detail")] }];

  it.each([
    ["no_screens", {}],
    ["no_flows", { screens: screens("catalog", "detail") }],
  ])("is skipped with %s", (reason, spec) => {
    const result = analyze({ useCases, ...spec });
    expect(result.skipped).toContainEqual({ level: "flows", reason });
    for (const check of [MISSING, UNREACHABLE, DEAD_END]) {
      expect(findingsOf(result, check)).toEqual([]);
      expect(notCheckableOf(result, check)).toEqual([]);
    }
  });
});

describe("entry_depth", () => {
  const depths = (list: ScreenInfo[]) =>
    analyze({
      screens: list,
      edges: edges("home>catalog", "catalog-filter>detail", "orphan>home"),
      useCases: [
        { id: "a-start", steps: [user("a", "home")] },
        { id: "b-near", steps: [user("a"), user("b", "catalog"), user("c", "detail")] },
        { id: "c-far", steps: [user("a", "detail")] },
        { id: "d-orphan", steps: [user("a", "orphan")] },
        { id: "e-unmapped", steps: [user("a")] },
      ],
    }).metrics.use_cases.map((m) => m.entry_depth);
  const rest = [
    screen("catalog"),
    variantOf("catalog-filter", "catalog"),
    screen("detail"),
    screen("orphan"),
  ];

  it("counts the families from the nearest start", () => {
    expect(depths([start("home"), ...rest])).toEqual([0, 1, 2, null, null]);
  });

  it("is null without a start screen", () => {
    expect(depths([screen("home"), ...rest])).toEqual([null, null, null, null, null]);
  });
});

describe("determinism", () => {
  it("does not depend on the order of cases, screens and edges", () => {
    const snapshot = analysisSnapshot({
      personas,
      screens: [start("home"), ...screens("catalog", "detail", "orphan", "unused")],
      edges: edges("home>catalog", "detail>home", "home>detail", "catalog>home"),
      useCases: [
        { id: "a", steps: [user("a", "home"), user("b", "orphan"), user("c", "gone")] },
        { id: "b", steps: [user("a", "orphan"), user("b", "catalog"), user("c", "detail")] },
        { id: "c", steps: [user("a", "catalog"), user("b", "detail")] },
      ],
    });
    const turn = <T>(items: T[]): T[] => [...items.slice(1), ...items.slice(0, 1)].reverse();
    const shuffled: Snapshot = {
      ...snapshot,
      useCases: turn(snapshot.useCases),
      screens: turn(snapshot.screens),
      edges: turn(snapshot.edges),
    };
    expect(analyzeSnapshot(shuffled)).toEqual(analyzeSnapshot(snapshot));
  });
});

describe("flow rules across cases, variants and viewers", () => {
  const list = [start("home"), ...screens("catalog", "detail", "loans")];
  const run = (useCases: CaseSpec[], links: string[] = ["home>home", "loans>home"]) =>
    analyze({ screens: list, edges: edges(...links), useCases });
  const found = (useCases: CaseSpec[], check = MISSING) =>
    findingsOf(run(useCases), check).map((f) => [...f.refs, ...f.related]);
  const walk = (id: string, ...targets: string[]): CaseSpec => ({
    id,
    steps: targets.map((t, i) => user(`s${i}`, t)),
  });
  const insert = (id: string) => ({
    ...kid([{ op: "insert_after", step_id: "s0", step: user("x", "loans") }]),
    id,
  });

  it("lists a variant's step although another case has the same pair in its base", () => {
    const useCases = [
      walk("a", "catalog", "loans"),
      { ...walk("b", "catalog"), variants: [insert("kid")] },
    ];
    expect(found(useCases)).toEqual([
      ["screen:catalog", "screen:loans", "use_case:a/s1", "use_case:b#kid/x"],
    ]);
  });

  it("counts two variants of one case as one use case", () => {
    const useCase = { ...walk("a", "catalog"), variants: [insert("kid"), insert("old")] };
    const [finding] = findingsOf(run([useCase]), MISSING);
    expect(finding!.related).toEqual(["use_case:a#kid/x", "use_case:a#old/x"]);
    expect(finding!.message).toContain("needed by 1 use case(s)");
  });

  it("walks a branch without from before the main flow", () => {
    const useCase = {
      ...walk("a", "catalog", "detail"),
      branches: [late({ rejoin: "s1", steps: [user("b", "loans")] })],
    };
    expect(found([useCase]).map((f) => f.slice(0, 2))).toEqual([
      ["screen:catalog", "screen:detail"],
      ["screen:loans", "screen:detail"],
    ]);
  });

  it("reports a system screen followed by the viewer's own tap", () => {
    const steps = [system("a", "catalog"), user("b", "detail")];
    expect(found([{ id: "a", steps }])).toEqual([
      ["screen:catalog", "screen:detail", "use_case:a/b"],
    ]);
  });

  it("takes the trigger actor before the first operator as viewer of a leading system step", () => {
    const steps = [system("a", "catalog"), by("librarian", "b", "detail")];
    const trigger = { text: "Opens the app", actor: "reader" };
    expect(found([{ id: "a", steps }])).toHaveLength(1);
    expect(found([{ id: "a", trigger, steps }])).toEqual([]);
  });

  it("takes the entry of a variant's main path", () => {
    const variants = [kid([{ op: "insert_after", step_id: "s0", step: user("x", "detail") }])];
    const useCase = { id: "a", steps: [user("s0"), user("s1", "home")], variants };
    expect(found([useCase], UNREACHABLE)).toEqual([["screen:detail", "use_case:a"]]);
  });

  it("has no entry on a path without an operator", () => {
    const steps = [by("robot", "a", "detail")];
    expect(found([{ id: "a", steps }], UNREACHABLE)).toEqual([]);
  });

  it("takes the shortest way from the nearest start", () => {
    const entry = (links: string[], starts: string[]) =>
      analyze({
        screens: ["home", "catalog", "detail", "loans"].map((name) =>
          screen(name, starts.includes(name) ? { flow_role: "start" } : {}),
        ),
        edges: edges(...links),
        useCases: [walk("a", "detail")],
      }).metrics.use_cases[0]!.entry_depth;
    expect(entry(["home>catalog", "catalog>detail", "home>detail"], ["home"])).toBe(1);
    expect(entry(["home>catalog", "catalog>detail", "loans>detail"], ["home", "loans"])).toBe(1);
  });
});

describe("viewer walk with other operators in between", () => {
  const list = screens("catalog", "detail", "loans", "returns", "done", "fines", "confirm");
  const run = (steps: unknown[]) =>
    findingsOf(
      analyze({
        personas: [...personas, { id: "clerk" }],
        screens: [...list, ...spare],
        edges: elsewhere,
        useCases: [{ id: "a", steps }],
      }),
      MISSING,
    ).map((f) => [...f.refs, ...f.related]);
  const gap = (from: string, to: string, step: string) => [
    `screen:${from}`,
    `screen:${to}`,
    `use_case:a/${step}`,
  ];

  it("keeps a viewer's transition across another operator's screen", () => {
    const steps = [user("a", "catalog"), by("librarian", "b", "loans"), user("c", "detail")];
    expect(run(steps)).toEqual([gap("catalog", "detail", "c")]);
  });

  it("follows each of three alternating operators on their own", () => {
    const steps = [
      user("a", "catalog"),
      by("librarian", "b", "loans"),
      by("clerk", "c", "done"),
      user("d", "detail"),
      by("librarian", "e", "returns"),
      by("clerk", "f", "fines"),
    ];
    expect(run(steps)).toEqual([
      gap("catalog", "detail", "d"),
      gap("done", "fines", "f"),
      gap("loans", "returns", "e"),
    ]);
  });

  it("gives a system step between them to the viewer of the step before it", () => {
    const steps = [
      user("a", "catalog"),
      by("librarian", "b", "loans"),
      system("c", "done"),
      user("d", "detail"),
    ];
    expect(run(steps)).toEqual([gap("catalog", "detail", "d"), gap("loans", "done", "c")]);
  });
});

describe("flow rules: start roles, state exception and instance edges", () => {
  const walk = (...targets: string[]): CaseSpec[] => [
    { id: "a", steps: targets.map((t, i) => user(`s${i}`, t)) },
  ];

  it("counts a start on a variant, without a not_checkable", () => {
    const result = analyze({
      screens: [screen("home"), { ...variantOf("home-new", "home"), flow_role: "start" }],
      edges: elsewhere,
      useCases: walk("home"),
    });
    expect(findingsOf(result, UNREACHABLE)).toEqual([]);
    expect(notCheckableOf(result, UNREACHABLE)).toEqual([]);
  });

  it("does not take a terminal screen as a start", () => {
    const result = analyze({
      screens: [screen("home", { flow_role: "terminal" }), ...spare],
      edges: elsewhere,
      useCases: walk("home"),
    });
    expect(findingsOf(result, UNREACHABLE)).toEqual([]);
    expect(notCheckableOf(result, UNREACHABLE).map((n) => n.ref)).toEqual(["project"]);
  });

  it.each([
    ["catalog", "detail-empty"],
    ["detail-empty", "catalog"],
  ])("reports a state variant of another family: %s to %s", (from, to) => {
    const result = analyze({
      screens: [...screens("catalog", "detail"), variantOf("detail-empty", "detail", "state")],
      edges: elsewhere,
      useCases: walk(from, to),
    });
    expect(findingsOf(result, MISSING)).toMatchObject([
      { severity: "gap", refs: [`screen:${from}`, `screen:${to}`] },
    ]);
  });

  it("counts an edge of a component instance as a direct edge", () => {
    const result = analyze({
      screens: screens("catalog", "detail"),
      edges: [
        { from_screen: "catalog", from_node: "tab-bar--next", event: "tap", to_screen: "detail" },
      ],
      useCases: walk("catalog", "detail"),
    });
    expect(findingsOf(result, MISSING)).toEqual([]);
  });
});

describe("state variants share the flows of their screen", () => {
  const list = [
    screen("catalog"),
    variantOf("catalog-empty", "catalog", "state"),
    variantOf("catalog-empty-retry", "catalog-empty", "state"),
    variantOf("catalog-filter", "catalog"),
    variantOf("catalog-filter-empty", "catalog-filter", "state"),
    screen("detail"),
    variantOf("detail-empty", "detail", "state"),
    ...spare,
  ];
  const run = (from: string, to: string, link: string) =>
    findingsOf(
      analyze({
        screens: list,
        edges: edges(link),
        useCases: [{ id: "a", steps: [user("s0", from), user("s1", to)] }],
      }),
      MISSING,
    );

  it.each([
    ["the source is a state variant", "catalog-empty", "detail", "catalog>detail"],
    ["the target is a state variant", "catalog", "detail-empty", "catalog>detail"],
    ["the edge joins state variants", "catalog", "detail", "catalog-empty>detail-empty"],
    ["the source is a state of a state", "catalog-empty-retry", "detail", "catalog>detail"],
    [
      "the source is a state of an overlay",
      "catalog-filter-empty",
      "detail",
      "catalog-filter>detail",
    ],
  ])("counts a direct edge when %s", (_what, from, to, link) => {
    expect(run(from, to, link)).toEqual([]);
  });

  it("stops at the overlay: a state of it does not share the flows of the root", () => {
    expect(run("catalog-filter-empty", "detail", "catalog>detail")).toMatchObject([
      {
        severity: "hint",
        refs: ["screen:catalog-filter-empty", "screen:detail"],
        message: 'the flow from "catalog-filter-empty" to "detail" exists only between variants',
      },
    ]);
  });

  it("keeps the direction", () => {
    expect(run("catalog-empty", "detail", "detail>catalog")).toMatchObject([{ severity: "gap" }]);
  });
});

describe("decisions of ADR-019 C18", () => {
  it("skips flows with no_flows when every edge stays inside one screen", () => {
    const result = analyze({
      screens: screens("catalog", "detail"),
      edges: edges("catalog>catalog", "detail>detail"),
      useCases: [{ id: "a", steps: [user("a", "catalog"), user("b", "detail")] }],
    });
    expect(result.skipped).toContainEqual({ level: "flows", reason: "no_flows" });
    expect(findingsOf(result, MISSING)).toEqual([]);
    expect(findingsOf(result, DEAD_END)).toEqual([]);
  });

  it("reports the transition a variant creates by changing only an actor", () => {
    const steps = [user("s0", "catalog"), by("librarian", "s1", "detail")];
    const variants = [{ ...kid([]), actors: { librarian: "reader" } }];
    const result = analyze({
      screens: [...screens("catalog", "detail"), ...spare],
      edges: elsewhere,
      useCases: [{ id: "a", steps, variants }],
    });
    expect(findingsOf(result, MISSING)).toMatchObject([
      { refs: ["screen:catalog", "screen:detail"], related: ["use_case:a#kid/s1"] },
    ]);
  });
});
