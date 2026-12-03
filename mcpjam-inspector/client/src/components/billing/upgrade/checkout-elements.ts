import { loadStripeJs } from "@/lib/seat-payment-stripe";

type CheckoutElement = {
  mount: (target: HTMLElement) => void;
  destroy?: () => void;
};

/** The parts of Stripe's live session state the summary reads. */
type CheckoutAmount = { amount?: string; minorUnitsAmount?: number };

export type CheckoutSessionState = {
  status?: { type?: "open" | "expired" | "complete" };
  total?: {
    total?: CheckoutAmount;
    taxExclusive?: CheckoutAmount;
  };
};

type CheckoutConfirmResult =
  { type: "success" } | { type: "error"; error: { message?: string } };

export type CheckoutActions = {
  confirm: (options?: {
    redirect?: "always" | "if_required";
  }) => Promise<CheckoutConfirmResult>;
  getSession: () => CheckoutSessionState;
};

/** Clover's `stripe.initCheckout` result (Checkout Sessions, custom UI). */
export type CheckoutElementsSession = {
  createBillingAddressElement: () => CheckoutElement;
  createTaxIdElement: () => CheckoutElement;
  createPaymentElement: () => CheckoutElement;
  loadActions: () => Promise<
    | { type: "success"; actions: CheckoutActions }
    | { type: "error"; error: { message?: string } }
  >;
  on: (
    event: "change",
    handler: (session: CheckoutSessionState) => void,
  ) => void;
};

export type CheckoutAppearance = {
  theme: "stripe" | "night";
  variables: Record<string, string>;
};

type CheckoutStripe = {
  initCheckout?: (options: {
    clientSecret: string;
    elementsOptions?: { appearance: CheckoutAppearance };
  }) => CheckoutElementsSession;
};

const START_FAILED = "Couldn't start payment. Reload the page and try again.";

function isCheckoutFactory(
  value: unknown,
): value is (publishableKey: string) => CheckoutStripe | null {
  return typeof value === "function";
}

export async function initCheckoutElements(args: {
  publishableKey: string;
  clientSecret: string;
  appearance?: CheckoutAppearance;
}): Promise<{ checkout: CheckoutElementsSession; actions: CheckoutActions }> {
  await loadStripeJs();
  const factory: unknown = window.Stripe;
  const stripe = isCheckoutFactory(factory)
    ? factory(args.publishableKey)
    : null;
  if (!stripe?.initCheckout) throw new Error(START_FAILED);
  const checkout = stripe.initCheckout({
    clientSecret: args.clientSecret,
    ...(args.appearance
      ? { elementsOptions: { appearance: args.appearance } }
      : {}),
  });
  const loaded = await checkout.loadActions();
  if (loaded.type !== "success")
    throw new Error(loaded.error.message || START_FAILED);
  return { checkout, actions: loaded.actions };
}

export async function confirmCheckoutElements(
  actions: CheckoutActions,
): Promise<void> {
  // Cards confirm in place; redirect-based methods come back through done=1.
  const result = await actions.confirm({ redirect: "if_required" });
  if (result.type === "error") {
    throw new Error(
      result.error.message ||
        "Your payment didn't go through. Check your card details and try again.",
    );
  }
}
