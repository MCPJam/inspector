import { useCallback, useRef, useState } from "react";
import { useAction } from "convex/react";
import { getBillingErrorMessage } from "@/lib/billing-entitlements";
import { convexErrorCode } from "@/lib/convex-error";
import { makeFunctionReference } from "convex/server";
import { Button } from "@mcpjam/design-system/button";
import { Skeleton } from "@mcpjam/design-system/skeleton";
import type { BillingInterval } from "@/hooks/useOrganizationBilling";
import {
  confirmCheckoutElements,
  initCheckoutElements,
  type CheckoutActions,
  type CheckoutSessionState,
} from "./checkout-elements";
import {
  clearCheckoutSession,
  clearUpgradeReturnTicket,
  readCheckoutSession,
  saveCheckoutSession,
  saveUpgradeReturnTicket,
  type StoredCheckoutSession,
  type UpgradeReturnTicket,
} from "./upgrade-storage";
import { buildStripeAppearance } from "./stripe-appearance";
import { buildUpgradeSearch, type UpgradeTier } from "./upgrade-params";
import type { useUpgradeTracker } from "./upgrade-analytics";
import { ProcessingLabel, ProcessingNote } from "./UpgradeSuccess";

const createCheckout = makeFunctionReference<
  "action",
  {
    organizationId: string;
    returnUrl: string;
    tier: UpgradeTier;
    billingInterval: BillingInterval;
    uiMode: "custom";
  },
  { clientSecret: string; publishableKey: string }
>("billing:createOrganizationCheckoutSession");

export type StripeTotals = {
  tax: string | null;
  taxMinor: number | null;
  total: string;
};

const REDIRECT_RETRY =
  "Your payment didn't go through. Try again, or choose another payment method.";
const START_FAILED = "Couldn't start checkout. Reload the page and try again.";
const REDIRECT_UNREADABLE =
  "We couldn't check your payment with Stripe. If your bank approved it, your plan switches in a few minutes; otherwise, try again.";

function totalsFrom(state: CheckoutSessionState): StripeTotals | null {
  const total = state.total?.total?.amount;
  const tax = state.total?.taxExclusive;
  return total
    ? {
        total,
        tax: tax?.amount ?? null,
        taxMinor: tax?.minorUnitsAmount ?? null,
      }
    : null;
}

