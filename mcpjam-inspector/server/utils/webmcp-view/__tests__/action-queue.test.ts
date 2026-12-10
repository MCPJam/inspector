import { afterEach, describe, expect, it, vi } from "vitest";
import { ViewActionQueue, ViewReplacedError } from "../action-queue.js";

describe("view action queue", () => {
  afterEach(() => {
    vi.useRealTimers();
  });
  it("gives an action its full time once it begins, however long it waited", async () => {
    vi.useFakeTimers();
    const queue = new ViewActionQueue();
    const first = queue.run(() => new Promise<void>((resolve) => setTimeout(resolve, 10_000)));
    const dismissed = vi.fn(async () => {});
    // Its app call runs 22 s: past 30 s from when it was queued, inside 30 s
    // from when it began.
    const second = queue
      .run(() => new Promise<string>((resolve) => setTimeout(() => resolve("held"), 22_000)), {
        onUncertainStop: dismissed,
      })
      .catch((error: Error) => error.message);
    await vi.advanceTimersByTimeAsync(32_000);
    await first;
    expect(await second).toBe("held");
    expect(dismissed).not.toHaveBeenCalled();
  });
  it("still gives up waiting behind an action that holds the queue past the limit, without dismissing", async () => {
    vi.useFakeTimers();
    const queue = new ViewActionQueue();
    // Cut off at its limit, but dismissing its app never ends, so it never lets the next one go.
    void queue.run(() => new Promise<void>(() => {}), { onUncertainStop: () => new Promise<void>(() => {}) });
    const ran = vi.fn();
    const dismissed = vi.fn(async () => {});
    const waiting = queue.run(async () => ran(), { onUncertainStop: dismissed }).catch((error: Error) => error.message);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await waiting).toBe("View action timed out");
    expect(ran).not.toHaveBeenCalled();
    expect(dismissed).not.toHaveBeenCalled();
  });
  it("keeps concurrent actions serialized through completion", async () => {
    const queue = new ViewActionQueue();
    const events: string[] = [];
    let finish: () => void = () => {
      throw new Error("not started");
    };
    let began: () => void = () => {};
    const started = new Promise<void>((resolve) => {
      began = resolve;
    });
    const first = queue.run(async () => {
      events.push("A");
      began();
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      events.push("A done");
    });
    await started;
    const second = queue.run(async () => {
      events.push("B");
    });
    expect(events).toEqual(["A"]);
    finish();
    await Promise.all([first, second]);
    expect(events).toEqual(["A", "A done", "B"]);
  });
  it("cancels queued work without letting its successor pass the active action", async () => {
    const queue = new ViewActionQueue();
    let finish: () => void = () => {};
    const first = queue.run(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    await Promise.resolve();
    const controller = new AbortController();
    let started = false;
    const cancelled = queue.run(
      async () => {
        throw new Error("must not run");
      },
      { signal: controller.signal },
    );
    controller.abort(new Error("cancelled"));
    await expect(cancelled).rejects.toThrow("cancelled");
    const last = queue.run(async () => {
      started = true;
    });
    await Promise.resolve();
    expect(started).toBe(false);
    finish();
    await Promise.all([first, last]);
    expect(started).toBe(true);
  });
  it("invalidates active and queued work on replacement", async () => {
    const queue = new ViewActionQueue();
    const active = queue.run(() => new Promise<void>(() => {}));
    const queued = queue.run(async () => {
      throw new Error("must not run");
    });
    await Promise.resolve();
    queue.invalidate(new ViewReplacedError());
    await expect(active).rejects.toBeInstanceOf(ViewReplacedError);
    await expect(queued).rejects.toBeInstanceOf(ViewReplacedError);
  });
  it("keeps closure invalidation distinct from replacement", async () => {
    const queue = new ViewActionQueue();
    const active = queue.run(() => new Promise<void>(() => {}));
    const outcome = active.catch((error: unknown) => error);
    await Promise.resolve();
    queue.invalidate();
    const error = await outcome;
    expect(error).toMatchObject({ message: "View closed or replaced" });
    expect(error).not.toBeInstanceOf(ViewReplacedError);
  });
});
