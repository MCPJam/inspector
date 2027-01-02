import { buildOrganizationPath } from "@/lib/app-navigation";
import {
  buildUpgradeHref,
  isInstantUpgrade,
} from "@/components/billing/upgrade/upgrade-params";
import { openUpgradePage } from "@/components/billing/upgrade/open-upgrade-page";
import { useUpgradePageEnabled } from "@/components/billing/upgrade/upgrade-page-flag";
import {
  isV2PlanCatalog,
  isLegacyTeamEntry,
  PLAN_ORDER,
  offeredPlans,
  canCheckoutPlan,
  canCheckoutPlanEntry,
  formatCatalogPrice,
} from "@/lib/pricing-catalog";
import type { BillingEntryPoint } from "@/lib/billing-entry-point";
import { usePlansIntervalAnalytics } from "@/hooks/use-plans-interval-analytics";
import {
  Fragment,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  Check,
  CheckCircle2,
  ChevronDown,
  CreditCard,
  Info,
  Loader2,
  Minus,
} from "lucide-react";
import { toast } from "@/lib/toast";
import { Badge } from "@mcpjam/design-system/badge";
import { Button } from "@mcpjam/design-system/button";
import { BentoTile } from "@mcpjam/design-system/bento-tile";
import { Card, CardContent, CardTitle } from "@mcpjam/design-system/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@mcpjam/design-system/dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@mcpjam/design-system/table";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@mcpjam/design-system/tooltip";
import type {
  BillingInterval,
  BillingModel,
  OrganizationBillingStatus,
  OrganizationPlan,
  PlanCatalog,
} from "@/hooks/useOrganizationBilling";
import type { CheckoutIntentWithOrganization } from "@/lib/billing-deep-link";
import { guardCheckoutIntentAgainstBillingStatus } from "@/lib/billing-checkout-intent-guard";
import {
  canShowSubscriptionNotices,
  getAnnualDiscountPercent,
} from "@/lib/billing-entitlements";
import {
  getDisplayedCurrentPlan,
  isStaffSetPlan,
} from "@/lib/billing-staff-plan";
import { consumeUrlFlag } from "@/lib/url-flag";
import { track } from "@/lib/analytics";
import { navigateToSupport } from "@/lib/support-navigation";
import { cn } from "@/lib/utils";
import { buildComparePlanSectionsFromCatalog } from "@/components/organization/billing-compare-view-model";
import { type ComparePlanCell } from "@/components/organization/compare-plan-marketing";
import { PlanChangeConfirmDialog } from "@/components/organization/PlanChangeConfirmDialog";
import { BillingIntervalToggle } from "@/components/organization/BillingIntervalToggle";
import { CreditBalanceCard } from "@/components/billing/CreditBalanceCard";
import { RequestUpgradeButton } from "@/components/billing/RequestUpgradeButton";
import { PaymentsHistorySection } from "@/components/billing/PaymentsHistorySection";
import { ErrorBoundary } from "@/components/ui/error-boundary";
import { ErrorCard } from "@/components/ui/error-card";
import { useCreditTopupReturnFlowBilling } from "@/hooks/useCreditTopupReturnFlow";
import { useUpgradeRequestRecipients } from "@/hooks/use-upgrade-request-recipients";
import { useAuth } from "@workos-inc/authkit-react";
import { useBillingIntervalPreference } from "@/hooks/use-billing-interval-preference";

/** Column highlighted as the recommended tier (matches common pricing-page “Popular”). */
const POPULAR_PLAN: OrganizationPlan = "team";

/** Edges of the recommended column, which every cell in it carries. */
const POPULAR_COLUMN_BORDER = "border-x border-primary/35";

/**
 * Tint of the recommended column. On a cell that already has a background it
 * goes on an overlay instead: both are backgrounds, so tailwind-merge keeps
 * only the later one and the row's own background would be dropped.
 */
const POPULAR_COLUMN_TINT = "bg-primary/[0.06]";

const POPULAR_COLUMN_CLASS = `${POPULAR_COLUMN_BORDER} ${POPULAR_COLUMN_TINT}`;

/** The two column widths the table splits under `table-fixed`. */
const PLAN_COLUMNS_WIDTH_PCT = 74;
const LABEL_COLUMN_WIDTH_PCT = 100 - PLAN_COLUMNS_WIDTH_PCT;

/** Defines org as the billed scope for plans and limits (vs projects). */
const ORG_COMPARE_PLANS_NOTE =
  "Credits are allocated at the organization level; every member's usage is billed to the org.";

function getPlanRank(plan: OrganizationPlan): number {
  return PLAN_ORDER.indexOf(plan);
}

