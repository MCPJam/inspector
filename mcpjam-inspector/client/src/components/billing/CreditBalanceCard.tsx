import { useEffect, useState } from "react";
import { BarChart3, Info, Settings } from "lucide-react";
import { CoinStackIcon } from "@/components/ui/coin-stack-icon";
import { buildPlansEntryPath } from "@/lib/billing-entry-point";
import { Card, CardContent } from "@mcpjam/design-system/card";
import { Button } from "@mcpjam/design-system/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@mcpjam/design-system/dialog";
import { Progress } from "@mcpjam/design-system/progress";
import { Skeleton } from "@mcpjam/design-system/skeleton";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@mcpjam/design-system/tooltip";
import { AutoTopupDialogBody } from "./AutoTopupDialogBody";
import { CreditTopupDialog } from "@/components/billing/CreditTopupDialog";
import { PendingCreditTopupsBanner } from "@/components/billing/PendingCreditTopupsBanner";
import { TopupActionButton } from "@/components/billing/TopupActionButton";
import { ErrorBoundary } from "@/components/ui/error-boundary";
import { useCreditBalance } from "@/hooks/useCreditBalance";
import { useEvalIterationQuota } from "@/hooks/use-eval-iteration-quota";
import { useSwarmSponsorshipAllowance } from "@/hooks/use-swarm-sponsorship-allowance";
import {
  NATIVE_HARNESS_TURNS_TOOLTIP,
  nativeHarnessTurnsLeftPercent,
  nativeHarnessTurnsLeftText,
  useNativeHarnessTrial,
} from "@/hooks/use-native-harness-trial";
import { useNativeHarnessEnabled } from "@/hooks/useNativeHarnessEnabled";
import {
  formatEvalIterationResetTime,
  getEvalIterationQuotaLabel,
} from "@/lib/eval-iteration-quota";
import {
  formatCreditResetText,
  formatMonthlyResetText,
} from "@/lib/credit-usage";
import type { CreditTopupSource } from "@/hooks/useCreditTopup";
import { useAppNavigate, buildOrganizationPath } from "@/lib/app-navigation";
import { consumeUrlFlag } from "@/lib/url-flag";

interface CreditBalanceCardProps {
  organizationId?: string | null;
  organizationName?: string;
  canManageCredits?: boolean;
  billingConfigured?: boolean;
  pricingVersion?: "v1" | "v2";
  /** Optional override for the chat session id used by the top-up flow. */
  chatSessionId?: string;
}

