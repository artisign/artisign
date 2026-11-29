// CHR-1313 — the usage loader of the constellation cards: a cap on the reads in flight, counts kept while the world stays, and a reload
// that drops the old world's queue and answers.
import { describe, it, expect } from "vitest";
import { createUsageLoader } from "./usecases-world-usage.js";

/** A read the test finishes by hand. */
function fakeReads() {
  const pending = [];
  const started = [];
  return {
    pending,
    started,
    read: (id) => new Promise((resolve) => { started.push(id); pending.push({ id, resolve }); }),
    finish(id, count) {
      pending.splice(pending.findIndex((p) => p.id === id), 1)[0].resolve(count);
      return new Promise((r) => setTimeout(r, 0));
    },
  };
}

describe("usage loader", () => {
  it("keeps at most four reads in flight and starts the next one when one ends", async () => {
    const reads = fakeReads();
    const loader = createUsageLoader({ read: reads.read });
    const got = {};
    for (let i = 0; i < 10; i++) loader.request(`c${i}`, (count) => (got[`c${i}`] = count));
    expect(reads.started).toEqual(["c0", "c1", "c2", "c3"]);
    expect(loader.stats()).toMatchObject({ active: 4, queued: 6 });
    await reads.finish("c1", 7);
    expect(reads.started).toHaveLength(5);
    expect(reads.started.at(-1)).toBe("c4");
    expect(got.c1).toBe(7);
    expect(loader.stats().active).toBe(4);
  });

  it("answers a known count at once and reads it only once, also after the card was released", async () => {
    const reads = fakeReads();
    const loader = createUsageLoader({ read: reads.read });
    const first = [];
    const show = (count) => first.push(count);
    loader.request("a", show);
    await reads.finish("a", 3);
    expect(first).toEqual([3]);
    loader.release("a", show);
    const again = [];
    loader.request("a", (count) => again.push(count));
    expect(again).toEqual([3]);
    expect(reads.started).toEqual(["a"]);
  });

  it("drops a read that has not started when its card leaves the view", () => {
    const reads = fakeReads();
    const loader = createUsageLoader({ read: reads.read, limit: 1 });
    const show = () => {};
    loader.request("a", () => {});
    loader.request("b", show);
    loader.release("b", show);
    expect(loader.stats().queued).toBe(0);
    expect(reads.started).toEqual(["a"]);
  });

  it("a reset forgets the queue and ignores answers of the old world, and the new world reads again", async () => {
    const reads = fakeReads();
    const loader = createUsageLoader({ read: reads.read, limit: 2 });
    const old = [];
    for (const id of ["a", "b", "c", "d"]) loader.request(id, (count) => old.push([id, count]));
    loader.reset();
    expect(loader.stats()).toMatchObject({ queued: 0, known: 0 });
    await reads.finish("a", 1); // late answer of the old world
    await reads.finish("b", 2);
    expect(old).toEqual([]);
    expect(reads.started).toEqual(["a", "b"]); // c and d never started
    const fresh = [];
    loader.request("a", (count) => fresh.push(count));
    expect(reads.started).toEqual(["a", "b", "a"]);
    await reads.finish("a", 9);
    expect(fresh).toEqual([9]);
  });

  it("counts a failed read as unknown (null) and goes on", async () => {
    const loader = createUsageLoader({ read: async () => { throw new Error("down"); } });
    const got = [];
    loader.request("a", (count) => got.push(count));
    await new Promise((r) => setTimeout(r, 0));
    expect(got).toEqual([null]);
  });
});
