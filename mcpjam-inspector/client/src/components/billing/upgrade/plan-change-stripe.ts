import { loadStripeJs } from "@/lib/seat-payment-stripe";
import type { CheckoutAppearance } from "./checkout-elements";

type StripeError = { message?: string };
type PaymentElement = {
  mount: (target: HTMLElement) => void;
  destroy: () => void;
};
type PlanChangeElements = {
  create: (type: "payment") => PaymentElement;
  submit: () => Promise<{ error?: StripeError }>;
};
type PlanChangeStripe = {
  elements: (options: {
    mode: "setup";
    currency: string;
    paymentMethodCreation: "manual";
    paymentMethodTypes: string[];
    appearance?: CheckoutAppearance;
  }) => PlanChangeElements;
  createPaymentMethod: (options: {
    elements: PlanChangeElements;
  }) => Promise<{ error?: StripeError; paymentMethod?: { id: string } }>;
  confirmCardPayment: (
    clientSecret: string,
  ) => Promise<{ error?: StripeError; paymentIntent?: { status?: string } }>;
};
type PlanChangeStripeFactory = (key: string) => PlanChangeStripe | null;

const CARD_ERROR = "Check your card details and try again.";
const BANK_ERROR =
  "Your bank didn't approve the payment. Try again or use a different card.";

function isFactory(value: unknown): value is PlanChangeStripeFactory {
  return typeof value === "function";
}

async function loadStripe(publishableKey: string): Promise<PlanChangeStripe> {
  await loadStripeJs();
  const factory: unknown = window.Stripe;
  const stripe = isFactory(factory) ? factory(publishableKey) : null;
  if (!stripe)
    throw new Error("Couldn't start Stripe. Reload the page and try again.");
  return stripe;
}

export type PlanChangeCardForm = {
  /** Validates the form and returns a Stripe PaymentMethod id. */
  createPaymentMethod: () => Promise<string>;
  destroy: () => void;
};

/**
 * Mounts Stripe's Payment Element without an intent: the card becomes a
 * PaymentMethod that the backend charges against the held plan-change
 * invoice, so the bank check runs once, on the real charge.
 */
export async function mountPlanChangeCard(args: {
  publishableKey: string;
  currency: string;
  target: HTMLElement;
  appearance?: CheckoutAppearance;
}): Promise<PlanChangeCardForm> {
  const stripe = await loadStripe(args.publishableKey);
  const elements = stripe.elements({
    mode: "setup",
    currency: args.currency,
    paymentMethodCreation: "manual",
    paymentMethodTypes: ["card"],
    ...(args.appearance ? { appearance: args.appearance } : {}),
  });
  const element = elements.create("payment");
  element.mount(args.target);
  return {
    async createPaymentMethod() {
      const submitted = await elements.submit();
      if (submitted.error)
        throw new Error(submitted.error.message || CARD_ERROR);
      const created = await stripe.createPaymentMethod({ elements });
      if (created.error || !created.paymentMethod)
        throw new Error(created.error?.message || CARD_ERROR);
      return created.paymentMethod.id;
    },
    destroy: () => element.destroy(),
  };
}

/** Runs the bank's 3-D Secure check on the held plan-change invoice. */
export async function authenticatePlanChange(
  publishableKey: string,
  clientSecret: string,
): Promise<void> {
  const stripe = await loadStripe(publishableKey);
  const result = await stripe.confirmCardPayment(clientSecret);
  if (result.error) throw new Error(result.error.message || BANK_ERROR);
  if (result.paymentIntent?.status !== "succeeded") throw new Error(BANK_ERROR);
}