export function CreditBalanceCard({
  organizationId,
  organizationName,
  canManageCredits = false,
  billingConfigured = true,
  chatSessionId,
  pricingVersion,
}: CreditBalanceCardProps = {}) {
  const navigate = useAppNavigate();
  const { balance, isLoading } = useCreditBalance({
    organizationId,
  });
  const isV2 =
    pricingVersion === "v2" || balance?.billingModel === "monthly_flat";
  const { quota: evalIterationQuota, isLoading: isEvalIterationQuotaLoading } =
    useEvalIterationQuota({
      organizationId,
    });
  const sponsoredAllowance = useSwarmSponsorshipAllowance(
    Boolean(organizationId),
  );
  const nativeHarnessEnabled = useNativeHarnessEnabled();
  const nativeTrial = useNativeHarnessTrial(
    nativeHarnessEnabled ? organizationId : null,
  );
  const topUpEligible = billingConfigured && balance?.topUpEligible !== false;
  const [isTopupOpen, setIsTopupOpen] = useState(false);
  const [isAutoManageOpen, setIsAutoManageOpen] = useState(false);
  const [topupSource, setTopupSource] =
    useState<CreditTopupSource>("billing_page");
  // Whether the user landed here from the global limit modal (`?topup=open`).
  // Captured once on mount, then acted on once we know whether they can
  // manage credits — `canManageCredits` can arrive a render late while the
  // org role resolves.
  const [arrivedFromLimitModal, setArrivedFromLimitModal] = useState(false);
  const [arrivedForAutoTopup, setArrivedForAutoTopup] = useState(false);

  // One-shot: consume the redirect flag from the URL so a reload doesn't
  // reopen the dialog. Source is recorded as `limit_modal` so the funnel can
  // attribute the top-up back to the limit-hit that triggered the redirect.
  useEffect(() => {
    if (consumeUrlFlag("topup", "open")) {
      setArrivedFromLimitModal(true);
    }
    if (consumeUrlFlag("autoTopup", "open")) {
      setArrivedForAutoTopup(true);
    }
  }, []);

  // Open the dialog only once we know the user can manage credits. A member
  // who can't top up keeps `arrivedFromLimitModal` true and instead sees the
  // "ask an admin" hint below — not a silent dead-end where the flag was
  // consumed but nothing happened.
  useEffect(() => {
    if (!canManageCredits || isLoading || !topUpEligible) return;
    if (arrivedFromLimitModal) {
      setTopupSource("limit_modal");
      setIsTopupOpen(true);
      setArrivedFromLimitModal(false);
    }
    if (arrivedForAutoTopup) {
      setIsAutoManageOpen(true);
      setArrivedForAutoTopup(false);
    }
  }, [
    arrivedFromLimitModal,
    arrivedForAutoTopup,
    canManageCredits,
    isLoading,
    topUpEligible,
  ]);

  const handleManualTopup = () => {
    setTopupSource("billing_page");
    setIsTopupOpen(true);
  };

  const hasPaidHistory = balance?.hasPurchaseHistory === true;

  // Team-plan orgs bill against a monthly per-seat allowance instead of the
  // daily free bucket. Paid top-ups are shown separately and spent only after
  // the allowance runs out.
  const showMonthly =
    balance?.billingModel === "monthly_per_seat" ||
    balance?.billingModel === "monthly_flat";
  const monthlyTotal = balance?.monthlyAllowanceTotal ?? 0;
  const monthlyRemaining = balance?.monthlyAllowanceRemaining ?? 0;
  const rolloverRemaining = Math.min(
    Math.max(0, balance?.rolloverCreditsRemaining ?? 0),
    Math.max(0, monthlyRemaining),
  );
  const hasRollover = showMonthly && rolloverRemaining > 0;
  // The API reports remaining rollover, not the initial rollover grant.
  // Compare against the monthly allowance plus currently available rollover.
  const meterCapacity = monthlyTotal + rolloverRemaining;
  const paidRemaining = balance?.paidCreditsRemaining ?? 0;
  const monthlyExhausted =
    !isLoading &&
    !!balance &&
    showMonthly &&
    monthlyRemaining <= 0 &&
    paidRemaining <= 0;
  const showEvalIterationUsage =
    !isLoading &&
    !isV2 &&
    (isEvalIterationQuotaLoading ||
      (evalIterationQuota !== undefined &&
        evalIterationQuota.allowed !== null));
  const evalIterationLabel = getEvalIterationQuotaLabel(
    evalIterationQuota?.windowKind,
  );

  if ((balance?.unlimitedCreditsUntil ?? 0) > Date.now()) return (
    <Card><CardContent className="py-4">
      <p>Credits: Unlimited</p>
      <p className="text-sm text-muted-foreground">Included in your contract through {new Date(balance!.unlimitedCreditsUntil!).toLocaleDateString()}.</p>
      <Button variant="link" onClick={() => navigate('/models/usage')}>See usage</Button>
    </CardContent></Card>
  );
  return (
    <Card className="border-0 bg-transparent py-0 shadow-none">
      <CardContent className="flex flex-col gap-5 p-0">
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-primary">
              Usage
            </p>
            <p className="mt-1 text-sm font-semibold leading-snug">
              Organization usage
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {isV2 || isLoading
                ? "Credits are shared across this organization."
                : "Model credits and eval iterations are shared across this organization."}
            </p>
          </div>
          {organizationId && canManageCredits ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="shrink-0 self-start"
              onClick={() =>
                navigate(
                  `${buildOrganizationPath(organizationId, "billing")}/usage`,
                )
              }
            >
              <BarChart3 className="mr-2 size-4" aria-hidden="true" />
              See Usage
            </Button>
          ) : null}
        </div>

        {canManageCredits ? (
          <ErrorBoundary
            name="credit_balance_pending_topups"
            fallback={
              <p className="text-xs text-muted-foreground">
                Pending top-ups unavailable
              </p>
            }
          >
            <PendingCreditTopupsBanner organizationId={organizationId} />
          </ErrorBoundary>
        ) : null}

        {balance?.platformPaidFallback && (
          <p className="text-xs text-muted-foreground" role="status">
            MCPJam’s shared free allowance is unavailable. New requests use your
            purchased credits.
          </p>
        )}

        {showMonthly ? (
          <UsageRow
            label={hasRollover ? "Available plan credits" : "Monthly credits"}
            tooltip={`${
              balance?.rolloverCapCredits != null
                ? `Unused credits can roll over up to ${balance.rolloverCapCredits.toLocaleString()} credits under your plan.`
                : "Your organization’s available monthly credit allowance."
            } Monthly allowance ${formatMonthlyResetText(
              balance?.monthlyResetAt,
            )}.`}
            rightText={
              isLoading || !balance
                ? null
                : hasRollover
                  ? `${monthlyRemaining.toLocaleString()} credits remaining`
                  : `${monthlyRemaining.toLocaleString()} / ${monthlyTotal.toLocaleString()} remaining`
            }
            fillPercent={
              isLoading || meterCapacity <= 0
                ? 0
                : Math.min(
                    100,
                    Math.max(0, (monthlyRemaining / meterCapacity) * 100),
                  )
            }
            ariaLabel="Monthly credits remaining"
            ariaValueText={
              hasRollover
                ? `${monthlyRemaining.toLocaleString()} plan credits remaining, including ${rolloverRemaining.toLocaleString()} rollover credits`
                : `${monthlyRemaining.toLocaleString()} of ${monthlyTotal.toLocaleString()} monthly credits remaining`
            }
            isLoading={isLoading}
            showCoin
            isCreditMeter={balance != null && monthlyTotal > 0}
            testId="usage-monthly"
          />
        ) : (
          <UsageRow
            label={
              isLoading
                ? "Credits"
                : balance?.platformFreeBudgetExhausted
                  ? "Free allowance temporarily unavailable"
                  : "Free daily credits"
            }
            rightText={
              isLoading || !balance
                ? null
                : `${balance.freeDailyCreditsRemaining.toLocaleString()} / ${balance.freeDailyCreditsTotal.toLocaleString()} · ${formatCreditResetText(
                    balance.freeDailyResetAt,
                  )}`
            }
            fillPercent={
              isLoading || !balance || balance.freeDailyCreditsTotal <= 0
                ? 0
                : (balance.freeDailyCreditsRemaining /
                    balance.freeDailyCreditsTotal) *
                  100
            }
            isLoading={isLoading}
            showCoin
            isCreditMeter={balance != null && balance.freeDailyCreditsTotal > 0}
            testId="usage-daily"
          />
        )}

        {!isLoading && (balance?.rolloverCreditsRemaining ?? 0) > 0 && (
          <div
            className="-mt-2 rounded-lg border border-border bg-muted/30 p-3 text-xs"
            data-testid="usage-rollover"
          >
            <p className="font-medium">
              {Math.max(
                0,
                monthlyRemaining - rolloverRemaining,
              ).toLocaleString()}{" "}
              monthly credits +{" "}
              {balance!.rolloverCreditsRemaining!.toLocaleString()} rollover
              credits
            </p>
            <p className="mt-1 text-muted-foreground">
              Included in your available balance. Rollover is unused credit
              carried from a previous billing period.
            </p>
            <p className="mt-1 text-muted-foreground">
              Monthly allowance: {monthlyTotal.toLocaleString()} credits ·{" "}
              {formatMonthlyResetText(balance?.monthlyResetAt)}
            </p>
          </div>
        )}

        {evalIterationQuota?.starterRemaining != null && (
          <p className="text-sm">
            Free starter eval iterations:{" "}
            {evalIterationQuota.starterRemaining.toLocaleString()} remaining ·
            one-time allowance of 500.{" "}
            {evalIterationQuota.starterRemaining === 0
              ? "Further runs use your plan’s metered credits."
              : "This allowance does not renew. Model usage consumes credits separately."}
          </p>
        )}
        {monthlyExhausted ? (
          <p
            className="text-xs text-muted-foreground"
            data-testid="usage-monthly-exhausted"
          >
            Monthly credits used.{" "}
            {formatMonthlyResetText(balance?.monthlyResetAt)}
            {billingConfigured && canManageCredits
              ? " — or top up to keep going."
              : "."}
          </p>
        ) : null}

        {showEvalIterationUsage ? (
          <UsageRow
            label={evalIterationLabel}
            tooltip={
              evalIterationQuota
                ? `Resets ${formatEvalIterationResetTime(
                    evalIterationQuota.resetsAt,
                  )}`
                : undefined
            }
            // "remaining / allowed": bar drains as iterations are used —
            // matches the monthly team credits row.
            rightText={
              isEvalIterationQuotaLoading ||
              !evalIterationQuota ||
              evalIterationQuota.allowed === null
                ? null
                : `${Math.max(
                    0,
                    evalIterationQuota.allowed - evalIterationQuota.used,
                  ).toLocaleString()} / ${evalIterationQuota.allowed.toLocaleString()}`
            }
            fillPercent={
              isEvalIterationQuotaLoading ||
              !evalIterationQuota ||
              !evalIterationQuota.allowed
                ? 0
                : Math.max(
                    0,
                    ((evalIterationQuota.allowed - evalIterationQuota.used) /
                      evalIterationQuota.allowed) *
                      100,
                  )
            }
            ariaLabel={`${evalIterationLabel} remaining`}
            ariaValueText={
              evalIterationQuota && evalIterationQuota.allowed !== null
                ? `${Math.max(
                    0,
                    evalIterationQuota.allowed - evalIterationQuota.used,
                  ).toLocaleString()} of ${evalIterationQuota.allowed.toLocaleString()} eval iterations remaining`
                : undefined
            }
            isLoading={isEvalIterationQuotaLoading}
            testId="usage-eval-iterations"
          />
        ) : null}

        {sponsoredAllowance ? (
          <UsageRow
            label="Sponsored swarm conversations"
            tooltip="Swarm conversations MCPJam pays for, counted against your personal allowance before your organization's credits are used. Which conversations qualify depends on the model and environment, and sponsored capacity can run out."
            rightText={`${sponsoredAllowance.remaining.toLocaleString()} / ${sponsoredAllowance.granted.toLocaleString()} remaining`}
            fillPercent={Math.min(
              100,
              Math.max(
                0,
                (sponsoredAllowance.remaining / sponsoredAllowance.granted) *
                  100,
              ),
            )}
            ariaLabel="Sponsored swarm conversations remaining"
            ariaValueText={`${sponsoredAllowance.remaining.toLocaleString()} of ${sponsoredAllowance.granted.toLocaleString()} sponsored swarm conversations remaining`}
            isLoading={false}
            testId="usage-swarm-sponsored"
          />
        ) : null}

        {nativeTrial ? (
          <UsageRow
            label="Native harness turns"
            tooltip={NATIVE_HARNESS_TURNS_TOOLTIP}
            rightText={nativeHarnessTurnsLeftText(nativeTrial)}
            fillPercent={nativeHarnessTurnsLeftPercent(nativeTrial)}
            ariaLabel="Native harness turns remaining"
            ariaValueText={`${nativeTrial.remaining.toLocaleString()} of ${nativeTrial.granted.toLocaleString()} native harness turns remaining`}
            isLoading={false}
            testId="usage-native-harness-turns"
          />
        ) : null}

        {!isLoading && (isV2 || hasPaidHistory) && balance && (
          <div
            className="flex items-center justify-between gap-2"
            data-testid="usage-paid"
          >
            <div>
              <span className="text-xs font-medium">
                {isV2 ? "Top-up credits" : "Shared paid credits"}
              </span>
              {isV2 && (
                <p className="text-xs text-muted-foreground">Never expire</p>
              )}
            </div>
            <span className="flex items-center gap-1 text-xs font-medium">
              <CoinStackIcon aria-hidden="true" className="size-3" />
              {paidRemaining.toLocaleString()} credits
            </span>
          </div>
        )}

        {!isLoading && (balance?.outstandingDeficitCredits ?? 0) > 0 && (
          <div
            className="flex items-center justify-between gap-2 text-xs"
            data-testid="usage-debt"
          >
            <span>Outstanding credit debt</span>
            <span>
              {balance!.outstandingDeficitCredits!.toLocaleString()} credits
            </span>
          </div>
        )}

        {/* Wallet-lock notice is independent of purchase history: a wallet can
            be locked (chargeback/dispute) with no completed purchase on
            record, and that's exactly when the user needs to know spending is
            paused. Gating it on hasPaidHistory would hide it in that case. */}
        {!isLoading && balance?.walletLocked ? (
          <p
            className="text-xs text-destructive"
            data-testid="usage-wallet-locked"
          >
            Credit spending is paused pending review.
          </p>
        ) : null}
        {!topUpEligible ? (
          billingConfigured &&
          !balance?.walletLocked && (
            <p className="text-sm text-muted-foreground">
              {organizationId ? (
                <a
                  className="underline underline-offset-4"
                  href={buildPlansEntryPath(
                    encodeURIComponent(organizationId),
                    "usage_credits",
                  )}
                >
                  Compare plans for more monthly credits and top-ups
                </a>
              ) : (
                "Compare plans for more monthly credits and top-ups"
              )}
            </p>
          )
        ) : (
          <div className="grid gap-4 border-t border-border/60 pt-5 sm:grid-cols-2">
            <section
              className="flex flex-col gap-4 rounded-lg border border-border/60 p-4"
              aria-label="Buy Credits"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h3 className="text-sm font-semibold">Buy Credits</h3>
                {canManageCredits ? (
                  <ErrorBoundary
                    name="credit_balance_topup_button"
                    fallback={
                      <span className="self-center text-xs text-muted-foreground">
                        Top up unavailable
                      </span>
                    }
                  >
                    <TopupActionButton onClick={handleManualTopup} />
                  </ErrorBoundary>
                ) : (
                  <span
                    className="self-center text-xs text-muted-foreground"
                    data-testid="usage-ask-admin"
                  >
                    Ask an owner or admin to add credits
                  </span>
                )}
              </div>
              <p className="text-xs leading-relaxed text-muted-foreground">
                Add shared credits so your organization can continue testing
                after its included allowance runs out.
              </p>
            </section>
            <section
              className="flex flex-col gap-4 rounded-lg border border-border/60 p-4"
              aria-label="Auto-reload"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h3 className="text-sm font-semibold">Auto-reload</h3>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setIsAutoManageOpen(true)}
                >
                  <Settings className="size-4" aria-hidden="true" />
                  Manage
                </Button>
              </div>
              <p className="text-xs leading-relaxed text-muted-foreground">
                Automatically add credits when your balance runs low.
              </p>
            </section>
          </div>
        )}
      </CardContent>
      <Dialog
        open={isAutoManageOpen && topUpEligible}
        onOpenChange={setIsAutoManageOpen}
      >
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Auto-reload</DialogTitle>
            <DialogDescription>
              Automatically purchase credits when you’re running low.
            </DialogDescription>
          </DialogHeader>
          <AutoTopupDialogBody
            organizationId={organizationId}
            canManage={canManageCredits}
            onClose={() => setIsAutoManageOpen(false)}
          />
        </DialogContent>
      </Dialog>
      {isTopupOpen && canManageCredits && topUpEligible && (
        <CreditTopupDialog
          open
          onOpenChange={setIsTopupOpen}
          chatSessionId={chatSessionId ?? ""}
          lastUserMessage=""
          organizationId={organizationId}
          organizationName={organizationName}
          source={topupSource}
        />
      )}
    </Card>
  );
}

