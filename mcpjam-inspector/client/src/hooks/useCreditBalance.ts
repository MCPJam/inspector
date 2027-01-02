import { useBoundaryClock } from "./use-boundary-clock";
import { useContractExpiry } from "./use-contract-expiry";
import { useAuth } from "@workos-inc/authkit-react";
import { useConvexAuth } from "convex/react";
import { useEffect, useMemo } from "react";
import { useSoftQuery } from "@/hooks/use-soft-query";
import { readStoredActiveOrganizationId } from "@/lib/active-organization-storage";
import {
  formatCreditResetText,
  formatMonthlyResetText,
  NOT_ENOUGH_CREDITS_LABEL,
  OUT_OF_CREDITS_LABEL,
} from "@/lib/credit-usage";
import { useMCPJamLimitDialogStore } from "@/stores/mcpjam-limit-dialog-store";

export interface CreditBalanceState {
  unlimitedCreditsUntil?: number | null;
  platformPaidFallback?: boolean;
  platformFreeBudgetExhausted?: boolean;
  platformFreeBudgetResetAt?: number | null;
  /** Shared paid top-up credits currently available to the organization. */
  paidCreditsRemaining: number;
  /**
   * Whether the user has ever topped up. Used to gate paid-bar
   * visibility. Boolean-only — we deliberately don't expose the
   * underlying dollar amount.
   */
  hasPurchaseHistory: boolean;
  /**
   * 0-100. Percent of today's free quota that's been consumed. Backend
   * computes from rate-limiter bucket state — no client-side dollar
   * denominator.
   */
  freeDailyPercentUsed: number;
  /** Epoch ms when the daily bucket resets. */
  freeDailyResetAt: number;
  /** Free daily credits still available today (1 credit = 1¢). */
  freeDailyCreditsRemaining: number;
  /** Total free daily credit allowance for the day (e.g. 300 signed-in, 20 guest). */
  freeDailyCreditsTotal: number;
  /**
   * The fewest credits a hosted model call is admitted for on the daily
   * bucket: the free bucket or the paid wallet must each cover it alone.
   * Absent for monthly plans and guests, which pay no floor.
   */
  perCallMinimumCredits?: number;
  /**
   * What the wallet admits a call against on the daily bucket: the wallet
   * plus what auto top-up may lend, within the spend budget. The shown wallet
   * leaves borrowing out. Absent from older backends, which mean the wallet.
   */
  admissibleWalletCredits?: number;
  /** Whether org credit spending is paused for manual review. */
  walletLocked: boolean;
  /**
   * Which credit model the server is billing this org against. "daily" is the
   * free per-day bucket (free orgs + guests); "monthly_per_seat" is the team
   * monthly allowance. Absent/unknown is treated as "daily".
   */
  billingModel: "daily" | "monthly_per_seat" | "monthly_flat";
  topUpEligible?: boolean;
  outstandingDeficitCredits?: number;
  rolloverCreditsRemaining?: number;
  rolloverCapCredits?: number | null;
  /** Team monthly allowance granted this period. Only set when monthly. */
  monthlyAllowanceTotal?: number;
  /** Team monthly allowance still available this period. Only set when monthly. */
  monthlyAllowanceRemaining?: number;
  /** Epoch ms when the monthly allowance resets. Only set when monthly. */
  monthlyResetAt?: number | null;
  /**
   * Seconds of voice transcription the user can still afford today.
   * Derived on the backend from remaining cents at Whisper-1 pricing so the
   * client never sees the dollar amount. A real 0 means the mic should be
   * disabled; `undefined` means the backend didn't report it (e.g. an older
   * deploy) and the mic should stay enabled under the global cap rather than
   * read as "out of budget".
   */
  voiceSecondsRemaining?: number;
}

const clampPercent = (value: unknown): number => {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  if (value < 0) return 0;
  if (value > 100) return 100;
  return value;
};

const optionalNumber = (value: unknown, fallback = 0): number =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;

// Returns the number when present and finite, otherwise undefined. Used for
// the monthly fields so an absent value stays undefined (distinguishable from
// a real 0 allowance) and the renderer can skip cleanly.
const optionalNumberOrUndefined = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

