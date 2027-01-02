import { useCallback, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { useBillingIntervalPreference } from "@/hooks/use-billing-interval-preference";
import { useInspectorAuth } from "@/hooks/use-inspector-auth";
import { Button } from "@mcpjam/design-system/button";
import { Skeleton } from "@mcpjam/design-system/skeleton";
import { useAppRouteContext } from "@/lib/app-route-context";
import { captureAppSignInReturnPath } from "@/lib/app-signin-return-path";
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
  saveUpgradeReturnTicket,
  type UpgradeOrgState,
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
import { PaidPlanChange } from "./PaidPlanChange";
import { canCheckoutPlanEntry } from "@/lib/pricing-catalog";
import {
  buildUpgradeSearch,
  carryUpgradeContext,
  defaultUpgradeInterval,
  isInstantUpgrade,
  readReturnTo,
  readUpgradeParams,
} from "./upgrade-params";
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

/**
 * How the org paid: `embedded` on this page's card form, `redirect` through a
 * bank or wallet redirect back here, `stripe_portal` on Stripe's confirm page
 * for a paid org, `already_completed` when another tab or visit finished it.
 */
function paymentPath(
  ticket: UpgradeReturnTicket | null,
  paidHere: boolean,
): string {
  if (paidHere) return "embedded";
  if (ticket?.fromState === "paid") return "stripe_portal";
  return ticket?.session ? "redirect" : "already_completed";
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
  const { user, signIn, isLoading: isWorkOsLoading } = useInspectorAuth();
  const userId = user?.id ?? null;
  // A return marker only counts when this tab started the payment for this
  // org/plan. A card paid in place keeps its form up, busy, until it switches.
  const [paidHere, setPaidHere] = useState(false);
  // Read once the signed-in user is known; undefined until this tab replaces it.
  const [ticketOverride, setTicket] = useState<
    UpgradeReturnTicket | null | undefined
  >(undefined);
  const storedTicket = useMemo(
    () => (returned && userId ? readUpgradeReturnTicket(userId) : null),
    [returned, userId],
  );
  const held = ticketOverride === undefined ? storedTicket : ticketOverride;
  const ticket =
    held && held.organizationId === organizationId && held.tier === tier
      ? held
      : null;
  const [totals, setTotals] = useState<StripeTotals | null>(null);
  // After a redirect, the checkout reads Stripe's session before showing a form.
  const [redirectOutcome, setRedirectOutcome] = useState<
    "checking" | "complete" | "retry"
  >("checking");

  const entry = planCatalog?.plans[tier];
  const paidFrom =
    billingStatus?.source === "subscription"
      ? {
          plan: billingStatus.plan,
          interval: billingStatus.billingInterval ?? null,
        }
      : null;
  // A paying org is only offered what it can buy now, plus what it has.
  const available = (["annual", "monthly"] as const).filter(
    (candidate) =>
      canCheckoutPlanEntry(entry, tier, candidate) &&
      (!paidFrom ||
        isInstantUpgrade(paidFrom, tier, candidate) ||
        (paidFrom.plan === tier && paidFrom.interval === candidate)),
  );
  // A storage event from another tab must not remount a submitting checkout.
  const [payingInterval, setPayingInterval] = useState<BillingInterval | null>(
    null,
  );
  const [preferredInterval, saveInterval] = useBillingIntervalPreference(
    billingStatus?.plan === "free" &&
      billingStatus.canManageBilling &&
      !billingStatus.staffPlan &&
      !paidFrom
      ? userId
      : null,
    organizationId,
  );
  const requested = defaultUpgradeInterval(
    params.interval,
    paidFrom?.interval,
    payingInterval ?? preferredInterval,
  );
  const interval: BillingInterval = available.includes(requested)
    ? requested
    : (available[0] ?? requested);
  const setPaying = (busy: boolean) => setPayingInterval(busy ? interval : null);
  // A trial has no Stripe subscription yet, so it buys through first-time
  // checkout like a Free org.
  const isPaid = billingStatus?.source === "subscription";
  const orgState: UpgradeOrgState | "unknown" = !billingStatus
    ? "unknown"
    : isPaid
      ? "paid"
      : billingStatus.source === "trial"
        ? "trial"
        : "free";
  // Analytics compare orgs by where they started, so keep the first state.
  const [startState, setStartState] = useState<{
    organizationId: string | null;
    orgState: typeof orgState;
  } | null>(null);
  if (billingStatus && startState?.organizationId !== organizationId)
    setStartState({ organizationId, orgState });
  const track = useUpgradeTracker({
    organizationId,
    tier,
    interval,
    // A return from Stripe reloads the page, so the ticket keeps the start.
    orgState:
      ticket?.fromState ??
      (startState && startState.organizationId === organizationId
        ? startState.orgState
        : orgState),
    source,
  });
  const onTarget =
    billingStatus?.plan === tier &&
    (billingStatus.billingInterval ?? interval) === interval;
  const completed =
    ticket !== null &&
    onTarget &&
    (ticket.fromPlan !== tier || ticket.fromInterval !== interval);

  const completedRef = useRef(false);

  const changeInterval = useCallback(
    (next: BillingInterval) => {
      if (next === interval) return;
      saveInterval(next);
      track("upgrade_interval_changed", { to_interval: next });
      const nextSearch = new URLSearchParams(
        buildUpgradeSearch({ tier, interval: next, source }),
      );
      setSearch(carryUpgradeContext(search, nextSearch), { replace: true });
    },
    [interval, saveInterval, search, setSearch, source, tier, track],
  );

  const leaveForStripe = useCallback(
    (taxed: boolean) => {
      if (!organizationId || !billingStatus || !userId) return;
      saveUpgradeReturnTicket({
        userId,
        organizationId,
        tier,
        fromPlan: billingStatus.plan,
        fromInterval: billingStatus.billingInterval ?? null,
        fromState: "paid",
        taxed,
      });
    },
    [billingStatus, organizationId, tier, userId],
  );
  const portalReturnUrl = `${window.location.origin}/upgrade?${carryUpgradeContext(
    search,
    new URLSearchParams(buildUpgradeSearch({ tier, interval, source })),
  ).toString()}`;

  const currency = planCatalog?.currency ?? "usd";
  const price = entry?.prices[interval] ?? null;
  const period = interval === "annual" ? "year" : "month";
  const dueToday =
    totals?.total ?? (price != null ? formatMinorAmount(price, currency) : "");
  const returnTo = readReturnTo(search) ?? "/";
  const base = planCatalog
    ? upgradeBase(planCatalog, tier, ticket?.fromPlan ?? billingStatus?.plan)
    : undefined;
  const benefits = entry ? buildUpgradeBenefits(entry, base) : [];
  const backToApp = (
    <Button variant="outline" onClick={() => navigate(returnTo)}>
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
          disabled={ticket !== null || payingInterval !== null}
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
  // A hosted guest session is authenticated to Convex but has no user.
  if (!isAuthLoading && !isWorkOsLoading && (!isAuthenticated || !user)) {
    payment = (
      <Notice
        title="Sign in to upgrade"
        body="Sign in to MCPJam to continue. You'll come back to this page."
        action={
          <Button
            onClick={() => {
              captureAppSignInReturnPath();
              void signIn();
            }}
          >
            Sign in
          </Button>
        }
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
          ticket && price != null
            ? {
                plan: `${entry.displayName}, 1 ${period}`,
                price: formatMinorAmount(price, currency),
                paid: ticket.paid?.total,
                tax: ticket.paid?.tax ?? null,
                renews: `Renews at ${formatMinorAmount(price, currency)} per ${period}${(ticket.paid?.taxMinor ?? 0) > 0 || ticket.taxed ? " plus tax" : ""}. Manage it anytime in Billing.`,
              }
            : undefined
        }
        onContinue={() => navigate(returnTo)}
      >
        <TrackImpression
          onShow={() => {
            // StrictMode remounts refs; report each completed upgrade once.
            if (completedRef.current) return;
            completedRef.current = true;
            // Kept in state so later renders stay on the success view.
            setTicket(ticket);
            if (userId) clearUpgradeReturnTicket(userId);
            track("upgrade_completed", {
              from_plan: ticket?.fromPlan ?? "unknown",
              from_interval: ticket?.fromInterval ?? "none",
              payment_path: paymentPath(ticket, paidHere),
            });
          }}
        />
      </UpgradeSuccess>
    );
  } else if (
    ticket &&
    !paidHere &&
    // A ticket from first-time checkout stops waiting once the org is paid,
    // even on another tier; a portal ticket waits for its plan.
    (isPaid ? ticket.fromState === "paid" : redirectOutcome === "complete")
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
  } else if (isPaid && onTarget) {
    payment = (
      <Notice
        title={`You're already on ${entry.displayName}`}
        body={
          available.length > 1
            ? "Switch to annual billing above, or go back to MCPJam."
            : "There's nothing to change here. Go back to MCPJam to keep working."
        }
        action={backToApp}
      />
    );
  } else if (paidFrom && !isInstantUpgrade(paidFrom, tier, interval)) {
    payment = (
      <Notice
        title="Change this plan from Billing"
        body="Moving to a lower plan or to monthly billing starts at your next renewal. Schedule it from Billing."
        action={backToApp}
      />
    );
  } else if (isPaid) {
    payment = (
      <PaidPlanChange
        key={`${tier}:${interval}`}
        organizationId={organizationId}
        tier={tier}
        interval={interval}
        track={track}
        returnUrl={portalReturnUrl}
        onTotals={setTotals}
        onLeave={leaveForStripe}
        onBusyChange={setPaying}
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
    const fromState = billingStatus.source === "trial" ? "trial" : "free";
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
        currentState={fromState}
        track={track}
        onTotals={setTotals}
        onBusyChange={setPaying}
        onPaid={(paid) => {
          setPaidHere(true);
          setTicket(paid);
        }}
        onAlreadyPaid={() => {
          setRedirectOutcome("complete");
          setTicket({
            userId,
            organizationId,
            tier,
            fromPlan,
            fromInterval: billingStatus.billingInterval ?? null,
            fromState,
          });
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
