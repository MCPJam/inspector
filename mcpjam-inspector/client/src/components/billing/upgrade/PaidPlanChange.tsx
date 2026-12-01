import { useCallback, useRef, useState } from "react";
import { useAction } from "convex/react";
import { CreditCard } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { Skeleton } from "@mcpjam/design-system/skeleton";
import { convexErrMessage } from "@/lib/convex-error";
import type { BillingInterval } from "@/hooks/useOrganizationBilling";
import { formatMinorAmount } from "@/lib/currency";
import type { StripeTotals } from "./NewSubscriptionCheckout";
import {
  abandonPlanChange,
  confirmPlanChange,
  isUsableCard,
  previewPlanChange,
  type PlanChangePreview,
} from "./plan-change-api";
import {
  authenticatePlanChange,
  mountPlanChangeCard,
  type PlanChangeCardForm,
} from "./plan-change-stripe";
import { buildStripeAppearance } from "./stripe-appearance";
import type { UpgradeTier } from "./upgrade-params";
import type { useUpgradeTracker } from "./upgrade-analytics";
import { ProcessingLabel } from "./UpgradeSuccess";

const PREVIEW_ERROR =
  "Couldn't load your new total. Reload the page and try again.";
const PAY_ERROR =
  "Your payment didn't go through. Try again or use a different card.";

function totalsOf(preview: PlanChangePreview): StripeTotals {
  return {
    total: formatMinorAmount(preview.amountDueCents, preview.currency),
    tax: formatMinorAmount(preview.taxCents, preview.currency),
    taxMinor: preview.taxCents,
  };
}

/**
 * "Confirm and pay" for an org that already pays. The backend holds the plan
 * change until its prorated invoice is paid, so a decline or a failed bank
 * check leaves the current plan in place.
 */
export function PaidPlanChange(props: {
  organizationId: string;
  tier: UpgradeTier;
  interval: BillingInterval;
  track: ReturnType<typeof useUpgradeTracker>;
  onTotals: (totals: StripeTotals | null) => void;
  onPaid: () => void;
  /** True while a payment is in flight, so the page can lock the interval. */
  onBusyChange: (busy: boolean) => void;
}) {
  const preview = useAction(previewPlanChange);
  const confirm = useAction(confirmPlanChange);
  const abandon = useAction(abandonPlanChange);
  const [state, setState] = useState<PlanChangePreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [newCard, setNewCard] = useState(false);
  const [busy, setBusyState] = useState(false);
  const setBusy = (next: boolean) => {
    setBusyState(next);
    props.onBusyChange(next);
  };
  const card = useRef<PlanChangeCardForm | null>(null);
  const started = useRef(false);
  // Switching interval remounts this component; a quote that lands after
  // that belongs to the old interval and must not reach the summary.
  const mounted = useRef(true);
  const { organizationId, tier, interval, track, onTotals } = props;
  const target = { organizationId, tier, billingInterval: interval };

  const load = useCallback(async () => {
    try {
      const next = await preview({
        organizationId,
        tier,
        billingInterval: interval,
      });
      if (!mounted.current) return null;
      setState(next);
      onTotals(totalsOf(next));
      if (!isUsableCard(next.card)) setNewCard(true);
      return next;
    } catch (caught) {
      if (mounted.current) setError(convexErrMessage(caught, PREVIEW_ERROR));
      return null;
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

  // Keyed on what the card form needs, not the quote: a re-quote after
  // amount_changed must not remount Stripe's fields and wipe the card.
  const publishableKey = state?.publishableKey;
  const currency = state?.currency;
  const mountCard = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node) {
        card.current?.destroy();
        card.current = null;
        return;
      }
      if (!publishableKey || !currency) return;
      mountPlanChangeCard({
        publishableKey,
        currency,
        target: node,
        appearance: buildStripeAppearance(),
      }).then(
        (form) => {
          if (node.isConnected) card.current = form;
          else form.destroy();
        },
        (caught: unknown) =>
          setError(caught instanceof Error ? caught.message : PAY_ERROR),
      );
    },
    [currency, publishableKey],
  );

  const fail = (message: string, reason: string) => {
    setError(message);
    track("upgrade_payment_failed", { reason });
  };

  const pay = async () => {
    if (!state) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    track("upgrade_payment_submitted", { new_card: newCard });
    // Once paid, the button stays busy until the page shows the new plan.
    let paid = false;
    const succeed = () => {
      paid = true;
      props.onPaid();
    };
    try {
      const paymentMethodId =
        newCard && card.current
          ? await card.current.createPaymentMethod()
          : undefined;
      if (newCard && !paymentMethodId) return fail(PAY_ERROR, "card_not_ready");
      const result = await confirm({
        ...target,
        prorationDate: state.prorationDate,
        expectedAmountDueCents: state.amountDueCents,
        attemptId: crypto.randomUUID(),
        paymentMethodId,
      });
      if (result.status === "paid") return succeed();
      if (result.status === "amount_changed") {
        await load();
        setNotice(
          "Your total changed. Check the new amount and confirm again.",
        );
        return;
      }
      if (result.status === "failed")
        return fail(result.message, result.reason);
      track("upgrade_3ds_shown");
      try {
        await authenticatePlanChange(
          result.publishableKey,
          result.clientSecret,
        );
        return succeed();
      } catch (caught) {
        const outcome = await abandon({
          organizationId,
          stripeInvoiceId: result.stripeInvoiceId,
        });
        if (outcome.status === "paid") return succeed();
        fail(
          caught instanceof Error ? caught.message : PAY_ERROR,
          "authentication_failed",
        );
      }
    } catch (caught) {
      fail(convexErrMessage(caught, PAY_ERROR), "error");
    } finally {
      if (!paid) setBusy(false);
    }
  };

  const amount = state
    ? formatMinorAmount(state.amountDueCents, state.currency)
    : "";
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
      {state && !newCard && state.card ? (
        <div className="flex items-center justify-between gap-3 rounded-md border border-border bg-card px-4 py-3 text-sm">
          <span className="flex items-center gap-3">
            <CreditCard className="size-4 text-foreground/80" aria-hidden />
            <span className="capitalize">{state.card.brand}</span>
            <span className="tabular-nums">•••• {state.card.last4}</span>
          </span>
          <Button variant="link" size="sm" onClick={() => setNewCard(true)}>
            Use a different card
          </Button>
        </div>
      ) : null}
      {state && newCard ? (
        <div ref={mountCard} data-testid="plan-change-card" />
      ) : null}
      {notice ? <p className="text-sm">{notice}</p> : null}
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
            onClick={() => void pay()}
          >
            {busy ? <ProcessingLabel /> : `Confirm and pay ${amount}`}
          </Button>
          <p className="text-xs text-foreground/80">
            You're charged {amount} today for the rest of this billing period.
            Your plan changes once the payment goes through and renews
            automatically until you cancel.
          </p>
        </div>
      ) : null}
    </section>
  );
}