export function NewSubscriptionCheckout(props: {
  userId: string;
  organizationId: string;
  tier: UpgradeTier;
  interval: BillingInterval;
  source: string;
  dueToday: string;
  /** The org's plan before paying, recorded in the return ticket. */
  currentPlan: string;
  track: ReturnType<typeof useUpgradeTracker>;
  onTotals: (totals: StripeTotals | null) => void;
  /** Stripe took the payment without leaving the page. */
  onPaid: (ticket: UpgradeReturnTicket) => void;
  /** Set after a bank redirect: `complete` is settling, `open` needs a retry. */
  resumed?: boolean;
  resumeSession?: StoredCheckoutSession;
  onResumed?: (outcome: "complete" | "retry") => void;
  /** True while a payment is in flight, so the page can lock the interval. */
  onBusyChange: (busy: boolean) => void;
  /** The server saw this org pay in the last hour (a refresh or another tab). */
  onAlreadyPaid: () => void;
}) {
  const { track } = props;
  const create = useAction(createCheckout);
  const addressRef = useRef<HTMLDivElement>(null);
  const taxIdRef = useRef<HTMLDivElement>(null);
  const paymentRef = useRef<HTMLDivElement>(null);
  const [checkout, setCheckout] = useState<CheckoutActions | null>(null);
  const sessionRef = useRef<StoredCheckoutSession | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmittingState] = useState(false);
  const [paid, setPaid] = useState(false);
  const setSubmitting = (next: boolean) => {
    setSubmittingState(next);
    props.onBusyChange(next);
  };

  const latest = useRef(props);
  latest.current = props;

  // Stripe can't swap prices on a live session; the parent keys this by interval.
  const startCheckout = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node) return;
      let cancelled = false;
      const { organizationId, tier, interval, source, onTotals } =
        latest.current;
      const returnUrl = `${window.location.origin}/upgrade${buildUpgradeSearch({
        tier,
        interval,
        source,
        returned: true,
      })}&org=${encodeURIComponent(organizationId)}`;
      const key = { organizationId, tier, interval };
      // Reuse the open session: the checkout limiter allows 5 a minute, and
      // each interval switch remounts this component.
      const start = async (stored: StoredCheckoutSession | null) => {
        const session =
          stored ??
          (await create({
            organizationId,
            returnUrl,
            tier,
            billingInterval: interval,
            uiMode: "custom",
          }));
        if (!stored) saveCheckoutSession(key, session);
        try {
          const started = await initCheckoutElements({
            ...session,
            appearance: buildStripeAppearance(),
          });
          sessionRef.current = session;
          return started;
        } catch (cause) {
          // A stored session may have expired or completed since.
          clearCheckoutSession(key);
          if (stored) return await start(null);
          throw cause;
        }
      };
      void (async () => {
        try {
          let started: Awaited<ReturnType<typeof start>> | null = null;
          // After a redirect, only a session Stripe reports complete settles.
          if (latest.current.resumed) {
            const stored = latest.current.resumeSession ?? null;
            let retryMessage = REDIRECT_UNREADABLE;
            if (stored) {
              try {
                started = await initCheckoutElements({
                  ...stored,
                  appearance: buildStripeAppearance(),
                });
                sessionRef.current = stored;
                retryMessage = REDIRECT_RETRY;
              } catch (cause) {
                latest.current.track("upgrade_payment_failed", {
                  reason: "redirect_unreadable",
                });
              }
            }
            if (cancelled) return;
            const status = started?.actions.getSession().status?.type;
            const complete = status === "complete";
            latest.current.onResumed?.(complete ? "complete" : "retry");
            if (complete) {
              latest.current.track("upgrade_payment_submitted", {
                redirect: true,
              });
              return;
            }
            setError(retryMessage);
            if (started) {
              latest.current.track("upgrade_payment_failed", {
                reason: "redirect_incomplete",
              });
            }
            if (status === "expired") started = null;
          }
          const { checkout: elements, actions } =
            started ?? (await start(readCheckoutSession(key)));
          if (
            cancelled ||
            !addressRef.current ||
            !taxIdRef.current ||
            !paymentRef.current
          )
            return;
          elements.createBillingAddressElement().mount(addressRef.current);
          // Collects the business name and tax ID the session asks for.
          elements.createTaxIdElement().mount(taxIdRef.current);
          elements.createPaymentElement().mount(paymentRef.current);
          onTotals(totalsFrom(actions.getSession()));
          elements.on("change", (state) => onTotals(totalsFrom(state)));
          setCheckout(actions);
        } catch (cause) {
          if (cancelled) return;
          if (convexErrorCode(cause) === "billing_checkout_already_completed") {
            latest.current.onAlreadyPaid();
            return;
          }
          setError(getBillingErrorMessage(cause, START_FAILED));
        }
      })();
      return () => {
        cancelled = true;
        onTotals(null);
      };
    },
    [create],
  );

  const submit = async () => {
    if (!checkout) return;
    setSubmitting(true);
    setError(null);
    const ticket: UpgradeReturnTicket = {
      userId: props.userId,
      organizationId: props.organizationId,
      tier: props.tier,
      fromPlan: props.currentPlan,
      paid: totalsFrom(checkout.getSession()) ?? undefined,
      session: sessionRef.current ?? undefined,
    };
    // Only read back if Stripe redirects away; an in-place payment hands the
    // ticket straight to the page.
    saveUpgradeReturnTicket(ticket);
    try {
      // Redirect methods leave the page here and count on their return.
      await confirmCheckoutElements(checkout);
      track("upgrade_payment_submitted", { redirect: false });
      setPaid(true);
      props.onPaid(ticket);
    } catch (cause) {
      clearUpgradeReturnTicket(props.userId);
      track("upgrade_payment_failed", { reason: "confirm_error" });
      setError(
        cause instanceof Error
          ? cause.message
          : "Your payment didn't go through. Check your card details and try again.",
      );
      setSubmitting(false);
    }
  };

  return (
    <section
      ref={startCheckout}
      className="space-y-6"
      aria-labelledby="upgrade-payment-heading"
    >
      <h2 id="upgrade-payment-heading" className="text-lg font-semibold">
        Payment details
      </h2>
      {!checkout && !error ? (
        <div className="space-y-3" aria-label="Loading payment form">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
      ) : null}
      <div className="space-y-4" hidden={!checkout}>
        <div ref={addressRef} data-testid="upgrade-address" />
        <div ref={taxIdRef} data-testid="upgrade-tax-id" />
        <div ref={paymentRef} data-testid="upgrade-payment" />
      </div>
      {error ? (
        <p
          role="alert"
          className="rounded-md bg-destructive/10 p-3 text-sm text-destructive"
        >
          {error}
        </p>
      ) : null}
      <Button
        className="w-full"
        size="lg"
        disabled={!checkout || submitting}
        onClick={() => void submit()}
        data-testid="upgrade-submit"
      >
        {submitting ? (
          <ProcessingLabel />
        ) : (
          <span>Subscribe, {props.dueToday}</span>
        )}
      </Button>
      {paid ? <ProcessingNote /> : null}
      <p className="text-xs text-foreground/80">
        By subscribing you agree to the{" "}
        <a
          className="underline underline-offset-2"
          href="https://www.mcpjam.com/terms-of-use"
          target="_blank"
          rel="noreferrer"
        >
          Terms of Use
        </a>
        . Your plan renews automatically until you cancel.
      </p>
    </section>
  );
}
