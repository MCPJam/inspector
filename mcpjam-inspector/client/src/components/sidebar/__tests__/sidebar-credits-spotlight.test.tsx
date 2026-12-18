import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SidebarCreditsSpotlight } from "@/components/sidebar/sidebar-credits-spotlight";
import {
  buildOwnerRequestCopyMessage,
  creditSpotlightStorageKey,
  resolveCreditSpotlightModel,
} from "@/components/sidebar/sidebar-credits-spotlight-model";
import { useMCPJamLimitDialogStore } from "@/stores/mcpjam-limit-dialog-store";

const mockSendOwnerCreditRequest = vi.fn();
const mockTrack = vi.fn();

vi.mock("convex/react", () => ({
  useMutation: () => mockSendOwnerCreditRequest,
}));

vi.mock("@/lib/analytics", () => ({
  track: (...args: unknown[]) => mockTrack(...args),
}));

vi.mock("@/components/announcement-popups", () => ({
  AnnouncementSpotlight: ({
    eligible,
    anchor,
    onShown,
    children,
  }: {
    eligible: boolean;
    anchor: ReactNode;
    onShown?: () => void;
    onDismiss: () => void;
    children: ReactNode;
  }) => {
    if (eligible && onShown) {
      onShown();
    }
    return (
      <div>
        {anchor}
        {eligible ? <div data-testid="spotlight-body">{children}</div> : null}
      </div>
    );
  },
}));

