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
    calls.begin("A");
    const ended = calls.start("hold_seat", "A");
    advance(2_100);
    expect(calls.runningNow()).toEqual([{ name: "hold_seat", elapsedMs: 2_100 }]);
    expect(calls.actionElapsedMs()).toBe(2_100);
    expect(calls.collect()).toEqual({ records: [], earlier: 0 });

    calls.begin("A");
    expect(calls.runningNow()).toEqual([]);
    ended("held");
    const mine = calls.start("search_flights", "A");
    mine("found");
    expect(calls.collect()).toEqual({ records: ["held", "found"], earlier: 1 });
  });

  it("keeps a call that ends between actions instead of clearing it when the next one begins", () => {
    const { calls } = collector();
    calls.begin("A");
    const ended = calls.start("hold_seat", "A");
    calls.collect();
    ended("held");
    calls.begin("A");
    expect(calls.collect()).toEqual({ records: ["held"], earlier: 1 });
  });

  it("records no call an App makes from its render to the next action, but keeps an earlier action's", () => {
    const { calls } = collector();
    calls.begin("A");
    const fromAction = calls.start("hold_seat", "A");
    calls.beginRender("A");
    calls.start("load", "A")("loaded");
    const stillLoading = calls.start("load_more", "A");
    stillLoading("more");
    fromAction("held");
    calls.start("poll", "A")("polled");
    calls.begin("A");
    expect(calls.collect()).toEqual({ records: ["held"], earlier: 1 });
  });

  it("gives a late call to its own App's next action, never to another App's", () => {
    const { calls } = collector();
    calls.begin("A");
    const fromA = calls.start("hold_seat", "A");
    expect(calls.collect()).toEqual({ records: [], earlier: 0 });

    // B renders and acts while A's call is still running, and it ends then.
    calls.beginRender("B");
    calls.begin("B");
    fromA("held");
    calls.start("search_flights", "B")("found");
    expect(calls.endedCount).toBe(1);
    expect(calls.collect()).toEqual({ records: ["found"], earlier: 0 });

    calls.begin("A");
    expect(calls.collect()).toEqual({ records: ["held"], earlier: 1 });
  });

  it("drops the calls of an App that is gone, ended or still running", () => {
    const { calls } = collector();
    calls.begin("A");
    calls.start("hold_seat", "A")("held");
    const running = calls.start("search_flights", "A");
    calls.forget("A");
    running("found");
    calls.begin("A");
    expect(calls.collect()).toEqual({ records: [], earlier: 0 });
  });

  it("records nothing for a call the host refused, and ends each call once", () => {
    const { calls } = collector();
    calls.begin("A");
    const refused = calls.start("model_only", "A");
    refused();
    refused("late");
    expect(calls.runningNow()).toEqual([]);
    expect(calls.endedCount).toBe(0);
  });
});
