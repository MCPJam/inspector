import { useState } from "react";
import { describe, expect, it, beforeEach, vi } from "vitest";
import { errorToastMessage } from "@/test/utils";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { toast } from "sonner";
import { MemoryRouter } from "react-router";
import { ConvexError } from "convex/values";
import { OrganizationsTab } from "../OrganizationsTab";
import { getCurrentPlanRenewalLine } from "../organization/OrganizationCurrentPlanPanel";
import { useOrganizationBilling } from "@/hooks/useOrganizationBilling";
import type { OrganizationBillingStatus } from "@/hooks/useOrganizationBilling";
import type { CheckoutIntentWithOrganization } from "@/lib/billing-deep-link";
import { offeredPlans } from "@/lib/pricing-catalog";
import {
  beginOrganizationDeletion,
  endOrganizationDeletion,
  useOrganizationDeletionStore,
} from "@/stores/organization-deletion-store";

const mockUseAuth = vi.fn();
const mockUseConvexAuth = vi.fn();
const mockUseOrganizationQueries = vi.fn();
const mockUseOrganizationMembers = vi.fn();
const mockUseFeatureFlagEnabled = vi.fn();
const mockUseOrganizationBilling = vi.mocked(useOrganizationBilling);
const trackMock = vi.hoisted(() => vi.fn());
const navigateToSupportMock = vi.hoisted(() => vi.fn());

function mockReservedBillingTab() {
  const reservedTab = {
    close: vi.fn(),
    location: { href: "" },
    opener: window,
  } as unknown as Window;
  const openSpy = vi.spyOn(window, "open").mockReturnValue(reservedTab);
  return { openSpy, reservedTab };
}
const {
  addMemberMock,
  removeMemberMock,
  updateOrganizationMock,
  deleteOrganizationMock,
  changeMemberRoleMock,
  transferOrganizationOwnershipMock,
} = vi.hoisted(() => ({
  addMemberMock: vi.fn(),
  removeMemberMock: vi.fn(),
  updateOrganizationMock: vi.fn(),
  deleteOrganizationMock: vi.fn(),
  changeMemberRoleMock: vi.fn(),
  transferOrganizationOwnershipMock: vi.fn(),
}));

function createPlanCatalog() {
  return {
    catalogVersion: "mcpjam_pricing_page",
    currency: "usd",
    appOrigin: "http://localhost:5173",
    plans: {
      free: {
        plan: "free",
        displayName: "Free",
        billingModel: "free",
        isSelfServe: false,
        prices: { monthly: 0, annual: 0 },
        features: {
          evals: true,
          scenarios: true,
          cicd: false,
          customDomains: false,
          auditLog: false,
          sso: false,
          prioritySupport: false,
        },
        limits: {
          maxMembers: null,
          maxProjects: null,
          maxScenariosPerProject: null,
          maxEvalRunsPerMonth: null,
          insightsPerDay: null,
        },
        includedSeats: null,
        seatMinimum: null,
        checkout: null,
      },
      team: {
        plan: "team",
        displayName: "Team",
        billingModel: "per_seat",
        isSelfServe: true,
        prices: { monthly: 3800, annual: 36000 },
        features: {
          evals: true,
          scenarios: true,
          cicd: true,
          customDomains: true,
          auditLog: false,
          sso: false,
          prioritySupport: true,
        },
        limits: {
          maxMembers: null,
          maxProjects: null,
          maxScenariosPerProject: null,
          maxEvalRunsPerMonth: null,
          insightsPerDay: null,
        },
        includedSeats: null,
        seatMinimum: null,
        checkout: {
          plan: "team",
          supportedIntervals: ["monthly", "annual"],
        },
      },
      enterprise: {
        plan: "enterprise",
        displayName: "Enterprise",
        billingModel: "contact",
        isSelfServe: false,
        prices: { monthly: null, annual: null },
        features: {
          evals: true,
          scenarios: true,
          cicd: true,
          customDomains: true,
          auditLog: true,
          sso: true,
          prioritySupport: true,
        },
        limits: {
          maxMembers: null,
          maxProjects: null,
          maxScenariosPerProject: null,
          maxEvalRunsPerMonth: null,
          insightsPerDay: null,
        },
        includedSeats: null,
        seatMinimum: null,
        checkout: null,
      },
    },
  };
}

function billingStatusFixture(
  overrides: Partial<OrganizationBillingStatus> = {},
): OrganizationBillingStatus {
  return {
    organizationId: "org-1",
    organizationName: "Org One",
    plan: "free",
    effectivePlan: "free",
    source:
      overrides.plan && overrides.plan !== "free" ? "subscription" : "free",
    billingInterval: null,
    billingConfigured: true,
    subscriptionStatus: null,
    canManageBilling: true,
    canCancelScheduledBillingChange: false,
    isOwner: true,
    hasCustomer: false,
    stripeScheduledPlan: null,
    stripeScheduledBillingInterval: null,
    stripeScheduledPriceId: null,
    stripeScheduledEffectiveAt: null,
    stripeCancelAtPeriodEnd: false,
    stripeCancelAt: null,
    stripeCanceledAt: null,
    stripeCurrentPeriodEnd: null,
    stripePriceId: null,
    trialStatus: "none",
    trialPlan: null,
    trialStartedAt: null,
    trialEndsAt: null,
    deferredTrialBillingStartsAt: null,
    trialDaysRemaining: null,
    decisionRequired: false,
    trialDecision: null,
    ...overrides,
  };
}

/** The v2 catalog: flat Pro and Team, both bundles carrying a catalogPlanId. */
function createV2PlanCatalog() {
  const legacy = createPlanCatalog();
  return {
    ...legacy,
    plans: {
      ...legacy.plans,
      free: { ...legacy.plans.free, catalogPlanId: "free" },
      pro: {
        ...legacy.plans.team,
        plan: "pro",
        displayName: "Pro",
        billingModel: "flat",
        catalogPlanId: "pro",
        prices: { monthly: 2900, annual: 28800 },
        checkout: { plan: "pro", supportedIntervals: ["monthly", "annual"] },
      },
      team: {
        ...legacy.plans.team,
        catalogPlanId: "team",
        billingModel: "flat",
        prices: { monthly: 24900, annual: 238800 },
      },
    },
  };
}

/**
 * Mimics Chrome's built-in page translation, which moves every text node into
 * a `<font>` wrapper it inserts in the node's place.
 */
function translateTextNodes(root: HTMLElement): void {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const textNodes: Text[] = [];
  while (walker.nextNode()) {
    textNodes.push(walker.currentNode as Text);
  }

  for (const textNode of textNodes) {
    const wrapper = document.createElement("font");
    textNode.parentNode?.insertBefore(wrapper, textNode);
    wrapper.appendChild(textNode);
  }
}

function createBillingHookState(overrides: Record<string, unknown>) {
  return {
    billingStatus: undefined,
    entitlements: undefined,
    organizationPremiumness: undefined,
    projectPremiumness: undefined,
    activeSeatPaymentIntent: null,
    planCatalog: createPlanCatalog(),
    isLoadingBilling: false,
    isLoadingEntitlements: false,
    isLoadingOrganizationPremiumness: false,
    isLoadingProjectPremiumness: false,
    isLoadingPlanCatalog: false,
    isStartingPlanChange: false,
    pendingPlanChangeTarget: null,
    isOpeningPortal: false,
    isCancelingScheduledBillingChange: false,
    isSelectingFreeAfterTrial: false,
    isHandlingSeatPayment: false,
    error: null,
    startPlanChange: vi.fn(),
    openPortal: vi.fn(),
    openCancellationPortal: vi.fn(),
    openIntervalChangePortal: vi.fn(),
    cancelScheduledBillingChange: vi.fn(),
    selectFreeAfterTrial: vi.fn(),
    finishSeatPayment: vi.fn(),
    cancelSeatPayment: vi.fn(),
    ...overrides,
  };
}

function renderAutoCheckoutTab(options?: {
  checkoutIntent?: CheckoutIntentWithOrganization;
  onCheckoutIntentConsumed?: () => void;
  navigateBillingInSameTab?: (url: string) => void;
}) {
  const initialCheckoutIntent: CheckoutIntentWithOrganization =
    options?.checkoutIntent ?? {
      organizationId: "org-1",
      plan: "team",
      interval: "annual",
    };

  function Harness() {
    const [checkoutIntent, setCheckoutIntent] =
      useState<CheckoutIntentWithOrganization | null>(initialCheckoutIntent);

    return (
      <OrganizationsTab
        organizationId="org-1"
        section="plans"
        checkoutIntent={checkoutIntent}
        onCheckoutIntentConsumed={() => {
          options?.onCheckoutIntentConsumed?.();
          setCheckoutIntent(null);
        }}
        navigateBillingInSameTab={options?.navigateBillingInSameTab}
      />
    );
  }

  return render(
    <MemoryRouter
      initialEntries={["/organizations/org-1/plans?billing_from=pricing_deep_link"]}
    >
      <Harness />
    </MemoryRouter>,
  );
}

function getPlanColumn(planName: string): HTMLElement {
  const heading = screen
    .getAllByText(planName)
    .find((element) => element.closest("th"));
  if (!heading) {
    throw new Error(`Could not find plan column for ${planName}`);
  }
  const column = heading.closest("th");
  if (!column) {
    throw new Error(`Could not resolve plan column container for ${planName}`);
  }
  return column;
}

vi.mock("@workos-inc/authkit-react", () => ({
  useAuth: (...args: unknown[]) => mockUseAuth(...args),
}));

vi.mock("convex/react", () => ({
  useConvexAuth: (...args: unknown[]) => mockUseConvexAuth(...args),
  useQuery: () => undefined,
  // Credit balance still reaches this hook through the rendered billing tree.
  useQueries: () => ({}),
}));

vi.mock("@/hooks/useOrgSharePolicy", () => ({
  useOrgSharePolicy: () => ({
    policy: {
      maxShareMode: "anyone_with_link",
      inviteAudience: "anyone",
      updatedAt: null,
    },
    isLoading: false,
    error: null,
    isSaving: false,
    setPolicy: vi.fn(),
  }),
  useEffectiveSharePolicy: () => ({ policy: undefined, isLoading: false }),
}));

vi.mock("posthog-js/react", () => ({
  useFeatureFlagEnabled: (...args: unknown[]) =>
    mockUseFeatureFlagEnabled(...args),
  usePostHog: () => undefined,
}));

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    info: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
  },
}));

vi.mock("@/lib/analytics", () => ({ track: trackMock }));
const openUpgradePageMock = vi.hoisted(() => vi.fn());
vi.mock("@/components/billing/upgrade/open-upgrade-page", () => ({
  openUpgradePage: openUpgradePageMock,
}));
vi.mock("@/lib/support-navigation", () => ({
  navigateToSupport: navigateToSupportMock,
}));

vi.mock("@/hooks/useOrganizations", () => ({
  useOrganizationQueries: (...args: unknown[]) =>
    mockUseOrganizationQueries(...args),
  useOrganizationMembers: (...args: unknown[]) =>
    mockUseOrganizationMembers(...args),
  useOrganizationMutations: () => ({
    updateOrganization: updateOrganizationMock,
    deleteOrganization: deleteOrganizationMock,
    addMember: addMemberMock,
    changeMemberRole: changeMemberRoleMock,
    transferOrganizationOwnership: transferOrganizationOwnershipMock,
    removeMember: removeMemberMock,
  }),
  resolveOrganizationRole: (member: { role?: string; isOwner?: boolean }) => {
    if (member.role) return member.role;
    return member.isOwner ? "owner" : "member";
  },
}));

vi.mock("@/hooks/useOrganizationBilling", () => ({
  useOrganizationBilling: vi.fn(),
  isPaidPlan: (plan: string) => plan !== "free",
}));

// Stripe-backed invoice hook used by the merged payment-history section; stub
// it empty so these org-tab tests don't reach the action layer.
vi.mock("@/hooks/useInvoiceHistory", () => ({
  useInvoiceHistory: () => ({
    entries: [],
    upcoming: null,
    isLoading: false,
    error: null,
  }),
}));

vi.mock("../organization/OrganizationAuditLog", () => ({
  OrganizationAuditLog: () => <div data-testid="organization-audit-log" />,
}));

vi.mock("../organization/OrganizationMemberRow", () => ({
  OrganizationMemberRow: () => <div data-testid="organization-member-row" />,
}));

function memberLimitPremiumness(upgradePlan: string) {
  return {
    plan: "free",
    enforcementState: "active",
    effectivePlan: "free",
    billingInterval: null,
    source: "free",
    decisionRequired: false,
    gates: [
      {
        gateKey: "maxMembers",
        kind: "limit",
        scope: "organization",
        canAccess: false,
        shouldShowUpsell: true,
        upgradePlan,
        reason: "limit_reached",
        currentValue: 1,
        allowedValue: 1,
      },
    ],
  };
}

