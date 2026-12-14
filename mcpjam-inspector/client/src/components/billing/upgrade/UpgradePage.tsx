import { useCallback, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { useAuth } from "@workos-inc/authkit-react";
import { Button } from "@mcpjam/design-system/button";
import { Skeleton } from "@mcpjam/design-system/skeleton";
import { useAppRouteContext } from "@/lib/app-route-context";
import { buildOrganizationPath } from "@/lib/app-navigation";
import {
  useOrganizationBilling,
  type BillingInterval,
} from "@/hooks/useOrganizationBilling";
import { UpgradeLayout } from "./UpgradeLayout";
import { formatMinorAmount } from "@/lib/currency";
import { getAnnualDiscountPercent } from "@/lib/billing-entitlements";
import { useOrganizationQueries } from "@/hooks/useOrganizations";
import {
  clearUpgradeReturnTicket,
  readUpgradeReturnTicket,
  type UpgradeReturnTicket,
} from "./upgrade-storage";
import {
  UpgradeChecklist,
  UpgradeIntervalChoice,
  UpgradeTotals,
} from "./UpgradeSummary";
import {
  NewSubscriptionCheckout,
  type StripeTotals,
} from "./NewSubscriptionCheckout";
import { canCheckoutPlanEntry } from "@/lib/pricing-catalog";
import { buildUpgradeSearch, readUpgradeParams } from "./upgrade-params";
import { useUpgradeTracker } from "./upgrade-analytics";
import { TrackImpression } from "./TrackImpression";
import { buildUpgradeBenefits, upgradeBase } from "./upgrade-benefits";
import { ProcessingPayment, UpgradeSuccess } from "./UpgradeSuccess";

function Notice(props: {
  title: string;
  body: string;
  action?: React.ReactNode;
}) {
  return (
    <section className="space-y-3" data-testid="upgrade-notice">
      <h2 className="text-lg font-semibold">{props.title}</h2>
      <p className="text-sm text-foreground/80">{props.body}</p>
      {props.action}
    </section>
  );
}

function LoadingColumn() {
  return (
    <div className="space-y-3" aria-label="Loading">
      <Skeleton className="h-8 w-2/3" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-5/6" />
    </div>
  );
}

export function UpgradePage() {
  const [search, setSearch] = useSearchParams();
  const navigate = useNavigate();
  const params = readUpgradeParams(search);
  const { tier, source, returned } = params;
  const { activeOrganizationId, isAuthLoading, isAuthenticated } =
    useAppRouteContext();
  const organizationId = search.get("org") ?? activeOrganizationId ?? null;
  const { billingStatus, planCatalog, queryError } =
    useOrganizationBilling(organizationId);
  const { sortedOrganizations, isLoading: isLoadingOrganizations } =
    useOrganizationQueries({ isAuthenticated });
  const organization = sortedOrganizations.find(
    (org) => org._id === organizationId,
  );
  const isMember =
    !organizationId || isLoadingOrganizations || organization !== undefined;
  const { user } = useAuth();
  const userId = user?.id ?? null;
  // `done=1` only counts when this tab started the payment for this org/plan.
  // Read once the signed-in user is known; undefined until this tab replaces it.
  const [ticketOverride, setTicket] = useState<
    UpgradeReturnTicket | null | undefined
  >(undefined);
  const storedTicket = useMemo(() => {
    const stored = returned && userId ? readUpgradeReturnTicket(userId) : null;
    return stored &&
      stored.organizationId === organizationId &&
      stored.tier === tier
      ? stored
      : null;
  }, [organizationId, returned, tier, userId]);
  const ticket = ticketOverride === undefined ? storedTicket : ticketOverride;
  const [totals, setTotals] = useState<StripeTotals | null>(null);
  const [paying, setPaying] = useState(false);
  // A card paid in place keeps its form up, busy, until the plan switches.
  const [paidHere, setPaidHere] = useState(false);
  // After a redirect, the checkout reads Stripe's session before showing a form.
  const [redirectOutcome, setRedirectOutcome] = useState<
    "checking" | "complete" | "retry"
  >("checking");

  const entry = planCatalog?.plans[tier];
  const available = (["annual", "monthly"] as const).filter((candidate) =>
    canCheckoutPlanEntry(entry, tier, candidate),
  );
  const interval: BillingInterval = available.includes(params.interval)
    ? params.interval
    : (available[0] ?? params.interval);
  const isPaid =
    billingStatus?.source === "subscription" ||
    billingStatus?.source === "trial";
  const orgState = !billingStatus ? "unknown" : isPaid ? "paid" : "free";
  const track = useUpgradeTracker({
    organizationId,
    tier,
    interval,
    orgState,
    source,
  });
  const completed =
    ticket !== null &&
    billingStatus?.plan === tier &&
    billingStatus.plan !== ticket.fromPlan;

  const completedRef = useRef(false);

  const changeInterval = useCallback(
    (next: BillingInterval) => {
      if (next === interval) return;
      track("upgrade_interval_changed", { to_interval: next });
      const nextSearch = new URLSearchParams(
        buildUpgradeSearch({ tier, interval: next, source }),
      );
      if (search.get("org")) nextSearch.set("org", search.get("org") ?? "");
      setSearch(nextSearch, { replace: true });
    },
    [interval, search, setSearch, source, tier, track],
  );

  const currency = planCatalog?.currency ?? "usd";
  const price = entry?.prices[interval] ?? null;
  const period = interval === "annual" ? "year" : "month";
  const dueToday =
    totals?.total ?? (price != null ? formatMinorAmount(price, currency) : "");
  const base = planCatalog
    ? upgradeBase(planCatalog, tier, ticket?.fromPlan ?? billingStatus?.plan)
    : undefined;
  const benefits = entry ? buildUpgradeBenefits(entry, base) : [];
  const backToApp = (
    <Button variant="outline" onClick={() => navigate("/")}>
      Back to MCPJam
    </Button>
  );

  const summary = !entry ? (
    <LoadingColumn />
  ) : (
    <>
      <header className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight">
          Upgrade to {entry.displayName}
        </h1>
        {organization ? (
          <p className="text-sm font-medium" data-testid="upgrade-org-name">
            For {organization.name}
          </p>
        ) : null}
        <p className="text-sm text-foreground/80">
          {base
            ? `Everything in ${base.displayName}, plus:`
            : "Everything you get:"}
        </p>
      </header>
      <UpgradeChecklist items={benefits} />
      <section className="space-y-3" aria-labelledby="upgrade-billing-heading">
        <h2 id="upgrade-billing-heading" className="text-sm font-medium">
          Billing
        </h2>
        <UpgradeIntervalChoice
          entry={entry}
          available={available}
          interval={interval}
          currency={currency}
          savingsPercent={getAnnualDiscountPercent(planCatalog, tier)}
          disabled={ticket !== null || paying}
          onChange={changeInterval}
        />
      </section>
      <UpgradeTotals
        entry={entry}
        interval={interval}
        currency={currency}
        stripeTotals={totals}
      />
    </>
  );

  let payment: React.ReactNode;
  if (!organizationId && !isAuthLoading && !isAuthenticated) {
    payment = (
      <Notice
        title="Sign in to upgrade"
        body="Sign in to MCPJam, then open this upgrade link again."
        action={<Button onClick={() => navigate("/")}>Go to MCPJam</Button>}
      />
    );
  } else if (!isMember) {
    payment = (
      <Notice
        title="You aren't in this organization"
        body="This upgrade link is for an organization you don't belong to. Open it from an organization you own."
        action={backToApp}
      />
    );
  } else if (queryError !== undefined) {
    payment = (
      <Notice
        title="Couldn't load your billing details"
        body="Reload the page to try again. If it keeps failing, email support@mcpjam.com."
        action={
          <Button onClick={() => window.location.reload()}>Reload</Button>
        }
      />
    );
  } else if (!organizationId || !billingStatus || !planCatalog) {
    payment = <LoadingColumn />;
  } else if (!entry || !canCheckoutPlanEntry(entry, tier, interval)) {
    payment = (
      <Notice
        title="This plan isn't available to buy here"
        body="Self-serve checkout doesn't offer this plan for your organization. Email support@mcpjam.com and we'll set it up."
        action={backToApp}
      />
    );
  } else if (completed) {
    payment = (
      <UpgradeSuccess
        planName={entry.displayName}
        organizationName={organization?.name}
        items={benefits}
        receipt={
          ticket?.paid && price != null
            ? {
                plan: `${entry.displayName}, 1 ${period}`,
                price: formatMinorAmount(price, currency),
                paid: ticket.paid.total,
                tax: ticket.paid.tax,
                renews: `Renews at ${formatMinorAmount(price, currency)} per ${period}${(ticket.paid.taxMinor ?? 0) > 0 ? " plus tax" : ""}. Manage it anytime in Billing.`,
              }
            : undefined
        }
        onContinue={() => navigate("/")}
      >
        <TrackImpression
          onShow={() => {
            completedRef.current = true;
            if (userId) clearUpgradeReturnTicket(userId);
            track("upgrade_completed");
          }}
        />
      </UpgradeSuccess>
    );
  } else if (
    ticket &&
    !paidHere &&
    redirectOutcome === "complete" &&
    !isPaid
  ) {
    payment = <ProcessingPayment action={backToApp} />;
  } else if (billingStatus.staffPlan) {
    payment = (
      <Notice
        title="MCPJam manages your plan"
        body="Your organization is on a plan set up by MCPJam. Email support@mcpjam.com to change it."
        action={backToApp}
      />
    );
  } else if (!billingStatus.canManageBilling) {
    payment = (
      <Notice
        title="Only owners can upgrade"
        body="Ask an owner of this organization to upgrade, or switch to an organization you own."
        action={backToApp}
      />
    );
  } else if (isPaid) {
    payment = (
      <Notice
        title="Change your plan from Plans"
        body="Your organization already has a paid plan. Plan changes for paid plans happen on the Plans page."
        action={
          <Button
            onClick={() =>
              navigate(buildOrganizationPath(organizationId, "plans"))
            }
          >
            Open Plans
          </Button>
        }
      />
    );
  } else if (entry.billingModel === "per_seat") {
    payment = (
      <Notice
        title="Contact us for this plan"
        body="Per-seat plans are set up by support. Email support@mcpjam.com and we'll get you started."
        action={backToApp}
      />
    );
  } else if (!userId) {
    payment = <LoadingColumn />;
  } else {
    const resumed = ticket !== null && !paidHere;
    const fromPlan = billingStatus.plan;
    payment = (
      <NewSubscriptionCheckout
        key={`${tier}:${interval}`}
        userId={userId}
        organizationId={organizationId}
        tier={tier}
        interval={interval}
        source={source}
        dueToday={dueToday}
        resumed={resumed && redirectOutcome === "checking"}
        resumeSession={ticket?.session}
        onResumed={(outcome) => {
          setRedirectOutcome(outcome);
          if (outcome === "complete") return;
          clearUpgradeReturnTicket(userId);
          setTicket(null);
        }}
        currentPlan={fromPlan}
        track={track}
        onTotals={setTotals}
        onBusyChange={setPaying}
        onPaid={(paid) => {
          setPaidHere(true);
          setTicket(paid);
        }}
        onAlreadyPaid={() => {
          setRedirectOutcome("complete");
          setTicket({ userId, organizationId, tier, fromPlan });
        }}
      />
    );
  }

  return (
    <div data-testid="upgrade-page">
      {billingStatus ? (
        <TrackImpression
          onShow={() => track("upgrade_page_viewed", { returned })}
          onHide={() => {
            if (!completedRef.current) track("upgrade_page_left");
          }}
        />
      ) : null}
      <UpgradeLayout
        summary={summary}
        payment={payment}
        collapsed={completed}
      />
    </div>
  );
}
