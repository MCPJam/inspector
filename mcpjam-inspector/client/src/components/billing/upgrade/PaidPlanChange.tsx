import { useCallback, useRef, useState } from "react";
import { useAction } from "convex/react";
import { CreditCard, Loader2 } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { Skeleton } from "@mcpjam/design-system/skeleton";
import { convexErrMessage } from "@/lib/convex-error";
import type { BillingInterval } from "@/hooks/useOrganizationBilling";
import { formatMinorAmount } from "@/lib/currency";
import type { StripeTotals } from "./NewSubscriptionCheckout";
import {
  previewPlanChange,
  startPlanChange,
  type PlanChangePreview,
} from "./plan-change-api";
import type { UpgradeTier } from "./upgrade-params";
import type { useUpgradeTracker } from "./upgrade-analytics";

const PREVIEW_ERROR =
  "Couldn't load your new total. Reload the page and try again.";
const START_ERROR =
  "Couldn't open Stripe to confirm your change. Try again in a moment.";

function totalsOf(preview: PlanChangePreview): StripeTotals {
  return {
    total: formatMinorAmount(preview.amountDueCents, preview.currency),
    tax: formatMinorAmount(preview.taxCents, preview.currency),
    taxMinor: preview.taxCents,
  };
}

function chargeNote(preview: PlanChangePreview) {
  const money = (cents: number) => formatMinorAmount(cents, preview.currency);
  if (!preview.nextInvoice) {
    return `Stripe charges your card ${money(preview.amountDueCents)} when you confirm on the next page. Your plan changes right away and renews automatically until you cancel.`;
  }
  const date = new Date(preview.nextInvoice.dueAt * 1000).toLocaleDateString(
    "en-US",
    { month: "short", day: "numeric", year: "numeric" },
  );
  return `Nothing is charged today. Your plan changes when you confirm on the next page. Your ${date} invoice of ${money(preview.nextInvoice.amountCents)} includes ${money(preview.nextInvoice.prorationCents)} for the rest of this billing period.`;
}

/**
 * For an org that already pays: shows Stripe's prorated preview, then sends
 * the owner to Stripe's billing portal, which confirms the change and charges
 * it now (interval changes) or on the next invoice (same-interval upgrades).
 */
export function PaidPlanChange(props: {
  organizationId: string;
  tier: UpgradeTier;
  interval: BillingInterval;
  /** Where Stripe sends the owner back to, on confirm or on leaving. */
  returnUrl: string;
  track: ReturnType<typeof useUpgradeTracker>;
  onTotals: (totals: StripeTotals | null) => void;
  /** Called just before leaving for Stripe, with whether the change is taxed. */
  onLeave: (taxed: boolean) => void;
  /** True while opening Stripe, so the page can lock the interval. */
  onBusyChange: (busy: boolean) => void;
}) {
  const preview = useAction(previewPlanChange);
  const start = useAction(startPlanChange);
  const [state, setState] = useState<PlanChangePreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusyState] = useState(false);
  const setBusy = (next: boolean) => {
    setBusyState(next);
    props.onBusyChange(next);
  };
  const started = useRef(false);
  // Switching interval remounts this component; a quote that lands after
  // that belongs to the old interval and must not reach the summary.
  const mounted = useRef(true);
  const { organizationId, tier, interval, track, onTotals } = props;

  const load = useCallback(async () => {
    try {
      const next = await preview({
        organizationId,
        tier,
        billingInterval: interval,
      });
      if (!mounted.current) return;
      setState(next);
      onTotals(totalsOf(next));
    } catch (caught) {
      if (mounted.current) setError(convexErrMessage(caught, PREVIEW_ERROR));
    }
  }, [interval, onTotals, organizationId, preview, tier]);

  const startPreview = useCallback(
    (node: HTMLElement | null) => {
      if (!node) {
        mounted.current = false;
        return;
      }
      // StrictMode detaches and reattaches the ref; the second attach must
      // keep accepting the quote the first one started.
      mounted.current = true;
      if (started.current) return;
      started.current = true;
      void load();
    },
    [load],
  );

  const goToStripe = async () => {
    if (!state) return;
    setBusy(true);
    setError(null);
    track("upgrade_payment_submitted", { destination: "stripe_portal" });
    try {
      const result = await start({
        organizationId,
        tier,
        billingInterval: interval,
        returnUrl: props.returnUrl,
      });
      if (result.kind !== "portal") throw new Error(START_ERROR);
      props.onLeave(state.taxCents > 0);
      // The button stays busy while the browser leaves for Stripe.
      window.location.assign(result.portalUrl);
    } catch (caught) {
      setError(convexErrMessage(caught, START_ERROR));
      track("upgrade_payment_failed", { reason: "portal_start_failed" });
      setBusy(false);
    }
  };

  return (
    <section
      ref={startPreview}
      className="space-y-6"
      data-testid="paid-plan-change"
    >
      <h2 className="text-lg font-semibold">Confirm your change</h2>
      {!state && !error ? (
        <div className="space-y-3" aria-label="Loading">
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-10 w-1/2" />
        </div>
      ) : null}
      {state?.card ? (
        <div className="flex items-center gap-3 rounded-md border border-border bg-card px-4 py-3 text-sm">
          <CreditCard className="size-4 text-foreground/80" aria-hidden />
          <span className="capitalize">{state.card.brand}</span>
          <span className="tabular-nums">•••• {state.card.last4}</span>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {state ? (
        <div className="space-y-3">
          <Button
            className="w-full"
            size="lg"
            disabled={busy}
            onClick={() => void goToStripe()}
          >
            {busy ? (
              <>
                <Loader2 className="size-4 animate-spin" aria-hidden />
                Opening Stripe…
              </>
            ) : (
              "Continue to confirm"
            )}
          </Button>
          <p className="text-xs text-foreground/80">{chargeNote(state)}</p>
        </div>
      ) : null}
    </section>
  );
}