function getPlanColumnCta(params: {
  contractManaged?: boolean;
  plan: OrganizationPlan;
  currentPlan: OrganizationPlan;
  currentCatalogPlanId?: string;
  currentPriceModel?: BillingModel;
  currentBillingInterval: BillingInterval | null;
  entry: NonNullable<PlanCatalog["plans"][OrganizationPlan]>;
  billingConfigured: boolean;
  canManageBilling: boolean;
  isBillingActionPending: boolean;
  scheduledCancellationDate: string | null;
  onDowngradePlan: (
    plan: OrganizationPlan,
    billingInterval: BillingInterval,
  ) => void;
  /** Opens the confirmation step; checkout starts only once it is confirmed. */
  onStartPlanChange: (
    plan: "pro" | "team",
    billingInterval: BillingInterval,
  ) => void;
  billingInterval: BillingInterval;
}): {
  label: string;
  disabled: boolean;
  variant: "default" | "outline" | "secondary";
  onClick?: () => void;
  tooltip?: string;
  ariaLabel?: string;
} {
  const {
    plan,
    currentPlan,
    currentCatalogPlanId,
    currentPriceModel,
    currentBillingInterval,
    entry,
    billingConfigured,
    canManageBilling,
    isBillingActionPending,
    scheduledCancellationDate,
    onDowngradePlan,
    onStartPlanChange,
    billingInterval,
  } = params;

  const isDifferentBundle = currentCatalogPlanId !== entry.catalogPlanId;
  const isSameBundle =
    currentPlan === plan && (!isDifferentBundle || plan === "free");
  // The column prices whichever interval the toggle is on, so a Pro monthly org
  // looking at Pro annual is being offered a real change, not shown its own plan.
  // A cadence the bundle does not sell is not the org's plan either; that
  // column falls through to "Unavailable".
  const isOtherInterval =
    isSameBundle &&
    currentBillingInterval != null &&
    currentBillingInterval !== billingInterval &&
    entry.checkout != null;
  const isIntervalChange =
    isOtherInterval &&
    entry.checkout?.supportedIntervals.includes(billingInterval) === true;
  const isCurrentPlan = isSameBundle && !isOtherInterval;
  const isHigherTier = getPlanRank(plan) > getPlanRank(currentPlan);
  const isDowngrade = getPlanRank(plan) < getPlanRank(currentPlan);
  const isEnterprisePlan = plan === "enterprise";
  const isEnterpriseToFree = currentPlan === "enterprise" && plan === "free";

  if (isSameBundle && scheduledCancellationDate !== null) {
    return {
      label: scheduledCancellationDate
        ? `Ends ${scheduledCancellationDate}`
        : "Ending soon",
      disabled: true,
      variant: "outline",
      ariaLabel: scheduledCancellationDate
        ? `Current plan ends on ${scheduledCancellationDate}`
        : "Current plan scheduled to end",
      tooltip: scheduledCancellationDate
        ? `Your current plan will end on ${scheduledCancellationDate} and return to Free.`
        : "Your current plan will end at the end of the current billing period and return to Free.",
    };
  }

  if (isCurrentPlan) {
    return { label: "Current plan", disabled: true, variant: "outline" };
  }

  if (isEnterprisePlan || isEnterpriseToFree || params.contractManaged) {
    return {
      label: "Contact us",
      disabled: false,
      variant: isEnterprisePlan && isHigherTier ? "default" : "outline",
      onClick: navigateToSupport,
    };
  }

  // Stripe's update-confirm flow swaps the price but refuses a quantity change,
  // and per-seat -> flat means N seats -> 1. The server turns these away with
  // `billing_plan_change_requires_support`, so offering the button only buys a
  // refusal. Legacy per-seat Team orgs see every v2 column through this branch.
  // The free plan has no price to swap — free -> paid is a fresh checkout and
  // paid -> free is a cancellation — so a "free" model on either side is not a
  // price-model change and falls through to the normal CTAs.
  if (
    isDifferentBundle &&
    currentPriceModel != null &&
    currentPriceModel !== "free" &&
    entry.billingModel !== "free" &&
    currentPriceModel !== entry.billingModel
  ) {
    return {
      label: "Contact us",
      disabled: false,
      variant: "outline",
      tooltip:
        "Moving between a per-seat plan and a flat plan is handled by support. Contact us and we will switch you over.",
      onClick: navigateToSupport,
    };
  }

  if (isDowngrade) {
    if (
      plan !== "free" &&
      ((plan !== "pro" && plan !== "team") ||
        !canCheckoutPlanEntry(entry, plan, billingInterval))
    ) {
      return { label: "Unavailable", disabled: true, variant: "outline" };
    }
    if (scheduledCancellationDate !== null) {
      if (plan === "free") {
        return {
          label: scheduledCancellationDate
            ? `Starts ${scheduledCancellationDate}`
            : "Scheduled",
          disabled: true,
          variant: "outline",
          ariaLabel: scheduledCancellationDate
            ? `Free plan starts on ${scheduledCancellationDate}`
            : "Free plan scheduled",
          tooltip: scheduledCancellationDate
            ? `Your organization will return to Free on ${scheduledCancellationDate}.`
            : "Your organization will return to Free at the end of the current billing period.",
        };
      }
      return {
        label: "Unavailable",
        disabled: true,
        variant: "outline",
        ariaLabel: scheduledCancellationDate
          ? `Downgrade unavailable while cancellation is scheduled for ${scheduledCancellationDate}`
          : "Downgrade unavailable while cancellation is scheduled",
        tooltip: scheduledCancellationDate
          ? `Your plan is already scheduled to return to Free on ${scheduledCancellationDate}.`
          : "Your plan is already scheduled to return to Free at the end of the current billing period.",
      };
    }
    return {
      label: "Downgrade",
      disabled:
        !canManageBilling || !billingConfigured || isBillingActionPending,
      variant: "outline",
      onClick: () => void onDowngradePlan(plan, billingInterval),
    };
  }

  if (
    (isHigherTier ||
      (currentPlan === plan && (isDifferentBundle || isIntervalChange))) &&
    entry.isSelfServe
  ) {
    if (
      (plan !== "team" && plan !== "pro") ||
      !canCheckoutPlanEntry(entry, plan, billingInterval)
    ) {
      return { label: "Unavailable", disabled: true, variant: "outline" };
    }
    return {
      label: currentPlan === plan ? "Change plan" : "Upgrade",
      disabled:
        !billingConfigured || !canManageBilling || isBillingActionPending,
      variant: "default",
      onClick: () => void onStartPlanChange(plan, billingInterval),
    };
  }

  return { label: "Unavailable", disabled: true, variant: "outline" };
}

function formatBillingDate(timestampMs: number): string {
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(new Date(timestampMs));
}

function getDeferredTrialBillingCopy(
  billingStatus: OrganizationBillingStatus | undefined,
): string | null {
  const deferredTrialBillingStartsAt =
    billingStatus?.deferredTrialBillingStartsAt;
  if (typeof deferredTrialBillingStartsAt !== "number") {
    return null;
  }

  return `$0 today. First bill charged in advance on ${formatBillingDate(
    deferredTrialBillingStartsAt,
  )}.`;
}

function formatPerSeatCadence(
  plan: OrganizationPlan,
  entry: NonNullable<PlanCatalog["plans"][OrganizationPlan]>,
  interval: BillingInterval,
): string {
  if (plan === "free") {
    return "No credit card required";
  }
  if (plan === "enterprise") {
    return "Annual commitment";
  }
  if (entry.billingModel === "flat") {
    return interval === "annual"
      ? "Flat rate, billed annually"
      : "Flat rate, billed monthly";
  }
  return interval === "annual" ? "Billed annually" : "Billed monthly";
}

function getFreeOfferInterval(
  entry: NonNullable<PlanCatalog["plans"][OrganizationPlan]>,
  preferred: BillingInterval,
): BillingInterval {
  const { plan } = entry;
  if (plan !== "pro" && plan !== "team") return preferred;
  if (canCheckoutPlanEntry(entry, plan, preferred)) return preferred;
  const alternate = preferred === "monthly" ? "annual" : "monthly";
  return canCheckoutPlanEntry(entry, plan, alternate) ? alternate : preferred;
}

const PER_SEAT_MO_SUFFIX = "/seat/mo";
const PER_MO_SUFFIX = "/mo";

function PlanPriceDisplay({ label }: { label: string }) {
  const suffix = label.endsWith(PER_SEAT_MO_SUFFIX)
    ? PER_SEAT_MO_SUFFIX
    : label.endsWith(PER_MO_SUFFIX)
      ? PER_MO_SUFFIX
      : null;
  const amount = suffix ? label.slice(0, -suffix.length) : label;

  return (
    <div className="flex min-h-9 min-w-0 items-baseline justify-center gap-x-1">
      <span className="text-3xl font-semibold tabular-nums tracking-tight">
        {amount}
      </span>
      {suffix ? (
        <span className="text-sm font-medium text-muted-foreground">
          {suffix}
        </span>
      ) : null}
    </div>
  );
}

/**
 * Chrome's built-in page translation swaps each text node for a `<font>`
 * wrapper holding the translation. React keeps a reference to the original
 * node, so removing a bare text child later throws NotFoundError from
 * `removeChild`. Keeping both branches inside an element means React only ever
 * removes elements, which the translator leaves where they are.
 */
function PlanCtaContent({
  showSpinner,
  label,
}: {
  showSpinner: boolean;
  label: string;
}) {
  if (showSpinner) {
    return (
      <>
        <Loader2 className="size-4 animate-spin" />
        <span>Loading...</span>
      </>
    );
  }

  return <span>{label}</span>;
}

const COMPARE_PLAN_ROW_LABEL_TOOLTIPS: Record<
  string,
  { ariaLabel: string; content: string; contentClassName?: string }
