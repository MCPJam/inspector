type CheckoutElement = { mount: (target: HTMLElement) => void; destroy?: () => void };

export type CheckoutElementsSession = {
  createPaymentElement: () => CheckoutElement;
  createBillingAddressElement?: () => CheckoutElement;
  loadActions?: () => Promise<
    | { type: "success"; actions: { confirm: () => Promise<CheckoutConfirmResult> } }
    | { type: "error"; error: { message?: string } }
  >;
  confirm?: () => Promise<CheckoutConfirmResult>;
};

type CheckoutConfirmResult = { type?: string; error?: { message?: string } } | undefined;

type CheckoutStripe = {
  initCheckout?: (options: { clientSecret: string }) =>
    | CheckoutElementsSession
    | Promise<CheckoutElementsSession>;
  initCheckoutElementsSdk?: (options: { clientSecret: string }) => CheckoutElementsSession;
};

type CheckoutStripeFactory = (publishableKey: string) => CheckoutStripe | null;

const CHECKOUT_SCRIPT = "https://js.stripe.com/clover/stripe.js";
let scriptPromise: Promise<void> | null = null;

function loadCheckoutScript(): Promise<void> {
  if (scriptPromise) return scriptPromise;
  scriptPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = CHECKOUT_SCRIPT;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => {
      scriptPromise = null;
      reject(new Error("Couldn't load Stripe. Check your connection and reload the page."));
    };
    document.head.appendChild(script);
  });
  return scriptPromise;
}

function isCheckoutFactory(value: unknown): value is CheckoutStripeFactory {
  return typeof value === "function";
}

export async function initCheckoutElements(args: {
  publishableKey: string;
  clientSecret: string;
}): Promise<CheckoutElementsSession> {
  await loadCheckoutScript();
  const factory: unknown = window.Stripe;
  const stripe = isCheckoutFactory(factory) ? factory(args.publishableKey) : null;
  if (!stripe) throw new Error("Couldn't start Stripe. Reload the page and try again.");
  if (stripe.initCheckoutElementsSdk) {
    return stripe.initCheckoutElementsSdk({ clientSecret: args.clientSecret });
  }
  if (!stripe.initCheckout) throw new Error("This Stripe.js build has no Checkout Elements.");
  return await stripe.initCheckout({ clientSecret: args.clientSecret });
}

export async function confirmCheckoutElements(
  checkout: CheckoutElementsSession,
): Promise<void> {
  let result: CheckoutConfirmResult;
  if (checkout.loadActions) {
    const loaded = await checkout.loadActions();
    if (loaded.type !== "success") {
      throw new Error(loaded.error.message || "Stripe couldn't load checkout.");
    }
    result = await loaded.actions.confirm();
  } else if (checkout.confirm) {
    result = await checkout.confirm();
  } else {
    throw new Error("This Stripe.js build can't confirm checkout.");
  }
  if (result?.type === "error" || result?.error) {
    throw new Error(result.error?.message || "Payment was not completed.");
  }
}