export const normalizeBalance = (
  raw: unknown,
): CreditBalanceState | undefined => {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  return {
    unlimitedCreditsUntil: optionalNumberOrUndefined(r.unlimitedCreditsUntil) ?? null,
    platformPaidFallback: r.platformPaidFallback === true,
    platformFreeBudgetExhausted: r.platformFreeBudgetExhausted === true,
    platformFreeBudgetResetAt: optionalNumberOrUndefined(r.platformFreeBudgetResetAt) ?? null,
    paidCreditsRemaining: optionalNumber(r.paidCreditsRemaining),
    outstandingDeficitCredits: optionalNumberOrUndefined(
      r.outstandingDeficitCredits,
    ),
    rolloverCreditsRemaining: optionalNumberOrUndefined(
      r.rolloverCreditsRemaining,
    ),
    hasPurchaseHistory: r.hasPurchaseHistory === true,
    freeDailyPercentUsed: clampPercent(r.freeDailyPercentUsed),
    freeDailyResetAt: optionalNumber(r.freeDailyResetAt),
    freeDailyCreditsRemaining: optionalNumber(r.freeDailyCreditsRemaining),
    freeDailyCreditsTotal: optionalNumber(r.freeDailyCreditsTotal),
    perCallMinimumCredits: optionalNumberOrUndefined(r.perCallMinimumCredits),
    admissibleWalletCredits: optionalNumberOrUndefined(
      r.admissibleWalletCredits,
    ),
    walletLocked: r.walletLocked === true,
    // Discriminant: only the explicit "monthly_per_seat" opts into the monthly
    // view; anything else (including absent) falls back to daily.
    billingModel:
      r.billingModel === "monthly_per_seat" || r.billingModel === "monthly_flat"
        ? r.billingModel
        : "daily",
    topUpEligible:
      typeof r.topUpEligible === "boolean" ? r.topUpEligible : undefined,
    rolloverCapCredits:
      r.rolloverCapCredits === null
        ? null
        : optionalNumberOrUndefined(r.rolloverCapCredits),
    monthlyAllowanceTotal: optionalNumberOrUndefined(r.monthlyAllowanceTotal),
    monthlyAllowanceRemaining: optionalNumberOrUndefined(
      r.monthlyAllowanceRemaining,
    ),
    monthlyResetAt: optionalNumberOrUndefined(r.monthlyResetAt) ?? null,
    // Absent (older backend) → undefined so the mic falls back to the global
    // cap; a real 0 stays 0 and disables the mic.
    voiceSecondsRemaining: optionalNumberOrUndefined(r.voiceSecondsRemaining),
  };
};

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** The first daily boundary after `now`, counting whole days from `resetAt`. */
const nextDailyReset = (resetAt: number, now: number): number =>
  resetAt > now
    ? resetAt
    : resetAt + (Math.floor((now - resetAt) / MS_PER_DAY) + 1) * MS_PER_DAY;

/**
 * The daily bucket is a fixed window that the backend refills at
 * `freeDailyResetAt`, computing the balance from the clock when queried.
 * Nothing is written at the reset, so the subscription does not re-run and an
 * open tab would keep the old window's balance and its model lock. Wake at the
 * reset and read the bucket as refilled. A view that mounts after the reset
 * reads the same cached snapshot, so a reset already past counts as crossed,
 * and the shown reset moves to the next boundary after now, waking again at
 * each one while the snapshot stays.
 */
function useDailyReset(
  value: CreditBalanceState | undefined,
): CreditBalanceState | undefined {
  const resetAt = value?.billingModel === "daily" ? value.freeDailyResetAt : 0;
  const now = useBoundaryClock((current) =>
    resetAt ? nextDailyReset(resetAt, current) : undefined,
  );
  return useMemo(
    () =>
      value && resetAt > 0 && resetAt <= now
        ? {
            ...value,
            freeDailyCreditsRemaining: value.freeDailyCreditsTotal,
            freeDailyPercentUsed: 0,
            freeDailyResetAt: nextDailyReset(resetAt, now),
          }
        : value,
    [value, resetAt, now],
  );
}

interface UseCreditBalanceOptions {
  organizationId?: string | null;
  includeGuests?: boolean;
  enabled?: boolean;
}

export function useCreditBalance({
  organizationId,
  includeGuests = false,
  enabled = true,
}: UseCreditBalanceOptions = {}) {
  const { isAuthenticated: hasConvexIdentity, isLoading: isConvexAuthLoading } =
    useConvexAuth();
  const { user, isLoading: isWorkOsLoading } = useAuth();
  const hasWorkOsUser = !!user;
  const isAuthLoading = isConvexAuthLoading || isWorkOsLoading;
  const shouldFetchBalance =
    enabled &&
    !isAuthLoading &&
    hasConvexIdentity &&
    (hasWorkOsUser ? !!organizationId : includeGuests);
  const queryArgs = organizationId ? { organizationId } : {};
  // Soft: the sidebar and the chat input read this on every page, and a
  // failed balance must not replace the app. A failure reads as no balance.
  const { data: raw, error } = useSoftQuery<unknown>(
    "billing:getCreditBalance",
    shouldFetchBalance ? queryArgs : "skip",
  );
  // Memoize on the raw query reference. Convex returns a stable reference
  // when the underlying data is unchanged, so the normalized object stays
  // referentially stable across renders. Keeps downstream effects/memos
  // that depend on `balance` from re-running when nothing actually changed.
  const normalized = useMemo(() => normalizeBalance(raw), [raw]);
  const balance = useDailyReset(useContractExpiry(normalized));
  // Treat the bootstrap window as loading so the card shows a skeleton
  // instead of flashing an empty zero state before the query resolves.
  const isLoading =
    enabled &&
    (isAuthLoading ||
      (shouldFetchBalance && raw === undefined && error === undefined));
  return {
    balance,
    isLoading,
    isAuthenticated: hasConvexIdentity,
    hasWorkOsUser,
  };
}

