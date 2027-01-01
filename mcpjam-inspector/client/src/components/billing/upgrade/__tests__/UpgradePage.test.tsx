import { StrictMode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, renderHook, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { consumeAppSignInReturnPath } from "@/lib/app-signin-return-path";
import { MemoryRouter, useLocation } from "react-router";
import { useBillingIntervalPreference } from "@/hooks/use-billing-interval-preference";
import { UpgradePage } from "../UpgradePage";
import { saveUpgradeReturnTicket } from "../upgrade-storage";

const mockTrack = vi.fn();
vi.mock("@/lib/analytics", () => ({
  track: (...args: unknown[]) => mockTrack(...args),
}));

const mockSignIn = vi.fn();
vi.mock("@/hooks/use-inspector-auth", () => ({
  useInspectorAuth: () => ({ user: { id: "user-1" }, signIn: mockSignIn }),
}));

let routeContext: Record<string, unknown>;
vi.mock("@/lib/app-route-context", () => ({
  useAppRouteContext: () => routeContext,
}));

let organizations: {
  sortedOrganizations: Array<{ _id: string; name: string }>;
  isLoading: boolean;
};
vi.mock("@/hooks/useOrganizations", () => ({
  useOrganizationQueries: () => organizations,
}));

const paidTicket = {
  userId: "user-1",
  organizationId: "org-1",
  tier: "pro" as const,
  fromPlan: "free",
  fromState: "free" as const,
  paid: { total: "$288.00", tax: null, taxMinor: null },
};

vi.mock("../NewSubscriptionCheckout", () => ({
  NewSubscriptionCheckout: (props: {
    interval: string;
    dueToday: string;
    resumed?: boolean;
    onBusyChange: (busy: boolean) => void;
    onPaid: (ticket: typeof paidTicket) => void;
    onResumed?: (outcome: "complete" | "retry") => void;
    onAlreadyPaid: () => void;
  }) => (
    <div data-testid="new-subscription-checkout">
      {props.interval} {props.dueToday}
      {props.resumed ? "resumed" : ""}
      <button onClick={() => props.onBusyChange(true)}>Submit payment</button>
      <button onClick={() => props.onBusyChange(false)}>Payment failed</button>
      <button onClick={() => props.onPaid(paidTicket)}>Paid in place</button>
      <button onClick={() => props.onResumed?.("complete")}>
        Session complete
      </button>
      <button onClick={() => props.onResumed?.("retry")}>Session open</button>
      <button onClick={props.onAlreadyPaid}>Already paid</button>
    </div>
  ),
}));

vi.mock("../PaidPlanChange", () => ({
  PaidPlanChange: (props: {
    interval: string;
    returnUrl: string;
    onLeave: (taxed: boolean) => void;
  }) => (
    <button
      data-testid="paid-plan-change"
      data-return-url={props.returnUrl}
      onClick={() => props.onLeave(true)}
    >
      {props.interval}
    </button>
  ),
}));

const proEntry = {
  plan: "pro",
  displayName: "Pro",
  isSelfServe: true,
  prices: { monthly: 2_900, annual: 28_800 },
  checkout: { plan: "pro", supportedIntervals: ["monthly", "annual"] },
  display: {
    support: "email",
    features: [
      { key: "seats", label: "Up to 5 members", included: true },
      {
        key: "evals",
        label: "Unlimited evals",
        included: true,
        detail: "Run on every PR",
      },
      { key: "sso", label: "SSO", included: false },
    ],
  },
};

const teamEntry = {
  ...proEntry,
  plan: "team",
  displayName: "Team",
  prices: { monthly: 24_900, annual: 238_800 },
  checkout: { plan: "team", supportedIntervals: ["monthly", "annual"] },
};

let billing: {
  billingStatus: Record<string, unknown> | undefined;
  planCatalog: Record<string, unknown> | undefined;
  queryError?: unknown;
};

vi.mock("@/hooks/useOrganizationBilling", () => ({
  useOrganizationBilling: () => billing,
}));

function freeStatus(overrides: Record<string, unknown> = {}) {
  return { plan: "free", source: "free", canManageBilling: true, ...overrides };
}

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{location.search}</div>;
}

