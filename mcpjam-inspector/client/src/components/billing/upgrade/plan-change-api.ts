import { makeFunctionReference } from "convex/server";
import type { BillingInterval } from "@/hooks/useOrganizationBilling";
import type { UpgradeTier } from "./upgrade-params";

type PlanTarget = {
  organizationId: string;
  tier: UpgradeTier;
  billingInterval: BillingInterval;
};

export type PlanChangeCard = {
  brand: string;
  last4: string;
  expMonth: number | null;
  expYear: number | null;
};

export type PlanChangePreview = {
  prorationDate: number;
  amountDueCents: number;
  subtotalCents: number;
  taxCents: number;
  currency: string;
  nextRenewalUnitAmountCents: number | null;
  card: PlanChangeCard | null;
  publishableKey: string;
};

export type PlanChangeConfirmResult =
  | { status: "paid"; stripeInvoiceId: string | null }
  | {
      status: "requires_action";
      clientSecret: string;
      publishableKey: string;
      stripeInvoiceId: string;
    }
  | { status: "amount_changed"; amountDueCents: number }
  | { status: "failed"; reason: string; message: string };

export const previewPlanChange = makeFunctionReference<
  "action",
  PlanTarget,
  PlanChangePreview
>("billing/planChange:previewOrganizationPlanChange");

export const confirmPlanChange = makeFunctionReference<
  "action",
  PlanTarget & {
    prorationDate: number;
    expectedAmountDueCents: number;
    /** One per Confirm press; the backend's Stripe idempotency key. */
    attemptId: string;
    paymentMethodId?: string;
  },
  PlanChangeConfirmResult
>("billing/planChange:confirmOrganizationPlanChange");

export const abandonPlanChange = makeFunctionReference<
  "action",
  { organizationId: string; stripeInvoiceId: string },
  { status: "paid" | "voided" }
>("billing/planChange:abandonOrganizationPlanChange");

/** A saved card Stripe can still charge: present and not past its expiry month. */
export function isUsableCard(card: PlanChangeCard | null, now = new Date()) {
  if (!card) return false;
  if (card.expYear == null || card.expMonth == null) return true;
  const year = now.getFullYear();
  return (
    card.expYear > year ||
    (card.expYear === year && card.expMonth >= now.getMonth() + 1)
  );
}
