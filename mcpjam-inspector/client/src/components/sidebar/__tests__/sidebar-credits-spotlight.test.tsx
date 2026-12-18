import { fireEvent, render, screen, waitFor } from "@testing-library/react";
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
      autoTopupStatus: "enrolled",
      resetText: "Renews in 12d",
      primaryOwnerName: null,
    });
    expect(repeatEnrolled.tertiaryLink).toBeNull();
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
});
