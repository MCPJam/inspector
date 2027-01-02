import {
  creditUpgradeBenefit,
  SWARM_INSUFFICIENT_CREDITS_COPY,
} from "@/lib/credit-limit-copy";
import {
  formatCreditRecovery,
  type CreditRecovery,
} from "@mcpjam/sdk/contract";
import { FrontierSignInDialogView } from "./billing/FrontierSignInDialogView";
import { useFrontierSignInDialogStore } from "@/stores/frontier-sign-in-dialog-store";
import { GuestCreditWallView } from "@/components/billing/GuestCreditWallView";
import { permalinkSignInOptions } from "@/lib/permalink-signin-return";
import { useInspectorAuth } from "@/hooks/use-inspector-auth";
import { useConvexAuth } from "convex/react";
import { useFeatureFlagVariantKey } from "@/lib/feature-flags";
import { useLockedFlagVariant } from "@/hooks/use-locked-flag-variant";
import { useEffect, useRef } from "react";
import {
  canManageOrgCredits,
  useOrganizationQueries,
} from "@/hooks/useOrganizations";
import { readStoredActiveOrganizationId } from "@/lib/active-organization-storage";
import { useMCPJamLimitDialogStore } from "@/stores/mcpjam-limit-dialog-store";
import { useAppNavigate } from "@/lib/app-navigation";
import { buildPlansEntryPath } from "@/lib/billing-entry-point";
import { useUpgradeCheckout } from "@/hooks/use-upgrade-checkout";
import { useUpgradeRequestRecipients } from "@/hooks/use-upgrade-request-recipients";
import {
  CreditsLimitDialogView,
  type CreditRecoveryControl,
} from "@/components/billing/CreditsLimitDialogView";
import { ScenarioOwnerLimitDialogView } from "@/components/billing/ScenarioOwnerLimitDialogView";
import { NativeHarnessLimitDialog } from "@/components/billing/NativeHarnessLimitDialog";
import { track } from "@/lib/analytics";
import { formatPlanName } from "@/lib/billing-entitlements";
import {
  trackBillingErrorAction,
  trackBillingErrorShown,
} from "@/lib/billing-error-telemetry";
import type { BillingErrorAction } from "@/shared/billing-error-event";
import { captureAppSignInReturnPath } from "@/lib/app-signin-return-path";

/** Preserve the backend's allowance period without guessing a reset time. */
const ALLOWANCE_RESET_COPY = {
  daily: "Your organization's daily credits reset tomorrow.",
  monthly:
    "Your organization's included credits renew with the billing period.",
  unknown: "",
} as const;

// BB-133 guest credit-wall A/B. PostHog multivariate flag: the "treatment"
// variant renders the benefit-led modal (create-account primary + see-plans
// secondary); anything else (undefined/off/"control") renders the original
// single "Sign in" wall. The flag defaulting to control means the wall is safe
// before the experiment exists in PostHog.
const GUEST_WALL_FLAG = "guest-credit-wall-copy";

// Guests aren't signed in and have no org, so there's no in-app billing route
// to send them to. The public pricing page is the same marketing surface the
// Enterprise CTA already links to (www.mcpjam.com/contact).
const GUEST_PRICING_URL = "https://www.mcpjam.com/pricing";

/**
 * The control a refusal's recovery calls for. The backend already knows the
 * caller's role, so a step only an owner or admin can take becomes a request
 * even while this client is still resolving the membership.
 */
