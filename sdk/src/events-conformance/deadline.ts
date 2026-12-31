const DEFAULT_RUN_SECONDS = 300;
const MAX_TIMER_MS = 2_147_483_647;

/** Stop waiting even when a transport ignores cancellation. */
export async function withEventsSignal<T>(
  signal: AbortSignal | undefined,
  work: () => Promise<T>
): Promise<T> {
  if (!signal) return work();
  signal.throwIfAborted();
  let abort = () => {};
  const stopped = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    const result = await Promise.race([stopped, work()]);
    signal.throwIfAborted();
    return result;
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

/** A parent can shorten this budget, but setup, retries and checks cannot renew it. */
export function createEventsDeadline(input: {
  runTimeoutSeconds?: number;
  remainingRunTimeoutMs?: number;
  signal?: AbortSignal;
}) {
  const seconds = input.runTimeoutSeconds ?? DEFAULT_RUN_SECONDS;
  if (!Number.isInteger(seconds) || seconds < 1 || seconds * 1000 > MAX_TIMER_MS) {
    throw new RangeError("runTimeoutSeconds must be a positive whole number within the timer range");
  }
  const budget = Math.min(seconds * 1000, input.remainingRunTimeoutMs ?? Infinity);
  if (!Number.isFinite(budget)) throw new RangeError("Invalid remaining run time");
  const end = Date.now() + Math.max(0, budget);
  const clock = new AbortController();
  const signal = input.signal ? AbortSignal.any([input.signal, clock.signal]) : clock.signal;
  const expire = () => clock.abort(new DOMException("Events run timed out", "TimeoutError"));
  const timer = budget > 0 ? setTimeout(expire, budget) : undefined;
  if (budget <= 0) expire();

  function remainingMs() {
    const left = end - Date.now();
    // A pending timer can lose to promise continuations in the same turn.
    if (left <= 0 && !signal.aborted) expire();
    return signal.aborted ? 0 : left;
  }
  function check() {
    remainingMs();
    signal.throwIfAborted();
  }
  return {
    signal,
    remainingMs,
    check,
    timedOut() {
      const reason = signal.reason;
      return signal.aborted && (reason?.name === "TimeoutError" ||
        reason?.name === "ConformanceDeadlineError" || /timed out/i.test(reason?.message ?? ""));
    },
    async run<T>(work: () => Promise<T>) {
      check();
      const result = await withEventsSignal(signal, work);
      check();
      return result;
    },
    dispose() {
      clearTimeout(timer);
    },
  };
}

export type EventsDeadline = ReturnType<typeof createEventsDeadline>;