describe("resolveCreditSpotlightModel", () => {
  it("omits BYOK and 'MCPJam credits' across all personas", () => {
    const scenarios = [
      resolveCreditSpotlightModel({
        creditState: "low",
        isGuest: true,
        canBuyCredits: false,
        hasPurchaseHistory: false,
        resetText: "Resets in 9h",
        primaryOwnerName: null,
      }),
      resolveCreditSpotlightModel({
        creditState: "low",
        isGuest: false,
        plan: "free",
        isOwner: true,
        canManageBilling: true,
        canBuyCredits: false,
        hasPurchaseHistory: false,
        resetText: "Resets in 9h",
        primaryOwnerName: null,
      }),
      resolveCreditSpotlightModel({
        creditState: "empty",
        isGuest: false,
        plan: "free",
        isOwner: false,
        canManageBilling: false,
        canBuyCredits: false,
        hasPurchaseHistory: false,
        resetText: "Resets in 9h",
        primaryOwnerName: "Maya Chen",
      }),
      resolveCreditSpotlightModel({
        creditState: "low",
        isGuest: false,
        plan: "pro",
        canManageBilling: true,
        canBuyCredits: true,
        hasPurchaseHistory: false,
        autoTopupStatus: "not_configured",
        resetText: "Renews in 12d",
        primaryOwnerName: null,
      }),
      resolveCreditSpotlightModel({
        creditState: "low",
        isGuest: false,
        plan: "pro",
        canManageBilling: true,
        canBuyCredits: true,
        hasPurchaseHistory: true,
        autoTopupStatus: "not_configured",
        resetText: "Renews in 12d",
        primaryOwnerName: null,
      }),
      resolveCreditSpotlightModel({
        creditState: "low",
        isGuest: false,
        plan: "team",
        canManageBilling: true,
        canBuyCredits: true,
        hasPurchaseHistory: false,
        autoTopupStatus: "not_configured",
        resetText: "Renews in 12d",
        primaryOwnerName: null,
      }),
      resolveCreditSpotlightModel({
        creditState: "empty",
        isGuest: false,
        plan: "team",
        canManageBilling: true,
        canBuyCredits: true,
        hasPurchaseHistory: true,
        autoTopupStatus: "needs_attention",
        resetText: "Renews in 12d",
        primaryOwnerName: null,
      }),
      resolveCreditSpotlightModel({
        creditState: "low",
        isGuest: false,
        plan: "pro",
        canManageBilling: false,
        canBuyCredits: false,
        hasPurchaseHistory: false,
        resetText: "Renews in 12d",
        primaryOwnerName: "Maya Chen",
      }),
      resolveCreditSpotlightModel({
        creditState: "low",
        isGuest: false,
        plan: "enterprise",
        canManageBilling: true,
        canBuyCredits: false,
        hasPurchaseHistory: false,
        resetText: null,
        primaryOwnerName: null,
      }),
    ];

    for (const model of scenarios) {
      expect(model.headline).not.toMatch(/mcpjam credits/i);
      expect(model.body).not.toMatch(/api key|byok/i);
      expect(model.body).not.toContain("(Owner)");
    }
  });

  it("drops the reset sentence for Guest", () => {
    const guest = resolveCreditSpotlightModel({
      creditState: "low",
      isGuest: true,
      canBuyCredits: false,
      hasPurchaseHistory: false,
      resetText: "Resets tomorrow",
      primaryOwnerName: null,
    });
    expect(guest.body).not.toMatch(/reset/i);
    expect(guest.primaryCta).toEqual({
      label: "Create free account",
      action: "create_account",
    });
    expect(guest.secondaryCta).toEqual({
      label: "See plans",
      action: "see_plans",
    });
  });

  it("uses Upgrade to Team as primary and adds quiet auto-reload link only for Pro repeat when auto-reload is off", () => {
    const first = resolveCreditSpotlightModel({
      creditState: "low",
      isGuest: false,
      plan: "pro",
      canManageBilling: true,
      canBuyCredits: true,
      hasPurchaseHistory: false,
      autoTopupAvailable: true,
      autoTopupStatus: "not_configured",
      resetText: "Renews in 12d",
      primaryOwnerName: null,
    });
    expect(first.persona).toBe("pro_owner_first");
    expect(first.primaryCta.action).toBe("upgrade_team");
    expect(first.secondaryCta?.action).toBe("buy_credits");
    expect(first.tertiaryLink).toBeNull();

    const repeat = resolveCreditSpotlightModel({
      creditState: "low",
      isGuest: false,
      plan: "pro",
      canManageBilling: true,
      canBuyCredits: true,
      hasPurchaseHistory: true,
      autoTopupAvailable: true,
      autoTopupStatus: "not_configured",
      resetText: "Renews in 12d",
      primaryOwnerName: null,
    });
    expect(repeat.persona).toBe("pro_owner_repeat");
    expect(repeat.primaryCta.action).toBe("upgrade_team");
    expect(repeat.secondaryCta?.action).toBe("buy_credits");
    expect(repeat.tertiaryLink?.action).toBe("auto_reload");
    expect(repeat.tertiaryLink?.label).not.toContain("→");

    const repeatEnrolled = resolveCreditSpotlightModel({
      creditState: "low",
      isGuest: false,
      plan: "pro",
      canManageBilling: true,
      canBuyCredits: true,
      hasPurchaseHistory: true,
      autoTopupAvailable: true,
      autoTopupStatus: "enrolled",
      resetText: "Renews in 12d",
      primaryOwnerName: null,
    });
    expect(repeatEnrolled.tertiaryLink).toBeNull();
  });

  it.each([
    ["pro", true],
    ["pro", false],
    ["team", true],
  ] as const)("checks auto-reload availability for %s (owner %s)", (plan, canManageBilling) => {
    const input = {
      creditState: "low",
      isGuest: false,
      plan,
      canManageBilling,
      canBuyCredits: true,
      hasPurchaseHistory: true,
      resetText: null,
      primaryOwnerName: null,
    } as const;
    for (const [autoTopupStatus, autoTopupAvailable, expected] of [
      ["not_configured", true, true],
      ["not_configured", false, false],
      ["payment_pending", true, false],
      ["enrolled", true, false],
      [undefined, false, false],
    ] as const) {
      const model = resolveCreditSpotlightModel({
        ...input,
        autoTopupStatus,
        autoTopupAvailable,
      });
      const actions = [model.primaryCta, model.secondaryCta, model.tertiaryLink];
      expect(actions.some((cta) => cta?.action === "auto_reload")).toBe(expected);
      if (!expected) expect(model.body).not.toMatch(/auto-reload/i);
    }
  });

  it("shows only Update card when auto-reload card is declined", () => {
    const declined = resolveCreditSpotlightModel({
      creditState: "empty",
      isGuest: false,
      plan: "team",
      canManageBilling: true,
      canBuyCredits: true,
      hasPurchaseHistory: true,
      autoTopupStatus: "needs_attention",
      resetText: "Renews in 12d",
      primaryOwnerName: null,
    });
    expect(declined.persona).toBe("declined_card");
    expect(declined.headline).toBe("Auto-reload is paused");
    expect(declined.primaryCta).toEqual({
      label: "Update card",
      action: "update_card",
    });
    expect(declined.secondaryCta).toBeNull();
    expect(declined.tertiaryLink).toBeNull();
  });

  it("builds a generic owner request copy message without channel lock-in", () => {
    const msg = buildOwnerRequestCopyMessage({
      requestKind: "credits",
      organizationName: "Acme Corp",
      creditState: "low",
      actionUrl: "https://app.mcpjam.com/organizations/org_1/billing?topup=open",
    });
    expect(msg).toContain("Acme Corp");
    expect(msg).toContain("billing?topup=open");
    expect(msg).not.toMatch(/slack/i);
  });
});

