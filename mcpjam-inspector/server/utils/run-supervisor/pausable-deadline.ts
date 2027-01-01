import { AsyncLocalStorage } from "node:async_hooks";

export interface QueueWaitObserver {
  signal: AbortSignal;
  pause(): void;
  resume(): void;
}

const queueWaitStorage = new AsyncLocalStorage<QueueWaitObserver>();

export function runWithQueueWaitObserver<T>(
  observer: QueueWaitObserver,
  fn: () => Promise<T>,
): Promise<T> {
  return queueWaitStorage.run(observer, fn);
}

export function currentQueueWaitSignal(): AbortSignal | undefined {
  return queueWaitStorage.getStore()?.signal;
}

export function notifyQueueWaitEnter(): void {
  queueWaitStorage.getStore()?.pause();
}

export function notifyQueueWaitExit(): void {
  queueWaitStorage.getStore()?.resume();
}

export interface PausableDeadline {
  signal: AbortSignal;
  pause(): void;
  resume(): void;
  timedOutInQueue(): boolean;
  dispose(): void;
}

export function withPausableDeadline(
  parent: AbortSignal | undefined,
  opts: { activeMs: number; totalMs: number; label: string },
): PausableDeadline {
  const controller = new AbortController();
  let remainingActiveMs = opts.activeMs;
  let activeStartedAt = Date.now();
  let pauseDepth = 0;
  let queuedTimeout = false;

  const fail = (kind: "active" | "total", inQueue: boolean) => {
    if (controller.signal.aborted) return;
    queuedTimeout = inQueue;
    controller.abort(
      new DOMException(`${opts.label} timed out (${kind})`, "AbortError"),
    );
  };

  let activeTimer: ReturnType<typeof setTimeout> | undefined = setTimeout(
    () => fail("active", false),
    remainingActiveMs,
  );
  const totalTimer = setTimeout(
    () => fail("total", pauseDepth > 0),
    opts.totalMs,
  );

  const onParentAbort = () => {
    controller.abort(parent?.reason);
  };
  if (parent?.aborted) {
    onParentAbort();
  } else {
    parent?.addEventListener("abort", onParentAbort, { once: true });
  }

  return {
    signal: controller.signal,
    pause() {
      if (pauseDepth++ > 0 || controller.signal.aborted) return;
      if (activeTimer !== undefined) {
        clearTimeout(activeTimer);
        activeTimer = undefined;
      }
      remainingActiveMs = Math.max(
        0,
        remainingActiveMs - (Date.now() - activeStartedAt),
      );
    },
    resume() {
      if (pauseDepth === 0 || --pauseDepth > 0 || controller.signal.aborted) {
        return;
      }
      if (remainingActiveMs <= 0) {
        fail("active", false);
        return;
      }
      activeStartedAt = Date.now();
      activeTimer = setTimeout(() => fail("active", false), remainingActiveMs);
    },
    timedOutInQueue: () => queuedTimeout,
    dispose() {
      if (activeTimer !== undefined) {
        clearTimeout(activeTimer);
        activeTimer = undefined;
      }
      clearTimeout(totalTimer);
      parent?.removeEventListener("abort", onParentAbort);
    },
  };
}