function creditRecoveryControl(
  recovery: CreditRecovery,
): CreditRecoveryControl {
  if (recovery.action === "contact_support") return { kind: "contact_support" };
  // `ask_admin` is an invoiced organization's refusal: its owner can't buy
  // credits in the app and has to arrange them with support.
  if (recovery.action === "ask_admin") {
    return { kind: "request_owner", requestAction: "arrangeCredits" };
  }
  if (recovery.actor === "owner_or_admin") {
    if (recovery.action === "upgrade_plan") {
      const plan = recovery.plan;
      return {
        kind: "request_owner",
        requestAction: "upgrade",
        link: recovery.url,
        planName:
          plan === "pro" || plan === "team" || plan === "enterprise"
            ? formatPlanName(plan)
            : undefined,
      };
    }
    if (recovery.action === "buy_credits") {
      return {
        kind: "request_owner",
        requestAction: "buyCredits",
        link: recovery.url,
      };
    }
    // The request email can only ask for an upgrade or credits; the
    // description already gives the raise-budget link to pass on.
    return { kind: "none" };
  }
  switch (recovery.action) {
    // The link names the refused organization's plans or billing page; the
    // dialog's own billing org can be a different membership.
    case "upgrade_plan":
      return recovery.url
        ? { kind: "explore_plans", url: recovery.url }
        : { kind: "explore_plans" };
    case "buy_credits":
      return recovery.url
        ? { kind: "buy_credits", url: recovery.url }
        : { kind: "buy_credits" };
    case "raise_budget":
      return recovery.url
        ? { kind: "raise_budget", url: recovery.url }
        : { kind: "none" };
    case "wait":
      return { kind: "none" };
  }
}

const normalizeGuestVariant = (
  raw: string | boolean | undefined,
): "control" | "treatment" => (raw === "treatment" ? "treatment" : "control");

/**
 * The guest out-of-credits wall. Rendered ONLY while the wall is actually shown
 * (see the caller's `showGuestDialog` guard), so the flag read here — and the
 * PostHog `$feature_flag_called` exposure it emits — happens for guests who hit
 * the wall, not for every app session. Mounting it app-wide would enroll all
 * ~10k daily sessions against the ~200 who can convert, diluting both arms and
 * keeping the experiment from ever reaching significance.
 */
