import { useEffect, useState } from "react";

/** Wake a mounted view at a deadline, even without a database write. */
export function useDeadlineClock(deadline?: number | null): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!deadline || deadline <= now) return;
    const remaining = Math.max(0, deadline - Date.now());
    const timer = setTimeout(() => setNow(Date.now()), Math.min(remaining, 2_147_483_647));
    return () => clearTimeout(timer);
  }, [deadline, now]);
  return now;
}

export function useContractExpiry<T extends { unlimitedCreditsUntil?: number | null }>(value: T | undefined): T | undefined {
  const deadline = value?.unlimitedCreditsUntil;
  const now = useDeadlineClock(deadline);
  return value && deadline && deadline <= now ? { ...value, unlimitedCreditsUntil: null } : value;
}
