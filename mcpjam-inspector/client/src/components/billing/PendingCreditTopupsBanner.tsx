import { useMemo } from "react";
import { Clock } from "lucide-react";
import { ErrorCard } from "@/components/ui/error-card";
import { usePendingCreditTopups } from "@/hooks/usePendingCreditTopups";
import type { PendingCreditTopup } from "@/hooks/usePendingCreditTopups";

const formatUsd = (cents: number): string => {
  const dollars = cents / 100;
  return Number.isInteger(dollars) ? `$${dollars}` : `$${dollars.toFixed(2)}`;
};

/** Renders a small notice for any in-flight or recently-failed credit purchase. */
export function PendingCreditTopupsBanner({
  organizationId,
}: {
  organizationId?: string | null;
}) {
  const { pending, failed } = usePendingCreditTopups(organizationId);

  const pendingTotalCents = useMemo(
    () => (pending ?? []).reduce((sum, t) => sum + t.pricePaidCents, 0),
    [pending]
  );

  if (!pending && !failed) return null;

  const hasPending = (pending?.length ?? 0) > 0;
  const hasFailed = (failed?.length ?? 0) > 0;
  if (!hasPending && !hasFailed) return null;

  return (
    <div
      className="flex flex-col gap-2"
      data-testid="pending-credit-topups-banner"
    >
      {hasPending && (
        <PendingNotice
          totalAmountCents={pendingTotalCents}
          count={pending?.length ?? 0}
        />
      )}
      {hasFailed &&
        (failed ?? []).map((topup) => (
          <FailedNotice key={topup.id} topup={topup} />
        ))}
    </div>
  );
}

interface PendingNoticeProps {
  totalAmountCents: number;
  count: number;
}

function PendingNotice({ totalAmountCents, count }: PendingNoticeProps) {
  const amountLabel = formatUsd(totalAmountCents);
  const headline =
    count === 1
      ? `Credit purchase of ${amountLabel} is pending`
      : `${count} credit purchases (${amountLabel} total) are pending`;
  return (
    <div
      role="status"
      data-testid="pending-credit-topups-pending"
      className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/40 dark:text-amber-100"
    >
      <Clock className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
      <div className="space-y-0.5">
        <p className="font-medium">{headline}</p>
        <p className="text-amber-800/80 dark:text-amber-200/80">
          Bank transfers usually take 1–5 business days to clear. Credits land
          automatically once your payment settles.
        </p>
      </div>
    </div>
  );
}

interface FailedNoticeProps {
  topup: PendingCreditTopup;
}

function FailedNotice({ topup }: FailedNoticeProps) {
  return (
    <div data-testid="pending-credit-topups-failed">
      <ErrorCard
        title={`Credit purchase of ${formatUsd(topup.pricePaidCents)} failed`}
        error="Your payment was declined or returned. No credits were granted. Try again with a different payment method."
        density="card"
      />
    </div>
  );
}
