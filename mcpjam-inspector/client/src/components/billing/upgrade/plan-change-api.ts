import { makeFunctionReference } from "convex/server";
import type {
  BillingInterval,
  OrganizationPlanChangeResult,
} from "@/hooks/useOrganizationBilling";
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
  /** Charged when the owner confirms on Stripe. */
  amountDueCents: number;
  subtotalCents: number;
  taxCents: number;
  currency: string;
  nextRenewalUnitAmountCents: number | null;
  card: PlanChangeCard | null;
};

/** Stripe's read-only invoice preview of the prorated change. */
export const previewPlanChange = makeFunctionReference<
  "action",
  PlanTarget,
  PlanChangePreview
>("billing/planChange:previewOrganizationPlanChange");

/** Opens Stripe's billing portal on the confirm page for this change. */
export const startPlanChange = makeFunctionReference<
  "action",
  PlanTarget & { returnUrl: string },
  OrganizationPlanChangeResult
>("billing:startOrganizationPlanChange");
