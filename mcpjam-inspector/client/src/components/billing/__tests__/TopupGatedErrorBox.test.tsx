import { useMCPJamLimitDialogStore } from "@/stores/mcpjam-limit-dialog-store";
const billingState = vi.hoisted(() => ({ effectivePlan: "team", canManageBilling: true, isLoadingBilling: false }));
vi.mock("@/hooks/use-upgrade-checkout", () => ({ useUpgradeCheckout: () => billingState }));
const billingAction = vi.hoisted(() => vi.fn());
vi.mock("@/lib/billing-error-telemetry", () => ({ trackBillingErrorAction: billingAction }));
import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

import { TopupGatedErrorBox } from "../TopupGatedErrorBox";

let presetsState:
  | Array<{
      packageId: string;
      priceCents: number;
      displayPrice: string;
      displayCredits: string;
    }>
  | undefined;
let presetsLoadingState: boolean;
let presetQueryShouldThrow = false;

const sendRequestMock = vi.hoisted(() =>
  vi.fn().mockResolvedValue({
    status: "sent",
    recipientCount: 1,
    primaryOwnerName: null,
  }),
);
vi.mock("convex/react", () => ({
  useMutation: () => sendRequestMock,
}));

vi.mock("@workos-inc/authkit-react", () => ({
  useAuth: () => ({
    isLoading: false,
    user: { id: "user-1" },
    signIn: vi.fn(),
  }),
}));

vi.mock("@/hooks/useCreditTopup", () => ({
  useCreditTopupPresets: ({ skip }: { skip?: boolean } = {}) => {
    if (skip) {
      return { presets: undefined, isLoading: false };
    }
    if (presetQueryShouldThrow) {
      throw new Error(
        "Could not find public function for 'billing:getCreditTopupPresets'"
      );
    }
    return { presets: presetsState, isLoading: presetsLoadingState };
  },
}));

// Note: rate-limit errors (`user_rate_limit` / `mcpjam_rate_limit`) are now
// owned by the global MCPJamLimitDialog modal — the inline ErrorBox returns
// null for them. We exercise TopupGatedErrorBox's CTA-gating logic against
// a non-rate-limit platform error so the inline banner is still rendered.
const RATE_LIMIT_PROPS = {
  message: "Provider unavailable. Try again later.",
  code: "provider_error",
  isRetryable: false,
  isMCPJamPlatformError: true,
  onResetChat: () => {},
};