> = {
  "V2 included credits": {
    ariaLabel: "About included credits",
    content:
      "Credits cover usage across playground, chat, evals, swarms, and user testing. Free credits reset daily; Pro and Team include an organization-wide monthly allowance.",
  },
  "V2 SSO / SAML": {
    ariaLabel: "About SSO",
    content:
      "Single sign-on with SAML for your organization is available on Enterprise.",
  },
  "Included credits": {
    ariaLabel: "About included credits",
    content:
      "Credits cover usage across playground, chat, evals, swarms, and user testing. Free credits reset daily; Team credits are allocated per seat each month.",
    contentClassName: "max-w-[22rem]",
  },
  "Seat limit": {
    ariaLabel: "About seat limits",
    content:
      "You're charged only for active members. Pending invites are free until accepted.",
    contentClassName: "max-w-[18rem]",
  },
  "Eval iterations": {
    ariaLabel: "About eval iterations",
    content:
      "Suite and quick eval runs count toward your plan's iteration allowance. Free resets daily; Team resets monthly.",
    contentClassName: "max-w-[22rem]",
  },
  "Evaluation traces": {
    ariaLabel: "What are evaluation traces?",
    content:
      "Traces for evaluations: configured user prompts, tool execution, agent reasoning, errors, and latency breakdown for playground and CI/CD runs.",
    contentClassName: "max-w-[26rem]",
  },
  "SSO / SAML": {
    ariaLabel: "About SSO",
    content:
      "Single sign-on with SAML for your organization is available on Enterprise.",
    contentClassName: "max-w-[20rem]",
  },
  "Role-based access control (RBAC)": {
    ariaLabel: "About RBAC",
    content:
      "Basic Admin/Member-style access on Free and Team; customizable roles and fine-grained permissions on Enterprise.",
    contentClassName: "max-w-[22rem]",
  },
  "Data processing agreement (DPA)": {
    ariaLabel: "About the DPA",
    content:
      "A legal agreement covering how MCPJam processes personal data on your behalf",
    contentClassName: "max-w-[22rem]",
  },
  "Uptime service level agreement (SLA)": {
    ariaLabel: "About the uptime SLA",
    content:
      "Formal uptime commitment with Enterprise; not offered on lower tiers.",
    contentClassName: "max-w-[18rem]",
  },
};

function ComparePlanRowLabel({
  label,
  tooltipKey,
}: {
  label: string;
  tooltipKey?: string;
}) {
  const tip = COMPARE_PLAN_ROW_LABEL_TOOLTIPS[tooltipKey ?? label];
  if (!tip) {
    return <>{label}</>;
  }
  return (
    <span className="inline-flex max-w-full items-center gap-1.5">
      <span className="min-w-0">{label}</span>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            className="inline-flex shrink-0 rounded-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            aria-label={tip.ariaLabel}
          >
            <Info className="size-3.5" />
          </button>
        </TooltipTrigger>
        <TooltipContent
          side="right"
          sideOffset={6}
          className={cn("text-balance", tip.contentClassName)}
        >
          {tip.content}
        </TooltipContent>
      </Tooltip>
    </span>
  );
}

/** Mirrors the marketing pricing page's compare-table descriptions (mcpjam-webapp app/pricing/feature-details.tsx). */
const V2_ROW_EXPLANATIONS: Record<string, string> = {
  "Included credits":
    "Credits cover usage of MCPJam features, as well as inference for hosted models in chat sessions, for all members of your organization. On paid plans, you can purchase top-up credits to cover additional usage in a given month. Optionally, connect your LLM keys to cover in-session model usage with your own tokens.",
  Seats:
    "Seats are the people in your workspace. The table shows each plan’s seat limit; per-seat plans bill for paid seats.",
  Projects:
    "Projects group your MCP servers and related testing work in a shared workspace.",
  "Monthly credit roll-over":
    "Unused subscription credits carry into the next consecutive paid renewal, up to the cap shown for your plan.",
  "Additional credits":
    "Purchase additional credits when you need more than your included allowance. Purchased top-up credits do not expire.",
  BYOK: "Bring your own API keys to use your preferred model providers.",
  Playground:
    "Interactive workspace for calling MCP tools and inspecting raw requests and responses.",
  "OAuth / XAA Debugger":
    "Step through OAuth and XAA handshakes to see exactly where an auth flow breaks.",
  "User Acceptance Testing":
    "Run acceptance flows against a server before you ship a change.",
  Evaluations:
    "Score server responses against expected outputs to catch regressions before release.",
  "Eval history":
    "How far back you can view evaluation runs on your plan. Upgrading unlocks full retained history.",
  "Triage Insights": "Review evaluation findings to investigate failures.",
  Swarm:
    "Run simulated user sessions across personas, goals, and selected clients to test your MCP server at scale.",
  "CI/CD checks":
    "Run evaluations in your CI/CD pipeline to catch regressions before release.",
  Skills:
    "Load Agent Skills alongside your MCP servers, inspect their definitions in the Skills viewer, and watch a real model use skills and tools together in Playground.",
  WebMCP:
    "Connect to WebMCP tools exposed by a website to inspect tool calls and inputs directly, then debug agent behavior against them in Playground.",
  "Traces history":
    "How far back you can view request traces on your plan. Upgrading unlocks full retained history.",
  "SSO / SAML":
    "Single sign-on connects your workspace to your organization’s identity provider. Availability is shown for each plan.",
  "Role-based access control":
    "Assign owner, admin, member, and guest roles to manage access to your organization.",
  "Data processing agreement":
    "A data processing agreement covering how MCPJam processes personal data. Request a signed DPA through sales on Enterprise.",
  "Uptime SLA":
    "A contractual uptime SLA for the MCPJam service. Terms are agreed with sales on Enterprise.",
  "Audit log retention":
    "Review recorded workspace activity for security investigations and accountability.",
  "Auth forensics, SIEM reports":
    "Enterprise reporting supports authentication investigations and security monitoring.",
  "Support tier":
    "The support level available with each plan, from community help to dedicated assistance.",
};

/**
 * Cells for a row whose content spans the whole table (section headers, expanded
 * detail). A single colSpan would cut the highlighted column, so the popular
 * plan keeps a cell of its own.
 */
function FullWidthRowCells({
  plans,
  className,
  children,
}: {
  plans: OrganizationPlan[];
  className?: string;
  children?: ReactNode;
}) {
  const popularIndex = plans.indexOf(POPULAR_PLAN);
  if (popularIndex < 0) {
    return (
      <TableCell colSpan={plans.length + 1} className={className}>
        {children}
      </TableCell>
    );
  }
  const trailing = plans.length - 1 - popularIndex;
  return (
    <>
      <TableCell colSpan={popularIndex + 1} className={className}>
        {children}
      </TableCell>
      <TableCell className={cn(className, "relative", POPULAR_COLUMN_BORDER)}>
        <span
          aria-hidden
          className={cn(
            "pointer-events-none absolute inset-0",
            POPULAR_COLUMN_TINT,
          )}
        />
      </TableCell>
      {trailing > 0 ? (
        <TableCell colSpan={trailing} className={className} />
      ) : null}
    </>
  );
}

function V2ComparisonRow({
  row,
  plans,
}: {
  row: { label: string } & Partial<Record<OrganizationPlan, ComparePlanCell>>;
  plans: OrganizationPlan[];
}) {
  const [expanded, setExpanded] = useState(false);
  const detailId = useId();
  return (
    <>
      <TableRow className="border-b hover:bg-transparent">
        <TableCell className="whitespace-normal bg-card p-0 text-base font-normal sm:sticky sm:left-0 sm:z-10">
          <button
            type="button"
            className="flex min-h-[62px] w-full items-center gap-3 rounded-sm px-3 py-4 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            aria-expanded={expanded}
            aria-controls={detailId}
            onClick={() => setExpanded((value) => !value)}
          >
            <ChevronDown
              aria-hidden
              className={cn(
                "size-4 shrink-0 transition-transform duration-200 motion-reduce:transition-none",
                expanded && "rotate-180",
              )}
            />
            {row.label}
          </button>
        </TableCell>
        {plans.map((plan) => (
          <TableCell
            key={plan}
            className={cn(
              "whitespace-normal px-3 py-4 text-center align-middle",
              plan === POPULAR_PLAN && POPULAR_COLUMN_CLASS,
            )}
          >
            <ComparePlanMatrixCell v2 cell={row[plan] ?? { kind: "x" }} />
          </TableCell>
        ))}
      </TableRow>
      <TableRow hidden={!expanded} className="border-b hover:bg-transparent">
        <FullWidthRowCells
          plans={plans}
          className="whitespace-normal px-10 py-4"
        >
          <p
            id={detailId}
            className="max-w-2xl text-sm leading-relaxed text-muted-foreground"
          >
            {V2_ROW_EXPLANATIONS[row.label]}
          </p>
        </FullWidthRowCells>
      </TableRow>
    </>
  );
}