/**
 * True when the org (or guest) has no spendable MCPJam credits left — the
 * state that makes MCPJam-provided ("free") models unusable. Mirrors the
 * sidebar's daily-vs-monthly split: monthly teams spend their monthly
 * allowance then shared paid top-ups; everyone else spends the free daily
 * bucket then paid top-ups. Wallet-lock (spending paused for review) is
 * deliberately NOT folded in here — that's a separate state with its own
 * backend handling.
 */
export function isOutOfCredits(
  balance: CreditBalanceState | undefined,
): boolean {
  if (!balance || (balance.unlimitedCreditsUntil ?? 0) > Date.now()) return false;
  const paidRemaining = balance.paidCreditsRemaining;
  if (
    balance.billingModel === "monthly_per_seat" ||
    balance.billingModel === "monthly_flat"
  ) {
    return (balance.monthlyAllowanceRemaining ?? 0) <= 0 && paidRemaining <= 0;
  }
  // An older backend reports no minimum; its "nothing left" rule keeps a
  // fractional balance such as 0.5 spendable.
  if (balance.perCallMinimumCredits === undefined) {
    return balance.freeDailyCreditsRemaining <= 0 && paidRemaining <= 0;
  }
  // Below the per-call minimum every hosted call is refused, so an org with a
  // few credits left is as unable to run an MCPJam model as one with none.
  // The wallet side is what admission counts, borrowing included.
  const minimum = dailyCallMinimum(balance);
  return (
    balance.freeDailyCreditsRemaining < minimum &&
    (balance.admissibleWalletCredits ?? paidRemaining) < minimum
  );
}

/** The reported per-call minimum, never below one credit. */
const dailyCallMinimum = (balance: CreditBalanceState): number =>
  Math.max(1, balance.perCallMinimumCredits ?? 1);

export function useCreditOrganizationId(
  organizationId?: string | null,
): string | undefined {
  const { user } = useAuth();
  return organizationId ?? readStoredActiveOrganizationId(user?.id ?? null);
}

/**
 * Convenience hook over useCreditBalance that returns just the "out of
 * credits" boolean for the active organization — used to gray out
 * MCPJam-provided models in the picker once the org/guest can no longer
 * spend. Resolves the org from the caller-provided id, falling back to the
 * stored active organization (the same source the limit dialog uses).
 * Also honors the local limit-hit latch set by failed sends so the picker
 * locks immediately instead of waiting for the balance query to catch up.
 */
export function useOutOfCredits(organizationId?: string | null): boolean {
  const resolvedOrganizationId = useCreditOrganizationId(organizationId);
  const { balance } = useCreditBalance({
    organizationId: resolvedOrganizationId,
    includeGuests: true,
  });
  const balanceOutOfCredits = isOutOfCredits(balance);
  const locallyLimited = useMCPJamLimitDialogStore((state) => {
    if (!state.outOfCreditsHit) return false;
    if (!state.outOfCreditsOrganizationId) return true;
    if (!resolvedOrganizationId) return true;
    return state.outOfCreditsOrganizationId === resolvedOrganizationId;
  });
  const clearOutOfCreditsHit = useMCPJamLimitDialogStore(
    (state) => state.clearOutOfCreditsHit,
  );

  // Waits on this organization's latch, not on any latch: a refusal here can
  // replace another organization's, which leaves `outOfCreditsHit` unchanged.
  useEffect(() => {
    if (!locallyLimited || !balanceOutOfCredits) return;
    clearOutOfCreditsHit(resolvedOrganizationId ?? null);
  }, [
    balanceOutOfCredits,
    clearOutOfCreditsHit,
    locallyLimited,
    resolvedOrganizationId,
  ]);

  // Credits came back (a top-up or a reset), so running out again is news and
  // the dialog may open once more. Only a seen change counts: a balance that
  // never read empty (credits held by in-flight work) does not end it.
  const observeBalance = useMCPJamLimitDialogStore(
    (state) => state.observeBalance,
  );
  const balanceLoaded = balance !== undefined;
  useEffect(() => {
    if (!balanceLoaded) return;
    observeBalance(resolvedOrganizationId ?? null, balanceOutOfCredits);
  }, [
    balanceLoaded,
    balanceOutOfCredits,
    observeBalance,
    resolvedOrganizationId,
  ]);

  return (balance?.unlimitedCreditsUntil ?? 0) > Date.now() ? false : balanceOutOfCredits || locallyLimited;
}

