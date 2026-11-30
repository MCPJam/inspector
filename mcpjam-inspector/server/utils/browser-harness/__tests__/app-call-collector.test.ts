import { describe, expect, it } from "vitest";
import { AppCallCollector } from "../app-call-collector";

function collector() {
  let now = 0;
  const calls = new AppCallCollector<string>(() => now);
  return { calls, advance: (ms: number) => { now += ms; } };
}

describe("AppCallCollector", () => {
  it("keeps a call that outlives its action for the next collection, and the next action does not wait on it", () => {
    const { calls, advance } = collector();
    calls.begin();
    const ended = calls.start("hold_seat");
    advance(2_100);
    expect(calls.runningNow()).toEqual([{ name: "hold_seat", elapsedMs: 2_100 }]);
    expect(calls.actionElapsedMs()).toBe(2_100);
    expect(calls.collect()).toEqual({ records: [], earlier: 0 });

    calls.begin();
    expect(calls.runningNow()).toEqual([]);
    ended("held");
    const mine = calls.start("search_flights");
    mine("found");
    expect(calls.collect()).toEqual({ records: ["held", "found"], earlier: 1 });
  });

  it("keeps a call that ends between actions instead of clearing it when the next one begins", () => {
    const { calls } = collector();
    calls.begin();
    const ended = calls.start("hold_seat");
    calls.collect();
    ended("held");
    calls.begin();
    expect(calls.collect()).toEqual({ records: ["held"], earlier: 1 });
  });

  it("records no call an App makes from its render to the next action, but keeps an earlier action's", () => {
    const { calls } = collector();
    calls.begin();
    const fromAction = calls.start("hold_seat");
    calls.beginRender();
    calls.start("load")("loaded");
    const stillLoading = calls.start("load_more");
    stillLoading("more");
    fromAction("held");
    calls.start("poll")("polled");
    calls.begin();
    expect(calls.collect()).toEqual({ records: ["held"], earlier: 1 });
  });

  it("records nothing for a call the host refused, and ends each call once", () => {
    const { calls } = collector();
    calls.begin();
    const refused = calls.start("model_only");
    refused();
    refused("late");
    expect(calls.runningNow()).toEqual([]);
    expect(calls.endedCount).toBe(0);
  });
});
