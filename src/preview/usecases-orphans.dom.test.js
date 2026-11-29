// @vitest-environment jsdom
//
// CHR-1125 / ADR-010 amendment, item 10: what the case names but the pools lack is marked on the element, one marker per kind.
import { describe, it, expect, beforeEach } from "vitest";
import { entityTable } from "./usecases-world-page.js";
import { orphansOf } from "./usecases-orphans.js";
import { makeWorldPool } from "./usecases-world.test-helper.js";

const $ = (sel, root = document) => root.querySelector(sel);

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("orphans", () => {
  it("orphansOf reads the ids out of the messages, only for this case and its constellations", () => {
    const o = orphansOf(
      [
        {
          kind: "unknown_participant",
          target: "constellation:c1",
          message: '"ghost" in relationship "x" is neither a persona nor an entity',
        },
        {
          kind: "unknown_participant",
          target: "constellation:other",
          message: '"nobody" in relationship "x" is neither a persona nor an entity',
        },
        {
          kind: "unknown_data_object",
          target: "use_case:a/step",
          message: 'data object "book" does not exist',
        },
        {
          kind: "unknown_data_object",
          target: "use_case:b",
          message: 'data object "ignored" does not exist',
        },
      ],
      "a",
      ["c1"],
    );
    expect([...o.participants]).toEqual(["ghost"]);
    expect([...o.dataObjects]).toEqual(["book"]);
  });
});

describe("review round (code-review of PR #200)", () => {
  it("a trait of a constellation that names a deleted dimension is a constellation orphan, named in the summary", () => {
    const o = orphansOf(
      [
        {
          kind: "unknown_dimension",
          target: "constellation:single-parent",
          message: 'trait "household" is not a defined dimension',
        },
        {
          kind: "unknown_trait_value",
          target: "constellation:single-parent",
          message: '"blended" is not a value of dimension "household"',
        },
      ],
      "review-premium",
      ["single-parent"],
    );
    expect(o.conditions).toEqual([]);
    expect(o.constellationTraits).toEqual([
      { constellation: "single-parent", dimension: "household" },
      { constellation: "single-parent", dimension: "household", value: "blended" },
    ]);
  });

  it("the World pool view marks an entity whose data object is gone, only while the pool has data objects", () => {
    const entity = { id: "leo", name: "Leo", type: "Child", object: "child-record" };
    const withObjects = makeWorldPool();
    withObjects.objectsById = new Map([["other", { id: "other", name: "Other" }]]);
    const table = (pool) => {
      const host = document.createElement("div");
      host.append(entityTable([entity], { pool, warnings: new Map(), onEdit: () => {} }));
      return host;
    };
    const host = table(withObjects);
    expect($('[data-orphan="entity_object"]', host).textContent).toContain("child-record");
    expect($(".uc-visually-hidden", host).textContent).toContain("no longer exists");
    const none = table(makeWorldPool());
    expect($('[data-orphan="entity_object"]', none)).toBeNull();
  });
});
