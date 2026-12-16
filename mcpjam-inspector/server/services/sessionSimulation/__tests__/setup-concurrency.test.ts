import { describe, expect, it } from "vitest";
import {
  setupConcurrencyForRate,
  withSetupSlot,
} from "../setup-concurrency";

describe("setupConcurrencyForRate", () => {
  it("leaves unlimited runs uncapped", () => {
    expect(setupConcurrencyForRate(undefined)).toBeUndefined();
    expect(setupConcurrencyForRate(0)).toBeUndefined();
  });

  it("scales setup concurrency from 1 to 3 based on requests per minute", () => {
    expect(setupConcurrencyForRate(2)).toBe(1);
    expect(setupConcurrencyForRate(15)).toBe(1);
    expect(setupConcurrencyForRate(29)).toBe(1);
    expect(setupConcurrencyForRate(30)).toBe(2);
    expect(setupConcurrencyForRate(44)).toBe(2);
    expect(setupConcurrencyForRate(45)).toBe(3);
    expect(setupConcurrencyForRate(50)).toBe(3);
    expect(setupConcurrencyForRate(120)).toBe(3);
  });
});

describe("withSetupSlot", () => {
  it("does not throttle when no request limit is set", async () => {
    const ac = new AbortController();
    let active = 0;
    let maxActive = 0;
    const releases: Array<() => void> = [];

    const tasks = Array.from({ length: 5 }, () =>
      withSetupSlot(
        {
          swarmRunId: "sr-unlimited",
          serverIds: ["srv-1"],
          requestsPerMinute: undefined,
          signal: ac.signal,
        },
        async () => {
          active++;
          maxActive = Math.max(maxActive, active);
          await new Promise<void>((r) => releases.push(r));
          active--;
        },
      ),
    );

    await Promise.resolve();
    expect(maxActive).toBe(5);
    releases.forEach((r) => r());
    await Promise.all(tasks);
  });

  it("caps concurrent setups per server when a request limit is set", async () => {
    const ac = new AbortController();
    let active = 0;
    let maxActive = 0;

    const tasks = Array.from({ length: 6 }, () =>
      withSetupSlot(
        {
          swarmRunId: "sr-30rpm",
          serverIds: ["srv-1"],
          requestsPerMinute: 30,
          signal: ac.signal,
        },
        async () => {
          active++;
          maxActive = Math.max(maxActive, active);
          await new Promise((r) => setTimeout(r, 10));
          active--;
        },
      ),
    );

    await Promise.all(tasks);
    expect(maxActive).toBe(2);
  });

  it("aborts waiting setups immediately when the run is stopped", async () => {
    const ac = new AbortController();
    let releaseFirst!: () => void;
    let secondStarted = false;

    const first = withSetupSlot(
      {
        swarmRunId: "sr-stop",
        serverIds: ["srv-1"],
        requestsPerMinute: 10,
        signal: ac.signal,
      },
      () => new Promise<void>((r) => { releaseFirst = r; }),
    );

    const second = withSetupSlot(
      {
        swarmRunId: "sr-stop",
        serverIds: ["srv-1"],
        requestsPerMinute: 10,
        signal: ac.signal,
      },
      async () => {
        secondStarted = true;
      },
    );

    await Promise.resolve();
    ac.abort(new DOMException("Stopped", "AbortError"));
    await expect(second).rejects.toThrow("Stopped");
    expect(secondStarted).toBe(false);

    releaseFirst();
    await first;
  });
});
