import { useEffect, useState } from "react";

/**
 * The time a view last read, re-read when the clock passes the next boundary
 * so a mounted view re-renders at a deadline that no database write marks.
 * `nextBoundary(now)` names that boundary, or undefined for none. A boundary
 * already past when the effect runs is read at once, unless the view has
 * already read a time after it.
 */
export function useBoundaryClock(
  nextBoundary: (now: number) => number | null | undefined,
): number {
  const [now, setNow] = useState(Date.now);
  const boundary = nextBoundary(now);
  useEffect(() => {
    if (!boundary) return;
    const current = Date.now();
    if (boundary <= current) {
      if (now < boundary) setNow(current);
      return;
    }
    const timer = setTimeout(
      () => setNow(Date.now()),
      Math.min(boundary - current + 1, 2_147_483_647),
    );
    return () => clearTimeout(timer);
  }, [boundary, now]);
  return now;
}