function renderPage(search: string) {
  return render(
    <MemoryRouter initialEntries={[`/upgrade${search}`]}>
      <UpgradePage />
      <LocationProbe />
    </MemoryRouter>,
  );
}

describe("UpgradePage", () => {
  beforeEach(() => {
    mockTrack.mockClear();
    window.sessionStorage.clear();
    window.localStorage.clear();
    organizations = {
      sortedOrganizations: [{ _id: "org-1", name: "Acme" }],
      isLoading: false,
    };
    routeContext = { activeOrganizationId: "org-1", isAuthenticated: true };
    billing = {
      billingStatus: freeStatus(),
      planCatalog: { currency: "usd", plans: { pro: proEntry } },
    };
  });

  it("shows the included features, totals and payment form for a free owner", () => {
    renderPage("?plan=pro&interval=annual&source=sidebar_cta");

    expect(
      screen.getByRole("heading", { name: "Upgrade to Pro" }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("upgrade-org-name")).toHaveTextContent(
      "For Acme",
    );
    const checklist = screen.getByTestId("upgrade-checklist");
    expect(checklist).toHaveTextContent("Up to 5 members");
    expect(checklist).toHaveTextContent("Run on every PR");
    expect(checklist).not.toHaveTextContent("SSO");
    expect(screen.getByTestId("upgrade-due-today")).toHaveTextContent("$288");
    expect(screen.getByText("Save 17%")).toBeInTheDocument();
    expect(screen.getByTestId("new-subscription-checkout")).toHaveTextContent(
      "annual $288",
    );
    expect(mockTrack).toHaveBeenCalledWith(
      "upgrade_page_viewed",
      expect.objectContaining({
        plan: "pro",
        interval: "annual",
        org_state: "free",
        source: "sidebar_cta",
        organization_id: "org-1",
      }),
    );
  });

  it("remembers explicit Free checkout choices without saving a pricing link", async () => {
    const { result } = renderHook(() =>
      useBillingIntervalPreference("user-1", "org-1"),
    );
    const first = renderPage("?plan=pro&interval=annual&source=pricing_page");
    expect(result.current[0]).toBe("monthly");
    await userEvent.click(screen.getByRole("radio", { name: /Monthly/ }));
    await userEvent.click(screen.getByRole("radio", { name: /Annual/ }));
    expect(result.current[0]).toBe("annual");
    first.unmount();

    const sidebar = renderPage("?plan=pro&source=sidebar_cta");
    expect(screen.getByRole("radio", { name: /Annual/ })).toBeChecked();
    sidebar.unmount();

    renderPage("?plan=pro&interval=monthly&source=pricing_page");
    expect(screen.getByRole("radio", { name: /Monthly/ })).toBeChecked();
    expect(result.current[0]).toBe("annual");
  });

  it("keeps the submitted checkout mounted while another tab changes the interval", async () => {
    renderPage("?plan=pro&source=sidebar_cta");
    const form = screen.getByTestId("new-subscription-checkout");
    expect(form).toHaveTextContent("monthly");
    await userEvent.click(screen.getByRole("button", { name: "Submit payment" }));

    act(() => {
      window.localStorage.setItem("mcpjam.billingInterval:user-1:org-1", "annual");
      window.dispatchEvent(new StorageEvent("storage"));
    });
    expect(screen.getByTestId("new-subscription-checkout")).toBe(form);
    expect(form).toHaveTextContent("monthly");

    await userEvent.click(screen.getByRole("button", { name: "Payment failed" }));
    expect(screen.getByTestId("new-subscription-checkout")).toHaveTextContent("annual");
  });

  it("switches interval in the URL and tracks it", async () => {
    renderPage("?plan=pro&interval=annual&source=plans");

    await userEvent.click(screen.getByRole("radio", { name: /Monthly/ }));

    expect(screen.getByTestId("location")).toHaveTextContent(
      "interval=monthly",
    );
    expect(screen.getByTestId("upgrade-due-today")).toHaveTextContent("$29");
    expect(mockTrack).toHaveBeenCalledWith(
      "upgrade_interval_changed",
      expect.objectContaining({ to_interval: "monthly", interval: "annual" }),
    );
  });

  it("tells a member that only owners can upgrade", () => {
    billing.billingStatus = freeStatus({ canManageBilling: false });
    renderPage("?plan=pro");

    expect(screen.getByText("Only owners can upgrade")).toBeInTheDocument();
    expect(
      screen.queryByTestId("new-subscription-checkout"),
    ).not.toBeInTheDocument();
  });

  it("keeps a paid organization on the page to confirm its change", () => {
    billing.billingStatus = freeStatus({
      plan: "pro",
      billingInterval: "monthly",
      source: "subscription",
    });
    renderPage("?plan=pro&interval=annual");

    expect(screen.getByTestId("paid-plan-change")).toBeInTheDocument();
  });

  it("sends a downgrade to Billing instead of charging for it", () => {
    billing.billingStatus = freeStatus({
      plan: "team",
      source: "subscription",
    });
    renderPage("?plan=pro");

    expect(
      screen.getByText("Change this plan from Billing"),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("paid-plan-change")).toBeNull();
  });

  it("waits for the webhook after Stripe returns, then confirms the plan", async () => {
    saveUpgradeReturnTicket({
      userId: "user-1",
      organizationId: "org-1",
      tier: "pro",
      fromPlan: "free",
      fromState: "free",
      fromInterval: null,
      paid: { total: "$288.00", tax: "$0.00", taxMinor: 0 },
    });
    const view = renderPage("?plan=pro&interval=annual&done=1");
    expect(screen.getByTestId("new-subscription-checkout")).toHaveTextContent(
      "resumed",
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Session complete" }),
    );
    expect(screen.getByTestId("upgrade-processing")).toHaveTextContent(
      "Processing payment…",
    );
    expect(
      screen.getByRole("button", { name: "Back to MCPJam" }),
    ).toBeInTheDocument();
    expect(mockTrack).not.toHaveBeenCalledWith(
      "upgrade_completed",
      expect.anything(),
    );

    billing = {
      ...billing,
      billingStatus: freeStatus({ plan: "pro", source: "subscription" }),
    };
    view.rerender(
      <MemoryRouter
        initialEntries={["/upgrade?plan=pro&interval=annual&done=1"]}
      >
        <UpgradePage />
      </MemoryRouter>,
    );

    expect(screen.getByText("Welcome to Pro")).toBeInTheDocument();
    expect(screen.getByText("Acme")).toBeInTheDocument();
    const receipt = screen.getByTestId("upgrade-receipt");
    expect(receipt).toHaveTextContent("Paid today$288.00");
    expect(receipt).toHaveTextContent("Renews at $288.00 per year.");
    // Reported by the state the org started in, not the plan it now has.
    expect(mockTrack).toHaveBeenCalledWith(
      "upgrade_completed",
      expect.objectContaining({ org_state: "free" }),
    );

    // Showing success spends the stored ticket; later renders keep the view.
    view.rerender(
      <MemoryRouter
        initialEntries={["/upgrade?plan=pro&interval=annual&done=1"]}
      >
        <UpgradePage />
      </MemoryRouter>,
    );
    expect(screen.getByText("Welcome to Pro")).toBeInTheDocument();
  });

  it("shows the form again when a redirected payment didn't finish", async () => {
    saveUpgradeReturnTicket(paidTicket);
    renderPage("?plan=pro&interval=annual&done=1");
    await userEvent.click(screen.getByRole("button", { name: "Session open" }));

    expect(screen.queryByTestId("upgrade-processing")).not.toBeInTheDocument();
    expect(
      screen.getByTestId("new-subscription-checkout"),
    ).not.toHaveTextContent("resumed");
    expect(window.sessionStorage.length).toBe(0);
  });

  it("ignores a return ticket saved by another user in this tab", () => {
    saveUpgradeReturnTicket({ ...paidTicket, userId: "user-2" });
    billing = {
      ...billing,
      billingStatus: freeStatus({ plan: "pro", source: "subscription" }),
    };
    renderPage("?plan=pro&interval=annual&done=1");
    expect(screen.queryByText("Welcome to Pro")).not.toBeInTheDocument();
  });

  it("keeps the form busy after an in-place payment until the plan switches", async () => {
    const view = renderPage("?plan=pro&interval=annual");
    // The ticket comes from the submit, even when storage couldn't keep it.
    await userEvent.click(
      screen.getByRole("button", { name: "Paid in place" }),
    );
    expect(screen.getByTestId("new-subscription-checkout")).toBeInTheDocument();
    expect(screen.queryByTestId("upgrade-processing")).not.toBeInTheDocument();

    billing = {
      ...billing,
      billingStatus: freeStatus({ plan: "pro", source: "subscription" }),
    };
    view.rerender(
      <MemoryRouter initialEntries={["/upgrade?plan=pro&interval=annual"]}>
        <UpgradePage />
      </MemoryRouter>,
    );
    expect(screen.getByText("Welcome to Pro")).toBeInTheDocument();
  });

  it("waits for the plan instead of a new form when the org already paid", async () => {
    const view = renderPage("?plan=pro&interval=annual");
    await userEvent.click(screen.getByRole("button", { name: "Already paid" }));
    expect(screen.getByTestId("upgrade-processing")).toBeInTheDocument();
    expect(
      screen.queryByTestId("new-subscription-checkout"),
    ).not.toBeInTheDocument();

    billing = {
      ...billing,
      billingStatus: freeStatus({ plan: "pro", source: "subscription" }),
    };
    view.rerender(
      <MemoryRouter initialEntries={["/upgrade?plan=pro&interval=annual"]}>
        <UpgradePage />
      </MemoryRouter>,
    );
    expect(screen.getByText("Welcome to Pro")).toBeInTheDocument();
    expect(screen.queryByText("Paid today")).not.toBeInTheDocument();
  });

  it("offers a paid org its plan change when its recent payment was for another tier", async () => {
    billing.planCatalog = {
      currency: "usd",
      plans: {
        pro: proEntry,
        team: {
          ...proEntry,
          plan: "team",
          displayName: "Team",
          prices: { monthly: 24_900, annual: 238_800 },
          checkout: { plan: "team", supportedIntervals: ["monthly", "annual"] },
        },
      },
    };
    const view = renderPage("?plan=team&interval=annual");
    await userEvent.click(screen.getByRole("button", { name: "Already paid" }));
    expect(screen.getByTestId("upgrade-processing")).toBeInTheDocument();

    billing = {
      ...billing,
      billingStatus: freeStatus({ plan: "pro", source: "subscription" }),
    };
    view.rerender(
      <MemoryRouter initialEntries={["/upgrade?plan=team&interval=annual"]}>
        <UpgradePage />
      </MemoryRouter>,
    );
    expect(screen.getByTestId("paid-plan-change")).toBeInTheDocument();
    expect(screen.queryByTestId("upgrade-processing")).not.toBeInTheDocument();
  });

  it("reports a first purchase by its start state after Stripe's return reloads the page", () => {
    saveUpgradeReturnTicket({ ...paidTicket, fromInterval: null });
    billing.billingStatus = freeStatus({ plan: "pro", source: "subscription" });
    renderPage("?plan=pro&interval=annual&done=1");

    expect(screen.getByText("Welcome to Pro")).toBeInTheDocument();
    expect(mockTrack).toHaveBeenCalledWith(
      "upgrade_completed",
      expect.objectContaining({ org_state: "free" }),
    );
  });

  it("reports upgrade_completed once when StrictMode remounts the success view", () => {
    saveUpgradeReturnTicket({ ...paidTicket, fromInterval: null });
    billing.billingStatus = freeStatus({ plan: "pro", source: "subscription" });
    render(
      <StrictMode>
        <MemoryRouter
          initialEntries={["/upgrade?plan=pro&interval=annual&done=1"]}
        >
          <UpgradePage />
        </MemoryRouter>
      </StrictMode>,
    );

    expect(screen.getByText("Welcome to Pro")).toBeInTheDocument();
    const completions = mockTrack.mock.calls.filter(
      ([event]) => event === "upgrade_completed",
    );
    expect(completions).toHaveLength(1);
  });

  it("notes tax on the renewal when the purchase was taxed", () => {
    saveUpgradeReturnTicket({
      userId: "user-1",
      organizationId: "org-1",
      tier: "pro",
      fromPlan: "free",
      fromState: "free",
      paid: { total: "$311.04", tax: "$23.04", taxMinor: 2_304 },
    });
    billing = {
      ...billing,
      billingStatus: freeStatus({ plan: "pro", source: "subscription" }),
    };
    renderPage("?plan=pro&interval=annual&done=1");

    const receipt = screen.getByTestId("upgrade-receipt");
    expect(receipt).toHaveTextContent("Tax$23.04");
    expect(receipt).toHaveTextContent("Renews at $288.00 per year plus tax.");
  });

  it("explains when the plan can't be bought self-serve", () => {
    billing.planCatalog = {
      currency: "usd",
      plans: { pro: { ...proEntry, checkout: null } },
    };
    renderPage("?plan=pro");

    expect(
      screen.getByText("This plan isn't available to buy here"),
    ).toBeInTheDocument();
  });
  it("offers only the intervals checkout sells", () => {
    billing.planCatalog = {
      currency: "usd",
      plans: {
        pro: {
          ...proEntry,
          isSelfServe: true,
          checkout: { plan: "pro", supportedIntervals: ["monthly"] },
        },
      },
    };
    renderPage("?plan=pro&interval=annual");
    expect(screen.queryByRole("radio", { name: /annual/i })).toBeNull();
    expect(screen.getByTestId("new-subscription-checkout")).toHaveTextContent(
      "monthly",
    );
  });
  it("moves between intervals with arrow keys", async () => {
    renderPage("?plan=pro&interval=annual");
    const user = userEvent.setup();
    await user.click(screen.getByRole("radio", { name: /annual/i }));
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("radio", { name: /monthly/i })).toHaveFocus();
    await user.keyboard(" ");
    expect(screen.getByTestId("location")).toHaveTextContent(
      "interval=monthly",
    );
  });
  it("asks a signed-out visitor to sign in instead of loading forever", () => {
    routeContext = { activeOrganizationId: null, isAuthenticated: false };
    billing = { billingStatus: undefined, planCatalog: undefined };
    renderPage("?plan=pro");
    expect(screen.getByText("Sign in to upgrade")).toBeInTheDocument();
  });
  it("asks a signed-out desktop handoff to sign in, not to join the org", () => {
    routeContext = { activeOrganizationId: null, isAuthenticated: false };
    billing = { billingStatus: undefined, planCatalog: undefined };
    renderPage("?plan=pro&org=org-1");
    expect(screen.getByText("Sign in to upgrade")).toBeInTheDocument();
  });
  it("signs in and comes back to the same upgrade link", async () => {
    routeContext = { activeOrganizationId: null, isAuthenticated: false };
    billing = { billingStatus: undefined, planCatalog: undefined };
    window.history.replaceState(null, "", "/upgrade?plan=team&org=org-1&source=plans");
    renderPage("?plan=team&org=org-1&source=plans");
    await userEvent.setup().click(screen.getByRole("button", { name: "Sign in" }));
    expect(mockSignIn).toHaveBeenCalled();
    expect(consumeAppSignInReturnPath()).toBe(
      "/upgrade?plan=team&source=plans&org=org-1",
    );
    window.history.replaceState(null, "", "/");
  });
  it("sends a paid org to Stripe's confirm page and returns to /upgrade", async () => {
    billing.billingStatus = freeStatus({
      plan: "pro",
      source: "subscription",
      billingInterval: "monthly",
    });
    renderPage("?plan=pro&interval=annual&org=org-1&return=%2Fevals");
    const change = screen.getByTestId("paid-plan-change");
    const returnUrl = new URL(change.getAttribute("data-return-url") ?? "");
    expect(returnUrl.pathname).toBe("/upgrade");
    expect(returnUrl.searchParams.get("plan")).toBe("pro");
    expect(returnUrl.searchParams.get("interval")).toBe("annual");
    expect(returnUrl.searchParams.get("org")).toBe("org-1");
    expect(returnUrl.searchParams.get("return")).toBe("/evals");
    expect(returnUrl.searchParams.has("done")).toBe(false);
    await userEvent.click(change);
    expect(window.sessionStorage.length).toBe(1);
  });

  it("waits for the webhook after Stripe's portal confirms, then shows the receipt", () => {
    saveUpgradeReturnTicket({
      userId: "user-1",
      organizationId: "org-1",
      tier: "pro",
      fromPlan: "pro",
      fromState: "paid",
      fromInterval: "monthly",
      taxed: true,
    });
    billing.billingStatus = freeStatus({
      plan: "pro",
      source: "subscription",
      billingInterval: "monthly",
    });
    const search = "?plan=pro&interval=annual&plan_checkout=success";
    const view = renderPage(search);
    expect(screen.getByTestId("upgrade-processing")).toBeInTheDocument();

    billing = {
      ...billing,
      billingStatus: freeStatus({
        plan: "pro",
        source: "subscription",
        billingInterval: "annual",
      }),
    };
    view.rerender(
      <MemoryRouter initialEntries={[`/upgrade${search}`]}>
        <UpgradePage />
      </MemoryRouter>,
    );
    expect(screen.getByText("Welcome to Pro")).toBeInTheDocument();
    const receipt = screen.getByTestId("upgrade-receipt");
    expect(receipt).not.toHaveTextContent("Paid today");
    expect(receipt).toHaveTextContent("Renews at $288.00 per year plus tax.");
  });

  it("shows the change again when the owner left Stripe without confirming", () => {
    saveUpgradeReturnTicket({
      userId: "user-1",
      organizationId: "org-1",
      tier: "pro",
      fromPlan: "pro",
      fromState: "paid",
      fromInterval: "monthly",
    });
    billing.billingStatus = freeStatus({
      plan: "pro",
      source: "subscription",
      billingInterval: "monthly",
    });
    renderPage("?plan=pro&interval=annual");
    expect(screen.queryByTestId("upgrade-processing")).toBeNull();
    expect(screen.getByTestId("paid-plan-change")).toBeInTheDocument();
  });

  it("tells a paid org it already has the plan and interval", () => {
    billing.billingStatus = freeStatus({
      plan: "pro",
      source: "subscription",
      billingInterval: "annual",
    });
    renderPage("?plan=pro&interval=annual");
    expect(screen.getByText("You're already on Pro")).toBeInTheDocument();
    expect(screen.queryByTestId("paid-plan-change")).toBeNull();
  });
  describe("a link without an interval", () => {
    beforeEach(() => {
      billing.planCatalog = {
        currency: "usd",
        plans: { pro: proEntry, team: teamEntry },
      };
    });

    it.each(["monthly", "annual"] as const)(
      "opens a paid %s org on the interval it already pays",
      (billingInterval) => {
        billing.billingStatus = freeStatus({
          plan: "pro",
          source: "subscription",
          billingInterval,
        });
        renderPage("?plan=team&source=member_invite");
        expect(screen.getByTestId("paid-plan-change")).toHaveTextContent(
          billingInterval,
        );
      },
    );

    it.each([
      ["free", freeStatus()],
      ["trial", freeStatus({ source: "trial" })],
    ])("opens a %s org on monthly", (_state, status) => {
      billing.billingStatus = status;
      renderPage("?plan=team&source=trial_ended");
      expect(
        screen.getByTestId("new-subscription-checkout"),
      ).toHaveTextContent("monthly");
    });
  });

  it("reports where the org started and how it paid when the upgrade completes", async () => {
    const view = renderPage("?plan=pro&interval=annual");
    await userEvent.click(
      screen.getByRole("button", { name: "Paid in place" }),
    );
    billing = {
      ...billing,
      billingStatus: freeStatus({ plan: "pro", source: "subscription" }),
    };
    view.rerender(
      <MemoryRouter initialEntries={["/upgrade?plan=pro&interval=annual"]}>
        <UpgradePage />
      </MemoryRouter>,
    );
    expect(mockTrack).toHaveBeenCalledWith(
      "upgrade_completed",
      expect.objectContaining({
        from_plan: "free",
        from_interval: "none",
        payment_path: "embedded",
      }),
    );
  });

  it("reports a Stripe portal confirm and a bank redirect by their path", () => {
    saveUpgradeReturnTicket({
      userId: "user-1",
      organizationId: "org-1",
      tier: "pro",
      fromPlan: "pro",
      fromState: "paid",
      fromInterval: "monthly",
    });
    billing.billingStatus = freeStatus({
      plan: "pro",
      source: "subscription",
      billingInterval: "annual",
    });
    const portal = renderPage(
      "?plan=pro&interval=annual&plan_checkout=success",
    );
    expect(mockTrack).toHaveBeenCalledWith(
      "upgrade_completed",
      expect.objectContaining({
        from_plan: "pro",
        from_interval: "monthly",
        payment_path: "stripe_portal",
      }),
    );
    portal.unmount();

    mockTrack.mockClear();
    saveUpgradeReturnTicket({
      ...paidTicket,
      fromInterval: null,
      session: { clientSecret: "cs_test_secret", publishableKey: "pk_test" },
    });
    billing.billingStatus = freeStatus({ plan: "pro", source: "subscription" });
    renderPage("?plan=pro&interval=annual&done=1");
    expect(mockTrack).toHaveBeenCalledWith(
      "upgrade_completed",
      expect.objectContaining({ payment_path: "redirect" }),
    );
  });

  it("sends a trial org without a subscription through first-time checkout", () => {
    billing.billingStatus = freeStatus({ source: "trial" });
    renderPage("?plan=pro&interval=annual");
    expect(screen.getByTestId("new-subscription-checkout")).toBeInTheDocument();
    expect(screen.queryByTestId("paid-plan-change")).toBeNull();
  });
  it("ignores done=1 when this tab didn't start a payment", () => {
    billing.billingStatus = freeStatus({ plan: "pro", source: "subscription" });
    renderPage("?plan=pro&interval=annual&done=1");
    expect(screen.queryByText("Welcome to Pro")).toBeNull();
    expect(mockTrack).not.toHaveBeenCalledWith(
      "upgrade_completed",
      expect.anything(),
    );
  });
  it("shows an error instead of loading forever when billing fails to load", () => {
    billing = {
      billingStatus: undefined,
      planCatalog: undefined,
      queryError: new Error("boom"),
    };
    renderPage("?plan=pro");
    expect(
      screen.getByText("Couldn't load your billing details"),
    ).toBeInTheDocument();
  });
  it("refuses an org the user isn't in", () => {
    renderPage("?plan=pro&org=org-2");
    expect(
      screen.getByText("You aren't in this organization"),
    ).toBeInTheDocument();
  });
  it("tells a staff-plan org to contact support", () => {
    billing.billingStatus = freeStatus({ staffPlan: { expiresAt: null } });
    renderPage("?plan=pro");
    expect(screen.getByText("MCPJam manages your plan")).toBeInTheDocument();
    expect(screen.queryByTestId("new-subscription-checkout")).toBeNull();
  });
  it("sends per-seat plans to support instead of quoting one seat", () => {
    billing.planCatalog = {
      currency: "usd",
      plans: { pro: { ...proEntry, billingModel: "per_seat" } },
    };
    renderPage("?plan=pro");
    expect(screen.getByText("Contact us for this plan")).toBeInTheDocument();
  });
});
