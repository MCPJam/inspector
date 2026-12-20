/**
 * How long a queued action may run, from when it begins, before it is cut off
 * and its app dismissed; and, apart from that, how long it may wait for the
 * action ahead of it.
 */
export const VIEW_ACTION_TIMEOUT_MS = 30_000;

export class ViewReplacedError extends Error {
  readonly code = -32603;

  constructor() {
    super("View replaced; list view tools again");
    this.name = "ViewReplacedError";
  }
}

/** Serializes actions without letting cancelled work hold the next caller open. */
export class ViewActionQueue {
  private tail: Promise<void> = Promise.resolve();
  private generation = 0;
  private invalidationError: Error = new Error("View closed or replaced");
  private active = new Set<AbortController>();

  invalidate(reason: Error = new Error("View closed or replaced")): void {
    this.generation++;
    this.invalidationError = reason;
    for (const controller of this.active)
      controller.abort(reason);
  }

  async run<T>(
    operation: (signal: AbortSignal) => Promise<T>,
    options: {
      signal?: AbortSignal;
      timeoutMs?: number;
      onUncertainStop?: (reason: unknown) => Promise<void>;
    } = {},
  ): Promise<T> {
    const generation = this.generation;
    const controller = new AbortController();
    const abort = () =>
      controller.abort(
        options.signal?.reason ?? new Error("View action cancelled"),
      );
    options.signal?.addEventListener("abort", abort, { once: true });
    if (options.signal?.aborted) abort();
    const timeoutMs = options.timeoutMs ?? VIEW_ACTION_TIMEOUT_MS;
    const timeOut = () => controller.abort(new Error("View action timed out"));
    let timer = setTimeout(timeOut, timeoutMs);
    let release!: () => void;
    const previous = this.tail;
    this.tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.active.add(controller);
    let began = false;
    let stop: (() => void) | undefined;
    const stopped = new Promise<never>((_, reject) => {
      stop = () => reject(controller.signal.reason);
      controller.signal.addEventListener("abort", stop, { once: true });
      if (controller.signal.aborted) stop();
    });
    try {
      await Promise.race([previous, stopped]);
      if (generation !== this.generation) throw this.invalidationError;
      controller.signal.throwIfAborted();
      // The action's own time starts now. The app-call wait it is given counts
      // from its start too, so time spent queued must not cut that wait short
      // and dismiss its app.
      clearTimeout(timer);
      timer = setTimeout(timeOut, timeoutMs);
      began = true;
      return await Promise.race([operation(controller.signal), stopped]);
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", abort);
      if (stop) controller.signal.removeEventListener("abort", stop);
      this.active.delete(controller);
      try {
        if (began && controller.signal.aborted)
          await options.onUncertainStop?.(controller.signal.reason);
      } finally {
        // A cancelled queued action still waits for its predecessor before it
        // releases its successor; otherwise it would break serialization.
        void previous.then(release);
      }
    }
  }
}
