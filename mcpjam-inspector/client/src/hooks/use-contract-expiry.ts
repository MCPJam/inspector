import { useEffect, useState } from "react";

/** Wake a mounted view at the contract boundary, even without a database write. */
export function useDeadlinePassed(deadline: number | undefined | null): boolean {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!deadline || deadline <= Date.now()) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(deadline - Date.now() + 1, 2_147_483_647));
    return () => clearTimeout(timer);
  }, [deadline, now]);
  return deadline != null && deadline <= Date.now();
}

export function useContractExpiry<T extends { unlimitedCreditsUntil?: number | null }>(value: T | undefined): T | undefined {
  const expired = useDeadlinePassed(value?.unlimitedCreditsUntil);
  return value && expired ? { ...value, unlimitedCreditsUntil: null } : value;
}
