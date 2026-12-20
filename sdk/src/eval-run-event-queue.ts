/**
 * Delivers a run's events to `onEvent`: one at a time, in order, and never
 * awaited while the run is going. Each event is copied as it is delivered,
 * so the callback can't change what the run grades, returns or uploads, and
 * a queued event holds only what the run already keeps.
 */
import type { EvalObserverErrors } from "./eval-run-events.js";

/** How long a run waits for `onEvent` once its last event is emitted. */
export const ON_EVENT_DRAIN_MS = 10_000;

export class EvalEventQueue<E> {
  private tail: Promise<void> = Promise.resolve();
  private pending = 0;
  private closed = false;
  private failed = false;

  constructor(
    private readonly onEvent: (event: E) => unknown,
    private readonly errors: EvalObserverErrors,
    /** The copy the callback receives; undefined to skip the event. */
    private readonly prepare: (event: E) => E | undefined
  ) {}

  push(event: E): void {
    if (this.closed) return;
    this.pending += 1;
    this.tail = this.tail.then(async () => {
      try {
        if (this.closed) return;
        const copy = this.prepare(event);
        if (copy !== undefined) await this.onEvent(copy);
      } catch {
        if (!this.failed && !this.closed) {
          this.failed = true;
          this.errors.record("onEvent");
        }
      } finally {
        this.pending -= 1;
      }
    });
  }

  /**
   * Waits up to `timeoutMs` for every queued event to be handled. Events
   * still queued at the cutoff are dropped, with one warning that counts
   * them; a call already running is left to finish on its own.
   */
  async close(timeoutMs = ON_EVENT_DRAIN_MS): Promise<void> {
    if (this.closed) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const drained = await Promise.race([
      this.tail.then(() => true),
      new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), timeoutMs);
      }),
    ]);
    clearTimeout(timer);
    this.closed = true;
    if (drained || this.pending === 0) return;
    const left = this.pending;
    this.errors.record(
      "onEvent",
      `onEvent was still handling ${left} event${left === 1 ? "" : "s"} ${
        timeoutMs / 1000
      } seconds after the run ended; the run stopped waiting for ${
        left === 1 ? "it" : "them"
      }.`
    );
  }
}

/** A JSON copy the callback can change freely; undefined if it can't be made. */
export function jsonCopy<T>(value: T): T | undefined {
  try {
    return JSON.parse(JSON.stringify(value)) as T;
  } catch {
    return undefined;
  }
}

/** Applies `scrub` to every string, keys included, in objects and arrays. */
export function scrubStrings<T>(value: T, scrub: (text: string) => string): T {
  if (typeof value === "string") return scrub(value) as T;
  if (Array.isArray(value))
    return value.map((item: unknown) => scrubStrings(item, scrub)) as T;
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      scrub(key),
      scrubStrings(item, scrub),
    ])
  ) as T;
}