/** Why MCPJam-provided models are locked for the organization. */
export interface OutOfCreditsLock {
  /** The run, send or launch button tooltip; see {@link useOutOfCreditsReason}. */
  reason: string;
  /** Credits remain, but fewer than one model call needs. */
  belowCallMinimum: boolean;
}

/**
 * {@link useOutOfCreditsReason} with whether the balance is below the
 * per-call minimum rather than empty, or null while the organization can
 * spend.
 */
export function useOutOfCreditsLock(
  organizationId?: string | null,
): OutOfCreditsLock | null {
  const resolvedOrganizationId = useCreditOrganizationId(organizationId);
  const outOfCredits = useOutOfCredits(resolvedOrganizationId);
  const { balance } = useCreditBalance({
    organizationId: resolvedOrganizationId,
    includeGuests: true,
  });
  const lock = outOfCredits ? outOfCreditsLockFor(balance) : null;
  const reason = lock?.reason ?? null;
  const belowCallMinimum = lock?.belowCallMinimum ?? false;
  // Model lists are composed from this lock, so a new object on every render
  // would rebuild them and rerun every effect keyed on the selected model.
  return useMemo(
    () => (reason === null ? null : { reason, belowCallMinimum }),
    [reason, belowCallMinimum],
  );
}

function outOfCreditsLockFor(
  balance: CreditBalanceState | undefined,
): OutOfCreditsLock {
  if (!balance) {
    return { reason: OUT_OF_CREDITS_LABEL, belowCallMinimum: false };
  }
  const monthly =
    balance.billingModel === "monthly_per_seat" ||
    balance.billingModel === "monthly_flat";
  const resetText = monthly
    ? formatMonthlyResetText(balance.monthlyResetAt, { withDate: false })
    : formatCreditResetText(balance.freeDailyResetAt);
  const hasSome =
    balance.freeDailyCreditsRemaining > 0 || balance.paidCreditsRemaining > 0;
  // A latched refusal can lock while the balance still reads spendable; only
  // a balance that is itself short gets the per-call minimum in its copy.
  if (!monthly && hasSome && isOutOfCredits(balance)) {
    return {
      reason: `${NOT_ENOUGH_CREDITS_LABEL} · a model call needs at least ${dailyCallMinimum(balance)} · ${resetText}`,
      belowCallMinimum: true,
    };
  }
  return {
    reason: `${OUT_OF_CREDITS_LABEL} · ${resetText}`,
    belowCallMinimum: false,
  };
}

/**
 * The tooltip of a run, send or launch button that would spend MCPJam credits,
 * while the organization has none ("Out of MCPJam credits · resets in 3h"), or
 * null while it can spend. The reset text is the sidebar's.
 */
export function useOutOfCreditsReason(
  organizationId?: string | null,
): string | null {
  return useOutOfCreditsLock(organizationId)?.reason ?? null;
}

/**
 * True when a GUEST's MCPJam-provided usage would be paid from the FREE daily
 * bucket: the population the backend's free-allowance model gate applies to
 * (`free_tier_model_restricted`). Signed-in users are never gated, with or
 * without purchased credits. Kept conservative so it never locks a model the
 * backend would serve: only the daily billing model counts (monthly teams are
 * billed differently), and an unknown balance is not free-tier-only.
 */
export function isFreeTierOnly(
  balance: CreditBalanceState | undefined,
  signedIn: boolean,
): boolean {
  if (signedIn) return false;
  if (!balance) return false;
  if (balance.billingModel !== "daily") return false;
  if (balance.platformPaidFallback) return false;
  return balance.paidCreditsRemaining <= 0;
}

/**
 * {@link isFreeTierOnly} for the active organization (or guest), resolved the
 * same way as {@link useOutOfCredits}. Feeds `applyFreeTierLocks`. "Signed in"
 * means a WorkOS user: Convex also authenticates guests (guest JWT), so its
 * `isAuthenticated` cannot tell the two apart.
 */
export function useFreeTierOnly(organizationId?: string | null): boolean {
  const { user } = useAuth();
  const resolvedOrganizationId =
    organizationId ?? (user ? readStoredActiveOrganizationId(user.id) : null);
  const { balance, hasWorkOsUser } = useCreditBalance({
    organizationId: resolvedOrganizationId,
    includeGuests: true,
  });
  return isFreeTierOnly(balance, hasWorkOsUser);
}

export function useUnlimitedCredits(): boolean {
  const { user } = useAuth();
  const organizationId = user ? readStoredActiveOrganizationId(user.id) : null;
  const { balance } = useCreditBalance({ organizationId });
  return (balance?.unlimitedCreditsUntil ?? 0) > Date.now();
}