function GuestCreditWall() {
  const { signIn, signUp } = useInspectorAuth();
  const dismiss = useMCPJamLimitDialogStore((s) => s.dismiss);
  // Set only when a refusal opened the wall; see `MCPJamLimitDialog`.
  const backendCode = useMCPJamLimitDialogStore((s) => s.backendCode);
  const refusalSerial = useMCPJamLimitDialogStore((s) => s.refusalSerial);
  // Reading the variant fires the PostHog exposure ($feature_flag_called).
  const rawVariant = useFeatureFlagVariantKey(GUEST_WALL_FLAG);
  const committedVariant = useLockedFlagVariant(
    rawVariant,
    normalizeGuestVariant,
  );

  // One impression per opening, and only once a variant is committed — reporting
  // the control fallback below early would misattribute a treatment guest.
  const impressionTrackedRef = useRef(false);
  const refusalShownRef = useRef<number | null>(null);
  useEffect(() => {
    // Apart from the dialog impression: each refusal that opens or reaches the
    // wall counts even while flags load (control renders immediately), and the
    // shared helper merges those within 10 s.
    if (backendCode && refusalShownRef.current !== refusalSerial) {
      refusalShownRef.current = refusalSerial;
      trackBillingErrorShown({
        errorCode: "credits_exhausted",
        backendCode,
        limitKind: "credits",
        display: "dialog",
        plan: "guest",
        role: "guest",
      });
    }
    if (committedVariant === null || impressionTrackedRef.current) return;
    impressionTrackedRef.current = true;
    const isTreatment = committedVariant === "treatment";
    track("plan_limit_dialog_shown", {
      location: "plan_limit_dialog",
      wall_kind: "guest_credits",
      limit_kind: "credits",
      origin: "credits",
      audience: "guest",
      variant: committedVariant,
      primary_action: isTreatment ? "create_account" : "sign_in",
      secondary_action: isTreatment ? "see_plans" : null,
      is_identified: false,
    });
  }, [backendCode, committedVariant, refusalSerial]);

  // Show control until a variant is committed so the guest never sees an empty
  // dialog; the impression above holds until then.
  const isTreatment = committedVariant === "treatment";
  const trackedVariant = committedVariant ?? "control";
  // Before signing in or leaving, so the activity is where the refusal happened.
  const reportAction = (action: BillingErrorAction) => {
    if (backendCode)
      trackBillingErrorAction({ errorCode: "credits_exhausted", action });
  };

  const handleDismiss = () => {
    reportAction("dismissed");
    dismiss();
    track("plan_limit_dialog_dismissed", {
      location: "plan_limit_dialog",
      wall_kind: "guest_credits",
      limit_kind: "credits",
      origin: "credits",
      audience: "guest",
      variant: trackedVariant,
    });
  };

  const handleSignIn = () => {
    reportAction("sign_in");
    // Remember where they were, so WorkOS returns them here rather than the
    // app's front door.
    captureAppSignInReturnPath();
    signIn(permalinkSignInOptions());
    track("plan_limit_sign_in_clicked", {
      location: "plan_limit_dialog",
      wall_kind: "guest_credits",
      limit_kind: "credits",
      origin: "credits",
      audience: "guest",
      variant: trackedVariant,
    });
  };

  // Treatment primary CTA: start the WorkOS create-account flow rather than
  // plain sign-in, matching the Figma "Create free account" button. Capture the
  // return path so a new account lands back on the wall's surface, not the root.
  const handleCreateAccount = () => {
    reportAction("sign_in");
    captureAppSignInReturnPath();
    signUp(permalinkSignInOptions());
    track("plan_limit_create_account_clicked", {
      location: "plan_limit_dialog",
      wall_kind: "guest_credits",
      limit_kind: "credits",
      origin: "credits",
      audience: "guest",
      variant: trackedVariant,
    });
  };

  // Treatment secondary CTA: open the public pricing page in a new tab so the
  // guest keeps their place in the app (mirrors the Enterprise CTA behavior).
  const handleSeePlans = () => {
    reportAction("upgrade");
    window.open(GUEST_PRICING_URL, "_blank", "noopener,noreferrer");
    track("plan_limit_see_plans_clicked", {
      location: "plan_limit_dialog",
      wall_kind: "guest_credits",
      limit_kind: "credits",
      origin: "credits",
      audience: "guest",
      variant: trackedVariant,
    });
  };

  return (
    <GuestCreditWallView
      isTreatment={isTreatment}
      onDismiss={handleDismiss}
      onCreateAccount={handleCreateAccount}
      onSeePlans={handleSeePlans}
      onSignIn={handleSignIn}
    />
  );
}

