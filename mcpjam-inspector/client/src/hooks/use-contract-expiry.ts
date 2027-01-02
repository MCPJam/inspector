import { useBoundaryClock } from "./use-boundary-clock";

/** Wake a mounted view at a deadline, even without a database write. */
export function useDeadlineClock(deadline?: number | null): number {
  return useBoundaryClock(() => deadline);
}

export function useContractExpiry<T extends { unlimitedCreditsUntil?: number | null }>(value: T | undefined): T | undefined {
  const deadline = value?.unlimitedCreditsUntil;
  const now = useDeadlineClock(deadline);
  return value && deadline && deadline <= now ? { ...value, unlimitedCreditsUntil: null } : value;
}