const COMPARE_PLAN_PERIOD_SUFFIXES = ["/ seat / mo", "/ day", "/ mo"] as const;

function ComparePlanMatrixCell({
  cell,
  v2 = false,
}: {
  cell: ComparePlanCell;
  v2?: boolean;
}) {
  if (cell.kind === "check") {
    return (
      <span className="flex w-full justify-center">
        <Check
          className={cn(
            "shrink-0",
            v2 ? "size-5 text-primary" : "size-4 text-emerald-600",
          )}
          aria-hidden
        />
        <span className="sr-only">Included</span>
      </span>
    );
  }
  if (cell.kind === "x") {
    return (
      <span className="flex w-full justify-center text-sm text-muted-foreground/80">
        {v2 ? (
          <Minus className="size-5" aria-hidden />
        ) : (
          <span aria-hidden>-</span>
        )}
        <span className="sr-only">Not included</span>
      </span>
    );
  }

  const periodSuffix = COMPARE_PLAN_PERIOD_SUFFIXES.find((suffix) =>
    cell.text.endsWith(suffix),
  );
  if (periodSuffix) {
    const amount = cell.text.slice(0, -periodSuffix.length).trimEnd();
    return (
      <span className="flex w-full items-baseline justify-center gap-x-1 text-sm">
        <span className="font-semibold tabular-nums text-foreground">
          {amount}
        </span>
        <span className="font-normal text-muted-foreground">
          {periodSuffix}
        </span>
      </span>
    );
  }

  return (
    <span
      className={cn(
        "block w-full text-center text-sm text-muted-foreground",
        cell.emphasize && "font-semibold text-foreground",
      )}
    >
      {cell.text}
    </span>
  );
}

/**
 * Compact Team upsell shown beside the current-plan card while on Free, so that
 * panel doesn't sit alone. Mirrors the Team column of the comparison table
 * (price, Popular badge, Upgrade CTA) and reuses the same CTA logic.
 */
function FreePlanTeamUpsell({
  planCatalog,
  currentPlan,
  billingConfigured,
  canManageBilling,
  isBillingActionPending,
  pendingPlanChangeTarget,
  deferredTrialBillingCopy,
  billingInterval,
  onIntervalChange,
  onDowngradePlan,
  onStartPlanChange,
}: {
  planCatalog: PlanCatalog;
  currentPlan: OrganizationPlan;
  billingConfigured: boolean;
  canManageBilling: boolean;
  isBillingActionPending: boolean;
  pendingPlanChangeTarget: "pro" | "team" | null;
  deferredTrialBillingCopy: string | null;
  billingInterval: BillingInterval;
  onIntervalChange: (interval: BillingInterval) => void;
  onDowngradePlan: (
    plan: OrganizationPlan,
    billingInterval: BillingInterval,
  ) => void;
  onStartPlanChange: (
    plan: "pro" | "team",
    billingInterval: BillingInterval,
  ) => void;
}) {
  const entry = planCatalog.plans.team;
  if (!entry) {
    return null;
  }

  const monthlySupported = canCheckoutPlanEntry(entry, "team", "monthly");
  const annualSupported = canCheckoutPlanEntry(entry, "team", "annual");
  const offeredInterval = getFreeOfferInterval(entry, billingInterval);
  const priceLabel = formatCatalogPrice(
    entry,
    offeredInterval,
    planCatalog.currency,
  );
  const priceSubtext = formatPerSeatCadence("team", entry, offeredInterval);
  const cta = getPlanColumnCta({
    plan: "team",
    currentPlan,
    currentBillingInterval: null,
    entry,
    billingConfigured,
    canManageBilling,
    isBillingActionPending,
    scheduledCancellationDate: null,
    onDowngradePlan,
    onStartPlanChange,
    billingInterval: offeredInterval,
  });
  const showCtaSpinner =
    pendingPlanChangeTarget === "team" && cta.label === "Upgrade";
  const showDeferredTrialBillingCopy =
    deferredTrialBillingCopy != null &&
    cta.label === "Upgrade" &&
    !cta.disabled &&
    !cta.tooltip;

  return (
    <div
      data-testid="free-plan-team-upsell"
      className="flex h-full flex-col gap-5 rounded-xl border border-primary/35 bg-card p-5 md:p-6"
    >
      <div className="flex flex-1 flex-col items-center justify-center gap-4 text-center">
        <div className="flex flex-wrap items-center justify-center gap-2">
          <span className="text-base font-semibold">{entry.displayName}</span>
          <Badge className="rounded-md bg-primary px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-primary-foreground">
            Popular
          </Badge>
        </div>
        <div className="w-full space-y-1">
          {monthlySupported && annualSupported && (
            <BillingIntervalToggle
              className="mb-2"
              size="sm"
              billingInterval={offeredInterval}
              onChange={onIntervalChange}
              annualDiscount={getAnnualDiscountPercent(planCatalog, "team")}
            />
          )}
          <PlanPriceDisplay label={priceLabel} />
          <p className="text-xs leading-snug text-muted-foreground">
            {priceSubtext}
          </p>
          {entry.seatMinimum ? (
            <p className="text-xs leading-snug text-muted-foreground">
              {entry.seatMinimum} seat minimum
            </p>
          ) : null}
          {showDeferredTrialBillingCopy ? (
            <p className="text-[11px] font-medium leading-tight text-muted-foreground">
              {deferredTrialBillingCopy}
            </p>
          ) : null}
        </div>
      </div>
      {cta.tooltip ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              className="w-full shrink-0 rounded-lg"
              size="sm"
              variant={cta.variant}
              aria-disabled={cta.disabled}
              aria-label={cta.ariaLabel}
              tabIndex={0}
              onClick={cta.disabled ? undefined : cta.onClick}
            >
              <PlanCtaContent showSpinner={showCtaSpinner} label={cta.label} />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" className="max-w-[14rem] text-center">
            {cta.tooltip}
          </TooltipContent>
        </Tooltip>
      ) : (
        <Button
          className="w-full shrink-0 rounded-lg"
          size="sm"
          variant={cta.variant}
          disabled={cta.disabled}
          onClick={cta.onClick}
        >
          <PlanCtaContent showSpinner={showCtaSpinner} label={cta.label} />
        </Button>
      )}
    </div>
  );
}

interface OrganizationBillingSectionProps {
  organizationId: string;
  showPlanComparison?: boolean;
  showCredits: boolean;
  billingStatus: OrganizationBillingStatus | undefined;
  organizationName: string;
  canManageCredits: boolean;
  planCatalog: PlanCatalog | undefined;
  isLoadingBilling: boolean;
  isLoadingPlanCatalog: boolean;
  isStartingPlanChange: boolean;
  pendingPlanChangeTarget: "pro" | "team" | null;
  isOpeningPortal: boolean;
  onDowngradePlan: (
    plan: OrganizationPlan,
    billingInterval: BillingInterval,
  ) => Promise<void>;
  onStartPlanChange: (
    plan: "pro" | "team",
    billingInterval: BillingInterval,
    entryPoint: BillingEntryPoint,
  ) => Promise<void>;
  entryPoint?: BillingEntryPoint;
  checkoutIntent?: CheckoutIntentWithOrganization | null;
  onCheckoutIntentConsumed?: () => void;
  /** Rendered below the credit usage card (above payments history). */
  currentPlanPanel?: ReactNode;
}

