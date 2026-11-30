type CheckoutElement = {
  mount: (target: HTMLElement) => void;
  destroy?: () => void;
};

export type CheckoutElementsSession = {
  createPaymentElement: () => CheckoutElement;
  createBillingAddressElement?: () => CheckoutElement;
  loadActions?: () => Promise<
    | {
        type: "success";
        actions: { confirm: () => Promise<CheckoutConfirmResult> };
      }
    | { type: "error"; error: { message?: string } }
  >;
  confirm?: () => Promise<CheckoutConfirmResult>;
  on?: (
    event: "change",
    handler: (session: CheckoutSessionState) => void,
  ) => void;
};

/** The parts of Stripe's live session state the summary reads. */
export type CheckoutSessionState = {
  total?: {
    total?: { amount?: string };
    taxExclusive?: { amount?: string };
  };
};

export type CheckoutAppearance = {
  theme: "stripe" | "night";
  variables: Record<string, string>;
};

type InitOptions = {
  clientSecret: string;
  elementsOptions?: { appearance: CheckoutAppearance };
};

type CheckoutConfirmResult =
  { type?: string; error?: { message?: string } } | undefined;

type CheckoutStripe = {
  initCheckout?: (
    options: InitOptions,
  ) => CheckoutElementsSession | Promise<CheckoutElementsSession>;
  initCheckoutElementsSdk?: (options: InitOptions) => CheckoutElementsSession;
};

type CheckoutStripeFactory = (publishableKey: string) => CheckoutStripe | null;

const CHECKOUT_SCRIPT = "https://js.stripe.com/clover/stripe.js";
let scriptPromise: Promise<void> | null = null;

export function loadCheckoutScript(): Promise<void> {
  if (scriptPromise) return scriptPromise;
  scriptPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = CHECKOUT_SCRIPT;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => {
      scriptPromise = null;
      reject(
        new Error(
          "Couldn't load Stripe. Check your connection and reload the page.",
        ),
      );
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
  appearance?: CheckoutAppearance;
}): Promise<CheckoutElementsSession> {
  await loadCheckoutScript();
  const factory: unknown = window.Stripe;
  const stripe = isCheckoutFactory(factory)
    ? factory(args.publishableKey)
    : null;
  if (!stripe)
    throw new Error("Couldn't start Stripe. Reload the page and try again.");
  const options: InitOptions = {
    clientSecret: args.clientSecret,
    ...(args.appearance
      ? { elementsOptions: { appearance: args.appearance } }
      : {}),
  };
  if (stripe.initCheckoutElementsSdk)
    return stripe.initCheckoutElementsSdk(options);
  if (!stripe.initCheckout)
    throw new Error("Couldn't start Stripe. Reload the page and try again.");
  return await stripe.initCheckout(options);
}

export async function confirmCheckoutElements(
  checkout: CheckoutElementsSession,
): Promise<void> {
  let result: CheckoutConfirmResult;
  if (checkout.loadActions) {
    const loaded = await checkout.loadActions();
    if (loaded.type !== "success") {
      throw new Error(
        loaded.error.message ||
          "Couldn't start Stripe. Reload the page and try again.",
      );
    }
    result = await loaded.actions.confirm();
  } else if (checkout.confirm) {
    result = await checkout.confirm();
  } else {
    throw new Error("Couldn't start Stripe. Reload the page and try again.");
  }
  if (result?.type === "error" || result?.error) {
    throw new Error(
      result.error?.message ||
        "Your payment didn't go through. Check your card details and try again.",
    );
  }
}
