import { useBoundaryClock } from "./use-boundary-clock";

/** Wake a mounted view at the contract boundary, even without a database write. */
export function useContractExpiry<T extends { unlimitedCreditsUntil?: number | null }>(value: T | undefined): T | undefined {
  const deadline = value?.unlimitedCreditsUntil;
  const now = useBoundaryClock(() => deadline);
  return value && deadline && deadline <= now ? { ...value, unlimitedCreditsUntil: null } : value;
}