describe("SidebarCreditsSpotlight", () => {
  beforeEach(() => {
    localStorage.clear();
    mockSendOwnerCreditRequest.mockReset();
    mockTrack.mockReset();
    useMCPJamLimitDialogStore.setState({
      outOfCreditsDismissed: false,
      outOfCreditsDismissedOrganizationId: null,
    });
  });

  afterEach(() => {
    localStorage.clear();
  });

  it("sends 1-click owner email, flips CTA to Sent, and copies generic message with Copied confirmation", async () => {
    mockSendOwnerCreditRequest.mockResolvedValue({
      status: "sent",
      recipientCount: 1,
      primaryOwnerName: "Maya Chen",
    });
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });

    const model = resolveCreditSpotlightModel({
      creditState: "empty",
      isGuest: false,
      plan: "pro",
      organizationName: "Acme Corp",
      canManageBilling: false,
      canBuyCredits: false,
      hasPurchaseHistory: false,
      resetText: "Renews in 12d",
      primaryOwnerName: "Maya Chen",
    });
    const storageKey = creditSpotlightStorageKey("org_1", 1_700_000_000_000, "empty");

    render(
      <SidebarCreditsSpotlight
        eligible={true}
        storageKey={storageKey}
        organizationId="org_1"
        organizationName="Acme Corp"
        plan="pro"
        hasPurchaseHistory={false}
        meterLabel="Monthly credits"
        remaining={0}
        total={5000}
        resetText="Renews in 12d"
        model={model}
        ownerRecipients={[{ email: "maya@acme.test", name: "Maya Chen" }]}
        anchor={<button type="button">Credits</button>}
        onExplorePlans={vi.fn()}
        onBuyCredits={vi.fn()}
        onOpenBilling={vi.fn()}
      />,
    );

    // Empty spotlight suppresses duplicate reactive MCPJamLimitDialog.
    expect(useMCPJamLimitDialogStore.getState().outOfCreditsDismissed).toBe(
      true,
    );
    expect(
      useMCPJamLimitDialogStore.getState().outOfCreditsDismissedOrganizationId,
    ).toBe("org_1");
    expect(localStorage.getItem(storageKey)).toBe("seen");
    expect(mockTrack).toHaveBeenCalledWith(
      "plan_limit_credit_spotlight_shown",
      expect.objectContaining({
        persona: "paid_member",
        credit_state: "empty",
        organization_id: "org_1",
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Request credits" }));
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Sent to Maya Chen" }),
      ).toBeDisabled();
    });
    expect(mockSendOwnerCreditRequest).toHaveBeenCalledWith({
      organizationId: "org_1",
      requestKind: "credits",
      creditState: "empty",
    });
    expect(mockTrack).toHaveBeenCalledWith(
      "plan_limit_owner_request_sent",
      expect.objectContaining({
        organization_id: "org_1",
        request_kind: "credits",
        result_status: "sent",
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Copy message" }));
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Copied" }),
      ).toBeInTheDocument();
    });
    expect(writeText).toHaveBeenCalledWith(
      expect.stringContaining("/organizations/org_1/billing?topup=open"),
    );
    expect(mockTrack).toHaveBeenCalledWith(
      "plan_limit_owner_request_copied",
      expect.objectContaining({
        organization_id: "org_1",
        request_kind: "credits",
      }),
    );
  });

  it("distinguishes payment under review from declined card", () => {
    const underReview = resolveCreditSpotlightModel({
      creditState: "low",
      isGuest: false,
      plan: "pro",
      canManageBilling: true,
      canBuyCredits: true,
      hasPurchaseHistory: true,
      autoTopupStatus: "needs_attention",
      autoTopupPaymentIssue: "needs_review",
      resetText: "Renews in 8d",
      primaryOwnerName: null,
    });
    expect(underReview.headline).toBe("Auto-reload payment under review");
    expect(underReview.body).not.toMatch(/declined/i);
    expect(underReview.primaryCta).toEqual({
      label: "Contact support",
      action: "contact_support",
    });
  });

  it("shows available top-up credits alongside the monthly meter", () => {
    const model = resolveCreditSpotlightModel({
      creditState: "low",
      isGuest: false,
      plan: "pro",
      canManageBilling: true,
      canBuyCredits: true,
      hasPurchaseHistory: true,
      autoTopupStatus: "not_active",
      resetText: "Renews in 12d",
      primaryOwnerName: null,
    });

    render(
      <SidebarCreditsSpotlight
        eligible
        storageKey="mcpjam:credits-spotlight-seen:org_topup:100:low"
        organizationId="org_topup"
        organizationName="Acme"
        plan="pro"
        hasPurchaseHistory
        meterLabel="Monthly credits"
        remaining={0}
        total={5000}
        topUpRemaining={200}
        resetText="Renews in 12d"
        model={model}
        ownerRecipients={[]}
        anchor={<button type="button">Credits</button>}
        onExplorePlans={vi.fn()}
        onBuyCredits={vi.fn()}
        onOpenBilling={vi.fn()}
      />,
    );

    const topUpRow = screen.getByTestId("sidebar-credits-spotlight-topup");
    expect(topUpRow).toHaveTextContent("Top-up credits");
    expect(topUpRow).toHaveTextContent("200");
  });

  it("does not track plan_limit_owner_request_copied when clipboard write rejects", async () => {
    const writeText = vi.fn().mockRejectedValue(new Error("Permission denied"));
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    const model = resolveCreditSpotlightModel({
      creditState: "low",
      isGuest: false,
      plan: "pro",
      organizationName: "Acme",
      canManageBilling: false,
      canBuyCredits: false,
      hasPurchaseHistory: false,
      resetText: "Renews in 12d",
      primaryOwnerName: "Maya Chen",
    });

    render(
      <SidebarCreditsSpotlight
        eligible
        storageKey="mcpjam:credits-spotlight-seen:org_clip:100:low"
        organizationId="org_clip"
        organizationName="Acme"
        plan="pro"
        hasPurchaseHistory={false}
        meterLabel="Monthly credits"
        remaining={200}
        total={5000}
        resetText="Renews in 12d"
        model={model}
        ownerRecipients={[{ email: "maya@acme.test", name: "Maya Chen" }]}
        anchor={<button type="button">Credits</button>}
        onExplorePlans={vi.fn()}
        onBuyCredits={vi.fn()}
        onOpenBilling={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Copy message" }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledTimes(1);
    });
    expect(
      screen.queryByRole("button", { name: "Copied" }),
    ).not.toBeInTheDocument();
    expect(mockTrack).not.toHaveBeenCalledWith(
      "plan_limit_owner_request_copied",
      expect.anything(),
    );
  });

  it("keeps reactive exhaustion suppressed across reloads and skips empty spotlight when reactive modal is open", () => {
    const futureReset = Date.now() + 60 * 60 * 1000;
    const model = resolveCreditSpotlightModel({
      creditState: "empty",
      isGuest: false,
      plan: "pro",
      canManageBilling: true,
      canBuyCredits: true,
      hasPurchaseHistory: false,
      resetText: "Renews in 1d",
      primaryOwnerName: null,
    });

    const { unmount } = render(
      <SidebarCreditsSpotlight
        eligible
        storageKey="mcpjam:credits-spotlight-seen:org_reload:100:empty"
        organizationId="org_reload"
        organizationName="Acme"
        plan="pro"
        hasPurchaseHistory={false}
        meterLabel="Monthly credits"
        remaining={0}
        total={5000}
        resetAt={futureReset}
        resetText="Renews in 1d"
        model={model}
        ownerRecipients={[]}
        anchor={<button type="button">Credits</button>}
        onExplorePlans={vi.fn()}
        onBuyCredits={vi.fn()}
        onOpenBilling={vi.fn()}
      />,
    );
    unmount();

    // Simulate reload: in-memory Zustand state resets while localStorage persists.
    useMCPJamLimitDialogStore.setState({
      isOpen: false,
      hasPendingLimit: false,
      outOfCreditsDismissed: false,
      outOfCreditsDismissedOrganizationId: null,
      authStatus: "signedIn",
      notifiedKeys: new Set(),
      staleWaveKeys: new Set(),
      shortfall: null,
    });

    // Ordinary exhaustion refusal stays suppressed for the same cycle.
    useMCPJamLimitDialogStore.getState().notifyLimitHit({
      organizationId: "org_reload",
      runId: "run_after_reload",
    });
    expect(useMCPJamLimitDialogStore.getState().isOpen).toBe(false);

    // User-initiated dialog is NOT suppressed.
    useMCPJamLimitDialogStore.getState().notifyLimitHit({
      organizationId: "org_reload",
      userInitiated: true,
    });
    expect(useMCPJamLimitDialogStore.getState().isOpen).toBe(true);

    // The dialog already showed this warning, even after the user closes it.
    const second = render(
      <SidebarCreditsSpotlight
        eligible
        storageKey="mcpjam:credits-spotlight-seen:org_reload:200:empty"
        organizationId="org_reload"
        organizationName="Acme"
        plan="pro"
        hasPurchaseHistory={false}
        meterLabel="Monthly credits"
        remaining={0}
        total={5000}
        resetAt={futureReset}
        resetText="Renews in 1d"
        model={model}
        ownerRecipients={[]}
        anchor={<button type="button">Credits</button>}
        onExplorePlans={vi.fn()}
        onBuyCredits={vi.fn()}
        onOpenBilling={vi.fn()}
      />,
    );
    expect(screen.queryByTestId("spotlight-body")).not.toBeInTheDocument();
    act(() => useMCPJamLimitDialogStore.getState().dismiss());
    expect(screen.queryByTestId("spotlight-body")).not.toBeInTheDocument();
    second.unmount();

    // If credits are restored while the app was closed, observeBalance(org, false)
    // clears the persisted dismissal so running out again opens the dialog.
    useMCPJamLimitDialogStore.setState({
      isOpen: false,
      hasPendingLimit: false,
      outOfCreditsDismissed: false,
      outOfCreditsDismissedOrganizationId: null,
      balanceOutByOrganization: {},
      authStatus: "signedIn",
      notifiedKeys: new Set(),
      staleWaveKeys: new Set(),
      shortfall: null,
    });
    useMCPJamLimitDialogStore.getState().observeBalance("org_reload", false);
    useMCPJamLimitDialogStore.getState().notifyLimitHit({
      organizationId: "org_reload",
      runId: "run_after_teammate_topup",
    });
    expect(useMCPJamLimitDialogStore.getState().isOpen).toBe(true);
  });
});