export function MCPJamLimitDialog() {
  const frontierOpen = useFrontierSignInDialogStore((s) => s.isOpen);
  const closeFrontier = useFrontierSignInDialogStore((s) => s.close);
  const isOpen = useMCPJamLimitDialogStore((s) => s.isOpen);
  const intent = useMCPJamLimitDialogStore((s) => s.intent);
  const limitOrganizationId = useMCPJamLimitDialogStore(
    (s) => s.organizationId,
  );
  const limitSurface = useMCPJamLimitDialogStore((s) => s.surface);
  const limitPeriod = useMCPJamLimitDialogStore((s) => s.period);
  const limitShortfall = useMCPJamLimitDialogStore((s) => s.shortfall);
  const storedRecovery = useMCPJamLimitDialogStore((s) => s.recovery);
  // A `wait` step means the backend could not read the plan, so, as in
  // `creditStopNote`, it names nothing to do and the billing copy stays.
  const limitRecovery =
    storedRecovery?.action === "wait" ? null : storedRecovery;
  // Set only when a refusal opened the dialog; a button opening it is no news.
  const limitBackendCode = useMCPJamLimitDialogStore((s) => s.backendCode);
  const refusalSerial = useMCPJamLimitDialogStore((s) => s.refusalSerial);
  const close = useMCPJamLimitDialogStore((s) => s.close);
  const dismiss = useMCPJamLimitDialogStore((s) => s.dismiss);
  const setAuthStatus = useMCPJamLimitDialogStore((s) => s.setAuthStatus);
  const { user, isLoading, signIn } = useInspectorAuth();
  const { isAuthenticated } = useConvexAuth();
  // Look up the user's orgs as a fallback in case there is no stored
  // active-org for this user (e.g. brand-new sign-in). Sorted most-recent
  // first by useOrganizationQueries.
  const { sortedOrganizations, isLoading: isLoadingOrganizations } =
    useOrganizationQueries({ isAuthenticated });
  const appNavigate = useAppNavigate();
  const creditsImpressionTrackedRef = useRef(false);
  const refusalShownRef = useRef<number | null>(null);

  // A User Testing link is billed to the scenario owner, so a tester (guest or
  // signed in) has nothing to buy or sign in to. They get a notice instead, and
  // none of the billing hooks below run for an org they may not belong to.
  const isScenarioWall = limitSurface === "scenario";
  const showScenarioWall =
    isOpen && intent !== null && isScenarioWall && !frontierOpen;
  // Decide whether either variant is active before wiring billing hooks. This
  // component is mounted app-wide, so a closed dialog must not keep billing
  // and owner-member Convex subscriptions alive for the whole session.
  const showGuestDialog =
    !user && intent === "guest" && isOpen && !isScenarioWall;
  const showTopupDialog =
    !!user && intent === "topup" && isOpen && !isScenarioWall;
  // Swarm recovery explains why a provider key cannot replace platform credits.
  const isSwarmWall = limitSurface === "swarm";

  useEffect(() => {
    setAuthStatus(isLoading ? "loading" : user ? "signedIn" : "guest");
    // Auth flipped to signed-in while the guest variant was open (e.g. user
    // signed in from another tab). Render guards already hide it; close so
    // the store stops reporting an open dialog.
    if (user && intent === "guest" && isOpen) close();
  }, [close, intent, isLoading, isOpen, setAuthStatus, user]);

  // Resolve which org's billing page to redirect to. Prefer the org that
  // actually hit the limit; fall back to local active org / recent org.
  // Every candidate must be an org the user can open: the stored id is raw
  // localStorage and can outlive a membership, and a billing query for an org
  // the user isn't in throws into the app error boundary. `seatPending` orgs
  // are listed but unlinked, so they are excluded the same way App does.
  // Declared above the `isLoading` guard so the upgrade hook below keeps a
  // stable call order.
  const resolveBillingOrgId = (): string | null => {
    if (!user) return null;
    const selectableOrganizations = sortedOrganizations.filter(
      (org) => !org.seatPending,
    );
    const candidates = [
      limitOrganizationId,
      readStoredActiveOrganizationId(user.id),
      selectableOrganizations[0]?._id,
    ];
    return (
      candidates.find(
        (candidate) =>
          !!candidate &&
          selectableOrganizations.some((org) => org._id === candidate),
      ) ?? null
    );
  };

  const billingOrgId = resolveBillingOrgId();
  const openBillingOrgId = showTopupDialog ? billingOrgId : null;
  const creditsUpgrade = useUpgradeCheckout({
    organizationId: openBillingOrgId,
    origin: "credits",
    limitKind: "credits",
  });
  const {
    recipients: requestRecipients,
    isLoading: isLoadingRequestRecipients,
  } = useUpgradeRequestRecipients(openBillingOrgId);

  // Only owners/admins/creators can buy credits (mirrors the backend gate).
  // Members instead see an "ask org admin" hint so they don't dead-end on a
  // button the checkout action would reject. While the org membership is
  // still resolving (no match yet) we stay optimistic and show the buy
  // button — `handleTopUp` already no-ops until an org id is available, so an
  // actual admin never sees a premature "ask admin" flash.
  const billingOrg = billingOrgId
    ? sortedOrganizations.find((org) => org._id === billingOrgId) ?? null
    : null;
  const isKnownNonManager = billingOrg
    ? !canManageOrgCredits(billingOrg)
    : false;

  // Pitching Team to an org already on Team would be nonsense; those orgs get
  // the buy-credits path only. Until billing resolves we don't know which this
  // is, and the hook defaults to Free — so hold the plan-specific copy rather
  // than flash a Free pitch at a Team org.
  const isBillingReady = !creditsUpgrade.isLoadingBilling;
  const isFreeEffectivePlan =
    isBillingReady && creditsUpgrade.effectivePlan === "free";
  const showCreditWall =
    showTopupDialog && isBillingReady && !frontierOpen && !isLoading;
  // Buying credits and upgrading the plan are two different permissions:
  // admins can do the first, only owners the second. An admin who can't
  // upgrade must not be pitched the upgrade with no way to act on it — they
  // get a way to ask an owner plus BYOK information.
  const showCreditsUpgradeRequest =
    !isKnownNonManager &&
    isFreeEffectivePlan &&
    !creditsUpgrade.canManageBilling;
  const creditsRequestAction =
    isKnownNonManager && !isFreeEffectivePlan ? "buyCredits" : "upgrade";
  // Names owners only, because the one action this wall offers is an email to
  // the resolved owners. Admins can buy credits but cannot upgrade, so naming
  // them here promised a recipient the button never writes to — and, on Free,
  // implied admins could upgrade at all.
  const upgradeBenefit = creditUpgradeBenefit(
    creditsUpgrade.creditUpgradePlans,
  );
  const memberDescription = isFreeEffectivePlan
    ? `${upgradeBenefit} Ask an owner to upgrade.`
    : "Ask an owner to add shared credits and keep your team testing.";
  const planCreditDescription =
    isKnownNonManager || showCreditsUpgradeRequest
      ? memberDescription
      : isFreeEffectivePlan
      ? `Your Free credits reset daily. ${upgradeBenefit}`
      : "Add shared credits to keep your team testing.";
  // The bucket still has credits, just fewer than this request could cost, so
  // the reset line would imply they are gone.
  const creditDescription = limitShortfall
    ? `You have ${
        limitShortfall.creditsRemaining
      } credits left, but this request needs about ${
        limitShortfall.creditsRequired
      }. Try a cheaper model or a shorter conversation. ${planCreditDescription.replace(
        "Your Free credits reset daily. ",
        "",
      )}`
    : planCreditDescription;
  const swarmDescription = `${
    limitPeriod
      ? creditDescription.replace("Your Free credits reset daily. ", "")
      : creditDescription
  } ${
    ALLOWANCE_RESET_COPY[limitPeriod ?? "unknown"]
  } Swarm generation requires MCPJam credits, even with your own API key.`.replace(
    / +/g,
    " ",
  );
  const recoveryControl = limitRecovery
    ? creditRecoveryControl(limitRecovery)
    : null;
  const showsOwnerRequest = recoveryControl
    ? recoveryControl.kind === "request_owner"
    : isKnownNonManager || showCreditsUpgradeRequest;
  const shownRequestAction =
    recoveryControl?.kind === "request_owner"
      ? recoveryControl.requestAction
      : creditsRequestAction;
  // The swarm variant renders no upgrade picker, so reporting "upgrade"
  // there would name an action that isn't on screen.
  const creditsPrimaryAction = showsOwnerRequest
    ? requestRecipients.length > 0
      ? "request_owner"
      : "none"
    : recoveryControl
      ? recoveryControl.kind
      : isFreeEffectivePlan
        ? "explore_plans"
        : "buy_credits";
  // Audience follows the billing permission, the same rule the eval wall uses.
  // `can_buy_credits` is what separates an admin from a plain member.
  const creditsAudience = creditsUpgrade.canManageBilling
    ? "billing_manager"
    : "member";

  useEffect(() => {
    if (!showTopupDialog) {
      creditsImpressionTrackedRef.current = false;
      return;
    }
    if (
      !showCreditWall ||
      isLoadingOrganizations ||
      creditsUpgrade.isLoadingBilling ||
      // Both request paths render a recipient button, so both have to wait for
      // the owner list. Reporting early on the admin path recorded
      // `request_recipient_count: 0` for a button that then appeared.
      (showsOwnerRequest && isLoadingRequestRecipients)
    ) {
      return;
    }
    // Apart from the dialog impression: each refusal that opens or reaches the
    // dialog counts, and the shared helper merges those within 10 s.
    if (limitBackendCode && refusalShownRef.current !== refusalSerial) {
      refusalShownRef.current = refusalSerial;
      trackBillingErrorShown({
        errorCode: "credits_exhausted",
        backendCode: limitBackendCode,
        limitKind: "credits",
        display: "dialog",
        activity: limitSurface,
        organizationId: billingOrgId,
        plan: creditsUpgrade.effectivePlan,
        role: billingOrg?.myRole,
      });
    }
    if (creditsImpressionTrackedRef.current) return;

    creditsImpressionTrackedRef.current = true;
    track("plan_limit_dialog_shown", {
      location: "plan_limit_dialog",
      wall_kind: "organization_credits",
      entry_point: "credit_limit",
      organization_id: billingOrgId,
      organization_resolved: Boolean(billingOrgId),
      limit_kind: "credits",
      origin: "credits",
      audience: creditsAudience,
      surface: limitSurface,
      primary_action: creditsPrimaryAction,
      current_plan: creditsUpgrade.currentPlan,
      effective_plan: creditsUpgrade.effectivePlan,
      can_manage_billing: creditsUpgrade.canManageBilling,
      can_buy_credits: !isKnownNonManager && !isFreeEffectivePlan,
      request_action: shownRequestAction,
      request_recipient_count: requestRecipients.length,
      annual_supported: creditsUpgrade.annualSupported,
      monthly_supported: creditsUpgrade.monthlySupported,
    });
  }, [
    billingOrg?.myRole,
    billingOrgId,
    creditsAudience,
    creditsPrimaryAction,
    creditsUpgrade.annualSupported,
    creditsUpgrade.canManageBilling,
    creditsUpgrade.currentPlan,
    creditsUpgrade.effectivePlan,
    creditsUpgrade.isLoadingBilling,
    creditsUpgrade.monthlySupported,
    isKnownNonManager,
    isLoadingOrganizations,
    isLoadingRequestRecipients,
    isSwarmWall,
    limitBackendCode,
    limitSurface,
    refusalSerial,
    requestRecipients.length,
    showsOwnerRequest,
    shownRequestAction,
    showTopupDialog,
    showCreditWall,
  ]);

  if (isLoading) return null;

  const engagementContext = {
    surface: limitSurface,
    audience: creditsAudience,
    current_plan: creditsUpgrade.currentPlan,
    effective_plan: creditsUpgrade.effectivePlan,
  };
  const creditEventContext = {
    ...engagementContext,
    location: "plan_limit_dialog",
    wall_kind: "organization_credits",
    origin: "credits",
  };
  const reportRefusalAction = (
    action: BillingErrorAction,
    organizationId: string | null,
  ) => {
    if (!limitBackendCode) return;
    trackBillingErrorAction({
      errorCode: "credits_exhausted",
      action,
      activity: limitSurface,
      organizationId,
    });
  };
  const navigateToBilling = (
    action: "buy_credits" | "byok" | "explore_plans",
  ) => {
    const destinations = {
      buy_credits: {
        path: "billing?topup=open",
        outcome: "billing_opened",
        billingAction: "buy_credits",
      },
      byok: {
        path: "billing/byok",
        outcome: "byok_explainer_opened",
        billingAction: "use_own_key",
      },
      explore_plans: {
        path: "plans",
        outcome: "billing_opened",
        billingAction: "upgrade",
      },
    } as const;
    const orgId = resolveBillingOrgId();
    const destination = destinations[action];
    // Before navigating, so the activity is where the refusal happened.
    reportRefusalAction(destination.billingAction, orgId ?? null);
    // Keep the wall open until there is an organization to navigate to.
    if (orgId) {
      dismiss();
      appNavigate(
        action === "explore_plans"
          ? buildPlansEntryPath(orgId, "credit_limit")
          : `/organizations/${orgId}/${destination.path}`,
      );
    }
    track(`plan_limit_${action}_clicked`, {
      ...creditEventContext,
      organization_id: orgId ?? null,
      outcome: orgId ? destination.outcome : "blocked_missing_organization",
    });
  };
  const handleTopUp = () => navigateToBilling("buy_credits");
  const handleBYOK = () => navigateToBilling("byok");
  const handleExplorePlans = () => navigateToBilling("explore_plans");
  // The link opens the recovery's own page in a new tab, so the wall stays
  // open and only the click is recorded.
  const handleRecoveryLinkOpened = (action: "buy_credits" | "explore_plans") =>
    track(`plan_limit_${action}_clicked`, {
      ...creditEventContext,
      organization_id: billingOrgId,
      outcome: "billing_opened",
    });
  const handleCreditsDismiss = () => {
    dismiss();
    track("plan_limit_dialog_dismissed", {
      ...creditEventContext,
      organization_id: billingOrgId,
      limit_kind: "credits",
    });
    reportRefusalAction("dismissed", billingOrgId);
  };

  return (
    <>
      {frontierOpen && (
        <FrontierSignInDialogView
          onDismiss={closeFrontier}
          onSignIn={() => {
            captureAppSignInReturnPath();
            closeFrontier();
            signIn(permalinkSignInOptions());
          }}
        />
      )}
      {showScenarioWall && <ScenarioOwnerLimitDialogView onDismiss={dismiss} />}
      <NativeHarnessLimitDialog />
      {showGuestDialog && !frontierOpen && <GuestCreditWall />}
      {showCreditWall && (
        <CreditsLimitDialogView
          engagementContext={engagementContext}
          isFreePlan={isFreeEffectivePlan}
          // A swarm stops partway, often with credits still left, so its title
          // says the run cannot finish rather than that the balance is empty.
          title={
            isSwarmWall
              ? SWARM_INSUFFICIENT_CREDITS_COPY
              : limitShortfall
                ? "Not enough MCPJam credits"
                : undefined
          }
          // The backend's recovery already names the plan, the actor and the
          // link, so it replaces the copy guessed from billing here. Chat's
          // inline error stays empty for a limit, so this is where it shows.
          description={
            limitRecovery
              ? formatCreditRecovery(limitRecovery)
              : isSwarmWall
                ? swarmDescription
                : creditDescription
          }
          isSwarm={isSwarmWall}
          recoveryControl={recoveryControl ?? undefined}
          isKnownNonManager={isKnownNonManager}
          showRequestUpgrade={showCreditsUpgradeRequest}
          // Empty until billing resolves: the draft's wording depends on the
          // plan, and RequestUpgradeButton already renders nothing without a
          // recipient.
          requestRecipients={isBillingReady ? requestRecipients : []}
          organizationId={billingOrgId}
          organizationName={creditsUpgrade.organizationName}
          teamName={creditsUpgrade.teamName}
          onBuyCredits={handleTopUp}
          onUseOwnKey={handleBYOK}
          onExplorePlans={handleExplorePlans}
          onRecoveryLinkOpened={handleRecoveryLinkOpened}
          onRequestUpgrade={() =>
            reportRefusalAction("request_owner", billingOrgId)
          }
          onDismiss={handleCreditsDismiss}
        />
      )}
    </>
  );
}
