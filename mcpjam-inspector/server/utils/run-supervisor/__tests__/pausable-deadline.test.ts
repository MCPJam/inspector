import { afterEach, describe, expect, it, vi } from "vitest";
import {
  currentQueueWaitSignal,
  notifyQueueWaitEnter,
  notifyQueueWaitExit,
  runWithQueueWaitObserver,
  withPausableDeadline,
} from "../pausable-deadline";

describe("withPausableDeadline", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("excludes queue wait time from the 90s active budget", async () => {
    vi.useFakeTimers();
    const deadline = withPausableDeadline(undefined, {
      activeMs: 90_000,
      totalMs: 15 * 60_000,
      label: "setup",
    });

    await runWithQueueWaitObserver(deadline, async () => {
      await vi.advanceTimersByTimeAsync(20_000);
      notifyQueueWaitEnter();
      // Wait 5 minutes in the queue — well over the 90s active budget.
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(deadline.signal.aborted).toBe(false);
      notifyQueueWaitExit();

      // Another 60s of active work fits inside the remaining 70s active budget.
      await vi.advanceTimersByTimeAsync(60_000);
      expect(deadline.signal.aborted).toBe(false);
    });

    deadline.dispose();
  });

  it("still aborts after 90s of active time when the server is slow", async () => {
    vi.useFakeTimers();
    const deadline = withPausableDeadline(undefined, {
      activeMs: 90_000,
      totalMs: 15 * 60_000,
      label: "setup",
    });

    await vi.advanceTimersByTimeAsync(89_999);
    expect(deadline.signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(deadline.signal.aborted).toBe(true);
    expect(deadline.timedOutInQueue()).toBe(false);

    deadline.dispose();
  });

  it("enforces the 15-minute total cap even while paused in the queue", async () => {
    vi.useFakeTimers();
    const deadline = withPausableDeadline(undefined, {
      activeMs: 90_000,
      totalMs: 15 * 60_000,
      label: "setup",
    });

    await runWithQueueWaitObserver(deadline, async () => {
      notifyQueueWaitEnter();
      await vi.advanceTimersByTimeAsync(15 * 60_000 - 1);
      expect(deadline.signal.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(deadline.signal.aborted).toBe(true);
      expect(deadline.timedOutInQueue()).toBe(true);
      notifyQueueWaitExit();
    });

    deadline.dispose();
  });

  it("propagates parent stop-run aborts immediately during queue waits", async () => {
    vi.useFakeTimers();
    const parent = new AbortController();
    const deadline = withPausableDeadline(parent.signal, {
      activeMs: 90_000,
      totalMs: 15 * 60_000,
      label: "setup",
    });

    await runWithQueueWaitObserver(deadline, async () => {
      notifyQueueWaitEnter();
      expect(currentQueueWaitSignal()).toBe(deadline.signal);
      parent.abort(new DOMException("Run stopped", "AbortError"));
      expect(deadline.signal.aborted).toBe(true);
      expect(currentQueueWaitSignal()?.aborted).toBe(true);
      notifyQueueWaitExit();
    });

    deadline.dispose();
  });
});
