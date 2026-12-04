// @vitest-environment jsdom
// CHR-1362 — what the narrow-window CSS relies on in the markup: at most four member faces then one `+N` pill naming the hidden members, the
// data cell of a world table carrying the label of the column that is gone, and the trait chip's value being its own element.
import { describe, it, expect } from "vitest";
import { constellationCard, entityTable, relationshipTypeTable } from "./usecases-world-page.js";

const personas = ["a", "b", "c", "d", "e", "f"].map((id) => ({ id, name: `Person ${id}` }));
const pool = { personasById: new Map(personas.map((p) => [p.id, p])), dimensionsById: new Map(), objectsById: new Map(), personas, dimensions: [] };
const world = { entities: [], relationship_types: [], constellations: [] };

describe("constellation card members", () => {
  it("shows four faces and one +2 pill that names the two hidden members", () => {
    const card = constellationCard({ id: "c1", name: "C1", relationships: [{ from: "a", type: "t", to: "b" }, ...personas.slice(2).map((p) => ({ from: "a", type: "t", to: p.id }))] }, { world, pool, warnings: [], onEdit: () => {} });
    expect(card.querySelectorAll(".uc-cstc-faces .uc-avatar")).toHaveLength(4);
    const more = card.querySelector(".uc-cstc-more");
    expect(more.textContent).toBe("+2");
    expect(more.title || more.dataset.tooltip).toBe("Person e, Person f");
  });
});

describe("world tables", () => {
  it("labels the last cell with its column, which a stacked row no longer has a head for", () => {
    const entities = entityTable([{ id: "e1", name: "E1", type: "Family", object: "loan" }], { pool, warnings: new Map(), onEdit: () => {} });
    expect(entities.querySelector("tbody tr > td:last-child").dataset.label).toBe("Data object");
    const types = relationshipTypeTable([{ id: "t1", label: "owns" }], { pool, warnings: new Map(), onEdit: () => {} });
    expect(types.querySelector("tbody tr > td:last-child").dataset.label).toBe("Data field");
  });
});