describe("OrganizationsTab billing", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    // A successful delete leaves the org gated for the rest of the session.
    useOrganizationDeletionStore.setState({ deletingOrganizationIds: [] });
    addMemberMock.mockResolvedValue({ isPending: false });
    removeMemberMock.mockResolvedValue(undefined);

    mockUseConvexAuth.mockReturnValue({ isAuthenticated: true });
    mockUseFeatureFlagEnabled.mockImplementation(() => true);
    mockUseAuth.mockReturnValue({
      user: { id: "user-1", email: "owner@example.com" },
      signIn: vi.fn(),
    });

    mockUseOrganizationQueries.mockReturnValue({
      sortedOrganizations: [
        {
          _id: "org-1",
          name: "Org One",
          createdBy: "user_1",
          createdAt: 1,
          updatedAt: 1,
          myRole: "owner",
        },
      ],
      isLoading: false,
    });

    mockUseOrganizationMembers.mockReturnValue({
      activeMembers: [
        {
          _id: "member-owner",
          organizationId: "org-1",
          userId: "user-owner",
          email: "owner@example.com",
          role: "owner",
          isOwner: true,
          addedBy: "user-owner",
          addedAt: 1,
          user: { name: "Owner", email: "owner@example.com", imageUrl: "" },
        },
      ],
      pendingMembers: [],
      isLoading: false,
    });
  });

  it("omits credit purchases when the organization has no payment service", () => {
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          billingConfigured: false,
          canManageBilling: false,
        }),
      }),
    );
    render(<OrganizationsTab organizationId="org-1" section="billing" />);
    expect(screen.getByText("Organization usage")).toBeVisible();
    expect(screen.queryByRole("region", { name: "Auto-reload" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Buy Credits" })).toBeNull();
  });

  it.each(["plans", "billing"] as const)(
    "%s keeps billing management without a tax verification card",
    (section) => {
      mockUseOrganizationBilling.mockReturnValue(
        createBillingHookState({
          billingStatus: billingStatusFixture({
            plan: "team",
            hasCustomer: true,
          }),
        }),
      );
      render(<OrganizationsTab organizationId="org-1" section={section} />);
      expect(
        screen.queryByRole("region", { name: "Tax ID verification" }),
      ).toBeNull();
      expect(
        screen.getByRole("button", { name: "Manage billing" }),
      ).toBeInTheDocument();
    },
  );

  it.each(["plans", "billing"] as const)(
    "does not promote local installation on %s in hosted mode",
    (section) => {
      mockUseOrganizationBilling.mockReturnValue(
        createBillingHookState({
          billingStatus: billingStatusFixture({ plan: "free" }),
        }),
      );
      vi.stubEnv("VITE_MCPJAM_HOSTED_MODE", "true");
      try {
        render(<OrganizationsTab organizationId="org-1" section={section} />);
        expect(
          screen.queryByRole("region", { name: "Use Inspector locally" }),
        ).not.toBeInTheDocument();
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );

  it("does not identify an unversioned paid subscription as the offered bundle", () => {
    const catalog = createPlanCatalog();
    catalog.plans.team.catalogPlanId = "team";
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          plan: "team",
          effectivePlan: "team",
          hasCustomer: true,
          billingInterval: "monthly",
        }),
        planCatalog: catalog,
      }),
    );
    render(<OrganizationsTab organizationId="org-1" section="plans" />);
    expect(
      within(screen.getByTestId("current-plan-panel")).getByText(
        /existing subscription terms apply/,
      ),
    ).toBeInTheDocument();
    expect(
      within(getPlanColumn("Team")).getByRole("button", {
        name: "Change plan",
      }),
    ).toBeEnabled();
    expect(screen.getByRole("table")).toHaveClass("table-fixed");
    const [labelHead, ...planHeads] = within(
      screen.getAllByRole("row")[0],
    ).getAllByRole("columnheader");
    expect(planHeads).toHaveLength(offeredPlans(catalog).length);
    expect(new Set(planHeads.map((head) => head.style.width)).size).toBe(1);
    expect(
      [labelHead, ...planHeads].reduce(
        (total, head) => total + parseFloat(head.style.width),
        0,
      ),
    ).toBeCloseTo(100);
    const ssoRow = screen.getByRole("row", { name: /SSO \/ SAML/ });
    expect(within(ssoRow).getAllByRole("cell")[2]).toHaveClass(
      "border-x",
      "border-primary/35",
      "bg-primary/[0.06]",
    );
  });

  it("spans section headers across the whole table when Team is not offered", () => {
    const legacy = createPlanCatalog();
    const catalog = {
      ...legacy,
      plans: {
        free: { ...legacy.plans.free, catalogPlanId: "free" },
        pro: {
          ...legacy.plans.team,
          plan: "pro",
          displayName: "Pro",
          billingModel: "flat",
          catalogPlanId: "pro",
          checkout: { plan: "pro", supportedIntervals: ["monthly", "annual"] },
        },
        enterprise: legacy.plans.enterprise,
      },
    };
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture(),
        planCatalog: catalog,
      }),
    );
    render(<OrganizationsTab organizationId="org-1" section="plans" />);
    const headerCells = within(
      screen.getByRole("row", { name: "Usage" }),
    ).getAllByRole("cell") as HTMLTableCellElement[];
    expect(headerCells).toHaveLength(1);
    expect(headerCells[0].colSpan).toBe(offeredPlans(catalog).length + 1);
  });

  it.each(["upgrade", "downgrade"] as const)(
    "disables %s for a mismatched checkout plan",
    (action) => {
      const catalog = createPlanCatalog();
      const pro = {
        ...catalog.plans.team,
        plan: "pro",
        displayName: "Pro",
        checkout: { plan: "team", supportedIntervals: ["monthly", "annual"] },
      };
      mockUseOrganizationBilling.mockReturnValue(
        createBillingHookState({
          billingStatus: billingStatusFixture({
            plan: action === "upgrade" ? "free" : "team",
            effectivePlan: action === "upgrade" ? "free" : "team",
            hasCustomer: true,
          }),
          planCatalog: { ...catalog, plans: { ...catalog.plans, pro } },
        }),
      );
      render(<OrganizationsTab organizationId="org-1" section="plans" />);
      expect(
        within(getPlanColumn("Pro")).getByRole("button", {
          name: "Unavailable",
        }),
      ).toBeDisabled();
    },
  );

  it("sends a legacy per-seat Team org to support instead of offering plan changes", () => {
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          plan: "team",
          effectivePlan: "team",
          catalogPlanId: "team_v1",
          priceModel: "per_seat",
          billingInterval: "monthly",
          hasCustomer: true,
        }),
        planCatalog: createV2PlanCatalog(),
      }),
    );

    render(<OrganizationsTab organizationId="org-1" section="plans" />);

    // Both columns change the Stripe quantity (N seats -> 1), which the
    // update-confirm flow refuses with billing_plan_change_requires_support.
    // The CTA carries an explanatory tooltip; that must not render it inert.
    const teamColumn = within(getPlanColumn("Team"));
    const teamContact = teamColumn.getByRole("button", { name: "Contact us" });
    expect(teamContact).toBeEnabled();
    expect(teamContact).not.toHaveAttribute("aria-disabled", "true");
    expect(
      teamColumn.queryByRole("button", { name: "Change plan" }),
    ).not.toBeInTheDocument();

    const proColumn = within(getPlanColumn("Pro"));
    const proContact = proColumn.getByRole("button", { name: "Contact us" });
    expect(proContact).toBeEnabled();
    expect(proContact).not.toHaveAttribute("aria-disabled", "true");
    expect(
      proColumn.queryByRole("button", { name: "Downgrade" }),
    ).not.toBeInTheDocument();

    fireEvent.click(teamContact);
    expect(navigateToSupportMock).toHaveBeenCalledTimes(1);
    fireEvent.click(proContact);
    expect(navigateToSupportMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["v2", createV2PlanCatalog, ["Free", "Pro", "Enterprise"]],
    // The v1 catalog names no bundle on its entries and has no Pro column.
    ["v1", createPlanCatalog, ["Free", "Enterprise"]],
  ] as const)(
    "shows a plan set by MCPJam staff as current and sends every other plan to support (%s catalog)",
    (_world, buildCatalog, otherColumns) => {
      mockUseOrganizationBilling.mockReturnValue(
        createBillingHookState({
          billingStatus: billingStatusFixture({
            plan: "free",
            effectivePlan: "team",
            source: "subscription",
            catalogPlanId: "team",
            priceModel: "flat",
            // A cadence left over from an old subscription must not turn the
            // other toggle into an offer.
            billingInterval: "monthly",
            hasCustomer: false,
            staffPlan: { expiresAt: Date.UTC(2027, 0, 1) },
          }),
          planCatalog: buildCatalog(),
        }),
      );

      render(<OrganizationsTab organizationId="org-1" section="plans" />);

      const panel = within(screen.getByTestId("current-plan-panel"));
      expect(panel.getByText("Team")).toBeInTheDocument();
      expect(panel.getByText("Through Dec 31, 2026")).toBeInTheDocument();
      expect(panel.queryByText(/flat monthly rate|per seat\/month/)).toBeNull();
      expect(panel.queryByText(/existing subscription terms/)).toBeNull();
      expect(panel.queryByText("Limited functionality")).toBeNull();
      expect(screen.queryByTestId("free-plan-team-upsell")).toBeNull();

      const card = within(screen.getByTestId("compare-plans-card"));
      const toggle = within(
        card.getByRole("group", { name: "Billing interval" }),
      );
      const expectOnlyTeamIsCurrent = () => {
        expect(
          within(getPlanColumn("Team")).getByRole("button", {
            name: "Current plan",
          }),
        ).toBeDisabled();
        for (const column of otherColumns) {
          expect(
            within(getPlanColumn(column)).getByRole("button", {
              name: "Contact us",
            }),
          ).toBeEnabled();
        }
        for (const label of ["Upgrade", "Downgrade", "Change plan"]) {
          expect(card.queryByRole("button", { name: label })).toBeNull();
        }
      };

      // The toggle opens on the stored cadence.
      expect(toggle.getByRole("radio", { name: "Monthly" })).toBeChecked();
      expectOnlyTeamIsCurrent();

      fireEvent.click(toggle.getByRole("radio", { name: /^Annual/ }));
      expect(toggle.getByRole("radio", { name: /^Annual/ })).toBeChecked();
      expectOnlyTeamIsCurrent();
    },
  );

  it("withdraws an open plan confirmation when a staff plan arrives", async () => {
    // A per-seat org still confirms on Plans, so the dialog can be open.
    const startPlanChange = vi.fn();
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture(),
        startPlanChange,
      }),
    );
    const { rerender } = render(
      <OrganizationsTab organizationId="org-1" section="plans" />,
    );
    fireEvent.click(
      within(getPlanColumn("Team")).getByRole("button", { name: "Upgrade" }),
    );
    await screen.findByRole("dialog", { name: "Confirm your plan" });

    // A CSM sets Team from Backstage while the owner is still deciding.
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          effectivePlan: "team",
          source: "subscription",
          staffPlan: { expiresAt: null },
        }),
        startPlanChange,
      }),
    );
    rerender(<OrganizationsTab organizationId="org-1" section="plans" />);

    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Confirm your plan" }),
      ).toBeNull(),
    );
    expect(startPlanChange).not.toHaveBeenCalled();
  });

  it("still offers self-serve upgrades to a free org whose price model is free", () => {
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          catalogPlanId: "free",
          priceModel: "free",
        }),
        planCatalog: createV2PlanCatalog(),
      }),
    );

    render(<OrganizationsTab organizationId="org-1" section="plans" />);

    // "free" differs from every paid billing model, but a free -> paid move is
    // a fresh checkout, not a Stripe price swap, so the support detour must
    // not swallow the upgrade buttons.
    for (const column of ["Pro", "Team"]) {
      const scope = within(getPlanColumn(column));
      expect(scope.getByRole("button", { name: "Upgrade" })).toBeEnabled();
      expect(
        scope.queryByRole("button", { name: "Contact us" }),
      ).not.toBeInTheDocument();
    }

    const enterpriseContact = within(getPlanColumn("Enterprise")).getByRole(
      "button",
      { name: "Contact us" },
    );
    expect(enterpriseContact).toHaveClass("bg-primary");
    fireEvent.click(enterpriseContact);
    expect(navigateToSupportMock).toHaveBeenCalledOnce();
  });

  it("still offers the Free downgrade to a paid org instead of routing the cancellation to support", () => {
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          plan: "pro",
          effectivePlan: "pro",
          catalogPlanId: "pro",
          priceModel: "flat",
          billingInterval: "monthly",
          hasCustomer: true,
        }),
        planCatalog: createV2PlanCatalog(),
      }),
    );

    render(<OrganizationsTab organizationId="org-1" section="plans" />);

    // Downgrading to Free is the cancellation path, not a price-model change;
    // it must stay self-serve for flat and per-seat orgs alike.
    const freeColumn = within(getPlanColumn("Free"));
    expect(freeColumn.getByRole("button", { name: "Downgrade" })).toBeEnabled();
    expect(
      freeColumn.queryByRole("button", { name: "Contact us" }),
    ).not.toBeInTheDocument();
  });

  it("sends Enterprise owners to Contact us from the Free plan column", () => {
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          plan: "enterprise",
          effectivePlan: "enterprise",
          catalogPlanId: "enterprise",
          priceModel: "contact",
        }),
        planCatalog: createV2PlanCatalog(),
      }),
    );

    render(<OrganizationsTab organizationId="org-1" section="plans" />);

    const freeColumn = within(getPlanColumn("Free"));
    expect(
      freeColumn.queryByRole("button", { name: "Downgrade" }),
    ).not.toBeInTheDocument();
    fireEvent.click(freeColumn.getByRole("button", { name: "Contact us" }));
    expect(navigateToSupportMock).toHaveBeenCalledOnce();
  });

  it("offers the cadence change rather than calling the other cadence current", () => {
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          plan: "pro",
          effectivePlan: "pro",
          catalogPlanId: "pro",
          priceModel: "flat",
          billingInterval: "monthly",
          hasCustomer: true,
        }),
        planCatalog: createV2PlanCatalog(),
      }),
    );

    render(<OrganizationsTab organizationId="org-1" section="plans" />);

    // The table opens on the cadence the org holds.
    expect(
      within(getPlanColumn("Pro")).getByRole("button", {
        name: "Current plan",
      }),
    ).toBeDisabled();

    fireEvent.click(screen.getAllByRole("radio", { name: /^Annual/ })[0]);

    // Pro annual is a different price than the one this org is on, so the
    // column has to offer it rather than claim the org is already there.
    expect(
      within(getPlanColumn("Pro")).getByRole("button", { name: "Change plan" }),
    ).toBeEnabled();
  });

  it("does not call a cadence the bundle does not sell the current plan", () => {
    const base = createV2PlanCatalog();
    const catalog = {
      ...base,
      plans: {
        ...base.plans,
        pro: {
          ...base.plans.pro,
          prices: { monthly: 2900, annual: null },
          checkout: { plan: "pro", supportedIntervals: ["monthly"] },
        },
      },
    };
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          plan: "pro",
          effectivePlan: "pro",
          catalogPlanId: "pro",
          priceModel: "flat",
          billingInterval: "monthly",
          hasCustomer: true,
        }),
        planCatalog: catalog,
      }),
    );

    render(<OrganizationsTab organizationId="org-1" section="plans" />);

    fireEvent.click(screen.getAllByRole("radio", { name: /^Annual/ })[0]);

    const proColumn = within(getPlanColumn("Pro"));
    expect(
      proColumn.getByRole("button", { name: "Unavailable" }),
    ).toBeDisabled();
    expect(
      proColumn.queryByRole("button", { name: "Current plan" }),
    ).not.toBeInTheDocument();
  });

  it.each([true, false])("offers an Annual-only Pro plan alongside a Monthly Team plan (upgrade page: %s)", async (upgradePage) => {
    openUpgradePageMock.mockClear();
    mockUseFeatureFlagEnabled.mockImplementation(
      (key: unknown) => key !== "upgrade-page-enabled" || upgradePage,
    );
    const catalog = createV2PlanCatalog();
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture(),
        planCatalog: {
          ...catalog,
          plans: {
            ...catalog.plans,
            pro: {
              ...catalog.plans.pro,
              prices: { monthly: null, annual: 28800 },
              checkout: { plan: "pro", supportedIntervals: ["annual"] },
            },
          },
        },
      }),
    );
    render(<OrganizationsTab organizationId="org-1" section="plans" />);

    const pro = within(getPlanColumn("Pro"));
    expect(pro.getByText("Billed annually")).toBeInTheDocument();
    expect(
      within(getPlanColumn("Team")).getByText("Billed monthly"),
    ).toBeInTheDocument();
    fireEvent.click(pro.getByRole("button", { name: "Upgrade" }));
    if (upgradePage) {
      await waitFor(() => {
        expect(openUpgradePageMock).toHaveBeenCalledWith(
          expect.stringContaining("/upgrade?plan=pro&interval=annual&"),
        );
      });
    } else {
      const dialog = await screen.findByRole("dialog", {
        name: "Confirm your plan",
      });
      expect(within(dialog).getByTestId("plan-confirm-charge")).toHaveTextContent(
        "$288 per year",
      );
    }
  });

  it("shows loading feedback on a pending Pro upgrade", () => {
    const catalog = createPlanCatalog();
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture(),
        isStartingPlanChange: true,
        pendingPlanChangeTarget: "pro",
        planCatalog: {
          ...catalog,
          plans: {
            ...catalog.plans,
            pro: {
              ...catalog.plans.team,
              plan: "pro",
              displayName: "Pro",
              checkout: {
                plan: "pro",
                supportedIntervals: ["monthly", "annual"],
              },
            },
          },
        },
      }),
    );
    render(<OrganizationsTab organizationId="org-1" section="plans" />);
    expect(
      within(getPlanColumn("Pro")).getByRole("button", { name: "Loading..." }),
    ).toBeDisabled();
  });

  it("renders Pro only from a v2 catalog and opens /upgrade on annual", async () => {
    const { openSpy } = mockReservedBillingTab();
    const legacy = createPlanCatalog();
    const pro = {
      ...legacy.plans.team,
      plan: "pro",
      displayName: "Pro",
      billingModel: "flat",
      catalogPlanId: "pro",
      prices: { monthly: 2900, annual: 28800 },
      includedCredits: { model: "monthly_ledger", flat: 3000 },
      checkout: { plan: "pro", supportedIntervals: ["monthly", "annual"] },
    };
    const startPlanChange = vi
      .fn()
      .mockResolvedValue({ kind: "updated", subscription: { plan: "pro" } });
    const catalog = {
      ...legacy,
      plans: {
        ...legacy.plans,
        free: { ...legacy.plans.free, catalogPlanId: "free" },
        pro,
        team: {
          ...legacy.plans.team,
          catalogPlanId: "team",
          billingModel: "flat",
          prices: { monthly: 24900, annual: 238800 },
        },
      },
    };
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture(),
        planCatalog: catalog,
        startPlanChange,
      }),
    );
    render(<OrganizationsTab organizationId="org-1" section="plans" />);
    const column = within(getPlanColumn("Pro"));
    expect(screen.queryByText("-20%")).not.toBeInTheDocument();
    expect(column.getByText("$29")).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("radio", { name: /^Annual/ })[0]!);
    expect(column.getByText("$24")).toBeInTheDocument();
    expect(column.queryByText("/seat/mo")).not.toBeInTheDocument();
    expect(
      column.queryByText(
        "For individual developers deploying MCP servers in production.",
      ),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("CI/CD Integration")).not.toBeInTheDocument();
    const disclosure = screen.getByRole("button", { name: "SSO / SAML" });
    expect(disclosure).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(disclosure);
    expect(disclosure).toHaveAttribute("aria-expanded", "true");
    expect(
      screen.getByText(
        "Single sign-on connects your workspace to your organization’s identity provider. Availability is shown for each plan.",
      ),
    ).toBeVisible();
    fireEvent.click(disclosure);
    expect(disclosure).toHaveAttribute("aria-expanded", "false");
    expect(
      screen.getByText(
        "Single sign-on connects your workspace to your organization’s identity provider. Availability is shown for each plan.",
      ),
    ).not.toBeVisible();
    const ssoRow = screen.getByRole("row", { name: /SSO \/ SAML/ });
    expect(within(ssoRow).getAllByRole("cell")[3]).toHaveTextContent(
      "Not included",
    );
    // Section headers split their span so the Team column stays unbroken; a
    // miscounted split shows up as a malformed row rather than a failure.
    const usageHeaderCells = within(
      screen.getByRole("row", { name: "Usage" }),
    ).getAllByRole("cell") as HTMLTableCellElement[];
    const plans = offeredPlans(catalog);
    expect(usageHeaderCells).toHaveLength(3);
    expect(usageHeaderCells[0].colSpan).toBe(plans.indexOf("team") + 1);
    expect(usageHeaderCells[1]).not.toHaveAttribute("colspan");
    expect(usageHeaderCells[2].colSpan).toBe(
      plans.length - 1 - plans.indexOf("team"),
    );
    expect(
      within(getPlanColumn("Team")).queryByText("Legacy"),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText("Auth forensics, SIEM reports"),
    ).toBeInTheDocument();
    expect(screen.getByText("3,000").closest("td")).toHaveTextContent(
      "3,000/ mo",
    );
    openUpgradePageMock.mockClear();
    fireEvent.click(column.getByRole("button", { name: "Upgrade" }));
    expect(startPlanChange).not.toHaveBeenCalled();
    expect(openUpgradePageMock).toHaveBeenCalledWith(
      expect.stringContaining("/upgrade?plan=pro&interval=annual"),
    );
    openSpy.mockRestore();
  });

  it("does not auto-checkout a Pro deep link for a legacy catalog", async () => {
    const startPlanChange = vi.fn();
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture(),
        startPlanChange,
      }),
    );
    const consumed = vi.fn();
    renderAutoCheckoutTab({
      checkoutIntent: {
        organizationId: "org-1",
        plan: "pro",
        interval: "annual",
      },
      onCheckoutIntentConsumed: consumed,
    });
    await waitFor(() => expect(consumed).toHaveBeenCalled());
    expect(startPlanChange).not.toHaveBeenCalled();
    expect(screen.queryByText("Pro")).not.toBeInTheDocument();
  });

  it("shows the current plan summary in the billing view", () => {
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          plan: "free",
          stripeCurrentPeriodEnd: 1792022400000,
        }),
      }),
    );

    render(<OrganizationsTab organizationId="org-1" section="billing" />);

    const panel = within(screen.getByTestId("current-plan-panel"));
    expect(
      screen.queryByRole("navigation", {
        name: "Organization settings sections",
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Current plan" }),
    ).toBeInTheDocument();
    expect(panel.getByText("Current")).toBeInTheDocument();
    expect(panel.queryByText("Billing cycle")).not.toBeInTheDocument();
    expect(panel.queryByText("Subscription status")).not.toBeInTheDocument();
    expect(panel.queryByTestId("current-plan-renewal")).not.toBeInTheDocument();
    expect(
      panel.queryByText("No credit card required"),
    ).not.toBeInTheDocument();
  });

  it("reports one privacy-safe billing view impression", async () => {
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          plan: "free",
          effectivePlan: "free",
        }),
      }),
    );

    const view = render(
      <OrganizationsTab organizationId="org-1" section="billing" />,
    );
    view.rerender(
      <OrganizationsTab organizationId="org-1" section="billing" />,
    );

    await waitFor(() => {
      const impressions = trackMock.mock.calls.filter(
        ([event]) => event === "billing_plans_viewed",
      );
      expect(impressions).toHaveLength(1);
      expect(impressions[0]?.[1]).toEqual(
        expect.objectContaining({
          location: "organization_billing",
          organization_id: "org-1",
          source: "billing_page",
          current_plan: "free",
          can_manage_billing: true,
        }),
      );
      expect(impressions[0]?.[1]).not.toHaveProperty("price_cents");
    });
  });

  it("reports one plan-comparison impression from the Plans route", async () => {
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          plan: "free",
          effectivePlan: "free",
          billingInterval: null,
        }),
      }),
    );

    const view = render(
      <OrganizationsTab organizationId="org-1" section="plans" />,
    );
    view.rerender(<OrganizationsTab organizationId="org-1" section="plans" />);
    expect(
      trackMock.mock.calls.filter(([event]) => event === "billing_interval_shown"),
    ).toEqual([
      [
        "billing_interval_shown",
        expect.objectContaining({
          entry_point: "plans_page",
          billing_interval: "monthly",
          can_manage_billing: true,
        }),
      ],
    ]);
    fireEvent.click(
      within(screen.getByTestId("compare-plans-card")).getByRole("radio", {
        name: /Annual/,
      }),
    );
    expect(trackMock).toHaveBeenCalledWith(
      "billing_interval_switched",
      expect.objectContaining({
        entry_point: "plans_page",
        previous_billing_interval: "monthly",
        billing_interval: "annual",
      }),
    );

    await waitFor(() => {
      const impressions = trackMock.mock.calls.filter(
        ([event]) => event === "billing_plans_viewed",
      );
      expect(impressions).toHaveLength(1);
      expect(impressions[0]?.[1]).toEqual(
        expect.objectContaining({
          location: "organization_billing",
          source: "plans_page",
          current_plan: "free",
        }),
      );
    });
  });

  it("shows prices and records the interval once catalog and billing are ready", () => {
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({ isLoadingBilling: true }),
    );
    const view = render(
      <OrganizationsTab organizationId="org-1" section="plans" />,
    );
    expect(
      within(screen.getByTestId("compare-plans-card")).queryByRole("radio"),
    ).not.toBeInTheDocument();
    expect(
      within(screen.getByTestId("compare-plans-card")).queryByRole("table"),
    ).not.toBeInTheDocument();
    expect(trackMock.mock.calls.some(([event]) => event === "billing_interval_shown")).toBe(false);

    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({ billingStatus: billingStatusFixture() }),
    );
    view.rerender(<OrganizationsTab organizationId="org-1" section="plans" />);
    expect(within(screen.getByTestId("compare-plans-card")).getByRole("table")).toBeVisible();
    expect(trackMock).toHaveBeenCalledWith(
      "billing_interval_shown",
      expect.objectContaining({ billing_interval: "monthly" }),
    );
    fireEvent.click(
      within(screen.getByTestId("compare-plans-card")).getByRole("radio", {
        name: /Annual/,
      }),
    );
    expect(trackMock).toHaveBeenCalledWith(
      "billing_interval_switched",
      expect.objectContaining({ billing_interval: "annual" }),
    );
  });

  it("resets paid plan comparison cadence and reports a fresh impression on organization switch", async () => {
    mockUseOrganizationQueries.mockReturnValue({
      sortedOrganizations: [
        {
          _id: "org-1",
          name: "Org One",
          createdBy: "user_1",
          createdAt: 1,
          updatedAt: 1,
          myRole: "owner",
        },
        {
          _id: "org-2",
          name: "Org Two",
          createdBy: "user_2",
          createdAt: 2,
          updatedAt: 2,
          myRole: "owner",
        },
      ],
      isLoading: false,
    });
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          plan: "pro",
          effectivePlan: "pro",
          billingInterval: "monthly",
        }),
      }),
    );

    const view = render(
      <OrganizationsTab organizationId="org-1" section="plans" />,
    );
    await waitFor(() =>
      expect(
        trackMock.mock.calls.filter(
          ([event]) => event === "billing_plans_viewed",
        ),
      ).toHaveLength(1),
    );

    const intervalRadio = (name: RegExp) =>
      within(screen.getByTestId("compare-plans-card")).getByRole("radio", { name });
    expect(intervalRadio(/^Monthly/)).toBeChecked();
    fireEvent.click(intervalRadio(/^Annual/));
    expect(intervalRadio(/^Annual/)).toBeChecked();

    view.rerender(<OrganizationsTab organizationId="org-2" section="plans" />);
    expect(intervalRadio(/^Monthly/)).toBeChecked();
    await waitFor(() =>
      expect(
        trackMock.mock.calls.filter(
          ([event]) => event === "billing_plans_viewed",
        ),
      ).toHaveLength(2),
    );
    expect(trackMock).toHaveBeenCalledWith(
      "billing_interval_shown",
      expect.objectContaining({
        organization_id: "org-2",
        billing_interval: "monthly",
      }),
    );
  });

  it.each(["v1", "v2"] as const)(
    "labels only legacy Team while V2 offers are enabled (subscription %s)",
    (pricingVersion) => {
      const legacy = createPlanCatalog();
      const startPlanChange = vi.fn();
      mockUseOrganizationBilling.mockReturnValue(
        createBillingHookState({
          billingStatus: billingStatusFixture({
            plan: "team",
            effectivePlan: "team",
            source: "subscription",
            pricingVersion,
            catalogPlanId: `team_${pricingVersion}`,
            billingInterval: "monthly",
            hasCustomer: true,
          }),
          planCatalog: {
            ...legacy,
            plans: {
              ...legacy.plans,
              pro: {
                ...legacy.plans.team,
                plan: "pro",
                displayName: "Pro",
                billingModel: "flat",
              },
              team: {
                ...legacy.plans.team,
                catalogPlanId: "team_v2",
                billingModel: "flat",
                prices: { monthly: 24900, annual: 238800 },
              },
            },
          },
          startPlanChange,
        }),
      );
      render(<OrganizationsTab organizationId="org-1" section="billing" />);
      const panel = within(screen.getByTestId("current-plan-panel"));
      if (pricingVersion === "v1") {
        expect(
          panel.getByTestId("current-plan-legacy-badge"),
        ).toHaveTextContent("Legacy");
        expect(
          panel.getByText(
            "Your existing subscription terms apply. View billing details for your price.",
          ),
        ).toBeInTheDocument();
        expect(panel.queryByText(/\$249/)).not.toBeInTheDocument();
      } else {
        expect(
          panel.queryByTestId("current-plan-legacy-badge"),
        ).not.toBeInTheDocument();
        expect(panel.getByText(/\$249 flat monthly rate/)).toBeInTheDocument();
      }
      expect(startPlanChange).not.toHaveBeenCalled();
    },
  );

  it("shows pending seat payment notice in the billing view", async () => {
    const finishSeatPayment = vi
      .fn()
      .mockResolvedValue({ status: "paid", seatQuantity: 4 });
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          plan: "team",
          effectivePlan: "team",
          source: "subscription",
          billingInterval: "monthly",
          subscriptionStatus: "active",
          hasCustomer: true,
          stripePriceId: "price_team_monthly",
        }),
        activeSeatPaymentIntent: {
          _id: "seat-payment-1",
          organizationId: "org-1",
          userId: "user-new",
          email: "new@example.com",
          role: "member",
          source: "workspace",
          status: "pending",
          targetSeatQuantity: null,
          stripeInvoiceId: null,
          createdAt: 1,
          updatedAt: 2,
        },
        finishSeatPayment,
      }),
    );

    render(<OrganizationsTab organizationId="org-1" section="billing" />);

    expect(screen.getByTestId("pending-seat-payment-notice")).toHaveTextContent(
      "Finish payment to add new@example.com",
    );

    fireEvent.click(screen.getByRole("button", { name: "Finish payment" }));
    await waitFor(() =>
      expect(finishSeatPayment).toHaveBeenCalledWith(undefined),
    );
  });

  it("does not report a canceled seat-payment finish as success", async () => {
    const finishSeatPayment = vi.fn().mockResolvedValue({
      status: "noop",
      reason: "seat_payment_canceled",
    });
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          plan: "team",
          effectivePlan: "team",
          source: "subscription",
          billingInterval: "monthly",
          subscriptionStatus: "active",
          hasCustomer: true,
        }),
        activeSeatPaymentIntent: pendingSeatPaymentIntentFixture(),
        finishSeatPayment,
      }),
    );

    render(<OrganizationsTab organizationId="org-1" section="billing" />);
    fireEvent.click(screen.getByRole("button", { name: "Finish payment" }));

    await waitFor(() => expect(finishSeatPayment).toHaveBeenCalled());
    expect(trackMock).not.toHaveBeenCalledWith(
      "billing_action_succeeded",
      expect.objectContaining({ flow: "seat_payment" }),
    );
    expect(trackMock).toHaveBeenCalledWith(
      "billing_flow_failed",
      expect.objectContaining({
        flow: "seat_payment",
        failure_kind: "canceled",
      }),
    );
  });

  const failedSeatPaymentIntentFixture = () => ({
    _id: "seat-payment-failed",
    organizationId: "org-1",
    userId: "user-new",
    email: "stranded@example.com",
    role: "member" as const,
    source: "pending_invite_signup",
    status: "failed" as const,
    needsRetry: true,
    targetSeatQuantity: null,
    stripeInvoiceId: null,
    createdAt: 1,
    updatedAt: 2,
  });

  const pendingSeatPaymentIntentFixture = () => ({
    _id: "seat-payment-pending",
    organizationId: "org-1",
    userId: "user-new",
    email: "new@example.com",
    role: "member" as const,
    source: "pending_invite_signup",
    status: "requires_action" as const,
    targetSeatQuantity: 4,
    stripeInvoiceId: "in_123",
    createdAt: 1,
    updatedAt: 2,
  });

  it("does not claim success when Stripe defers seat cancellation", async () => {
    const cancelSeatPayment = vi.fn().mockResolvedValue({
      voided: false,
      outcome: "deferred",
    });
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          plan: "team",
          effectivePlan: "team",
          source: "subscription",
          billingInterval: "monthly",
          subscriptionStatus: "active",
          hasCustomer: true,
          stripePriceId: "price_team_monthly",
        }),
        activeSeatPaymentIntent: pendingSeatPaymentIntentFixture(),
        cancelSeatPayment,
      }),
    );

    render(<OrganizationsTab organizationId="org-1" section="billing" />);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        errorToastMessage(
          "Stripe could not confirm cancellation yet. The payment is still pending; try again.",
        ),
        { duration: 8000 },
      ),
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(trackMock).toHaveBeenCalledWith(
      "billing_flow_failed",
      expect.objectContaining({
        flow: "seat_payment_cancel",
        failure_kind: "deferred",
      }),
    );
    expect(trackMock).not.toHaveBeenCalledWith(
      "billing_action_succeeded",
      expect.objectContaining({ flow: "seat_payment_cancel" }),
    );
  });

  it("records a failed cancellation when the seat payment wins the race", async () => {
    const cancelSeatPayment = vi.fn().mockResolvedValue({
      voided: false,
      outcome: "paid",
    });
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          plan: "team",
          effectivePlan: "team",
          source: "subscription",
          billingInterval: "monthly",
          subscriptionStatus: "active",
          hasCustomer: true,
          stripePriceId: "price_team_monthly",
        }),
        activeSeatPaymentIntent: pendingSeatPaymentIntentFixture(),
        cancelSeatPayment,
      }),
    );

    render(<OrganizationsTab organizationId="org-1" section="billing" />);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    await waitFor(() => expect(cancelSeatPayment).toHaveBeenCalled());
    expect(trackMock).toHaveBeenCalledWith(
      "billing_flow_failed",
      expect.objectContaining({
        flow: "seat_payment_cancel",
        failure_kind: "already_paid",
      }),
    );
    expect(trackMock).not.toHaveBeenCalledWith(
      "billing_action_succeeded",
      expect.objectContaining({ flow: "seat_payment_cancel" }),
    );
    expect(toast.info).toHaveBeenCalledWith(
      "Payment completed before cancellation; the member was added.",
    );
  });

  // A charge raised automatically when an invitee signs up fails with nobody
  // watching. Before this, terminal charges were invisible to the owner and
  // the invitee stayed stranded — the original bug with a nicer tooltip.
  it("surfaces a failed seat charge with a working retry", async () => {
    const retrySeatPayment = vi
      .fn()
      .mockResolvedValue({ status: "paid", seatQuantity: 4 });
    const finishSeatPayment = vi.fn();
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          plan: "team",
          effectivePlan: "team",
          source: "subscription",
          billingInterval: "monthly",
          subscriptionStatus: "active",
          hasCustomer: true,
          stripePriceId: "price_team_monthly",
        }),
        activeSeatPaymentIntent: {
          _id: "seat-payment-failed",
          organizationId: "org-1",
          userId: "user-new",
          email: "stranded@example.com",
          role: "member",
          source: "pending_invite_signup",
          status: "failed",
          needsRetry: true,
          targetSeatQuantity: null,
          stripeInvoiceId: null,
          createdAt: 1,
          updatedAt: 2,
        },
        finishSeatPayment,
        retrySeatPayment,
      }),
    );

    render(<OrganizationsTab organizationId="org-1" section="billing" />);

    expect(screen.getByTestId("failed-seat-payment-notice")).toHaveTextContent(
      "stranded@example.com",
    );

    fireEvent.click(screen.getByRole("button", { name: "Retry payment" }));
    await waitFor(() => expect(retrySeatPayment).toHaveBeenCalled());
    // Retry reopens the charge as a new attempt first; going straight to
    // finish would be refused, since terminal charges are not revivable there.
    expect(finishSeatPayment).not.toHaveBeenCalled();
  });

  it("disables Retry until declined-invoice cleanup is confirmed", () => {
    const retrySeatPayment = vi.fn();
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          plan: "team",
          effectivePlan: "team",
          source: "subscription",
          billingInterval: "monthly",
          subscriptionStatus: "active",
          hasCustomer: true,
          stripePriceId: "price_team_monthly",
        }),
        activeSeatPaymentIntent: {
          ...failedSeatPaymentIntentFixture(),
          status: "cleanup_pending",
          stripeInvoiceId: "in_declined",
        },
        retrySeatPayment,
      }),
    );

    render(<OrganizationsTab organizationId="org-1" section="billing" />);

    expect(screen.getByText(/Retry will unlock/)).toBeInTheDocument();
    const retryButton = screen.getByRole("button", { name: "Retry payment" });
    expect(retryButton).toBeDisabled();
    expect(screen.getByRole("button", { name: "Remove invite" })).toBeEnabled();
    fireEvent.click(retryButton);
    expect(retrySeatPayment).not.toHaveBeenCalled();
  });

  it("shows an error and no success toast when a retry is rejected", async () => {
    const retrySeatPayment = vi
      .fn()
      .mockRejectedValue(
        new Error("Payment failed. The member was not added."),
      );
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          plan: "team",
          effectivePlan: "team",
          source: "subscription",
          billingInterval: "monthly",
          subscriptionStatus: "active",
          hasCustomer: true,
          stripePriceId: "price_team_monthly",
        }),
        activeSeatPaymentIntent: failedSeatPaymentIntentFixture(),
        retrySeatPayment,
      }),
    );

    render(<OrganizationsTab organizationId="org-1" section="billing" />);
    fireEvent.click(screen.getByRole("button", { name: "Retry payment" }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        errorToastMessage("Payment failed. The member was not added."),
        { duration: 8000 },
      ),
    );
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("reports a retry canceled by the competing cancellation without a generic retry error", async () => {
    const retrySeatPayment = vi.fn().mockResolvedValue({
      status: "noop",
      reason: "seat_payment_canceled",
    });
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          plan: "team",
          effectivePlan: "team",
          source: "subscription",
          billingInterval: "monthly",
          subscriptionStatus: "active",
          hasCustomer: true,
          stripePriceId: "price_team_monthly",
        }),
        activeSeatPaymentIntent: failedSeatPaymentIntentFixture(),
        retrySeatPayment,
      }),
    );

    render(<OrganizationsTab organizationId="org-1" section="billing" />);
    fireEvent.click(screen.getByRole("button", { name: "Retry payment" }));

    await waitFor(() => expect(retrySeatPayment).toHaveBeenCalled());
    expect(trackMock).toHaveBeenCalledWith(
      "billing_flow_failed",
      expect.objectContaining({
        flow: "seat_payment_retry",
        failure_kind: "canceled",
      }),
    );
    expect(toast.error).toHaveBeenCalledWith(
      errorToastMessage(
        "This seat payment was canceled. Add the member again to restart payment.",
      ),
      { duration: 8000 },
    );
    expect(toast.error).not.toHaveBeenCalledWith(
      errorToastMessage(
        "This seat payment can no longer be retried. Try adding the member again.",
      ),
      { duration: 8000 },
    );
  });

  it.each([
    ["plans", "plans_page", "organization_billing"],
    ["members", "members_page", "organization_members"],
  ] as const)(
    "attributes seat-payment retries from the %s surface",
    async (section, source, location) => {
      const retrySeatPayment = vi
        .fn()
        .mockResolvedValue({ status: "paid", seatQuantity: 4 });
      mockUseOrganizationBilling.mockReturnValue(
        createBillingHookState({
          billingStatus: billingStatusFixture({
            plan: "team",
            effectivePlan: "team",
            source: "subscription",
            billingInterval: "monthly",
            subscriptionStatus: "active",
            hasCustomer: true,
            stripePriceId: "price_team_monthly",
          }),
          activeSeatPaymentIntent: failedSeatPaymentIntentFixture(),
          retrySeatPayment,
        }),
      );

      render(<OrganizationsTab organizationId="org-1" section={section} />);
      fireEvent.click(screen.getByRole("button", { name: "Retry payment" }));

      await waitFor(() => expect(retrySeatPayment).toHaveBeenCalled());
      expect(trackMock).toHaveBeenCalledWith(
        "billing_flow_started",
        expect.objectContaining({
          flow: "seat_payment_retry",
          source,
          location,
        }),
      );
      expect(trackMock).toHaveBeenCalledWith(
        "billing_action_succeeded",
        expect.objectContaining({
          flow: "seat_payment_retry",
          source,
          location,
          outcome: "paid",
        }),
      );
    },
  );

  it("shows an error when the charge can no longer be retried", async () => {
    // retrySeatPayment resolves undefined when the cancel-version guard trips
    // or the backend has nothing retryable left. Silence here would leave the
    // owner thinking it worked.
    const retrySeatPayment = vi.fn().mockResolvedValue(undefined);
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          plan: "team",
          effectivePlan: "team",
          source: "subscription",
          billingInterval: "monthly",
          subscriptionStatus: "active",
          hasCustomer: true,
          stripePriceId: "price_team_monthly",
        }),
        activeSeatPaymentIntent: failedSeatPaymentIntentFixture(),
        retrySeatPayment,
      }),
    );

    render(<OrganizationsTab organizationId="org-1" section="billing" />);
    fireEvent.click(screen.getByRole("button", { name: "Retry payment" }));

    await waitFor(() => expect(retrySeatPayment).toHaveBeenCalled());
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(
      errorToastMessage(
        "This seat payment can no longer be retried. Try adding the member again.",
      ),
      { duration: 8000 },
    );
    expect(trackMock).not.toHaveBeenCalledWith(
      "billing_action_succeeded",
      expect.objectContaining({ flow: "seat_payment_retry" }),
    );
    expect(trackMock).toHaveBeenCalledWith(
      "billing_flow_failed",
      expect.objectContaining({
        flow: "seat_payment_retry",
        failure_kind: "no_payment_pending",
      }),
    );
  });

  it("keeps Remove invite available while a retry is in flight", () => {
    // Cancelling mid-retry stays possible on purpose — the owner may be stuck
    // in a 3DS modal that never resolves and needs a way out. Safety comes
    // from retrySeatPayment's cancel-version guard, which refuses to reopen
    // payment on a charge that was cancelled underneath it, not from taking
    // the escape hatch away.
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          plan: "team",
          effectivePlan: "team",
          source: "subscription",
          billingInterval: "monthly",
          subscriptionStatus: "active",
          hasCustomer: true,
          stripePriceId: "price_team_monthly",
        }),
        activeSeatPaymentIntent: failedSeatPaymentIntentFixture(),
        isFinishingSeatPayment: true,
      }),
    );

    render(<OrganizationsTab organizationId="org-1" section="billing" />);

    expect(screen.getByRole("button", { name: "Remove invite" })).toBeEnabled();
  });

  it("Remove invite removes the invite instead of cancelling a dead charge", async () => {
    // cancelSeatPayment returns immediately for anything not still active, so
    // routing this path through it left everything untouched but claimed
    // success.
    const cancelSeatPayment = vi.fn();
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          plan: "team",
          effectivePlan: "team",
          source: "subscription",
          billingInterval: "monthly",
          subscriptionStatus: "active",
          hasCustomer: true,
          stripePriceId: "price_team_monthly",
        }),
        activeSeatPaymentIntent: failedSeatPaymentIntentFixture(),
        cancelSeatPayment,
      }),
    );

    render(<OrganizationsTab organizationId="org-1" section="billing" />);
    fireEvent.click(screen.getByRole("button", { name: "Remove invite" }));

    await waitFor(() =>
      expect(removeMemberMock).toHaveBeenCalledWith({
        organizationId: "org-1",
        email: "stranded@example.com",
      }),
    );
    expect(cancelSeatPayment).not.toHaveBeenCalled();
  });

  it("ignores repeated Remove invite clicks", async () => {
    // Without a guard a second removeMember finds no row and reports "Member
    // not found" on top of the first one's success. This covers the guard as a
    // whole; it cannot tell the disabled button apart from the ref, since
    // fireEvent flushes the state update between clicks.
    let resolveRemoval: () => void = () => {};
    removeMemberMock.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveRemoval = () => resolve();
        }),
    );
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          plan: "team",
          effectivePlan: "team",
          source: "subscription",
          billingInterval: "monthly",
          subscriptionStatus: "active",
          hasCustomer: true,
          stripePriceId: "price_team_monthly",
        }),
        activeSeatPaymentIntent: failedSeatPaymentIntentFixture(),
      }),
    );

    render(<OrganizationsTab organizationId="org-1" section="billing" />);
    const button = screen.getByRole("button", { name: "Remove invite" });
    fireEvent.click(button);
    fireEvent.click(button);
    fireEvent.click(button);

    await waitFor(() => expect(removeMemberMock).toHaveBeenCalledTimes(1));
    await act(async () => {
      resolveRemoval();
    });
  });

  it("surfaces an error when removing the invite fails", async () => {
    removeMemberMock.mockRejectedValue(new Error("Member not found"));
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          plan: "team",
          effectivePlan: "team",
          source: "subscription",
          billingInterval: "monthly",
          subscriptionStatus: "active",
          hasCustomer: true,
          stripePriceId: "price_team_monthly",
        }),
        activeSeatPaymentIntent: failedSeatPaymentIntentFixture(),
      }),
    );

    render(<OrganizationsTab organizationId="org-1" section="billing" />);
    fireEvent.click(screen.getByRole("button", { name: "Remove invite" }));

    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(toast.success).not.toHaveBeenCalled();

    // The guard released, so a corrected retry is still possible.
    removeMemberMock.mockResolvedValue(undefined);
    fireEvent.click(screen.getByRole("button", { name: "Remove invite" }));
    await waitFor(() => expect(removeMemberMock).toHaveBeenCalledTimes(2));
  });

  it("billing view hides Manage billing for non-owners and shows owner-only copy", () => {
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          plan: "team",
          effectivePlan: "team",
          billingInterval: "monthly",
          subscriptionStatus: "active",
          hasCustomer: true,
          stripeCurrentPeriodEnd: 1_705_000_000_000,
          stripePriceId: "price_team",
          canManageBilling: false,
          isOwner: false,
        }),
      }),
    );

    render(<OrganizationsTab organizationId="org-1" section="billing" />);

    expect(screen.queryByRole("button", { name: "Manage billing" })).toBeNull();
    expect(
      screen.getByText("Only organization owners can manage billing."),
    ).toBeInTheDocument();
  });

  it("keeps a Free card deadline-free when stale cancellation state remains", () => {
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          hasCustomer: true,
          stripeCancelAtPeriodEnd: true,
          stripeCancelAt: Date.parse("2026-09-26T12:00:00.000Z"),
          stripeCurrentPeriodEnd: Date.parse("2026-09-26T12:00:00.000Z"),
        }),
      }),
    );

    render(<OrganizationsTab organizationId="org-1" section="billing" />);

    const panel = within(screen.getByTestId("current-plan-panel"));
    expect(panel.getByText("Free")).toBeInTheDocument();
    expect(panel.getByText("Limited functionality")).toBeInTheDocument();
    expect(panel.queryByTestId("current-plan-non-renewing-badge")).toBeNull();
    expect(panel.queryByTestId("current-plan-scheduled-cancel")).toBeNull();
    expect(panel.queryByText(/Service ends|Will not renew|Sep 26/)).toBeNull();
  });

  describe("subscription notice applicability", () => {
    const deadline = Date.parse("2026-12-26T12:00:00.000Z");
    const staleFields = {
      hasCustomer: true,
      subscriptionStatus: "past_due",
      billingInterval: "annual",
      stripeCurrentPeriodEnd: deadline,
      stripeCancelAt: deadline,
      stripeScheduledPlan: "team",
      stripeScheduledBillingInterval: "monthly",
      stripeScheduledEffectiveAt: deadline,
      canCancelScheduledBillingChange: true,
      paymentState: "past_due",
      paymentGraceEndsAt: deadline,
    } as const;

    it.each([
      { name: "Free", plan: "free", effectivePlan: "free", source: "free" },
      {
        name: "Free with paid limits",
        plan: "free",
        effectivePlan: "team",
        source: "subscription",
      },
      {
        name: "starter trial",
        plan: "free",
        effectivePlan: "team",
        source: "trial",
      },
      {
        name: "expired trial",
        plan: "free",
        effectivePlan: "free",
        source: "free",
        trialStatus: "expired",
      },
      {
        name: "simulation",
        plan: "team",
        effectivePlan: "pro",
        source: "simulation",
      },
      {
        name: "trial with historical paid plan",
        plan: "team",
        effectivePlan: "team",
        source: "trial",
      },
    ] as const)("hides stale subscription notices for $name", (state) => {
      for (const stripeCancelAtPeriodEnd of [true, false]) {
        const billingStatus = billingStatusFixture({
          ...staleFields,
          ...state,
          stripeCancelAtPeriodEnd,
        });
        mockUseOrganizationBilling.mockReturnValue(
          createBillingHookState({ billingStatus }),
        );
        const view = render(
          <OrganizationsTab organizationId="org-1" section="billing" />,
        );
        const panel = within(screen.getByTestId("current-plan-panel"));
        expect(
          panel.queryByTestId("current-plan-non-renewing-badge"),
        ).toBeNull();
        expect(panel.queryByTestId("current-plan-scheduled-cancel")).toBeNull();
        expect(panel.queryByTestId("current-plan-scheduled-change")).toBeNull();
        expect(panel.queryByTestId("current-plan-past-due-banner")).toBeNull();
        expect(
          panel.queryByTestId("current-plan-subscription-notice"),
        ).toBeNull();
        expect(
          panel.queryByText(
            /Service ends|Will not renew|Payment failed|Renews|Changes|Dec 26/,
          ),
        ).toBeNull();
        expect(
          panel.queryByRole("button", {
            name: /Manage billing|Change to|Keep .* plan|Update payment method/,
          }),
        ).toBeNull();
        expect(
          getCurrentPlanRenewalLine(
            billingStatus,
            "period",
            "cancel",
            "schedule",
          ),
        ).toBe("No active subscription");
        if (state.source === "trial") {
          expect(panel.getByTestId("current-plan-renewal")).toHaveTextContent(
            "Trial ends",
          );
        }
        view.unmount();
      }
    });

    it.each([null, Date.parse("2026-09-26T12:00:00.000Z"), deadline])(
      "hides Free cancellation with missing, past or future date %s",
      (date) => {
        mockUseOrganizationBilling.mockReturnValue(
          createBillingHookState({
            billingStatus: billingStatusFixture({
              ...staleFields,
              stripeCancelAtPeriodEnd: true,
              stripeCancelAt: date,
              stripeCurrentPeriodEnd: date,
            }),
          }),
        );
        render(<OrganizationsTab organizationId="org-1" section="billing" />);
        const panel = within(screen.getByTestId("current-plan-panel"));
        expect(panel.getByText("Free")).toBeInTheDocument();
        expect(panel.getByText("Limited functionality")).toBeInTheDocument();
        expect(panel.queryByTestId("current-plan-renewal")).toBeNull();
        expect(
          panel.queryByText(/Service ends|Will not renew|access ends/),
        ).toBeNull();
      },
    );

    it.each(["team", "free"] as const)(
      "keeps paid notices when effective limits are %s, including non-owners",
      (effectivePlan) => {
        for (const isOwner of [true, false]) {
          for (const notice of ["cancel", "schedule", "grace"] as const) {
            const billingStatus = billingStatusFixture({
              ...staleFields,
              plan: "team",
              effectivePlan,
              source: effectivePlan === "free" ? "free" : "subscription",
              isOwner,
              canManageBilling: isOwner,
              stripeCancelAtPeriodEnd: notice === "cancel",
              stripeScheduledPlan: notice === "schedule" ? "team" : null,
              paymentState: notice === "grace" ? "past_due" : "ok",
            });
            mockUseOrganizationBilling.mockReturnValue(
              createBillingHookState({ billingStatus }),
            );
            const view = render(
              <OrganizationsTab organizationId="org-1" section="billing" />,
            );
            const panel = within(screen.getByTestId("current-plan-panel"));
            expect(
              panel.getByTestId(
                notice === "cancel"
                  ? "current-plan-scheduled-cancel"
                  : notice === "schedule"
                    ? "current-plan-scheduled-change"
                    : "current-plan-past-due-banner",
              ),
            ).toHaveTextContent("Dec 26, 2026");
            expect(panel.getByTestId("current-plan-renewal")).toHaveTextContent(
              notice === "cancel"
                ? "Cancels"
                : notice === "schedule"
                  ? "Changes"
                  : "Payment failed",
            );
            expect(
              panel.queryByRole("button", { name: "Manage billing" }) != null,
            ).toBe(isOwner);
            if (notice === "grace") {
              expect(
                panel.queryByRole("button", {
                  name: "Update payment method",
                }) != null,
              ).toBe(isOwner);
            }
            view.unmount();
          }
        }
      },
    );

    it("shows the billing loading state before mounting the current-plan panel (smoke)", () => {
      mockUseOrganizationBilling.mockReturnValue(
        createBillingHookState({
          billingStatus: billingStatusFixture({
            ...staleFields,
            stripeCancelAtPeriodEnd: true,
          }),
          isLoadingBilling: true,
        }),
      );
      render(<OrganizationsTab organizationId="org-1" section="billing" />);
      expect(
        screen.getByText("Loading billing details..."),
      ).toBeInTheDocument();
      expect(screen.queryByTestId("current-plan-panel")).toBeNull();
    });

    it.each(["error", "catalog loading"])(
      "does not leak deadlines while %s",
      (state) => {
        mockUseOrganizationBilling.mockReturnValue(
          createBillingHookState({
            billingStatus: billingStatusFixture({
              ...staleFields,
              stripeCancelAtPeriodEnd: true,
            }),
            isLoadingPlanCatalog: state === "catalog loading",
            error: state === "error" ? "Billing unavailable" : null,
          }),
        );
        render(<OrganizationsTab organizationId="org-1" section="billing" />);
        expect(
          screen.queryByText(/Service ends|Will not renew|access ends|Dec 26/),
        ).toBeNull();
        if (state === "error")
          expect(screen.getByText("Billing unavailable")).toBeInTheDocument();
      },
    );

    it("does not mark a simulation downgrade as a scheduled subscription cancellation", () => {
      mockUseOrganizationBilling.mockReturnValue(
        createBillingHookState({
          billingStatus: billingStatusFixture({
            ...staleFields,
            plan: "team",
            source: "simulation",
            stripeCancelAtPeriodEnd: true,
          }),
        }),
      );
      render(<OrganizationsTab organizationId="org-1" section="plans" />);
      expect(
        within(getPlanColumn("Free")).queryByRole("button", {
          name: /Free plan starts/,
        }),
      ).toBeNull();
      expect(
        within(getPlanColumn("Team")).queryByRole("button", {
          name: /Current plan ends/,
        }),
      ).toBeNull();
    });

    it("updates notices across paid to Free and back without remounting", () => {
      const paid = billingStatusFixture({
        ...staleFields,
        plan: "team",
        effectivePlan: "team",
        stripeCancelAtPeriodEnd: true,
      });
      mockUseOrganizationBilling.mockReturnValue(
        createBillingHookState({ billingStatus: paid }),
      );
      const view = render(
        <OrganizationsTab organizationId="org-1" section="billing" />,
      );
      expect(
        screen.getByTestId("current-plan-scheduled-cancel"),
      ).toBeInTheDocument();
      mockUseOrganizationBilling.mockReturnValue(
        createBillingHookState({
          billingStatus: {
            ...paid,
            plan: "free",
            effectivePlan: "free",
            source: "free",
          },
        }),
      );
      view.rerender(
        <OrganizationsTab organizationId="org-1" section="billing" />,
      );
      expect(screen.queryByTestId("current-plan-scheduled-cancel")).toBeNull();
      expect(screen.queryByTestId("current-plan-past-due-banner")).toBeNull();
      mockUseOrganizationBilling.mockReturnValue(
        createBillingHookState({ billingStatus: paid }),
      );
      view.rerender(
        <OrganizationsTab organizationId="org-1" section="billing" />,
      );
      expect(
        screen.getByTestId("current-plan-scheduled-cancel"),
      ).toBeInTheDocument();
    });
  });

  it("shows scheduled cancellation state instead of renewal copy for non-renewing subscriptions", () => {
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          plan: "team",
          effectivePlan: "team",
          source: "subscription",
          billingInterval: "monthly",
          subscriptionStatus: "active",
          hasCustomer: true,
          stripeCancelAtPeriodEnd: true,
          stripeCancelAt: Date.parse("2026-05-01T12:00:00.000Z"),
          stripeCanceledAt: Date.parse("2026-03-31T12:00:00.000Z"),
          stripeCurrentPeriodEnd: Date.parse("2026-05-01T12:00:00.000Z"),
          stripePriceId: "price_team",
        }),
      }),
    );

    render(<OrganizationsTab organizationId="org-1" section="billing" />);

    expect(screen.getByTestId("current-plan-renewal")).toHaveTextContent(
      "Cancels May 1, 2026",
    );
    expect(
      screen.getByTestId("current-plan-non-renewing-badge"),
    ).toHaveTextContent("Will not renew");
    expect(
      screen.getByTestId("current-plan-scheduled-cancel"),
    ).toHaveTextContent("Service ends May 1, 2026. Will not renew.");
    expect(screen.queryByText(/Renews /)).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Change to annual" }),
    ).not.toBeInTheDocument();
  });

  it("labels the current paid plan 'Ends <date>' and Free 'Starts <date>' once a return to Free is scheduled", () => {
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          plan: "team",
          effectivePlan: "team",
          billingInterval: "monthly",
          subscriptionStatus: "active",
          hasCustomer: true,
          stripeCancelAtPeriodEnd: true,
          stripeCancelAt: Date.parse("2026-05-01T12:00:00.000Z"),
          stripeCurrentPeriodEnd: Date.parse("2026-05-01T12:00:00.000Z"),
          stripePriceId: "price_team",
        }),
      }),
    );

    render(<OrganizationsTab organizationId="org-1" section="plans" />);

    const ending = within(getPlanColumn("Team")).getByRole("button", {
      name: "Current plan ends on May 1, 2026",
    });
    expect(ending).toHaveAttribute("aria-disabled", "true");
    expect(ending).toHaveTextContent("Ends May 1, 2026");

    const startingFree = within(getPlanColumn("Free")).getByRole("button", {
      name: "Free plan starts on May 1, 2026",
    });
    expect(startingFree).toHaveAttribute("aria-disabled", "true");
    expect(startingFree).toHaveTextContent("Starts May 1, 2026");
    expect(
      within(getPlanColumn("Free")).queryByRole("button", {
        name: "Downgrade",
      }),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("radio", { name: /Annual/i }));

    const annualEnding = within(getPlanColumn("Team")).getByRole("button", {
      name: "Current plan ends on May 1, 2026",
    });
    expect(annualEnding).toHaveAttribute("aria-disabled", "true");
    expect(annualEnding).toHaveTextContent("Ends May 1, 2026");
    expect(
      within(getPlanColumn("Team")).queryByRole("button", {
        name: "Change plan",
      }),
    ).not.toBeInTheDocument();
  });

  it("shows 'First charge' copy while the subscription is trialing", () => {
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          plan: "team",
          effectivePlan: "team",
          billingInterval: "monthly",
          subscriptionStatus: "trialing",
          source: "subscription",
          hasCustomer: true,
          stripeCurrentPeriodEnd: Date.parse("2026-05-19T12:00:00.000Z"),
          stripePriceId: "price_team_monthly",
        }),
      }),
    );

    render(<OrganizationsTab organizationId="org-1" section="billing" />);

    expect(screen.getByTestId("current-plan-renewal")).toHaveTextContent(
      "First charge May 19, 2026",
    );
    expect(screen.queryByText(/Renews /)).not.toBeInTheDocument();
  });

  it("does not show stale billing-updating copy once plan and interval are resolved", () => {
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          plan: "team",
          effectivePlan: "team",
          billingInterval: "annual",
          subscriptionStatus: "active",
          hasCustomer: true,
          stripeCurrentPeriodEnd: Date.parse("2027-03-31T00:00:00.000Z"),
          stripePriceId: "price_team_annual",
        }),
      }),
    );

    render(<OrganizationsTab organizationId="org-1" section="billing" />);

    const panel = within(screen.getByTestId("current-plan-panel"));
    expect(
      panel.getByText("$30 per seat/month, billed annually"),
    ).toBeInTheDocument();
    expect(
      panel.queryByText("Billing details are updating…"),
    ).not.toBeInTheDocument();
  });

  it("shows a scheduled interval change and offers a same-tier reversal CTA", () => {
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          plan: "team",
          effectivePlan: "team",
          billingInterval: "annual",
          subscriptionStatus: "active",
          hasCustomer: true,
          stripeCurrentPeriodEnd: Date.parse("2027-03-31T12:00:00.000Z"),
          stripePriceId: "price_team_annual",
          stripeScheduledPlan: "team",
          stripeScheduledBillingInterval: "monthly",
          stripeScheduledPriceId: "price_team_monthly",
          stripeScheduledEffectiveAt: Date.parse("2027-04-01T12:00:00.000Z"),
          canCancelScheduledBillingChange: true,
        }),
      }),
    );

    render(<OrganizationsTab organizationId="org-1" section="billing" />);

    expect(screen.getByTestId("current-plan-renewal")).toHaveTextContent(
      "Changes Apr 1, 2027",
    );
    expect(
      screen.getByTestId("current-plan-scheduled-change"),
    ).toHaveTextContent("Monthly billing starts Apr 1, 2027.");
    expect(
      screen.queryByRole("button", { name: "Change to monthly" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Keep Team annual plan" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Manage billing" }),
    ).toBeInTheDocument();
  });

  it.each(["team", "pro"] as const)(
    "cancels a scheduled %s cadence change",
    async (plan) => {
      const name = plan === "team" ? "Team" : "Pro";
      const cancelScheduledBillingChange = vi.fn();
      const hookState = createBillingHookState({
        billingStatus: billingStatusFixture({
          plan,
          effectivePlan: plan,
          billingInterval: "annual",
          subscriptionStatus: "active",
          hasCustomer: true,
          stripeCurrentPeriodEnd: Date.parse("2027-03-31T12:00:00.000Z"),
          stripePriceId: "price_team_annual",
          stripeScheduledPlan: plan,
          stripeScheduledBillingInterval: "monthly",
          stripeScheduledPriceId: "price_team_monthly",
          stripeScheduledEffectiveAt: Date.parse("2027-04-01T12:00:00.000Z"),
          canCancelScheduledBillingChange: true,
        }),
        cancelScheduledBillingChange:
          cancelScheduledBillingChange.mockImplementation(async () => {
            hookState.billingStatus = billingStatusFixture({
              plan,
              effectivePlan: plan,
              billingInterval: "annual",
              subscriptionStatus: "active",
              hasCustomer: true,
              stripeCurrentPeriodEnd: Date.parse("2027-03-31T12:00:00.000Z"),
              stripePriceId: "price_team_annual",
            });
            return {
              plan,
              billingInterval: "annual",
            };
          }),
      });
      mockUseOrganizationBilling.mockImplementation(() => hookState);

      const view = render(
        <OrganizationsTab organizationId="org-1" section="billing" />,
      );

      fireEvent.click(
        screen.getByRole("button", { name: `Keep ${name} annual plan` }),
      );

      expect(
        screen.getByRole("heading", { name: `Keep ${name} annual plan?` }),
      ).toBeInTheDocument();
      expect(
        screen.getByText(
          `This cancels the pending switch to monthly billing on Apr 1, 2027. ${name} annual remains active.`,
        ),
      ).toBeInTheDocument();

      fireEvent.click(
        within(screen.getByRole("alertdialog")).getByRole("button", {
          name: `Keep ${name} annual plan`,
        }),
      );

      await waitFor(() => {
        expect(cancelScheduledBillingChange).toHaveBeenCalledTimes(1);
      });
      expect(toast.success).toHaveBeenCalledWith(
        `Scheduled billing change canceled. ${name} annual remains active.`,
      );

      view.rerender(
        <OrganizationsTab organizationId="org-1" section="billing" />,
      );

      expect(
        screen.queryByTestId("current-plan-scheduled-change"),
      ).not.toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Change to monthly" }),
      ).toBeInTheDocument();
    },
  );

  it("shows trial messaging without paid Team pricing copy for active trials", () => {
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          plan: "free",
          effectivePlan: "team",
          source: "trial",
          trialStatus: "active",
          trialPlan: "team",
          trialStartedAt: Date.parse("2026-04-01T00:00:00.000Z"),
          trialEndsAt: Date.parse("2026-04-08T00:00:00.000Z"),
        }),
      }),
    );

    render(<OrganizationsTab organizationId="org-1" section="billing" />);

    const panel = within(screen.getByTestId("current-plan-panel"));
    expect(panel.getByText("Team Trial")).toBeInTheDocument();
    expect(
      panel.getByText("7-day trial · no active subscription yet"),
    ).toBeInTheDocument();
    expect(screen.getByTestId("current-plan-renewal")).toHaveTextContent(
      "Trial ends",
    );
    expect(
      panel.queryByText(/flat monthly rate|per seat\/month/i),
    ).not.toBeInTheDocument();
  });

  it("shows simulated effective plans with an explicit simulation banner", () => {
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          plan: "free",
          effectivePlan: "team",
          source: "simulation",
        }),
      }),
    );

    render(<OrganizationsTab organizationId="org-1" section="billing" />);

    const panel = within(screen.getByTestId("current-plan-panel"));
    expect(panel.getByText("Team")).toBeInTheDocument();
    expect(
      panel.getByText(
        "Simulation active. Limits and access use Team, while billing remains on Free.",
      ),
    ).toBeInTheDocument();
    expect(
      panel.getByText("Simulation active · billing changes are not applied"),
    ).toBeInTheDocument();
  });

  it("shows the billing subview summary and plan cards", () => {
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          plan: "team",
          effectivePlan: "team",
          billingInterval: "monthly",
          subscriptionStatus: "active",
          hasCustomer: true,
          stripeCurrentPeriodEnd: 1_705_000_000_000,
          stripePriceId: "price_123",
        }),
      }),
    );

    render(<OrganizationsTab organizationId="org-1" section="plans" />);

    expect(screen.getByText("Plan options")).toBeInTheDocument();
    expect(screen.getAllByText("Current plan").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Team").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Team").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Enterprise").length).toBeGreaterThan(0);
  });

  it("disables billing actions for admins while keeping the page visible", () => {
    mockUseOrganizationMembers.mockReturnValue({
      activeMembers: [
        {
          _id: "member-owner",
          organizationId: "org-1",
          userId: "user-owner",
          email: "owner@example.com",
          role: "owner",
          isOwner: true,
          addedBy: "user-owner",
          addedAt: 1,
          user: {
            name: "Olive Owner",
            email: "owner@example.com",
            imageUrl: "",
          },
        },
        {
          _id: "member-user",
          organizationId: "org-1",
          userId: "user-admin",
          email: "admin@example.com",
          role: "admin",
          isOwner: false,
          addedBy: "user-owner",
          addedAt: 1,
          user: {
            name: "Admin",
            email: "admin@example.com",
            imageUrl: "",
          },
        },
      ],
      pendingMembers: [],
      isLoading: false,
    });
    mockUseAuth.mockReturnValue({
      user: { email: "admin@example.com" },
      signIn: vi.fn(),
    });
    mockUseOrganizationQueries.mockReturnValue({
      sortedOrganizations: [
        {
          _id: "org-1",
          name: "Org One",
          createdBy: "user_1",
          createdAt: 1,
          updatedAt: 1,
          myRole: "admin",
        },
      ],
      isLoading: false,
    });

    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          canManageBilling: false,
          isOwner: false,
        }),
      }),
    );

    render(<OrganizationsTab organizationId="org-1" section="plans" />);

    expect(
      screen.getByText(
        "Only organization owners can manage billing changes. Admins can review plan details here.",
      ),
    ).toBeInTheDocument();
    for (const button of screen.getAllByRole("button", {
      name: "Upgrade",
    })) {
      expect(button).toBeDisabled();
    }
    expect(screen.getByRole("button", { name: "Contact us" })).toBeEnabled();

    const request = screen.getByRole("link", { name: "Request upgrade" });
    const href = request.getAttribute("href") ?? "";
    expect(href.startsWith("mailto:owner@example.com?")).toBe(true);
    expect(decodeURIComponent(href)).toContain(
      "Upgrade request: MCPJam Team plan for Org One",
    );
    fireEvent.click(request);
    expect(trackMock).toHaveBeenCalledWith(
      "plan_limit_upgrade_requested",
      expect.objectContaining({
        location: "org_plans",
        origin: "plans",
        recipient_count: 1,
      }),
    );
  });

  it("shows non-owner billing copy when an admin invite hits the member limit", async () => {
    mockUseOrganizationMembers.mockReturnValue({
      activeMembers: [
        {
          _id: "member-user",
          organizationId: "org-1",
          userId: "user-admin",
          email: "admin@example.com",
          role: "admin",
          isOwner: false,
          addedBy: "user-owner",
          addedAt: 1,
          user: {
            name: "Admin",
            email: "admin@example.com",
            imageUrl: "",
          },
        },
      ],
      pendingMembers: [],
      isLoading: false,
    });
    mockUseAuth.mockReturnValue({
      user: { email: "admin@example.com" },
      signIn: vi.fn(),
    });
    mockUseOrganizationQueries.mockReturnValue({
      sortedOrganizations: [
        {
          _id: "org-1",
          name: "Org One",
          createdBy: "user_1",
          createdAt: 1,
          updatedAt: 1,
          myRole: "admin",
        },
      ],
      isLoading: false,
    });
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          canManageBilling: false,
          isOwner: false,
        }),
      }),
    );
    addMemberMock.mockRejectedValue(
      new Error(
        JSON.stringify({
          code: "billing_limit_reached",
          limit: "maxMembers",
          allowedValue: 3,
        }),
      ),
    );

    render(<OrganizationsTab organizationId="org-1" section="members" />);

    fireEvent.change(screen.getByPlaceholderText("Email address"), {
      target: { value: "new-user@example.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Invite" }));

    await waitFor(() => {
      expect(addMemberMock).toHaveBeenCalledWith({
        organizationId: "org-1",
        email: "new-user@example.com",
      });
    });
    expect(toast.error).toHaveBeenCalledWith(
      errorToastMessage(
        "This organization has reached its member limit (3). Ask an organization owner to upgrade.",
      ),
      { duration: 8000 },
    );
  });

  it("shows an inline upgrade upsell when member invites are denied by billing", () => {
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          plan: "free",
          effectivePlan: "free",
          canManageBilling: true,
        }),
        organizationPremiumness: {
          plan: "free",
          enforcementState: "active",
          effectivePlan: "free",
          billingInterval: null,
          source: "free",
          decisionRequired: false,
          gates: [
            {
              gateKey: "maxMembers",
              kind: "limit",
              scope: "organization",
              canAccess: false,
              shouldShowUpsell: true,
              upgradePlan: "team",
              reason: "limit_reached",
              currentValue: 1,
              allowedValue: 1,
            },
          ],
        },
      }),
    );

    render(<OrganizationsTab organizationId="org-1" section="members" />);

    fireEvent.change(screen.getByPlaceholderText("Email address"), {
      target: { value: "new-user@example.com" },
    });

    expect(screen.getByTestId("member-limit-upsell")).toBeInTheDocument();
    expect(
      screen.getByText(
        "This organization has reached its member limit (1). Upgrade to add more members.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Upgrade to Team" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Invite" })).toBeDisabled();
  });

  it.each([
    ["pro", "/upgrade?plan=pro"],
    ["team", "/upgrade?plan=team"],
  ])("sends the member-limit %s upsell to /upgrade", (plan, href) => {
    openUpgradePageMock.mockClear();
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          plan: "free",
          effectivePlan: "free",
          canManageBilling: true,
        }),
        organizationPremiumness: memberLimitPremiumness(plan),
      }),
    );
    render(<OrganizationsTab organizationId="org-1" section="members" />);
    fireEvent.change(screen.getByPlaceholderText("Email address"), {
      target: { value: "new-user@example.com" },
    });
    fireEvent.click(
      within(screen.getByTestId("member-limit-upsell")).getByRole("button"),
    );
    expect(openUpgradePageMock).toHaveBeenCalledWith(
      expect.stringContaining(href),
    );
  });

  it("sends an Enterprise member-limit upsell to Billing", () => {
    openUpgradePageMock.mockClear();
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          plan: "team",
          effectivePlan: "team",
          canManageBilling: true,
        }),
        organizationPremiumness: memberLimitPremiumness("enterprise"),
      }),
    );
    render(<OrganizationsTab organizationId="org-1" section="members" />);
    fireEvent.change(screen.getByPlaceholderText("Email address"), {
      target: { value: "new-user@example.com" },
    });
    fireEvent.click(
      within(screen.getByTestId("member-limit-upsell")).getByRole("button", {
        name: "Upgrade to Enterprise",
      }),
    );
    expect(openUpgradePageMock).not.toHaveBeenCalled();
  });

  it("shows inline owner-directed copy when member invites are denied for non-owners", () => {
    mockUseOrganizationMembers.mockReturnValue({
      activeMembers: [
        {
          _id: "member-user",
          organizationId: "org-1",
          userId: "user-admin",
          email: "admin@example.com",
          role: "admin",
          isOwner: false,
          addedBy: "user-owner",
          addedAt: 1,
          user: {
            name: "Admin",
            email: "admin@example.com",
            imageUrl: "",
          },
        },
      ],
      pendingMembers: [],
      isLoading: false,
    });
    mockUseAuth.mockReturnValue({
      user: { email: "admin@example.com" },
      signIn: vi.fn(),
    });
    mockUseOrganizationQueries.mockReturnValue({
      sortedOrganizations: [
        {
          _id: "org-1",
          name: "Org One",
          createdBy: "user_1",
          createdAt: 1,
          updatedAt: 1,
          myRole: "admin",
        },
      ],
      isLoading: false,
    });
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          plan: "free",
          effectivePlan: "free",
          canManageBilling: false,
          isOwner: false,
        }),
        organizationPremiumness: {
          plan: "free",
          enforcementState: "active",
          effectivePlan: "free",
          billingInterval: null,
          source: "free",
          decisionRequired: false,
          gates: [
            {
              gateKey: "maxMembers",
              kind: "limit",
              scope: "organization",
              canAccess: false,
              shouldShowUpsell: true,
              upgradePlan: "team",
              reason: "limit_reached",
              currentValue: 1,
              allowedValue: 1,
            },
          ],
        },
      }),
    );

    render(<OrganizationsTab organizationId="org-1" section="members" />);

    expect(screen.getByTestId("member-limit-upsell")).toBeInTheDocument();
    expect(
      screen.getByText("Ask an organization owner to review billing options."),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Upgrade to Team" }),
    ).not.toBeInTheDocument();
  });

  it("shows Team as a purchasable upgrade", () => {
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          plan: "free",
          effectivePlan: "free",
          source: "free",
        }),
      }),
    );

    render(<OrganizationsTab organizationId="org-1" section="billing" />);

    expect(screen.queryByText("Coming soon")).not.toBeInTheDocument();
    // Since #2629 a free-plan org sees a dedicated Team upsell card (with its
    // own Upgrade CTA) in addition to the comparison-table column, so an
    // unscoped count is now 2. Scope to the upsell card and assert it offers
    // the purchase affordance — that's what this test is about.
    const upsell = within(screen.getByTestId("free-plan-team-upsell"));
    expect(upsell.getByRole("button", { name: "Upgrade" })).toBeInTheDocument();
  });

  it("tracks a single Plans switch from the Free plan Team offer", () => {
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({ billingStatus: billingStatusFixture() }),
    );
    render(<OrganizationsTab organizationId="org-1" section="plans" />);
    const offer = within(screen.getByTestId("free-plan-team-upsell"));
    fireEvent.click(offer.getByRole("radio", { name: /^Annual/ }));
    expect(
      trackMock.mock.calls.filter(([event]) => event === "billing_interval_switched"),
    ).toEqual([
      [
        "billing_interval_switched",
        expect.objectContaining({
          entry_point: "plans_page",
          previous_billing_interval: "monthly",
          billing_interval: "annual",
        }),
      ],
    ]);
  });

  it("updates pricing when the billing interval toggle changes", () => {
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture(),
      }),
    );

    render(<OrganizationsTab organizationId="org-1" section="billing" />);

    // The free-plan Team upsell card (#2629) and the comparison table each
    // render a price + interval toggle backed by the same `billingInterval`
    // state, so global queries are now ambiguous. Drive and assert through the
    // upsell card's own toggle.
    const upsell = within(screen.getByTestId("free-plan-team-upsell"));
    expect(upsell.getByText(/\$38/)).toBeInTheDocument();
    fireEvent.click(upsell.getByRole("radio", { name: /^Annual/ }));
    expect(upsell.getByText(/\$30/)).toBeInTheDocument();
    fireEvent.click(upsell.getByRole("radio", { name: /^Monthly$/ }));
    expect(upsell.getByText(/\$38/)).toBeInTheDocument();
  });

  it("marks the selected interval in the compare-table toggle and advertises the annual discount", () => {
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture(),
      }),
    );

    render(<OrganizationsTab organizationId="org-1" section="plans" />);

    const toggle = within(
      within(screen.getByTestId("compare-plans-card")).getByRole("group", {
        name: "Billing interval",
      }),
    );
    const annual = toggle.getByRole("radio", { name: /^Annual/ });
    const monthly = toggle.getByRole("radio", { name: "Monthly" });
    expect(monthly).toBeChecked();
    expect(annual).not.toBeChecked();
    // The legacy Team prices imply a 21% annual discount.
    expect(toggle.getByText("Save 21%")).toBeInTheDocument();
    fireEvent.click(monthly);
    expect(annual).toBeChecked();
    fireEvent.click(monthly);
    expect(annual).not.toBeChecked();
    expect(monthly).toBeChecked();
  });

  it("remembers the interval selected in confirmation after reopening Plans", async () => {
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({ billingStatus: billingStatusFixture() }),
    );
    const view = render(
      <OrganizationsTab organizationId="org-1" section="plans" />,
    );
    fireEvent.click(
      within(getPlanColumn("Team")).getByRole("button", { name: "Upgrade" }),
    );
    const confirm = await screen.findByRole("dialog");
    expect(confirm).toHaveTextContent(/monthly/i);
    fireEvent.click(within(confirm).getByRole("radio", { name: /^Annual/ }));
    view.unmount();

    render(<OrganizationsTab organizationId="org-1" section="plans" />);
    expect(
      within(screen.getByTestId("compare-plans-card")).getByRole("radio", {
        name: /^Annual/,
      }),
    ).toBeChecked();
  });

  it.each([true, false])("applies a deep-linked interval to confirmation without saving it as a choice (upgrade page: %s)", async (upgradePage) => {
    openUpgradePageMock.mockClear();
    mockUseFeatureFlagEnabled.mockImplementation(
      (key: unknown) => key !== "upgrade-page-enabled" || upgradePage,
    );
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({ billingStatus: billingStatusFixture() }),
    );
    const view = render(
      <OrganizationsTab organizationId="org-1" section="plans" />,
    );
    fireEvent.click(
      within(screen.getByTestId("compare-plans-card")).getByRole("radio", {
        name: /^Annual/,
      }),
    );
    view.unmount();

    const linked = renderAutoCheckoutTab({
      checkoutIntent: { organizationId: "org-1", plan: "team", interval: "monthly" },
    });
    if (upgradePage) {
      await waitFor(() => {
        expect(openUpgradePageMock).toHaveBeenCalledWith(
          expect.stringContaining("/upgrade?plan=team&interval=monthly&"),
        );
      });
    } else {
      const dialog = await screen.findByRole("dialog", {
        name: "Confirm your plan",
      });
      expect(within(dialog).getByRole("radio", { name: /Monthly/ })).toBeChecked();
    }
    linked.unmount();

    render(<OrganizationsTab organizationId="org-1" section="plans" />);
    expect(
      within(screen.getByTestId("compare-plans-card")).getByRole("radio", {
        name: /^Annual/,
      }),
    ).toBeChecked();
  });

  it("shows deferred billing copy for active trials with enough time remaining", () => {
    const now = Date.now();
    const trialEndsAt = now + 10 * 24 * 60 * 60 * 1000;
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          plan: "free",
          effectivePlan: "team",
          source: "trial",
          trialStatus: "active",
          trialPlan: "team",
          trialStartedAt: now - 24 * 60 * 60 * 1000,
          trialEndsAt,
          deferredTrialBillingStartsAt: trialEndsAt,
          trialDaysRemaining: 10,
        }),
      }),
    );

    render(<OrganizationsTab organizationId="org-1" section="plans" />);

    expect(
      screen.getAllByText(/\$0 today\. First bill charged in advance on /)
        .length,
    ).toBeGreaterThanOrEqual(1);
  });

  it("hides deferred billing copy when the backend does not return deferred billing eligibility", () => {
    const now = Date.now();
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          plan: "free",
          effectivePlan: "team",
          source: "trial",
          trialStatus: "active",
          trialPlan: "team",
          trialStartedAt: now - 24 * 60 * 60 * 1000,
          trialEndsAt: now + 36 * 60 * 60 * 1000,
          trialDaysRemaining: 2,
        }),
      }),
    );

    render(<OrganizationsTab organizationId="org-1" section="billing" />);

    expect(screen.queryByText(/\$0 today/)).not.toBeInTheDocument();
  });

  it("hides deferred billing copy when upgrade actions are disabled", () => {
    const now = Date.now();
    const trialEndsAt = now + 10 * 24 * 60 * 60 * 1000;
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          plan: "free",
          effectivePlan: "team",
          source: "trial",
          trialStatus: "active",
          trialPlan: "team",
          trialStartedAt: now - 24 * 60 * 60 * 1000,
          trialEndsAt,
          deferredTrialBillingStartsAt: trialEndsAt,
          trialDaysRemaining: 10,
          canManageBilling: false,
          isOwner: false,
        }),
      }),
    );

    render(<OrganizationsTab organizationId="org-1" section="billing" />);

    expect(screen.queryByText(/\$0 today/)).not.toBeInTheDocument();
  });

  it("hides deferred billing copy when there is no active trial", () => {
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture(),
      }),
    );

    render(<OrganizationsTab organizationId="org-1" section="billing" />);

    expect(screen.queryByText(/\$0 today/)).not.toBeInTheDocument();
  });

  it("starts checkout for Team from the billing subview", async () => {
    const startPlanChange = vi.fn().mockResolvedValue({
      kind: "checkout",
      checkoutUrl: "https://stripe.test/checkout",
    });
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture(),
        startPlanChange,
      }),
    );

    const { openSpy, reservedTab } = mockReservedBillingTab();

    render(<OrganizationsTab organizationId="org-1" section="billing" />);

    const upgradeButtons = screen.getAllByRole("button", { name: "Upgrade" });
    fireEvent.click(upgradeButtons[0]!);
    fireEvent.click(await screen.findByTestId("plan-confirm-cta"));

    await waitFor(() => {
      expect(startPlanChange).toHaveBeenCalledWith(
        expect.stringContaining(
          "/organizations/org-1/billing?plan_checkout_target=team_monthly",
        ),
        "team",
        "monthly",
        { confirmPaidPlanChange: true },
      );
    });
    expect(screen.queryByText("Upgrade to Team?")).not.toBeInTheDocument();
    expect(openSpy).toHaveBeenCalledWith("", "_blank");
    expect(reservedTab.location.href).toBe("https://stripe.test/checkout");
    openSpy.mockRestore();
  });

  it("opens Stripe in the system browser from Electron without reserving a blank popup", async () => {
    const startPlanChange = vi.fn().mockResolvedValue({
      kind: "checkout",
      checkoutUrl: "https://stripe.test/checkout",
    });
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture(),
        startPlanChange,
      }),
    );
    const previousIsElectron = window.isElectron;
    const previousElectronAPI = window.electronAPI;
    const openExternal = vi.fn().mockResolvedValue(undefined);
    const openSpy = vi.spyOn(window, "open");
    Object.defineProperty(window, "isElectron", {
      configurable: true,
      value: true,
    });
    Object.defineProperty(window, "electronAPI", {
      configurable: true,
      value: { app: { openExternal } },
    });

    try {
      render(<OrganizationsTab organizationId="org-1" section="billing" />);
      fireEvent.click(screen.getAllByRole("button", { name: "Upgrade" })[0]!);
      fireEvent.click(await screen.findByTestId("plan-confirm-cta"));

      await waitFor(() =>
        expect(openExternal).toHaveBeenCalledWith(
          "https://stripe.test/checkout",
        ),
      );
      expect(openSpy).not.toHaveBeenCalled();
      expect(trackMock).toHaveBeenCalledWith(
        "billing_handoff_succeeded",
        expect.objectContaining({
          flow: "plan_change",
          outcome: "checkout_handoff",
        }),
      );
      expect(trackMock).not.toHaveBeenCalledWith(
        "billing_flow_failed",
        expect.objectContaining({ flow: "plan_change" }),
      );
    } finally {
      openSpy.mockRestore();
      Object.defineProperty(window, "isElectron", {
        configurable: true,
        value: previousIsElectron,
      });
      Object.defineProperty(window, "electronAPI", {
        configurable: true,
        value: previousElectronAPI,
      });
    }
  });

  it("records failure instead of success when the checkout popup is blocked", async () => {
    const startPlanChange = vi.fn().mockResolvedValue({
      kind: "checkout",
      checkoutUrl: "https://stripe.test/checkout",
    });
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture(),
        startPlanChange,
      }),
    );
    const openSpy = vi.spyOn(window, "open").mockReturnValue(null);

    render(<OrganizationsTab organizationId="org-1" section="billing" />);
    fireEvent.click(screen.getAllByRole("button", { name: "Upgrade" })[0]!);
    fireEvent.click(await screen.findByTestId("plan-confirm-cta"));

    await waitFor(() => expect(startPlanChange).toHaveBeenCalled());
    expect(trackMock).toHaveBeenCalledWith(
      "billing_flow_failed",
      expect.objectContaining({
        flow: "plan_change",
        failure_kind: "popup_blocked",
      }),
    );
    expect(trackMock).not.toHaveBeenCalledWith(
      "billing_handoff_succeeded",
      expect.objectContaining({
        flow: "plan_change",
        outcome: "checkout_handoff",
      }),
    );
    openSpy.mockRestore();
  });

  it.each([
    {
      name: "billing portal",
      buttonName: "Manage billing",
      flow: "manage_billing",
      openBilling: "portal" as const,
    },
    {
      name: "interval-change portal",
      buttonName: "Change to annual",
      flow: "change_interval",
      openBilling: "interval" as const,
    },
  ])(
    "classifies a blocked $name as popup_blocked",
    async ({ buttonName, flow, openBilling }) => {
      const openPortal = vi
        .fn()
        .mockResolvedValue("https://stripe.test/portal");
      const openIntervalChangePortal = vi
        .fn()
        .mockResolvedValue("https://stripe.test/portal/interval");
      mockUseOrganizationBilling.mockReturnValue(
        createBillingHookState({
          billingStatus: billingStatusFixture({
            plan: "team",
            effectivePlan: "team",
            billingInterval: "monthly",
            subscriptionStatus: "active",
            hasCustomer: true,
            stripePriceId: "price_team_monthly",
          }),
          openPortal,
          openIntervalChangePortal,
        }),
      );
      const openSpy = vi.spyOn(window, "open").mockReturnValue(null);

      render(<OrganizationsTab organizationId="org-1" section="plans" />);
      fireEvent.click(screen.getByRole("button", { name: buttonName }));

      const expectedCall =
        openBilling === "portal" ? openPortal : openIntervalChangePortal;
      await waitFor(() => expect(expectedCall).toHaveBeenCalled());
      if (openBilling === "interval") {
        expect(openIntervalChangePortal).toHaveBeenCalledWith(
          expect.stringContaining("plan_checkout_target=team_annual"),
          "annual",
        );
      }
      expect(trackMock).toHaveBeenCalledWith(
        "billing_flow_failed",
        expect.objectContaining({ flow, failure_kind: "popup_blocked" }),
      );
      openSpy.mockRestore();
    },
  );

  it("classifies a blocked cancellation portal as popup_blocked", async () => {
    const openCancellationPortal = vi
      .fn()
      .mockResolvedValue("https://stripe.test/portal/cancel");
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          plan: "team",
          effectivePlan: "team",
          billingInterval: "annual",
          subscriptionStatus: "active",
          hasCustomer: true,
          stripePriceId: "price_team_annual",
        }),
        openCancellationPortal,
      }),
    );
    const openSpy = vi.spyOn(window, "open").mockReturnValue(null);

    render(<OrganizationsTab organizationId="org-1" section="plans" />);
    fireEvent.click(
      within(getPlanColumn("Free")).getByRole("button", {
        name: "Downgrade",
      }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Open cancellation flow" }),
    );

    await waitFor(() => expect(openCancellationPortal).toHaveBeenCalled());
    expect(trackMock).toHaveBeenCalledWith(
      "billing_flow_failed",
      expect.objectContaining({
        flow: "cancel_subscription",
        failure_kind: "popup_blocked",
        error_code: "billing_popup_blocked",
      }),
    );
    openSpy.mockRestore();
  });

  it("includes error_code on billing_flow_failed when cancellation is rejected", async () => {
    const refusalMessage =
      "Your plan is already set to cancel on Nov 22, 2026. Refresh the page to see your current status.";
    const openCancellationPortal = vi.fn().mockRejectedValue(
      new ConvexError({
        code: "billing_cancellation_already_scheduled",
        message: refusalMessage,
      }),
    );
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          plan: "pro",
          effectivePlan: "pro",
          billingInterval: "monthly",
          subscriptionStatus: "active",
          hasCustomer: true,
          stripePriceId: "price_pro_monthly",
        }),
        openCancellationPortal,
      }),
    );

    render(<OrganizationsTab organizationId="org-1" section="plans" />);
    fireEvent.click(
      within(getPlanColumn("Free")).getByRole("button", {
        name: "Downgrade",
      }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Open cancellation flow" }),
    );

    await waitFor(() => expect(openCancellationPortal).toHaveBeenCalled());
    expect(trackMock).toHaveBeenCalledWith(
      "billing_flow_failed",
      expect.objectContaining({
        flow: "cancel_subscription",
        failure_kind: "request_failed",
        current_plan: "pro",
        target_plan: "free",
        error_code: "billing_cancellation_already_scheduled",
      }),
    );
    expect(toast.error).toHaveBeenCalledWith(
      errorToastMessage(refusalMessage),
      { duration: 8000 },
    );
  });

  it("disables self-serve compare-table actions while a plan change is in flight", () => {
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture(),
        isStartingPlanChange: true,
        pendingPlanChangeTarget: "team",
      }),
    );

    render(<OrganizationsTab organizationId="org-1" section="plans" />);

    // While the change is in flight, the Team column's CTA is disabled.
    // Production renders either "Upgrade" or "Loading..." depending on which
    // tier is in-flight; both should be disabled regardless.
    const teamButtons = within(getPlanColumn("Team")).getAllByRole("button");
    expect(teamButtons.length).toBeGreaterThan(0);
    for (const button of teamButtons) {
      expect(button).toBeDisabled();
    }
  });

  it("clears the plan CTA spinner after a page translator rewrites its label", () => {
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture(),
        isStartingPlanChange: true,
        pendingPlanChangeTarget: "team",
      }),
    );

    const { rerender } = render(
      <OrganizationsTab organizationId="org-1" section="plans" />,
    );

    const pendingButton = within(getPlanColumn("Team")).getByRole("button", {
      name: /Loading/,
    });
    translateTextNodes(pendingButton);

    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({ billingStatus: billingStatusFixture() }),
    );

    // The spinner's label sits next to an icon, so React deletes it as its own
    // text node. While the translator holds that node inside a `<font>`, the
    // deletion used to throw NotFoundError from `removeChild`.
    rerender(<OrganizationsTab organizationId="org-1" section="plans" />);

    expect(
      within(getPlanColumn("Team")).getByRole("button", { name: "Upgrade" }),
    ).toBeInTheDocument();
  });

  it("opens the dedicated cancellation flow when downgrading from a paid plan to Free", async () => {
    const startPlanChange = vi.fn();
    const openPortal = vi.fn().mockResolvedValue("https://stripe.test/portal");
    const openCancellationPortal = vi
      .fn()
      .mockResolvedValue("https://stripe.test/portal/cancel");
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          plan: "team",
          effectivePlan: "team",
          billingInterval: "annual",
          subscriptionStatus: "active",
          hasCustomer: true,
          stripeCurrentPeriodEnd: Date.parse("2027-04-01T12:00:00.000Z"),
          stripePriceId: "price_team_annual",
        }),
        startPlanChange,
        openPortal,
        openCancellationPortal,
      }),
    );

    const { openSpy, reservedTab } = mockReservedBillingTab();

    render(<OrganizationsTab organizationId="org-1" section="plans" />);

    fireEvent.click(
      within(getPlanColumn("Free")).getByRole("button", {
        name: "Downgrade",
      }),
    );

    expect(screen.getByText("Return to Free at renewal?")).toBeInTheDocument();
    expect(
      screen.getByText(/This cancellation takes effect at renewal, not now\./),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Team annual remains active until Apr 1, 2027/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/the organization returns to Free/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/you can't change your billing interval/),
    ).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", { name: "Open cancellation flow" }),
    );

    await waitFor(() => {
      expect(openCancellationPortal).toHaveBeenCalledWith(
        expect.stringContaining("/organizations/org-1/billing"),
      );
    });
    expect(startPlanChange).not.toHaveBeenCalled();
    expect(openPortal).not.toHaveBeenCalled();
    expect(openSpy).toHaveBeenCalledWith("", "_blank");
    expect(reservedTab.location.href).toBe("https://stripe.test/portal/cancel");

    openSpy.mockRestore();
  });

  it("confirms a paid-to-paid downgrade before changing the plan", async () => {
    const startPlanChange = vi
      .fn()
      .mockResolvedValue({ kind: "scheduled", subscription: { plan: "pro" } });
    const legacy = createPlanCatalog();
    const catalog = {
      ...legacy,
      plans: {
        ...legacy.plans,
        free: { ...legacy.plans.free, catalogPlanId: "free" },
        pro: {
          ...legacy.plans.team,
          plan: "pro",
          displayName: "Pro",
          billingModel: "flat",
          catalogPlanId: "pro",
          prices: { monthly: 2900, annual: 28800 },
          checkout: { plan: "pro", supportedIntervals: ["monthly", "annual"] },
        },
        team: {
          ...legacy.plans.team,
          catalogPlanId: "team",
          billingModel: "flat",
        },
      },
    };
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          plan: "team",
          effectivePlan: "team",
          catalogPlanId: "team",
          priceModel: "flat",
          billingInterval: "annual",
          subscriptionStatus: "active",
          hasCustomer: true,
          stripeCurrentPeriodEnd: Date.parse("2027-04-01T12:00:00.000Z"),
        }),
        planCatalog: catalog,
        startPlanChange,
      }),
    );

    render(
      <MemoryRouter
        initialEntries={["/organizations/org-1/plans?billing_from=sidebar_credits"]}
      >
        <OrganizationsTab organizationId="org-1" section="plans" />
      </MemoryRouter>,
    );
    fireEvent.click(
      within(getPlanColumn("Pro")).getByRole("button", { name: "Downgrade" }),
    );

    // The click alone must not move the subscription.
    expect(startPlanChange).not.toHaveBeenCalled();
    expect(screen.getByText("Downgrade to Pro?")).toBeInTheDocument();
    expect(
      screen.getByText(/Pro annual begins Apr 1, 2027/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Unused credits don't roll over/),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Schedule downgrade" }));

    await waitFor(() => {
      expect(startPlanChange).toHaveBeenCalledWith(
        expect.stringContaining("/organizations/org-1/billing"),
        "pro",
        "annual",
        { confirmPaidPlanChange: true },
      );
    });
    expect(toast.success).toHaveBeenCalledWith(
      "Plan change scheduled for renewal.",
    );
    expect(trackMock).toHaveBeenCalledWith(
      "billing_flow_started",
      expect.objectContaining({ entry_point: "sidebar_credits" }),
    );
  });

  it("shows the refusal sentence, not the Convex payload, when a plan change is refused", async () => {
    // Convex sets `.message` to the stringified payload and puts the real
    // object on `.data`, so reading `.message` toasts JSON with the code in it.
    const refusal = new ConvexError({
      code: "billing_plan_change_requires_support",
      message:
        "Moving between a per-seat plan and a flat plan is handled by support. Contact us and we will switch you over.",
      currentCatalogPlanId: "team_v1",
      requestedCatalogPlanId: "pro",
    });
    const startPlanChange = vi.fn().mockRejectedValue(refusal);
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture(),
        startPlanChange,
      }),
    );

    render(<OrganizationsTab organizationId="org-1" section="plans" />);

    fireEvent.click(
      within(getPlanColumn("Team")).getByRole("button", { name: "Upgrade" }),
    );
    fireEvent.click(await screen.findByTestId("plan-confirm-cta"));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        errorToastMessage(
          "Moving between a per-seat plan and a flat plan is handled by support. Contact us and we will switch you over.",
        ),
        { duration: 8000 },
      ),
    );
    const toasted = vi
      .mocked(toast.error)
      .mock.calls.map(
        ([node]) => (node as { props?: { text?: string } })?.props?.text ?? "",
      )
      .join(" ");
    expect(toasted).not.toContain("billing_plan_change_requires_support");
  });

  it("keeps the Plans referrer and selected interval through /upgrade", () => {
    openUpgradePageMock.mockClear();
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          plan: "free",
          effectivePlan: "free",
          catalogPlanId: "free",
          priceModel: "free",
          billingInterval: null,
        }),
        planCatalog: createV2PlanCatalog(),
      }),
    );
    render(
      <MemoryRouter initialEntries={["/organizations/org-1/plans?billing_from=sidebar_credits"]}>
        <OrganizationsTab organizationId="org-1" section="plans" />
      </MemoryRouter>,
    );
    fireEvent.click(
      within(screen.getByTestId("compare-plans-card")).getByRole("radio", { name: /Annual/ }),
    );
    fireEvent.click(
      within(getPlanColumn("Team")).getByRole("button", { name: "Upgrade" }),
    );
    expect(openUpgradePageMock).toHaveBeenCalledWith(
      expect.stringContaining("/upgrade?plan=team&interval=annual&source=sidebar_credits"),
    );
    expect(trackMock).not.toHaveBeenCalledWith(
      "billing_handoff_succeeded",
      expect.anything(),
    );
  });

  describe("with the upgrade-page flag off", () => {
    beforeEach(() => {
      openUpgradePageMock.mockClear();
      mockUseFeatureFlagEnabled.mockImplementation(
        (key: unknown) => key !== "upgrade-page-enabled",
      );
    });

    it("opens the plan confirmation for a billing deep link instead of checking out", async () => {
      const startPlanChange = vi.fn().mockResolvedValue({
        kind: "checkout",
        checkoutUrl: "https://stripe.test/checkout",
      });
      mockUseOrganizationBilling.mockReturnValue(
        createBillingHookState({
          billingStatus: billingStatusFixture(),
          startPlanChange,
        }),
      );

      const { openSpy, reservedTab } = mockReservedBillingTab();
      const navigateBillingInSameTab = vi.fn();
      const onCheckoutIntentConsumed = vi.fn();

      renderAutoCheckoutTab({
        onCheckoutIntentConsumed,
        navigateBillingInSameTab,
      });

      const dialog = await screen.findByRole("dialog", {
        name: "Confirm your plan",
      });
      expect(within(dialog).getByText("Team")).toBeInTheDocument();
      expect(within(dialog).getByRole("radio", { name: /Annual/ })).toBeChecked();
      await waitFor(() => {
        expect(onCheckoutIntentConsumed).toHaveBeenCalled();
      });
      expect(startPlanChange).not.toHaveBeenCalled();
      expect(navigateBillingInSameTab).not.toHaveBeenCalled();
      expect(openSpy).not.toHaveBeenCalled();
      fireEvent.click(within(dialog).getByRole("radio", { name: /Monthly/ }));
      expect(trackMock).toHaveBeenCalledWith(
        "plans_upgrade_confirm_interval_selected",
        expect.objectContaining({
          entry_point: "pricing_deep_link",
          previous_billing_interval: "annual",
          billing_interval: "monthly",
        }),
      );
      await waitFor(() => {
        expect(
          screen.queryByTestId("billing-deep-link-redirect"),
        ).not.toBeInTheDocument();
      });

      fireEvent.click(within(dialog).getByTestId("plan-confirm-cta"));
      await waitFor(() => {
        expect(startPlanChange).toHaveBeenCalledWith(
          expect.stringContaining("/organizations/org-1/billing"),
          "team",
          "monthly",
          { confirmPaidPlanChange: true },
        );
      });
      expect(trackMock).toHaveBeenCalledWith(
        "billing_handoff_succeeded",
        expect.objectContaining({
          entry_point: "pricing_deep_link",
          billing_interval: "monthly",
          outcome: "checkout_handoff",
        }),
      );
      expect(openSpy).toHaveBeenCalledWith("", "_blank");
      expect(reservedTab.location.href).toBe("https://stripe.test/checkout");
      openSpy.mockRestore();
    });

    it("confirms a billing deep link here, as before /upgrade", async () => {
      mockUseOrganizationBilling.mockReturnValue(
        createBillingHookState({ billingStatus: billingStatusFixture() }),
      );
      renderAutoCheckoutTab({ onCheckoutIntentConsumed: vi.fn() });
      const dialog = await screen.findByRole("dialog", {
        name: "Confirm your plan",
      });
      expect(within(dialog).getByText("Team")).toBeInTheDocument();
      expect(openUpgradePageMock).not.toHaveBeenCalled();
    });

    it("confirms a plan column's upgrade here", async () => {
      mockUseOrganizationBilling.mockReturnValue(
        createBillingHookState({
          billingStatus: billingStatusFixture({
            catalogPlanId: "free",
            priceModel: "free" as const,
          }),
          planCatalog: createV2PlanCatalog(),
        }),
      );
      render(<OrganizationsTab organizationId="org-1" section="plans" />);
      fireEvent.click(
        within(getPlanColumn("Team")).getByRole("button", { name: "Upgrade" }),
      );
      await screen.findByRole("dialog", { name: "Confirm your plan" });
      expect(openUpgradePageMock).not.toHaveBeenCalled();
    });
  });

  it("sends a billing deep link to /upgrade instead of checking out", async () => {
    openUpgradePageMock.mockClear();
    const startPlanChange = vi.fn();
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture(),
        startPlanChange,
      }),
    );
    const onCheckoutIntentConsumed = vi.fn();

    renderAutoCheckoutTab({ onCheckoutIntentConsumed });

    await waitFor(() => {
      expect(openUpgradePageMock).toHaveBeenCalledWith(
        "/upgrade?plan=team&interval=annual&source=pricing_page&org=org-1&return=%2Forganizations%2Forg-1%2Fbilling",
      );
    });
    expect(onCheckoutIntentConsumed).toHaveBeenCalled();
    expect(startPlanChange).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("dialog", { name: "Confirm your plan" }),
    ).not.toBeInTheDocument();
  });

  it("opens /upgrade only once for the same deep-link intent key", async () => {
    openUpgradePageMock.mockClear();
    const hookState = createBillingHookState({
      billingStatus: billingStatusFixture(),
    });
    mockUseOrganizationBilling.mockImplementation(() => hookState);
    const checkoutIntent = {
      organizationId: "org-1",
      plan: "team" as const,
      interval: "annual" as const,
    };

    const view = render(
      <OrganizationsTab
        organizationId="org-1"
        section="plans"
        checkoutIntent={checkoutIntent}
      />,
    );
    await waitFor(() => expect(openUpgradePageMock).toHaveBeenCalledTimes(1));

    view.rerender(
      <OrganizationsTab
        organizationId="org-1"
        section="plans"
        checkoutIntent={{ ...checkoutIntent }}
      />,
    );

    expect(openUpgradePageMock).toHaveBeenCalledTimes(1);
  });

  it("sends solo deep links to /upgrade during an active solo trial, keeping the interval", async () => {
    openUpgradePageMock.mockClear();
    const startPlanChange = vi.fn();
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          plan: "free",
          effectivePlan: "team",
          source: "trial",
          trialStatus: "active",
          trialPlan: "team",
          trialEndsAt: Date.parse("2026-04-08T00:00:00.000Z"),
          trialDaysRemaining: 7,
        }),
        startPlanChange,
      }),
    );

    renderAutoCheckoutTab({
      checkoutIntent: {
        organizationId: "org-1",
        plan: "team",
        interval: "monthly",
      },
    });

    await waitFor(() => {
      expect(openUpgradePageMock).toHaveBeenCalledWith(
        expect.stringContaining("/upgrade?plan=team&interval=monthly&"),
      );
    });
    expect(startPlanChange).not.toHaveBeenCalled();
  });

  it("consumes billing deep-link checkout intent when billing is unavailable", async () => {
    const startPlanChange = vi.fn();
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          billingConfigured: false,
          canManageBilling: false,
        }),
        startPlanChange,
      }),
    );

    const onCheckoutIntentConsumed = vi.fn();

    renderAutoCheckoutTab({ onCheckoutIntentConsumed });

    await waitFor(() => {
      expect(onCheckoutIntentConsumed).toHaveBeenCalled();
    });
    await waitFor(() => {
      expect(
        screen.queryByTestId("billing-deep-link-redirect"),
      ).not.toBeInTheDocument();
    });
    expect(startPlanChange).not.toHaveBeenCalled();
    expect(
      screen.getAllByText(
        "Purchases are unavailable here. You can still view the plans.",
      ),
    ).toHaveLength(2);
  });

  it("consumes paid deep links without auto-starting a plan change", async () => {
    const startPlanChange = vi.fn();
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          plan: "team",
          effectivePlan: "team",
          source: "subscription",
          billingInterval: "monthly",
          subscriptionStatus: "active",
          hasCustomer: true,
          stripePriceId: "price_team",
        }),
        startPlanChange,
      }),
    );

    const onCheckoutIntentConsumed = vi.fn();

    renderAutoCheckoutTab({
      checkoutIntent: {
        organizationId: "org-1",
        plan: "team",
        interval: "annual",
      },
      onCheckoutIntentConsumed,
    });

    await waitFor(() => {
      expect(onCheckoutIntentConsumed).toHaveBeenCalled();
    });
    await waitFor(() => {
      expect(
        screen.queryByTestId("billing-deep-link-redirect"),
      ).not.toBeInTheDocument();
    });
    expect(startPlanChange).not.toHaveBeenCalled();
    expect(screen.getAllByText(/\$38/).length).toBeGreaterThan(0);
  });

  it("consumes paid deep links before subscription status catches up", async () => {
    const startPlanChange = vi.fn();
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          plan: "team",
          effectivePlan: "team",
          billingInterval: "monthly",
          subscriptionStatus: null,
          hasCustomer: true,
          stripePriceId: "price_team",
        }),
        startPlanChange,
      }),
    );

    const onCheckoutIntentConsumed = vi.fn();

    renderAutoCheckoutTab({
      checkoutIntent: {
        organizationId: "org-1",
        plan: "team",
        interval: "monthly",
      },
      onCheckoutIntentConsumed,
    });

    await waitFor(() => {
      expect(onCheckoutIntentConsumed).toHaveBeenCalled();
    });
    await waitFor(() => {
      expect(
        screen.queryByTestId("billing-deep-link-redirect"),
      ).not.toBeInTheDocument();
    });
    expect(startPlanChange).not.toHaveBeenCalled();
  });

  it("attributes the cadence-change portal flow to the Plans route", async () => {
    const openIntervalChangePortal = vi
      .fn()
      .mockResolvedValue("https://stripe.test/portal/interval");
    const openPortal = vi.fn().mockResolvedValue("https://stripe.test/portal");
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          plan: "team",
          effectivePlan: "team",
          billingInterval: "monthly",
          subscriptionStatus: "active",
          hasCustomer: true,
          stripePriceId: "price_123",
        }),
        openPortal,
        openIntervalChangePortal,
      }),
    );

    const { openSpy, reservedTab } = mockReservedBillingTab();

    render(<OrganizationsTab organizationId="org-1" section="plans" />);

    fireEvent.click(screen.getByRole("button", { name: "Change to annual" }));

    await waitFor(() => {
      expect(openIntervalChangePortal).toHaveBeenCalledWith(
        expect.stringContaining("/organizations/org-1/billing"),
        "annual",
      );
    });
    expect(openPortal).not.toHaveBeenCalled();
    expect(trackMock).toHaveBeenCalledWith(
      "billing_flow_started",
      expect.objectContaining({
        flow: "change_interval",
        source: "plans_page",
      }),
    );
    expect(openSpy).toHaveBeenCalledWith("", "_blank");
    expect(reservedTab.location.href).toBe(
      "https://stripe.test/portal/interval",
    );
    openSpy.mockRestore();
  });

  it("hides the cadence-change link when the bundle has no price for that cadence", () => {
    const base = createPlanCatalog();
    const catalog = {
      ...base,
      plans: {
        ...base.plans,
        team: {
          ...base.plans.team,
          prices: { monthly: 3800, annual: null },
          checkout: { plan: "team", supportedIntervals: ["monthly"] },
        },
      },
    };
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          plan: "team",
          effectivePlan: "team",
          billingInterval: "monthly",
          subscriptionStatus: "active",
          hasCustomer: true,
          stripePriceId: "price_123",
        }),
        planCatalog: catalog,
      }),
    );

    render(<OrganizationsTab organizationId="org-1" section="billing" />);

    // The detail line still renders, so this asserts the link's absence and
    // not an empty card.
    expect(screen.getByText(/per seat\/month/)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Change to annual" }),
    ).not.toBeInTheDocument();
  });

  it("attributes the billing portal flow to the Plans route", async () => {
    const openPortal = vi.fn().mockResolvedValue("https://stripe.test/portal");
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          plan: "team",
          effectivePlan: "team",
          billingInterval: "monthly",
          subscriptionStatus: "active",
          hasCustomer: true,
          stripePriceId: "price_123",
        }),
        openPortal,
      }),
    );

    const { openSpy, reservedTab } = mockReservedBillingTab();

    render(<OrganizationsTab organizationId="org-1" section="plans" />);

    fireEvent.click(screen.getByRole("button", { name: "Manage billing" }));

    await waitFor(() => {
      expect(openPortal).toHaveBeenCalledWith(
        expect.stringContaining("/organizations/org-1/billing"),
      );
    });
    expect(trackMock).toHaveBeenCalledWith(
      "billing_flow_started",
      expect.objectContaining({
        flow: "manage_billing",
        source: "plans_page",
      }),
    );
    expect(openSpy).toHaveBeenCalledWith("", "_blank");
    expect(reservedTab.location.href).toBe("https://stripe.test/portal");
    openSpy.mockRestore();
  });

  it("suppresses purchase actions when billing is unconfigured", () => {
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          billingConfigured: false,
          canManageBilling: false,
        }),
      }),
    );

    render(<OrganizationsTab organizationId="org-1" section="plans" />);

    expect(
      screen.getAllByText(
        "Purchases are unavailable here. You can still view the plans.",
      ),
    ).toHaveLength(2);
    for (const button of screen.getAllByRole("button", {
      name: "Upgrade",
    })) {
      expect(button).toBeDisabled();
    }
    expect(screen.getByRole("button", { name: "Contact us" })).toBeEnabled();
  });

  it("locks audit log behind enterprise after enforcement becomes active", () => {
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({
          plan: "team",
          effectivePlan: "team",
          billingInterval: "monthly",
          subscriptionStatus: "active",
          hasCustomer: true,
          stripePriceId: "price_123",
        }),
        entitlements: {
          plan: "team",
          billingInterval: "monthly",
          source: "subscription",
          features: {
            evals: true,
            scenarios: true,
            cicd: true,
            customDomains: true,
            auditLog: false,
            sso: false,
            prioritySupport: true,
          },
          limits: {},
        },
        organizationPremiumness: {
          plan: "team",
          enforcementState: "active",
          effectivePlan: "team",
          billingInterval: "monthly",
          source: "subscription",
          decisionRequired: false,
          gates: [
            {
              gateKey: "auditLog",
              kind: "feature",
              scope: "organization",
              canAccess: false,
              shouldShowUpsell: true,
              upgradePlan: "enterprise",
              reason: "feature_not_included",
            },
          ],
        },
        isLoadingBilling: false,
        isLoadingEntitlements: false,
        isLoadingOrganizationPremiumness: false,
        isStartingPlanChange: false,
        isOpeningPortal: false,
        error: null,
        startPlanChange: vi.fn(),
        openPortal: vi.fn(),
      }),
    );

    render(<OrganizationsTab organizationId="org-1" section="audit-log" />);

    expect(
      screen.getByRole("heading", { level: 1, name: "Audit log" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Audit logs are available on Enterprise plans."),
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId("organization-audit-log"),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Contact us" }),
    ).toBeInTheDocument();
  });

  it("calls onOrganizationDeleted and skips the fallback redirect when provided", async () => {
    window.history.replaceState({}, "", "/organizations/org-1");
    const onOrganizationDeleted = vi.fn();
    deleteOrganizationMock.mockResolvedValue(undefined);
    mockUseOrganizationBilling.mockReturnValue(
      createBillingHookState({
        billingStatus: billingStatusFixture({ plan: "free" }),
      }),
    );

    render(
      <OrganizationsTab
        organizationId="org-1"
        onOrganizationDeleted={onOrganizationDeleted}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Delete Organization" }),
    );

    const dialog = await screen.findByRole("alertdialog");
    fireEvent.change(within(dialog).getByPlaceholderText("Organization name"), {
      target: { value: "Org One" },
    });
    within(dialog)
      .getAllByRole("checkbox")
      .forEach((checkbox) => fireEvent.click(checkbox));
    fireEvent.click(
      within(dialog).getByRole("button", {
        name: "Permanently delete organization",
      }),
    );

    await waitFor(() => {
      expect(deleteOrganizationMock).toHaveBeenCalledWith({
        organizationId: "org-1",
      });
    });
    await waitFor(() => {
      expect(onOrganizationDeleted).toHaveBeenCalledWith("org-1");
    });

    expect(window.location.pathname).toBe("/organizations/org-1");
    expect(window.location.hash).toBe("");
  });

  describe("delete confirmation toast", () => {
    async function confirmDelete(action: string) {
      render(
        <OrganizationsTab
          organizationId="org-1"
          onOrganizationDeleted={vi.fn()}
        />,
      );
      fireEvent.click(
        screen.getByRole("button", { name: "Delete Organization" }),
      );
      const dialog = await screen.findByRole("alertdialog");
      fireEvent.change(
        within(dialog).getByPlaceholderText("Organization name"),
        { target: { value: "Org One" } },
      );
      within(dialog)
        .getAllByRole("checkbox")
        .forEach((checkbox) => fireEvent.click(checkbox));
      fireEvent.click(within(dialog).getByRole("button", { name: action }));
    }

    beforeEach(() => {
      mockUseOrganizationBilling.mockReturnValue(
        createBillingHookState({
          billingStatus: billingStatusFixture({ plan: "free" }),
        }),
      );
    });

    it("says the organization is deleted when there is no cancellation window", async () => {
      // Even a deadline a little ahead of a slow client clock is not a hold.
      deleteOrganizationMock.mockResolvedValue({
        success: true,
        purgeAfter: Date.now() + 5_000,
      });
      await confirmDelete("Permanently delete organization");
      await waitFor(() =>
        expect(toast.success).toHaveBeenCalledWith("Organization deleted"),
      );
    });

    it("says until when an enterprise owner can cancel", async () => {
      mockUseOrganizationQueries.mockReturnValue({
        sortedOrganizations: [
          {
            _id: "org-1",
            name: "Org One",
            createdBy: "user_1",
            createdAt: 1,
            updatedAt: 1,
            myRole: "owner",
            deletionCancellationWindowHours: 48,
          },
        ],
        isLoading: false,
      });
      deleteOrganizationMock.mockResolvedValue({
        success: true,
        purgeAfter: Date.now() + 48 * 3600_000,
      });
      await confirmDelete("Delete organization");
      await waitFor(() =>
        expect(toast.success).toHaveBeenCalledWith(
          expect.stringMatching(
            /^Deletion scheduled\. You can cancel until .+\.$/,
          ),
        ),
      );
    });
  });

  describe("delete subscriptions", () => {
    async function confirmDelete() {
      fireEvent.click(
        screen.getByRole("button", { name: "Delete Organization" }),
      );
      const dialog = await screen.findByRole("alertdialog");
      fireEvent.change(
        within(dialog).getByPlaceholderText("Organization name"),
        { target: { value: "Org One" } },
      );
      within(dialog)
        .getAllByRole("checkbox")
        .forEach((checkbox) => fireEvent.click(checkbox));
      fireEvent.click(
        within(dialog).getByRole("button", {
          name: "Permanently delete organization",
        }),
      );
    }

    beforeEach(() => {
      mockUseOrganizationBilling.mockReturnValue(
        createBillingHookState({
          billingStatus: billingStatusFixture({ plan: "free" }),
        }),
      );
    });

    // Convex re-runs every live subscription when the delete commits; any
    // still pointed at the org throws server-side (CONVEX-2A7, CONVEX-31F).
    it("unmounts the org page before the delete is sent", async () => {
      let pageMountedAtSend: boolean | undefined;
      let placeholderShownAtSend: boolean | undefined;
      deleteOrganizationMock.mockImplementation(async () => {
        // `hidden`: the open alertdialog aria-hides the page behind it.
        pageMountedAtSend =
          screen.queryByRole("button", {
            name: "Delete Organization",
            hidden: true,
          }) !== null;
        placeholderShownAtSend =
          screen.queryByText("Deleting organization...") !== null;
      });

      render(
        <OrganizationsTab
          organizationId="org-1"
          onOrganizationDeleted={vi.fn()}
        />,
      );
      await confirmDelete();

      await waitFor(() => {
        expect(deleteOrganizationMock).toHaveBeenCalledTimes(1);
      });
      expect(pageMountedAtSend).toBe(false);
      expect(placeholderShownAtSend).toBe(true);
      // The deleted org must not re-mount and re-subscribe once it resolves.
      expect(
        screen.queryByRole("button", {
          name: "Delete Organization",
          hidden: true,
        }),
      ).not.toBeInTheDocument();
    });

    it("brings the org page back when the delete fails", async () => {
      deleteOrganizationMock.mockRejectedValue(new Error("Delete refused"));

      render(<OrganizationsTab organizationId="org-1" />);
      await confirmDelete();

      await waitFor(() => {
        expect(toast.error).toHaveBeenCalledWith(
          errorToastMessage("Delete refused"),
          { duration: 8000 },
        );
      });
      expect(
        screen.getByRole("button", { name: "Delete Organization" }),
      ).toBeInTheDocument();
      expect(
        screen.queryByText("Deleting organization..."),
      ).not.toBeInTheDocument();
    });

    it("keeps another org gated when this delete fails", async () => {
      deleteOrganizationMock.mockRejectedValue(new Error("Delete refused"));
      const { sortedOrganizations } = mockUseOrganizationQueries();
      mockUseOrganizationQueries.mockReturnValue({
        sortedOrganizations: [
          ...sortedOrganizations,
          { ...sortedOrganizations[0], _id: "org-2", name: "Org Two" },
        ],
        isLoading: false,
      });
      act(() => beginOrganizationDeletion("org-2"));

      render(
        <>
          <OrganizationsTab organizationId="org-1" />
          <OrganizationsTab organizationId="org-2" />
        </>,
      );
      await confirmDelete();

      await waitFor(() => {
        expect(toast.error).toHaveBeenCalledWith(
          errorToastMessage("Delete refused"),
          { duration: 8000 },
        );
      });
      expect(screen.getByText("Deleting organization...")).toBeInTheDocument();
      act(() => endOrganizationDeletion("org-2"));
    });

    it("shows not found once a finished delete drops the org from the list", async () => {
      deleteOrganizationMock.mockResolvedValue(undefined);

      const { rerender } = render(
        <OrganizationsTab
          organizationId="org-1"
          onOrganizationDeleted={vi.fn()}
        />,
      );
      await confirmDelete();
      await waitFor(() => {
        expect(deleteOrganizationMock).toHaveBeenCalledTimes(1);
      });

      // Browser Back to the deleted org, after Convex has dropped it.
      mockUseOrganizationQueries.mockReturnValue({
        sortedOrganizations: [],
        isLoading: false,
      });
      rerender(
        <OrganizationsTab
          organizationId="org-1"
          onOrganizationDeleted={vi.fn()}
        />,
      );

      expect(screen.getByText("Organization not found")).toBeInTheDocument();
      expect(
        screen.queryByText("Deleting organization..."),
      ).not.toBeInTheDocument();
    });
  });
  /**
   * `?plans=open` is how the swarm limit dialog's "Explore MCPJam plans" link
   * gets the reader to the plans, which render below credits and payment
   * history — landing at the top of the page hides the thing they clicked for.
   */
  describe("plans deep link", () => {
    const withScrollSpy = () => {
      const scrollIntoView = vi.fn();
      const had = "scrollIntoView" in Element.prototype;
      const original = Element.prototype.scrollIntoView;
      Object.defineProperty(Element.prototype, "scrollIntoView", {
        configurable: true,
        value: scrollIntoView,
      });
      const restore = () => {
        if (had) {
          Object.defineProperty(Element.prototype, "scrollIntoView", {
            configurable: true,
            value: original,
          });
        } else {
          delete (Element.prototype as Partial<Element>).scrollIntoView;
        }
      };
      return { scrollIntoView, restore };
    };

    it("scrolls to Plan options and consumes the flag", async () => {
      const { scrollIntoView, restore } = withScrollSpy();
      try {
        window.history.replaceState(
          null,
          "",
          "/organizations/org-1/plans?plans=open",
        );

        render(<OrganizationsTab organizationId="org-1" section="plans" />);

        await waitFor(() => expect(scrollIntoView).toHaveBeenCalled());
        // One-shot: a reload must not yank the page down again.
        expect(window.location.search).toBe("");
      } finally {
        restore();
      }
    });

    it("leaves the page where it is without the flag", async () => {
      const { scrollIntoView, restore } = withScrollSpy();
      try {
        window.history.replaceState(null, "", "/organizations/org-1/plans");

        render(<OrganizationsTab organizationId="org-1" section="plans" />);

        await screen.findByText("Plan options");
        expect(scrollIntoView).not.toHaveBeenCalled();
      } finally {
        restore();
      }
    });
  });
});
