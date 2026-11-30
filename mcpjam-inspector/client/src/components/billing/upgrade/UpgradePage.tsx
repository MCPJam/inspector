import { useEffect, useRef, useState } from "react";
import { useAction } from "convex/react";
import { makeFunctionReference } from "convex/server";
import { useSearchParams } from "react-router";
import { Button } from "@mcpjam/design-system/button";
import { useAppRouteContext } from "@/lib/app-route-context";
import { useOrganizationBillingStatus } from "@/hooks/useOrganizationBilling";
import { confirmSeatPaymentWithStripe } from "@/lib/seat-payment-stripe";
import { mountAutoTopupCard, type AutoTopupCardSession } from "@/lib/auto-topup-stripe";
import {
  confirmCheckoutElements,
  initCheckoutElements,
  type CheckoutElementsSession,
} from "./checkout-elements";

type Tier = "pro" | "team";
type Interval = "monthly" | "annual";

type Preview = {
  prorationDate: number;
  amountDueCents: number;
  taxCents: number;
  currency: string;
  card: { brand: string; last4: string } | null;
  lines: { description: string; amountCents: number }[];
};

type ConfirmResult =
  | { status: "paid"; stripeInvoiceId: string | null }
  | {
      status: "requires_action";
      clientSecret: string;
      publishableKey: string;
      stripeInvoiceId: string;
    }
  | { status: "failed"; reason: string; stripeInvoiceId?: string | null }
  | { status: "amount_changed"; amountDueCents: number };

const createCheckout = makeFunctionReference<
  "action",
  {
    organizationId: string;
    returnUrl: string;
    tier: Tier;
    billingInterval: Interval;
    uiMode: "custom";
  },
  { clientSecret: string; publishableKey: string }
>("billing:createOrganizationCheckoutSession");
const previewChange = makeFunctionReference<
  "action",
  { organizationId: string; tier: Tier; billingInterval: Interval },
  Preview
>("billing/planChange:previewOrganizationPlanChange");
const confirmChange = makeFunctionReference<
  "action",
  {
    organizationId: string;
    tier: Tier;
    billingInterval: Interval;
    prorationDate: number;
    expectedAmountDueCents: number;
  },
  ConfirmResult
>("billing/planChange:confirmOrganizationPlanChange");
const abandonChange = makeFunctionReference<
  "action",
  { organizationId: string; stripeInvoiceId: string },
  { status: string }
>("billing/planChange:abandonOrganizationPlanChange");

const startCardSetup = makeFunctionReference<
  "action",
  { organizationId: string; tier: Tier },
  { setupIntentId: string; clientSecret: string; publishableKey: string }
>("billing/planChange:startOrganizationPlanChangeCardSetup");
const useSetupCard = makeFunctionReference<
  "action",
  { organizationId: string; tier: Tier; setupIntentId: string },
  { paymentMethodId: string }
>("billing/planChange:useOrganizationPlanChangeCard");

function money(cents: number, currency = "usd") {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: currency.toUpperCase(),
  }).format(cents / 100);
}

function messageOf(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function NewSubscription(props: { organizationId: string; tier: Tier; interval: Interval }) {
  const create = useAction(createCheckout);
  const paymentRef = useRef<HTMLDivElement>(null);
  const addressRef = useRef<HTMLDivElement>(null);
  const [checkout, setCheckout] = useState<CheckoutElementsSession | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "paying" | "done">("loading");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setState("loading");
    setError(null);
    const returnUrl = `${window.location.origin}/upgrade?org=${props.organizationId}&plan=${props.tier}&interval=${props.interval}&done=1`;
    create({
      organizationId: props.organizationId,
      returnUrl,
      tier: props.tier,
      billingInterval: props.interval,
      uiMode: "custom",
    })
      .then((session) => initCheckoutElements(session))
      .then((session) => {
        if (cancelled || !paymentRef.current) return;
        session.createBillingAddressElement?.().mount(addressRef.current!);
        session.createPaymentElement().mount(paymentRef.current);
        setCheckout(session);
        setState("ready");
      })
      .catch((err) => !cancelled && setError(messageOf(err)));
    return () => {
      cancelled = true;
    };
  }, [create, props.organizationId, props.tier, props.interval]);

  const pay = async () => {
    if (!checkout) return;
    setState("paying");
    setError(null);
    try {
      await confirmCheckoutElements(checkout);
      setState("done");
    } catch (err) {
      setError(messageOf(err));
      setState("ready");
    }
  };

  return (
    <div className="flex flex-col gap-4" data-testid="upgrade-new-subscription">
      <div ref={addressRef} />
      <div ref={paymentRef} />
      {error ? <p className="text-sm text-destructive" data-testid="upgrade-error">{error}</p> : null}
      <Button disabled={state !== "ready"} onClick={pay} data-testid="upgrade-subscribe">
        {state === "paying" ? "Paying…" : state === "done" ? "Paid" : "Subscribe"}
      </Button>
    </div>
  );
}