interface UsageRowProps {
  label: string;
  rightText: string | null;
  fillPercent: number;
  isLoading: boolean;
  testId?: string;
  /** Prefix the value with a coin icon — matches the credit-amount rows. */
  showCoin?: boolean;
  /** Credit meters use the theme accent and a low-balance text warning. */
  isCreditMeter?: boolean;
  /** Optional explainer surfaced via an info icon next to the label. */
  tooltip?: string;
  /** Accessible label for the progress bar. Defaults to the daily usage label. */
  ariaLabel?: string;
  /** Human-readable progress value for screen readers (e.g. "X of Y remaining"). */
  ariaValueText?: string;
}

function UsageRow({
  label,
  rightText,
  fillPercent,
  isLoading,
  testId,
  showCoin = false,
  isCreditMeter = false,
  tooltip,
  ariaLabel,
  ariaValueText,
}: UsageRowProps) {
  return (
    <div className="flex flex-col gap-2" data-testid={testId}>
      <div className="flex items-center justify-between text-xs">
        <span className="flex items-center gap-1 font-medium">
          {label}
          {tooltip ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  aria-label={`About ${label}`}
                  // Defensive: stop bubbling so a future clickable parent
                  // wrapper doesn't fire when the user clicks the info icon.
                  onClick={(event) => event.stopPropagation()}
                  onKeyDown={(event) => event.stopPropagation()}
                  className="inline-flex items-center text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:text-foreground"
                >
                  <Info aria-hidden="true" className="size-3" />
                </button>
              </TooltipTrigger>
              <TooltipContent sideOffset={6}>{tooltip}</TooltipContent>
            </Tooltip>
          ) : null}
        </span>
        <span className="flex items-center gap-1 text-muted-foreground">
          {isLoading || rightText == null ? (
            <Skeleton className="h-3 w-24" />
          ) : (
            <>
              {showCoin ? (
                <CoinStackIcon aria-hidden="true" className="size-3" />
              ) : null}
              {rightText}
            </>
          )}
        </span>
      </div>
      {!isLoading && isCreditMeter && fillPercent <= 10 && (
        <span className="text-xs text-foreground">Low credits</span>
      )}
      {isLoading ? (
        <Skeleton className="h-2 w-full rounded-full" />
      ) : (
        <Progress
          value={fillPercent}
          aria-valuenow={fillPercent}
          aria-label={ariaLabel ?? `${label} remaining`}
          className={
            fillPercent <= 10
              ? "bg-muted [&_[data-slot=progress-indicator]]:bg-destructive"
              : isCreditMeter
                ? "bg-muted"
                : "bg-muted [&_[data-slot=progress-indicator]]:bg-foreground/60"
          }
          aria-valuetext={ariaValueText}
        />
      )}
    </div>
  );
}
