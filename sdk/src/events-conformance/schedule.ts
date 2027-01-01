import type { EventsDeadline } from "./deadline.js";

// Subscription and request checks only inspect the reply to their own request.
// All other checks, including unknown ones and heartbeat observers, share the
// server's event stream. A different filter or receiver does not isolate them.
const independent = new Set([
  "events-4",
  "events-6",
  "events-7",
  "events-8",
  "events-9",
  "events-10",
  "events-18",
  "events-22",
  "events-capability-declared",
  "events-list-shape",
  "events-subscribe-rejects-http-callback",
  "events-subscribe-rejects-invalid-secret",
  "events-subscribe-result-shape",
  "events-subscribe-idempotent",
  "events-granted-lifetime",
  "events-no-expiry-only-when-requested",
  "events-unsubscribe-twice",
  "chatgpt-readiness-webhook-listed",
  "chatgpt-readiness-protocol-version",
  "chatgpt-readiness-transport",
]);

export async function scheduleEventsChecks<T extends { id: string }>(
  checks: readonly T[],
  fires: (check: T) => boolean,
  execute: (check: T) => Promise<void>,
  deadline: EventsDeadline
) {
  const parallel: T[] = [];
  const triggers: T[] = [];
  const observers: T[] = [];
  for (const check of checks) {
    if (fires(check)) triggers.push(check);
    else if (independent.has(check.id)) parallel.push(check);
    else observers.push(check);
  }
  const serial = async () => {
    for (const check of [...triggers, ...observers]) {
      deadline.check();
      await execute(check);
    }
  };
  const running = [serial(), ...parallel.map(execute)];
  try {
    await Promise.all(running);
  } catch (error) {
    // Each interrupted check gets its bounded cleanup window before the
    // caller disconnects the shared transport.
    if (deadline.signal.aborted) await Promise.allSettled(running);
    throw error;
  }
}

/** Save in order. A failed checkpoint ends the run and blocks queued writes. */
export function orderedCheckpoints<T>(
  save: ((snapshot: T) => Promise<void>) | undefined,
  deadline: EventsDeadline
) {
  let pending = Promise.resolve();
  return (snapshot: T) => {
    if (save) pending = pending.then(() => deadline.run(() => save(snapshot)));
    return pending;
  };
}
