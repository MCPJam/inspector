import { afterEach, describe, expect, it, vi } from "vitest";

import { abortableSleep, settleWithin } from "../backoff.js";

afterEach(() => {
  vi.useRealTimers();
});

describe("abortableSleep", () => {
  it("resolves at once when its signal aborts, and leaves no timer", async () => {
    vi.useFakeTimers();
    const stop = new AbortController();
    const sleeping = abortableSleep(15_000, stop.signal);
    stop.abort();
    await sleeping;
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("settleWithin", () => {
  it("returns when the work settles first, and leaves no timer", async () => {
    vi.useFakeTimers();
    await settleWithin(Promise.resolve("done"), 30_000);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops waiting once the time is up", async () => {
    vi.useFakeTimers();
    let settled = false;
    const waiting = settleWithin(new Promise(() => {}), 30_000).then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(29_999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await waiting;
    expect(settled).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});