describe("TopupGatedErrorBox", () => {
  beforeEach(() => {
    Object.assign(billingState, { effectivePlan: "team", canManageBilling: true, isLoadingBilling: false });
    presetsState = [
      {
        packageId: "credits_500",
        priceCents: 500,
        displayPrice: "$5",
        displayCredits: "500 credits",
      },
      {
        packageId: "credits_1000",
        priceCents: 1000,
        displayPrice: "$10",
        displayCredits: "1,000 credits",
      },
      {
        packageId: "credits_2000",
        priceCents: 2000,
        displayPrice: "$20",
        displayCredits: "2,000 credits",
      },
    ];
    presetsLoadingState = false;
    presetQueryShouldThrow = false;
  });

  it("does not render the Buy credits CTA when canTopUp is false", () => {
    render(
      <TopupGatedErrorBox
        {...RATE_LIMIT_PROPS}
        canTopUp={false}
        onTopUp={vi.fn()}
      />
    );
    expect(
      screen.queryByRole("button", { name: /Buy credits to keep chatting/ })
    ).not.toBeInTheDocument();
  });

  it("renders the Buy credits CTA when canTopUp is true and presets are available", () => {
    render(
      <TopupGatedErrorBox
        {...RATE_LIMIT_PROPS}
        canTopUp
        canManageCredits
        onTopUp={vi.fn()}
      />
    );
    expect(
      screen.getByRole("button", { name: /Buy credits to keep chatting/ })
    ).toBeInTheDocument();
  });

  it("shows the ask-admin hint instead of the Buy credits CTA when the user cannot manage credits", () => {
    render(
      <TopupGatedErrorBox
        {...RATE_LIMIT_PROPS}
        canTopUp
        canManageCredits={false}
        onTopUp={vi.fn()}
      />
    );
    expect(
      screen.queryByRole("button", { name: /Buy credits to keep chatting/ })
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Request credits" })
    ).toBeInTheDocument();
  });

  it("hides the Buy credits CTA when canTopUp is true but presets are empty", () => {
    Object.assign(billingState, { effectivePlan: "team", canManageBilling: true, isLoadingBilling: false });
    presetsState = [];
    render(
      <TopupGatedErrorBox
        {...RATE_LIMIT_PROPS}
        canTopUp
        canManageCredits
        onTopUp={vi.fn()}
      />
    );
    expect(
      screen.queryByRole("button", { name: /Buy credits to keep chatting/ })
    ).not.toBeInTheDocument();
  });

  it("hides the Buy credits CTA while presets are still loading", () => {
    presetsState = undefined;
    presetsLoadingState = true;
    render(
      <TopupGatedErrorBox
        {...RATE_LIMIT_PROPS}
        canTopUp
        canManageCredits
        onTopUp={vi.fn()}
      />
    );
    expect(
      screen.queryByRole("button", { name: /Buy credits to keep chatting/ })
    ).not.toBeInTheDocument();
  });

  it("falls back to a plain ErrorBox when the preset query throws", () => {
    presetQueryShouldThrow = true;
    // Suppress React's expected error log noise from the boundary catch.
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    render(
      <TopupGatedErrorBox
        {...RATE_LIMIT_PROPS}
        canTopUp
        canManageCredits
        onTopUp={vi.fn()}
      />
    );
    expect(
      screen.queryByRole("button", { name: /Buy credits to keep chatting/ })
    ).not.toBeInTheDocument();
    // The error copy is still rendered so the user understands what
    // happened, just without the gated Top-up CTA.
    expect(
      screen.getAllByText(/isn't responding right now/i).length
    ).toBeGreaterThanOrEqual(1);
    errorSpy.mockRestore();
  });

  it.each([
    ["free", true, true, "Compare plans"],
    ["free", false, true, "Request upgrade"],
    ["free", false, false, "Request upgrade"],
    ["team", false, false, "Request credits"],
  ])("routes %s credit recovery to a plan-aware dialog", (plan, owner, manager, label) => {
    Object.assign(billingState, { effectivePlan: plan, canManageBilling: owner, isLoadingBilling: false });
    const purchase = vi.fn();
    render(<TopupGatedErrorBox {...RATE_LIMIT_PROPS} canTopUp canManageCredits={manager} organizationId="billed-org" onTopUp={purchase} />);
    useMCPJamLimitDialogStore.getState().setAuthStatus("signedIn");
    fireEvent.click(screen.getByRole("button", { name: label }));
    expect(purchase).not.toHaveBeenCalled();
    expect(useMCPJamLimitDialogStore.getState()).toMatchObject({ organizationId: "billed-org" });
  });

  it.each([
    ["free", true, true, "Compare plans", "upgrade"],
    ["free", false, true, "Request upgrade", "request_owner"],
    ["team", true, true, "Buy credits to keep chatting", "buy_credits"],
    ["team", false, false, "Request credits", "request_owner"],
  ])("reports a %s viewer's credit button on the free allowance banner", (plan, owner, manager, label, action) => {
    Object.assign(billingState, { effectivePlan: plan, canManageBilling: owner, isLoadingBilling: false });
    billingAction.mockReset();
    presetQueryShouldThrow = false;
    render(<TopupGatedErrorBox message="Unavailable" code="platform_free_budget_exhausted" canTopUp canManageCredits={manager} organizationId="billed-org" onTopUp={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: label }));
    expect(billingAction).toHaveBeenCalledExactlyOnceWith({ errorCode: "platform_free_budget_exhausted", action, activity: "chat" });
  });

  it("does not advertise an upgrade before billing resolves", () => {
    Object.assign(billingState, { effectivePlan: "free", canManageBilling: true, isLoadingBilling: true });
    render(<TopupGatedErrorBox {...RATE_LIMIT_PROPS} canTopUp canManageCredits organizationId="org-1" />);
    expect(screen.queryByRole("button", { name: /Compare plans|Buy credits|Request/ })).not.toBeInTheDocument();
  });

  it("sends requestKind update_card from Playground Ask to update card", async () => {
    Object.assign(billingState, { effectivePlan: "pro", canManageBilling: false, isLoadingBilling: false });
    sendRequestMock.mockClear();
    render(
      <TopupGatedErrorBox
        message="Card declined"
        code="auto_topup_declined"
        organizationId="org-1"
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Ask to update card" }));
    expect(sendRequestMock).toHaveBeenCalledWith({
      organizationId: "org-1",
      requestKind: "update_card",
      creditState: "empty",
    });
  });

  it("sends requestKind spend_limit from Playground Ask to update", async () => {
    Object.assign(billingState, { effectivePlan: "pro", canManageBilling: false, isLoadingBilling: false });
    sendRequestMock.mockClear();
    render(
      <TopupGatedErrorBox
        message="Spend limit reached"
        code="spend_budget_reached"
        organizationId="org-1"
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Ask to update" }));
    expect(sendRequestMock).toHaveBeenCalledWith({
      organizationId: "org-1",
      requestKind: "spend_limit",
      creditState: "empty",
    });
  });
});
