import { expect, test, vi } from "vitest";
import { checkProperty } from "@mcpjam/testing/property";

const { query, connect, logger } = vi.hoisted(() => ({
  query: vi.fn(),
  connect: vi.fn(),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("../../../utils/logger.js", () => ({ logger }));
vi.mock("../route-helpers.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../route-helpers.js")>()),
  createConvexClient: connect,
}));

import { serverDrain } from "../../lifecycle/drain.js";
import { detachPreparedEvalRun } from "../detached-run.js";

test("a run left in the background always ends, and is recorded once", async () => {
  const report = await checkProperty(
    async (draw) => {
      const replay = draw.pick([false, true]);
      const breaks = draw.pick([false, true]);
      const saved = draw.pick(["running", "failed", "completed", "unreadable"]);
      const recording = draw.pick(["works", "fails", "absent"]);
      const cleaning = draw.pick(["works", "fails", "absent"]);
      draw.note(JSON.stringify({ replay, breaks, saved, recording, cleaning }));

      const happened: string[] = [];
      const step = (name: string, fails: boolean) => async () => {
        happened.push(name);
        if (fails) throw new Error(`${name} failed`);
      };
      connect.mockReset().mockReturnValue({ query });
      query.mockReset().mockImplementation(async () => {
        if (saved === "unreadable") throw new Error("offline");
        return { status: saved };
      });
      const finalize = vi.fn(step("record", recording === "fails"));
      detachPreparedEvalRun({
        prepared: {
          suiteId: "suite",
          runId: "run",
          deduped: replay,
          status: "running",
          execute: step("execute", breaks),
          recorder: recording === "absent" ? null : { finalize },
        },
        convexAuthToken: "token",
        logPrefix: "[test]",
        logContext: {},
        ...(cleaning === "absent"
          ? {}
          : { cleanup: step("clean up", cleaning === "fails") }),
      });
      if (serverDrain.counts().eval_run !== (replay ? undefined : 1))
        return "a shutdown would not wait for it";
      await vi.waitFor(() => expect(serverDrain.counts()).toEqual({}));
      await new Promise((resolve) => setImmediate(resolve));

      // The runner records its own failures, so only a run that is still open
      // is recorded here. When that cannot be read, recording twice is safer
      // than leaving the run open.
      const open = saved === "running" || saved === "unreadable";
      const records = !replay && breaks && open && recording !== "absent";
      const expected = [
        ...(replay ? [] : ["execute"]),
        ...(records ? ["record"] : []),
        ...(cleaning === "absent" ? [] : ["clean up"]),
      ];
      if (happened.join() !== expected.join()) return `did ${happened.join()}`;
      if (records) {
        expect(finalize).toHaveBeenCalledWith({
          status: "failed",
          notes: "execute failed",
        });
        draw.saw("recorded");
      }
      if (query.mock.calls.length > 0)
        expect(query.mock.lastCall![1]).toEqual({ runId: "run" });
    },
    { everyCase: true, maxCases: 200 },
  );
  expect(report.cases).toBe(144);
  expect(report.saw.recorded).toBe(12);
});
