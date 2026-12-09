import { describe, expect, it } from "vitest";
import {
  APP_WAIT_MS,
  MIN_TARGET_WAIT_MS,
  targetWaitMs,
  waitForApp,
  type AppWaitClock,
} from "../app-wait";

/** A clock that only moves when the wait sleeps. */
function fakeClock(): AppWaitClock & { sleeps: number[] } {
  let now = 0;
  const sleeps: number[] = [];
  return {
    sleeps,
    now: () => now,
    sleep: async (ms) => {
      sleeps.push(ms);
      now += ms;
    },
  };
}

describe("an Interact step's wait for its app", () => {
  it("finds an app that mounts late", async () => {
    const clock = fakeClock();
    const mountsAt = 3_100;
    const { app, waitedMs } = await waitForApp(
      () => (clock.now() >= mountsAt ? "tool-call-1" : undefined),
      clock,
    );
    expect(app).toBe("tool-call-1");
    expect(waitedMs).toBe(3_200);
    // The target keeps the rest of the 15 s.
    expect(targetWaitMs(waitedMs)).toBe(APP_WAIT_MS - 3_200);
  });

  it("gives up at 15 s when the app never mounts", async () => {
    const clock = fakeClock();
    const { app, waitedMs } = await waitForApp(() => undefined, clock);
    expect(app).toBeUndefined();
    expect(waitedMs).toBe(APP_WAIT_MS);
    expect(clock.sleeps.reduce((sum, ms) => sum + ms, 0)).toBe(APP_WAIT_MS);
  });

  it("does not wait for an app that is already mounted, and never gives the target less than before", async () => {
    const clock = fakeClock();
    expect(await waitForApp(() => "tool-call-1", clock)).toEqual({ app: "tool-call-1", waitedMs: 0 });
    expect(clock.sleeps).toEqual([]);
    expect(targetWaitMs(0)).toBe(APP_WAIT_MS);
    expect(targetWaitMs(14_000)).toBe(MIN_TARGET_WAIT_MS);
  });
});
