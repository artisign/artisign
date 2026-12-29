// ADR-017 §6: repeat while visible, never more than one call in flight, nothing while hidden.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createRefreshLoop } from "./workspace-refresh.js";

let visible;
let calls;
let release;
let pending;
let duration;
let loop;

beforeEach(() => {
  vi.useFakeTimers();
  visible = true;
  calls = 0;
  release = null;
  pending = false;
  duration = 0;
  loop = createRefreshLoop({
    visible: () => visible,
    run: () => {
      calls++;
      return new Promise((resolve) => {
        release = () => resolve({ pending });
        if (duration >= 0) setTimeout(release, duration);
      });
    },
  });
});
afterEach(() => vi.useRealTimers());

const after = (ms) => vi.advanceTimersByTimeAsync(ms);

describe("refresh loop", () => {
  it("asks at once, then 10 s after each answer", async () => {
    loop.start();
    expect(calls).toBe(1);
    await after(9999);
    expect(calls).toBe(1);
    await after(2);
    expect(calls).toBe(2);
  });

  it("waits 20 times a slow answer, if that is longer", async () => {
    duration = 1000;
    loop.start();
    await after(1000 + 19_999);
    expect(calls).toBe(1);
    await after(2);
    expect(calls).toBe(2);
  });

  it("repeats sooner while names are pending: a pause as long as the answer took", async () => {
    duration = 500;
    pending = true;
    loop.start();
    await after(500 + 501);
    expect(calls).toBe(2);
  });

  it("never has two calls in flight; a trigger during a call runs once after it", async () => {
    duration = -1;
    loop.start();
    loop.trigger();
    loop.trigger();
    await after(60_000);
    expect(calls).toBe(1);
    release();
    await after(1);
    expect(calls).toBe(2);
  });

  it("requests nothing while hidden and asks at once when visible again", async () => {
    loop.start();
    await after(1);
    visible = false;
    loop.pause();
    await after(120_000);
    loop.trigger();
    loop.poke();
    expect(calls).toBe(1);
    visible = true;
    loop.trigger();
    expect(calls).toBe(2);
  });

  it("stops for good until started again", async () => {
    loop.start();
    loop.stop();
    await after(120_000);
    loop.trigger();
    expect(calls).toBe(1);
  });

  it("a poke asks at once, at most once every 3 s", async () => {
    loop.start();
    await after(1);
    loop.poke();
    expect(calls).toBe(2);
    await after(1);
    loop.poke();
    loop.poke();
    expect(calls).toBe(2);
    await after(3000);
    expect(calls).toBe(3);
  });
});
