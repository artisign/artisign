import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { categorize } from "../store/watcher.js";
import { setupProject, type ProjectFixture } from "../tools/test-fixtures.js";
import { createSseHub } from "./sse.js";

describe("journey changes over SSE", () => {
  let fx: ProjectFixture;
  beforeEach(async () => {
    fx = await setupProject();
  });
  afterEach(() => fx.cleanup());

  it.each(["reader", "personas"])("broadcasts a usecases change named journeys/%s", (id) => {
    // Deliver the filesystem notification directly, independent of the OS watcher's initial scan.
    const watch = vi.spyOn(fx.store, "watch").mockReturnValue(() => {});
    const hub = createSseHub(fx.store);
    const response = new ServerResponse(new IncomingMessage(new Socket()));
    const write = vi.spyOn(response, "write").mockReturnValue(true);
    const detach = hub.addClient(response);
    try {
      const path = `usecases/journeys/${id}.json`;
      const notify = watch.mock.calls[0]![0];
      notify({ type: "change", path, category: categorize(path) });
      const payload = String(write.mock.calls[0]?.[0]);
      const data = payload.split("\n").find((line) => line.startsWith("data: "));
      if (!data) throw new Error(`Missing SSE data in ${payload}`);
      expect(JSON.parse(data.slice("data: ".length))).toEqual({
        type: "change",
        kind: "usecases",
        name: `journeys/${id}`,
      });
    } finally {
      detach();
      hub.close();
    }
  });
});
