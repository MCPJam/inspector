import { checkProperty } from "@mcpjam/testing/property";
import { deferred, type Deferred } from "@mcpjam/testing/unit";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SwarmStreamEvent } from "@/shared/swarm-stream-events";
import { useJourneyRunStream } from "../use-journey-run-stream";

type Open = {
  at: number;
  emit: (event: SwarmStreamEvent) => void;
  signal: AbortSignal;
  end: Deferred;
};
const server = vi.hoisted(() => ({ opens: [] as unknown[] }));
vi.mock("@/lib/swarm-api", () => ({
  streamJourneyRun: (_run: string, emit: Open["emit"], signal: AbortSignal) => {
    const open = { at: Date.now(), emit, signal, end: deferred() };
    server.opens.push(open);
    return open.end.promise;
  },
}));

const event = (type: string, extra: object = {}) =>
  ({
    type,
    runId: "r",
    hostId: "",
    chatSessionId: "",
    sessionIndex: -1,
    ...extra,
  }) as SwarmStreamEvent;
const RUNNING = event("attempt_status", {
  hostId: "h",
  chatSessionId: "s",
  sessionIndex: 0,
  status: "running",
});
/** What one connection says before it ends. */
const SAYS = {
  nothing: [],
  "not here": [event("run_remote")],
  "the run": [RUNNING],
  "all done": [event("run_complete")],
  "the run, all done": [RUNNING, event("run_complete")],
};
/** The wait before each reopen; there is no seventh. */
const WAITS = [1_000, 2_000, 4_000, 8_000, 15_000, 15_000];

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

// Only "not here" says another server owns the run, so only that earns another
// try. The saved view still shows the run once the tries are used up.
it("looks for a run on other servers a bounded number of times, and reads it once", async () => {
  const report = await checkProperty(
    async (draw) => {
      const opens = server.opens as Open[];
      opens.length = 0;
      const view = renderHook(
        ({ on, group }: { on: boolean; group?: string }) =>
          useJourneyRunStream("r", on, group),
        { initialProps: { on: true } },
      );
      // The page often learns the run's group after the stream has opened.
      const groupLoadsAt = draw.choice(3);
      let group: string | undefined;
      try {
        let looking = false;
        for (let at = 0; ; at += 1) {
          // Mostly "not here", so that some cases use up every reopen.
          const says = draw.pick([
            ...(Object.keys(SAYS) as (keyof typeof SAYS)[]),
            "not here",
            "not here",
          ]);
          const fails = draw.pick([false, true]);
          const leaves = draw.choice(9) === 9;
          draw.note(
            `${says}${fails ? ", then fails" : ""}${leaves ? ", reader leaves" : ""}`,
          );
          const open = opens[at]!;
          await act(async () => SAYS[says].forEach(open.emit));
          const live = says.startsWith("the run");
          if (view.result.current.connected !== live)
            return "live only with the run's events";
          if (view.result.current.error)
            return "shows no error while it is still trying";
          if (at === groupLoadsAt) {
            group = "g";
            view.rerender({ on: true, group });
            if (opens.length !== at + 1 || open.signal.aborted)
              return "learning the group does not start over";
          }

          await act(async () =>
            fails ? open.end.reject(new Error("502")) : open.end.resolve(),
          );
          looking ||= says === "not here";
          const again =
            looking &&
            (says === "not here" || says === "nothing") &&
            at < WAITS.length;
          const { connected, error, runComplete } = view.result.current;
          if (connected) return "is not live once the connection ends";
          if (error !== (fails && !again ? "502" : null))
            return "only the last failure shows";
          if (runComplete !== says.endsWith("all done"))
            return "knows when the run is over";

          if (leaves) {
            view.rerender({ on: false, group });
            draw.saw("left");
          }
          const before = Date.now();
          await act(async () => vi.advanceTimersByTimeAsync(60_000));
          if (!again || leaves) {
            if (opens.length !== at + 1) return "asks no more";
            if (at === WAITS.length) draw.saw("gave up");
            if (!leaves) return;
            if (!open.signal.aborted) return "leaving stops the request";
            await act(async () => open.emit(RUNNING));
            const { sessions } = view.result.current;
            return (
              Object.keys(sessions).length > 0 && "a late event reaches nobody"
            );
          }
          if (opens.length !== at + 2) return "asks again, once";
          if (opens[at + 1]!.at - before !== WAITS[at])
            return "waits longer each time";
        }
      } finally {
        cleanup();
      }
    },
    { runs: 3_000, seed: 1 },
  );
  expect(report.saw.left).toBeGreaterThan(200);
  expect(report.saw["gave up"]).toBeGreaterThan(5);
});
