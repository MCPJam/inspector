/**
 * How a time that a limit lifts, or a launch can resume, is said: the clock
 * time, and how far away it is. Shared by the plan limit dialog and the swarm
 * run page, so the two never word the same time differently.
 */

export function formatResetClock(resetsAt: number): string {
  return new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(resetsAt));
}

/** "about 9 hours". The absolute timestamp alone makes the user do arithmetic
 * at exactly the wrong moment. */
export function formatResetDistance(
  resetsAt: number,
  now: number = Date.now(),
): string | null {
  const diffMs = resetsAt - now;
  if (diffMs <= 0) return null;
  const hours = Math.round(diffMs / (60 * 60 * 1000));
  if (hours < 1) {
    const minutes = Math.max(1, Math.round(diffMs / 60_000));
    return `about ${minutes} minute${minutes === 1 ? "" : "s"}`;
  }
  if (hours < 36) {
    return `about ${hours} hour${hours === 1 ? "" : "s"}`;
  }
  const days = Math.round(hours / 24);
  return `about ${days} day${days === 1 ? "" : "s"}`;
}