function PaidPlanChange(props: { organizationId: string; tier: Tier; interval: Interval }) {
  const preview = useAction(previewChange);
  const confirm = useAction(confirmChange);
  const abandon = useAction(abandonChange);
  const startSetup = useAction(startCardSetup);
  const saveCard = useAction(useSetupCard);
  const cardRef = useRef<HTMLDivElement>(null);
  const [cardSession, setCardSession] = useState<AutoTopupCardSession | null>(null);
  const [setup, setSetup] = useState<{ setupIntentId: string; clientSecret: string } | null>(null);
  const [quote, setQuote] = useState<Preview | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "paying" | "done">("loading");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    preview({ organizationId: props.organizationId, tier: props.tier, billingInterval: props.interval })
      .then((result) => {
        if (cancelled) return;
        setQuote(result);
        setState("ready");
      })
      .catch((err) => !cancelled && setError(messageOf(err)));
    return () => {
      cancelled = true;
    };
  }, [preview, props.organizationId, props.tier, props.interval]);

  const pay = async () => {
    if (!quote) return;
    setState("paying");
    setError(null);
    try {
      if (cardSession && setup) {
        await cardSession.confirm(setup.clientSecret, setup.setupIntentId);
        await saveCard({ organizationId: props.organizationId, tier: props.tier, setupIntentId: setup.setupIntentId });
      }
      const result = await confirm({
        organizationId: props.organizationId,
        tier: props.tier,
        billingInterval: props.interval,
        prorationDate: quote.prorationDate,
        expectedAmountDueCents: quote.amountDueCents,
      });
      if (result.status === "paid") {
        setState("done");
        return;
      }
      if (result.status === "amount_changed") {
        throw new Error(`The total changed to ${money(result.amountDueCents)}. Reload to see the new total.`);
      }
      if (result.status === "failed") {
        if (result.stripeInvoiceId) {
          await abandon({ organizationId: props.organizationId, stripeInvoiceId: result.stripeInvoiceId });
        }
        throw new Error(`Payment failed (${result.reason}). Your plan hasn't changed.`);
      }
      try {
        await confirmSeatPaymentWithStripe({
          publishableKey: result.publishableKey,
          clientSecret: result.clientSecret,
        });
        setState("done");
      } catch (err) {
        await abandon({ organizationId: props.organizationId, stripeInvoiceId: result.stripeInvoiceId });
        throw new Error(`${messageOf(err)} Your plan hasn't changed.`);
      }
    } catch (err) {
      setError(messageOf(err));
      setState("ready");
    }
  };

  const useNewCard = async () => {
    if (!cardRef.current) return;
    try {
      const created = await startSetup({ organizationId: props.organizationId, tier: props.tier });
      setSetup(created);
      setCardSession(await mountAutoTopupCard(created.publishableKey, cardRef.current));
    } catch (err) {
      setError(messageOf(err));
    }
  };

  return (
    <div className="flex flex-col gap-3" data-testid="upgrade-plan-change">
      {quote ? (
        <>
          {quote.lines.map((line, index) => (
            <div key={index} className="flex justify-between gap-4 text-sm">
              <span>{line.description}</span>
              <span>{money(line.amountCents, quote.currency)}</span>
            </div>
          ))}
          <div className="flex justify-between font-medium" data-testid="upgrade-amount-due">
            <span>Due today</span>
            <span>{money(quote.amountDueCents, quote.currency)}</span>
          </div>
          <p className="text-sm" data-testid="upgrade-card">
            {cardSession
              ? "New card"
              : quote.card
                ? `${quote.card.brand} ending ${quote.card.last4}`
                : "No saved card"}
          </p>
          {cardSession ? null : (
            <Button variant="outline" onClick={useNewCard} data-testid="upgrade-new-card">
              Use a different card
            </Button>
          )}
          <div ref={cardRef} className="rounded-md border p-3" hidden={!cardSession} />
        </>
      ) : null}
      {error ? <p className="text-sm text-destructive" data-testid="upgrade-error">{error}</p> : null}
      <Button disabled={state !== "ready"} onClick={pay} data-testid="upgrade-confirm">
        {state === "done"
          ? "Paid"
          : quote
            ? `Confirm and pay ${money(quote.amountDueCents, quote.currency)}`
            : "Loading…"}
      </Button>
    </div>
  );
}

export function UpgradePage() {
  const [params] = useSearchParams();
  const routeContext = useAppRouteContext();
  const organizationId: string | null =
    params.get("org") ?? routeContext.activeOrganizationId ?? null;
  const tier: Tier = params.get("plan") === "team" ? "team" : "pro";
  const interval: Interval = params.get("interval") === "annual" ? "annual" : "monthly";
  const status = useOrganizationBillingStatus(organizationId);

  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-6 p-8" data-testid="upgrade-page">
      <h1 className="text-2xl font-semibold">
        Upgrade to {tier === "team" ? "Team" : "Pro"} ({interval})
      </h1>
      {status ? (
        <p className="text-sm" data-testid="upgrade-current-plan">
          Current plan: {status.plan} ({status.billingInterval ?? "none"},{" "}
          {status.subscriptionStatus ?? "no subscription"})
        </p>
      ) : null}
      {!organizationId || !status ? (
        <p className="text-sm">Loading your organization…</p>
      ) : status.source === "subscription" || status.source === "trial" ? (
        <PaidPlanChange organizationId={organizationId} tier={tier} interval={interval} />
      ) : (
        <NewSubscription organizationId={organizationId} tier={tier} interval={interval} />
      )}
    </div>
  );
}
