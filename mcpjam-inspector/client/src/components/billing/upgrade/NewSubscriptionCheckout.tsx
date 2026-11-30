import { useCallback, useRef, useState } from "react";
import { useAction } from "convex/react";
import { makeFunctionReference } from "convex/server";
import { Button } from "@mcpjam/design-system/button";
import { Skeleton } from "@mcpjam/design-system/skeleton";
import type { BillingInterval } from "@/hooks/useOrganizationBilling";
import {
  confirmCheckoutElements,
  initCheckoutElements,
  type CheckoutElementsSession,
  type CheckoutSessionState,
} from "./checkout-elements";
import { buildStripeAppearance } from "./stripe-appearance";
import {
  buildUpgradeSearch,
  carryUpgradeContext,
  type UpgradeTier,
} from "./upgrade-params";
import type { useUpgradeTracker } from "./upgrade-analytics";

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

export type StripeTotals = { tax: string | null; total: string };

function totalsFrom(state: CheckoutSessionState): StripeTotals | null {
  const total = state.total?.total?.amount;
  return total
    ? { total, tax: state.total?.taxExclusive?.amount ?? null }
    : null;
}

export function NewSubscriptionCheckout(props: {
  organizationId: string;
  tier: UpgradeTier;
  interval: BillingInterval;
  source: string;
  dueToday: string;
  track: ReturnType<typeof useUpgradeTracker>;
  onTotals: (totals: StripeTotals | null) => void;
}) {
  const { track } = props;
  const create = useAction(createCheckout);
  const addressRef = useRef<HTMLDivElement>(null);
  const paymentRef = useRef<HTMLDivElement>(null);
  const [checkout, setCheckout] = useState<CheckoutElementsSession | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const latest = useRef(props);
  latest.current = props;

  // Stripe can't swap prices on a live session, so the parent keys this
  // component by interval and each mount starts its own session. Child refs
  // attach before this one, so both mount targets exist here.
  const startCheckout = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node) return;
      let cancelled = false;
      const { organizationId, tier, interval, source, onTotals } =
        latest.current;
      const back = carryUpgradeContext(
        new URLSearchParams(window.location.search),
        new URLSearchParams(
          buildUpgradeSearch({ tier, interval, source, returned: true }),
        ),
      );
      back.set("org", organizationId);
      const returnUrl = `${window.location.origin}/upgrade?${back.toString()}`;
      void (async () => {
        try {
          const session = await create({
            organizationId,
            returnUrl,
            tier,
            billingInterval: interval,
            uiMode: "custom",
          });
          const elements = await initCheckoutElements({
            ...session,
            appearance: buildStripeAppearance(),
          });
          if (cancelled || !addressRef.current || !paymentRef.current) return;
          elements.createBillingAddressElement?.().mount(addressRef.current);
          elements.createPaymentElement().mount(paymentRef.current);
          elements.on?.("change", (state) => onTotals(totalsFrom(state)));
          setCheckout(elements);
        } catch (cause) {
          if (cancelled) return;
          setError(
            cause instanceof Error
              ? cause.message
              : "Couldn't start checkout. Reload the page and try again.",
          );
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
    track("upgrade_payment_submitted");
    try {
      // On success Stripe redirects to the return URL.
      await confirmCheckoutElements(checkout);
    } catch (cause) {
      track("upgrade_payment_failed", { reason: "confirm_error" });
      setError(
        cause instanceof Error
          ? cause.message
          : "Your payment didn't go through. Check your card details and try again.",
      );
    } finally {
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
        {submitting ? "Processing payment…" : `Subscribe, ${props.dueToday}`}
      </Button>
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