export function OrganizationBillingSection({
  organizationId,
  showPlanComparison = true,
  showCredits,
  billingStatus,
  organizationName,
  canManageCredits,
  planCatalog,
  isLoadingBilling,
  isLoadingPlanCatalog,
  isStartingPlanChange,
  pendingPlanChangeTarget,
  isOpeningPortal,
  onDowngradePlan,
  onStartPlanChange,
  entryPoint = showPlanComparison ? "plans_page" : "billing_page",
  checkoutIntent = null,
  onCheckoutIntentConsumed,
  currentPlanPanel,
}: OrganizationBillingSectionProps) {
  useCreditTopupReturnFlowBilling({
    enabled: showCredits,
    organizationId,
  });

  // Plans sit below credits and payment history, so a deep link that lands at
  // the top of the page hides the one thing the user clicked for.
  const plansHeadingRef = useRef<HTMLDivElement | null>(null);
  const deepLinkHandledForKeyRef = useRef<string | null>(null);
  const upgradePageEnabled = useUpgradePageEnabled();
  const { recipients: upgradeRequestRecipients } =
    useUpgradeRequestRecipients(organizationId);
  const { user } = useAuth();
  const currentPlan = getDisplayedCurrentPlan(billingStatus);
  const isStaffPlan = isStaffSetPlan(billingStatus);
  const isFreeOffer = !isStaffPlan && currentPlan === "free";
  const rememberInterval = isFreeOffer && !!user?.id;
  const [preferredInterval, setPreference] = useBillingIntervalPreference(
    rememberInterval ? user.id : null,
    organizationId,
  );
  const [localInterval, setLocalInterval] = useState<BillingInterval | null>(null);
  const selectedInterval = rememberInterval
    ? preferredInterval
    : (localInterval ??
      billingStatus?.billingInterval ??
      (isFreeOffer ? "monthly" : "annual"));
  const setBillingInterval = rememberInterval ? setPreference : setLocalInterval;
  const supportsInterval = (interval: BillingInterval) =>
    canCheckoutPlan(planCatalog, "pro", interval) ||
    canCheckoutPlan(planCatalog, "team", interval);
  const monthlySupported = supportsInterval("monthly");
  const annualSupported = supportsInterval("annual");
  const compareInterval =
    !isFreeOffer || monthlySupported === annualSupported
      ? selectedInterval
      : monthlySupported
        ? "monthly"
        : "annual";
  const compareHasIntervalChoice =
    !isFreeOffer || monthlySupported === annualSupported;
  const annualDiscounts = (["pro", "team"] as const)
    .filter((plan) => planCatalog?.plans[plan])
    .map((plan) => getAnnualDiscountPercent(planCatalog, plan))
    .filter((pct) => pct > 0);
  const compareAnnualDiscount = Math.max(0, ...annualDiscounts);
  const [checkoutPlanNotice, setCheckoutPlanNotice] = useState<{
    reason: "already_on" | "already_higher";
    currentDisplayName: string;
    requestedDisplayName: string;
  } | null>(null);
  // Set by the plan-card CTAs. Checkout only starts once this is confirmed,
  // so the interval chosen here is the one that reaches Stripe.
  const [pendingPlanChange, setPendingPlanChange] = useState<{
    plan: "pro" | "team";
    interval: BillingInterval;
    entryPoint: BillingEntryPoint;
  } | null>(null);
  const billingInterval =
    pendingPlanChange?.interval ?? checkoutIntent?.interval ?? compareInterval;
  const isComparisonReady =
    Boolean(planCatalog) && !isLoadingBilling && !isLoadingPlanCatalog;
  const trackIntervalSwitch = usePlansIntervalAnalytics({
    interval: billingInterval,
    billingStatus,
    entryPoint,
    organizationId,
    visible: showPlanComparison,
    ready: isComparisonReady,
  });

  const selectOfferInterval = (nextInterval: BillingInterval) => {
    setBillingInterval(nextInterval);
    if (showPlanComparison) trackIntervalSwitch(nextInterval);
  };

  // One-shot: consume the flag so a reload doesn't scroll the page again.
  useEffect(() => {
    if (!consumeUrlFlag("plans", "open")) return;
    plansHeadingRef.current?.scrollIntoView({
      behavior: "smooth",
      block: "start",
    });
  }, []);

  useEffect(() => {
    if (!checkoutIntent) {
      deepLinkHandledForKeyRef.current = null;
      return;
    }

    const intentKey = `${checkoutIntent.organizationId}:${checkoutIntent.plan}:${checkoutIntent.interval}`;

    if (isLoadingBilling || isLoadingPlanCatalog) {
      return;
    }
    if (!billingStatus || !planCatalog) {
      return;
    }

    if (
      !canCheckoutPlan(
        planCatalog,
        checkoutIntent.plan,
        checkoutIntent.interval,
      )
    ) {
      toast.error(
        "This plan or billing interval is not offered to this organization.",
      );
      onCheckoutIntentConsumed?.();
      return;
    }
    const isDeepLinkEligible =
      billingStatus.source === "trial" ||
      (billingStatus.source === "free" && billingStatus.plan === "free");

    if (!isDeepLinkEligible) {
      onCheckoutIntentConsumed?.();
      return;
    }

    if (!billingStatus.billingConfigured || !billingStatus.canManageBilling) {
      toast.error(
        !billingStatus.canManageBilling
          ? "Only organization owners can start checkout."
          : "Checkout isn't available in this environment.",
      );
      onCheckoutIntentConsumed?.();
      return;
    }

    if (deepLinkHandledForKeyRef.current === intentKey) {
      return;
    }
    deepLinkHandledForKeyRef.current = intentKey;

    const intentGuard = guardCheckoutIntentAgainstBillingStatus(
      billingStatus,
      checkoutIntent.plan,
    );
    if (!intentGuard.proceed) {
      const currentEntry = planCatalog.plans[intentGuard.currentPlan];
      const requestedEntry = planCatalog.plans[checkoutIntent.plan];
      setCheckoutPlanNotice({
        reason: intentGuard.reason,
        currentDisplayName:
          currentEntry?.displayName ?? intentGuard.currentPlan,
        requestedDisplayName:
          requestedEntry?.displayName ?? checkoutIntent.plan,
      });
      onCheckoutIntentConsumed?.();
      return;
    }

    if (!upgradePageEnabled) {
      // The deep link pre-selects the plan; the buyer still confirms it (and
      // may switch interval) before anything reaches Stripe.
      setPendingPlanChange({
        plan: checkoutIntent.plan,
        entryPoint: "pricing_deep_link",
        interval: checkoutIntent.interval,
      });
      track("plans_upgrade_confirm_shown", {
        location: "billing_deep_link",
        entry_point: "pricing_deep_link",
        organization_id: organizationId,
        target_plan: checkoutIntent.plan,
        billing_interval: checkoutIntent.interval,
        current_plan: billingStatus.plan ?? "free",
      });
      onCheckoutIntentConsumed?.();
      return;
    }
    // A pricing-page link lands on /upgrade: the checklist and payment sit
    // side by side, and the buyer can still switch interval there.
    onCheckoutIntentConsumed?.();
    openUpgradePage(
      buildUpgradeHref({
        tier: checkoutIntent.plan,
        interval: checkoutIntent.interval,
        source: "pricing_page",
        organizationId,
        returnTo: buildOrganizationPath(organizationId, "billing"),
      }),
    );
  }, [
    billingStatus,
    checkoutIntent,
    isLoadingBilling,
    isLoadingPlanCatalog,
    onCheckoutIntentConsumed,
    organizationId,
    planCatalog,
    upgradePageEnabled,
  ]);

  // A staff plan changes only through MCPJam, so no column offers self-serve.
  const billingConfigured = billingStatus?.billingConfigured ?? false;
  const canManageBilling = billingStatus?.canManageBilling ?? false;
  const isBillingActionPending = isStartingPlanChange || isOpeningPortal;
  const compareSections = planCatalog
    ? buildComparePlanSectionsFromCatalog(planCatalog)
    : null;
  const deferredTrialBillingCopy = getDeferredTrialBillingCopy(billingStatus);
  const isTrial = billingStatus?.source === "trial";
  const showFreeTeamUpsell =
    !isLoadingBilling &&
    !isTrial &&
    currentPlan === "free" &&
    planCatalog != null &&
    planCatalog.plans.team != null &&
    !planCatalog.plans.pro;

  // Plan changes charge the owner's card, so anyone else asks an owner for
  // the next tier up instead of starting the change themselves.
  const requestUpgradePlan =
    canManageBilling || !billingConfigured || isStaffPlan || !planCatalog
      ? null
      : currentPlan === "free"
        ? (planCatalog.plans.pro ?? planCatalog.plans.team ?? null)
        : currentPlan === "pro"
          ? (planCatalog.plans.team ?? null)
          : null;

  const pendingPlanEntry = pendingPlanChange
    ? planCatalog?.plans[pendingPlanChange.plan]
    : undefined;

  // Upgrades are bought on /upgrade; renewal-time changes and per-seat plans
  // (set up by support there) keep this page's confirmation.
  const opensUpgradePage = (
    plan: "pro" | "team",
    targetBillingInterval: BillingInterval,
  ) =>
    upgradePageEnabled &&
    planCatalog?.plans[plan]?.billingModel !== "per_seat" &&
    (billingStatus?.source !== "subscription" ||
      isInstantUpgrade(
        {
          plan: billingStatus.plan,
          interval: billingStatus.billingInterval ?? null,
        },
        plan,
        targetBillingInterval,
      ));

  const openUpgradeFor = (
    plan: "pro" | "team",
    targetBillingInterval: BillingInterval,
    source: BillingEntryPoint,
  ) =>
    openUpgradePage(
      buildUpgradeHref({
        tier: plan,
        interval: targetBillingInterval,
        source,
        organizationId,
        returnTo: buildOrganizationPath(organizationId, "billing"),
      }),
    );

  const requestPlanChange = (
    plan: "pro" | "team",
    targetBillingInterval: BillingInterval,
  ) => {
    if (opensUpgradePage(plan, targetBillingInterval)) {
      openUpgradeFor(plan, targetBillingInterval, entryPoint);
      return;
    }
    setPendingPlanChange({ plan, interval: targetBillingInterval, entryPoint });
    track("plans_upgrade_confirm_shown", {
      location: "org_plans",
      organization_id: organizationId,
      entry_point: entryPoint,
      target_plan: plan,
      billing_interval: targetBillingInterval,
      current_plan: currentPlan,
    });
  };

  // A staff plan set while the confirmation is open withdraws the offer;
  // the server would refuse the change anyway (PLAN_SET_BY_MCPJAM).
  useEffect(() => {
    if (isStaffPlan) setPendingPlanChange(null);
  }, [isStaffPlan]);

  const handleConfirmPlanChange = async () => {
    if (!pendingPlanChange || isStaffPlan) return;
    const { plan, interval, entryPoint: offerEntryPoint } = pendingPlanChange;
    // Switching to annual in the dialog turns a renewal change into an upgrade.
    if (opensUpgradePage(plan, interval)) {
      setPendingPlanChange(null);
      openUpgradeFor(plan, interval, offerEntryPoint);
      return;
    }
    track("plans_upgrade_confirm_submitted", {
      location: "org_plans",
      organization_id: organizationId,
      entry_point: offerEntryPoint,
      target_plan: plan,
      billing_interval: interval,
      price_cents: planCatalog?.plans[plan]?.prices[interval] ?? null,
      current_plan: currentPlan,
    });
    try {
      await onStartPlanChange(plan, interval, offerEntryPoint);
    } finally {
      // The checkout redirect leaves this page, but a failure or an in-place
      // plan update does not: either way the confirmation is spent.
      setPendingPlanChange(null);
    }
  };

  return (
    <div className="space-y-5">
      <Dialog
        open={checkoutPlanNotice !== null}
        onOpenChange={(open) => {
          if (!open) setCheckoutPlanNotice(null);
        }}
      >
        {checkoutPlanNotice ? (
          <DialogContent
            className="gap-0 overflow-hidden border-border/80 p-0 sm:max-w-md"
            aria-describedby={undefined}
          >
            <div className="border-b border-border/60 bg-muted/25 px-6 py-5">
              <div className="flex items-start gap-4">
                <span className="flex size-11 shrink-0 items-center justify-center rounded-xl border border-primary/25 bg-primary/10 text-primary shadow-sm">
                  <CheckCircle2 className="size-5" aria-hidden />
                </span>
                <DialogHeader className="flex-1 gap-1.5 space-y-0 text-left">
                  <DialogTitle className="text-xl font-semibold tracking-tight text-foreground">
                    {checkoutPlanNotice.reason === "already_higher"
                      ? "You’re already on a higher plan"
                      : "You’re already on this plan"}
                  </DialogTitle>
                  <DialogDescription asChild>
                    <div className="space-y-3 pt-1 text-sm leading-relaxed text-muted-foreground">
                      {checkoutPlanNotice.reason === "already_higher" ? (
                        <>
                          <p>
                            Your organization is on{" "}
                            <span className="font-medium text-foreground">
                              {checkoutPlanNotice.currentDisplayName}
                            </span>
                            . The link you followed was for{" "}
                            <span className="font-medium text-foreground">
                              {checkoutPlanNotice.requestedDisplayName}
                            </span>
                            , which would be a downgrade.
                          </p>
                          <p className="text-xs text-muted-foreground/90">
                            To change plans or manage billing, use the actions
                            in the comparison table below or open the billing
                            portal.
                          </p>
                        </>
                      ) : (
                        <>
                          <p>
                            You’re already subscribed to{" "}
                            <span className="font-medium text-foreground">
                              {checkoutPlanNotice.currentDisplayName}
                            </span>
                            . There’s no need to check out again for the same
                            plan.
                          </p>
                          <p className="text-xs text-muted-foreground/90">
                            If you meant to change interval or payment method,
                            use Manage billing or the options below.
                          </p>
                        </>
                      )}
                    </div>
                  </DialogDescription>
                </DialogHeader>
              </div>
            </div>
            <DialogFooter className="border-t border-border/50 bg-background/80 px-6 py-4 sm:justify-center">
              <Button
                type="button"
                className="min-w-[8rem]"
                onClick={() => setCheckoutPlanNotice(null)}
              >
                Got it
              </Button>
            </DialogFooter>
          </DialogContent>
        ) : null}
      </Dialog>

      {pendingPlanChange && pendingPlanEntry && planCatalog ? (
        <PlanChangeConfirmDialog
          open
          onOpenChange={(open) => {
            if (open || isStartingPlanChange) return;
            track("plans_upgrade_confirm_dismissed", {
              location: "org_plans",
              organization_id: organizationId,
              entry_point: pendingPlanChange.entryPoint,
              target_plan: pendingPlanChange.plan,
              billing_interval: pendingPlanChange.interval,
              current_plan: currentPlan,
            });
            setPendingPlanChange(null);
          }}
          plan={pendingPlanChange.plan}
          entry={pendingPlanEntry}
          currency={planCatalog.currency}
          interval={pendingPlanChange.interval}
          onIntervalChange={(nextInterval) => {
            if (nextInterval === pendingPlanChange.interval) return;
            setPendingPlanChange({
              ...pendingPlanChange,
              interval: nextInterval,
            });
            // Keep the comparison table showing the interval that is about to
            // be bought, so the page still matches after the dialog closes.
            setBillingInterval(nextInterval);
            track("plans_upgrade_confirm_interval_selected", {
              location: "org_plans",
              organization_id: organizationId,
              entry_point: pendingPlanChange.entryPoint,
              target_plan: pendingPlanChange.plan,
              previous_billing_interval: pendingPlanChange.interval,
              billing_interval: nextInterval,
              price_cents: pendingPlanEntry.prices[nextInterval] ?? null,
              current_plan: currentPlan,
            });
          }}
          annualDiscountPct={getAnnualDiscountPercent(
            planCatalog,
            pendingPlanChange.plan,
          )}
          currentPlanName={
            planCatalog.plans[currentPlan]?.displayName ?? currentPlan
          }
          seatQuantity={billingStatus?.stripeSeatQuantity ?? null}
          isNewSubscription={currentPlan === "free"}
          isStarting={isStartingPlanChange}
          onConfirm={() => void handleConfirmPlanChange()}
        />
      ) : null}

      {showCredits ? (
        <ErrorBoundary
          name="org_billing_credit_balance"
          fallback={({ error, reset }) => (
            <ErrorCard error={error} onRetry={reset} />
          )}
        >
          <CreditBalanceCard
            organizationName={organizationName}
            pricingVersion={billingStatus?.pricingVersion}
            organizationId={organizationId}
            canManageCredits={canManageCredits}
            billingConfigured={billingConfigured}
          />
        </ErrorBoundary>
      ) : null}

      {showFreeTeamUpsell && planCatalog ? (
        <div className="grid items-stretch gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          {currentPlanPanel}
          <FreePlanTeamUpsell
            planCatalog={planCatalog}
            currentPlan={currentPlan}
            billingConfigured={billingConfigured}
            canManageBilling={canManageBilling}
            isBillingActionPending={isBillingActionPending}
            pendingPlanChangeTarget={pendingPlanChangeTarget}
            deferredTrialBillingCopy={deferredTrialBillingCopy}
            billingInterval={billingInterval}
            onIntervalChange={selectOfferInterval}
            onDowngradePlan={(plan, interval) =>
              void onDowngradePlan(plan, interval)
            }
            onStartPlanChange={requestPlanChange}
          />
        </div>
      ) : (
        currentPlanPanel
      )}

      {showCredits ? (
        <ErrorBoundary
          name="org_billing_payments_history"
          fallback={({ error, reset }) => (
            <ErrorCard error={error} onRetry={reset} />
          )}
        >
          <PaymentsHistorySection
            organizationId={organizationId}
            canViewHistory={showCredits && canManageCredits}
            canViewInvoices={!!billingStatus?.canManageBilling}
          />
        </ErrorBoundary>
      ) : null}

      {showPlanComparison ? (
        <>
          {checkoutIntent ? (
            <div
              className="flex items-center gap-2 rounded-md border border-border/60 bg-muted/30 px-3 py-2 text-sm text-muted-foreground"
              data-testid="billing-deep-link-redirect"
            >
              <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden />
              Loading your selected plan…
            </div>
          ) : null}
          <div className="space-y-1.5" ref={plansHeadingRef}>
            <div className="flex items-center gap-2 text-xl font-semibold tracking-tight">
              <CreditCard
                className="size-5 shrink-0 text-muted-foreground"
                aria-hidden
              />
              Plan options
            </div>
            <p className="text-sm text-muted-foreground">
              Compare plans, review your current subscription, and start billing
              changes for {organizationName}.
            </p>
          </div>

          {isLoadingBilling ? (
            <div className="rounded-md border border-dashed border-border/70 p-4 text-sm text-muted-foreground">
              Loading billing details...
            </div>
          ) : billingStatus ? (
            <>
              {!billingConfigured ? (
                <div className="rounded-md border border-dashed border-border/70 p-4 text-sm text-muted-foreground">
                  Purchases are unavailable here. You can still view the plans.
                </div>
              ) : null}
              {!canManageBilling ? (
                <p className="text-sm text-muted-foreground">
                  Only organization owners can manage billing changes. Admins
                  can review plan details here.
                </p>
              ) : null}
              {requestUpgradePlan ? (
                <div className="max-w-sm">
                  <RequestUpgradeButton
                    recipients={upgradeRequestRecipients}
                    organizationName={organizationName}
                    teamName={requestUpgradePlan.displayName}
                    origin="plans"
                    limitKind="plans_page"
                    location="org_plans"
                    organizationId={organizationId}
                  />
                </div>
              ) : null}
            </>
          ) : null}

          <BentoTile viewportClassName="p-2 sm:p-4">
            <Card
              data-testid="compare-plans-card"
              className="rounded-lg border-border/60 py-4 shadow-sm sm:py-6"
            >
              <CardContent className="px-0 pb-0 pt-0">
                <div className="px-3 pb-4 sm:px-6 sm:pb-5">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="space-y-1">
                      <CardTitle className="text-xl font-semibold leading-tight tracking-tight sm:text-2xl">
                        {planCatalog?.plans.pro
                          ? "Compare plans"
                          : "Compare Free vs Team"}
                      </CardTitle>
                    </div>
                    {isComparisonReady && compareHasIntervalChoice && (
                      <BillingIntervalToggle
                        size="sm"
                        className="w-full sm:w-auto sm:shrink-0 sm:self-center"
                        billingInterval={billingInterval}
                        onChange={selectOfferInterval}
                        annualDiscount={compareAnnualDiscount}
                      />
                    )}
                  </div>
                  <p className="mt-2 text-sm text-muted-foreground">
                    {ORG_COMPARE_PLANS_NOTE}
                  </p>
                </div>
                {isLoadingPlanCatalog || !planCatalog ? (
                  <div className="px-4 pb-6 sm:px-6">
                    <div className="rounded-md border border-dashed border-border/70 p-4 text-sm text-muted-foreground">
                      Loading plan catalog...
                    </div>
                  </div>
                ) : isLoadingBilling ? null : (
                  <div className="relative w-full overflow-x-auto overscroll-x-contain">
                    <div className="min-w-[44rem] px-4 pb-6 sm:px-6">
                      <Table className="table-fixed">
                        <TableHeader>
                          <TableRow className="border-b hover:bg-transparent [&_th]:align-top [&_th]:h-full">
                            <TableHead
                              style={{ width: `${LABEL_COLUMN_WIDTH_PCT}%` }}
                              className="h-full min-h-0 whitespace-normal bg-card px-4 pt-5 pb-4 text-left align-top shadow-[1px_0_0_0_hsl(var(--border))] sm:sticky sm:left-0 sm:z-20"
                            >
                              <span className="sr-only">Feature</span>
                            </TableHead>
                            {offeredPlans(planCatalog).map((plan) => {
                              const entry = planCatalog.plans[plan]!;
                              const offerInterval = isFreeOffer
                                ? getFreeOfferInterval(entry, billingInterval)
                                : billingInterval;
                              const isEnterprisePlan = plan === "enterprise";
                              const priceLabel = isEnterprisePlan
                                ? "Custom"
                                : plan === "free"
                                  ? "$0"
                                  : formatCatalogPrice(
                                      entry,
                                      offerInterval,
                                      planCatalog.currency,
                                    );
                              const priceSubtext = isEnterprisePlan
                                ? formatPerSeatCadence(
                                    plan,
                                    entry,
                                    offerInterval,
                                  )
                                : plan === "free"
                                  ? "No credit card required"
                                  : formatPerSeatCadence(
                                      plan,
                                      entry,
                                      offerInterval,
                                    );
                              const cancellationDateMs =
                                billingStatus?.stripeCancelAt ??
                                billingStatus?.stripeCurrentPeriodEnd ??
                                null;
                              const scheduledCancellationDate =
                                billingStatus &&
                                canShowSubscriptionNotices(billingStatus) &&
                                billingStatus.stripeCancelAtPeriodEnd
                                  ? cancellationDateMs != null
                                    ? formatBillingDate(cancellationDateMs)
                                    : ""
                                  : null;
                              const cta = getPlanColumnCta({
                                contractManaged:
                                  isStaffPlan ||
                                  (billingStatus?.unlimitedCreditsUntil ?? 0) >
                                    Date.now(),
                                plan,
                                currentPlan,
                                // A staff plan holds its tier whichever bundle
                                // this catalog sells (v1 entries name none).
                                currentCatalogPlanId: isStaffPlan
                                  ? entry.catalogPlanId
                                  : billingStatus?.catalogPlanId,
                                currentPriceModel: billingStatus?.priceModel,
                                currentBillingInterval: isStaffPlan
                                  ? null
                                  : (billingStatus?.billingInterval ?? null),
                                entry,
                                billingConfigured,
                                canManageBilling,
                                isBillingActionPending,
                                scheduledCancellationDate,
                                onDowngradePlan: (
                                  targetPlan,
                                  targetBillingInterval,
                                ) =>
                                  void onDowngradePlan(
                                    targetPlan,
                                    targetBillingInterval,
                                  ),
                                onStartPlanChange: requestPlanChange,
                                billingInterval: offerInterval,
                              });
                              const showPlanChangeSpinner =
                                pendingPlanChangeTarget === plan &&
                                (cta.label === "Upgrade" ||
                                  cta.label === "Downgrade" ||
                                  cta.label === "Change plan") &&
                                (plan === "team" || plan === "pro");
                              const showCtaSpinner = showPlanChangeSpinner;
                              const isPopular = plan === POPULAR_PLAN;
                              const showDeferredTrialBillingCopy =
                                deferredTrialBillingCopy != null &&
                                cta.label === "Upgrade" &&
                                !cta.disabled &&
                                !cta.tooltip &&
                                plan === "team";
                              return (
                                <TableHead
                                  key={plan}
                                  style={{
                                    width: `${
                                      PLAN_COLUMNS_WIDTH_PCT /
                                      offeredPlans(planCatalog).length
                                    }%`,
                                  }}
                                  className={cn(
                                    "h-full min-h-0 whitespace-normal px-3 pt-5 pb-4 text-center align-top",
                                    isPopular && POPULAR_COLUMN_CLASS,
                                  )}
                                >
                                  <div
                                    className={cn(
                                      "mx-auto flex h-full min-h-[11rem] w-full max-w-[13rem] flex-col",
                                      isV2PlanCatalog(planCatalog) &&
                                        "min-h-[11rem] gap-3",
                                    )}
                                  >
                                    <div className="flex min-h-0 flex-1 flex-col items-center gap-3">
                                      <div
                                        className={cn(
                                          "flex flex-wrap items-center justify-center gap-2",
                                          isV2PlanCatalog(planCatalog) &&
                                            "min-h-10",
                                        )}
                                      >
                                        <span className="text-base font-semibold">
                                          {entry.displayName}
                                        </span>
                                        {isLegacyTeamEntry(entry) ? (
                                          <Badge variant="outline">
                                            Legacy
                                          </Badge>
                                        ) : null}
                                        {isPopular ? (
                                          <Badge className="rounded-md bg-primary px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-primary-foreground">
                                            Popular
                                          </Badge>
                                        ) : null}
                                      </div>
                                      <div className="w-full space-y-1 text-center">
                                        <PlanPriceDisplay label={priceLabel} />
                                        <p className="text-xs leading-snug text-muted-foreground">
                                          {isV2PlanCatalog(planCatalog) &&
                                          entry.billingModel === "flat"
                                            ? offerInterval === "annual"
                                              ? "Billed annually"
                                              : "Billed monthly"
                                            : priceSubtext}
                                        </p>
                                        {entry.seatMinimum ? (
                                          <p className="text-xs leading-snug text-muted-foreground">
                                            {entry.seatMinimum} seat minimum
                                          </p>
                                        ) : null}
                                        {showDeferredTrialBillingCopy ? (
                                          <p className="text-[11px] font-medium leading-tight text-muted-foreground">
                                            {deferredTrialBillingCopy}
                                          </p>
                                        ) : null}
                                      </div>
                                    </div>
                                    {cta.tooltip ? (
                                      <Tooltip>
                                        <TooltipTrigger asChild>
                                          <Button
                                            className="h-auto min-h-8 w-full shrink-0 whitespace-normal rounded-lg py-1.5 text-center leading-tight"
                                            size="sm"
                                            variant={cta.variant}
                                            aria-disabled={cta.disabled}
                                            aria-label={cta.ariaLabel}
                                            tabIndex={0}
                                            onClick={
                                              cta.disabled
                                                ? undefined
                                                : cta.onClick
                                            }
                                          >
                                            <PlanCtaContent
                                              showSpinner={showCtaSpinner}
                                              label={cta.label}
                                            />
                                          </Button>
                                        </TooltipTrigger>
                                        <TooltipContent
                                          side="top"
                                          className="max-w-[14rem] text-center"
                                        >
                                          {cta.tooltip}
                                        </TooltipContent>
                                      </Tooltip>
                                    ) : (
                                      <Button
                                        className="h-auto min-h-8 w-full shrink-0 whitespace-normal rounded-lg py-1.5 text-center leading-tight"
                                        size="sm"
                                        variant={cta.variant}
                                        disabled={cta.disabled}
                                        onClick={cta.onClick}
                                      >
                                        <PlanCtaContent
                                          showSpinner={showCtaSpinner}
                                          label={cta.label}
                                        />
                                      </Button>
                                    )}
                                  </div>
                                </TableHead>
                              );
                            })}
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {(compareSections ?? []).map((section) => (
                            <Fragment key={section.title}>
                              {!section.hideTitle ? (
                                <TableRow className="border-b hover:bg-transparent">
                                  <FullWidthRowCells
                                    plans={offeredPlans(planCatalog)}
                                    className="bg-muted/40 py-2.5 pl-4"
                                  >
                                    <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                                      {section.title}
                                    </div>
                                  </FullWidthRowCells>
                                </TableRow>
                              ) : null}
                              {section.rows.map((row, rowIndex) => {
                                if (isV2PlanCatalog(planCatalog)) {
                                  return (
                                    <V2ComparisonRow
                                      key={row.label}
                                      row={row}
                                      plans={offeredPlans(planCatalog)}
                                    />
                                  );
                                }
                                return (
                                  <TableRow
                                    key={`${section.title}-${rowIndex}-${row.label}`}
                                    className="border-b"
                                  >
                                    <TableCell className="max-w-[14rem] whitespace-normal bg-card py-3 pl-4 text-sm font-medium shadow-[1px_0_0_0_hsl(var(--border))] sm:sticky sm:left-0 sm:z-10 sm:max-w-none">
                                      <ComparePlanRowLabel
                                        label={row.label}
                                        tooltipKey={row.tooltipKey}
                                      />
                                    </TableCell>
                                    {offeredPlans(planCatalog).map((plan) => {
                                      const isPopular = plan === POPULAR_PLAN;
                                      return (
                                        <TableCell
                                          key={plan}
                                          className={cn(
                                            "max-w-[13rem] whitespace-normal px-3 py-3 text-center align-middle text-sm",
                                            isPopular && POPULAR_COLUMN_CLASS,
                                          )}
                                        >
                                          <ComparePlanMatrixCell
                                            cell={
                                              row[plan] ?? {
                                                kind: "text",
                                                text: "—",
                                              }
                                            }
                                          />
                                        </TableCell>
                                      );
                                    })}
                                  </TableRow>
                                );
                              })}
                            </Fragment>
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>
          </BentoTile>
        </>
      ) : null}
    </div>
  );
}
