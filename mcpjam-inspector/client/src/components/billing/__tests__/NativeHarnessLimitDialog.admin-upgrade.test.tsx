import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useNativeHarnessLimitDialogStore } from "@/stores/native-harness-limit-dialog-store";
import { NativeHarnessLimitDialog } from "../NativeHarnessLimitDialog";

// The real `useUpgradeCheckout` runs here, so the confirmation gate, the flag
// sent to the server and the result handling are the code under test. Only
// the billing query and the browser side effects are stubbed.
const { billing, startPlanChange, toastSuccess, toastError } = vi.hoisted(
  () => ({
    billing: {
      canManageBilling: false,
      canUpgradePlan: true as boolean | undefined,
      plan: "pro",
    },
    startPlanChange: vi.fn(),
    toastSuccess: vi.fn(),
    toastError: vi.fn(),
  }),
);

vi.mock("@/hooks/useOrganizationBilling", () => ({
  useOrganizationBilling: () => ({
    billingStatus: {
      plan: billing.plan,
      effectivePlan: billing.plan,
      billingInterval: "monthly",
      stripeSeatQuantity: 3,
      organizationName: "Acme Robotics",
      canManageBilling: billing.canManageBilling,
      canUpgradePlan: billing.canUpgradePlan,
    },
    planCatalog: {
      currency: "USD",
      plans: {
        pro: {
          plan: "pro",
          isSelfServe: true,
          displayName: "Pro",
          billingModel: "flat",
          prices: { monthly: 2_900, annual: null },
          limits: {},
          checkout: { plan: "pro", supportedIntervals: ["monthly"] },
        },
        team: {
          plan: "team",
          isSelfServe: true,
          displayName: "Team",
          billingModel: "per_seat",
          prices: { monthly: 3_800, annual: null },
          limits: {},
          checkout: { plan: "team", supportedIntervals: ["monthly"] },
        },
      },
    },
    startPlanChange,
    isStartingPlanChange: false,
    isLoadingBilling: false,
    isLoadingPlanCatalog: false,
  }),
}));

vi.mock("@workos-inc/authkit-react", () => ({
  useAuth: () => ({ user: { id: "user-1" }, isLoading: false }),
}));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("@/lib/toast", () => ({
  toast: { success: toastSuccess, error: toastError, info: vi.fn() },
}));
vi.mock("@/hooks/use-upgrade-request-recipients", () => ({
  useUpgradeRequestRecipients: () => ({
    recipients: [{ email: "dana@acme.test", name: "Dana Ruiz" }],
    isLoading: false,
  }),
}));
vi.mock("@/hooks/use-native-harness-trial", () => ({
  useNativeHarnessTrial: () => null,
}));
vi.mock("@/state/app-state-context", () => ({
  useOptionalSharedAppState: () => null,
}));
vi.mock("../use-native-harness-switch", () => ({
  useNativeHarnessSwitch: () => ({
    switchCount: 0,
    isSwitching: false,
    switchClients: vi.fn(),
  }),
}));

const assignSpy = vi.fn();
const ORIGINAL_LOCATION = window.location;

beforeEach(() => {
  billing.canManageBilling = false;
  billing.canUpgradePlan = true;
  billing.plan = "pro";
  startPlanChange.mockReset();
  startPlanChange.mockResolvedValue({
    kind: "updated",
    subscription: { plan: "team" },
  });
  toastSuccess.mockReset();
  toastError.mockReset();
  assignSpy.mockReset();
  Object.defineProperty(window, "location", {
    configurable: true,
    value: { href: "http://localhost/evals", assign: assignSpy },
  });
  useNativeHarnessLimitDialogStore.setState({
    notice: null,
    noticeKeys: [],
    notifiedKeys: new Set(),
    afterSwitch: null,
  });
  useNativeHarnessLimitDialogStore.getState().open({ organizationId: "org-1" });
});

afterEach(() => {
  Object.defineProperty(window, "location", {
    configurable: true,
    value: ORIGINAL_LOCATION,
  });
  act(() => useNativeHarnessLimitDialogStore.getState().close());
});

async function clickUpgrade() {
  await userEvent.click(screen.getByRole("button", { name: "Upgrade" }));
}

const confirmDialog = () =>
  screen.getByRole("dialog", { name: "Confirm your plan" });

describe("NativeHarnessLimitDialog for an admin on a paid plan", () => {
  it("asks for confirmation before changing the subscription", async () => {
    render(<NativeHarnessLimitDialog />);
    await clickUpgrade();

    const dialog = await waitFor(confirmDialog);
    expect(startPlanChange).not.toHaveBeenCalled();
    expect(dialog).toHaveTextContent("Pro");
    expect(dialog).toHaveTextContent("Team");
    expect(dialog).toHaveTextContent("Monthly");
    expect(within(dialog).getByTestId("plan-confirm-charge")).toHaveTextContent(
      "$114 per month (3 seats)",
    );
    expect(dialog).toHaveTextContent(
      "Confirming upgrades the plan now, with no further step.",
    );
    expect(dialog).toHaveTextContent(
      "The prorated difference is added to your next invoice.",
    );
    expect(dialog).not.toHaveTextContent("card on file");
  });

  it("sends the confirmation flag and shows success without leaving the app", async () => {
    render(<NativeHarnessLimitDialog />);
    await clickUpgrade();
    await userEvent.click(
      within(await waitFor(confirmDialog)).getByTestId("plan-confirm-cta"),
    );

    expect(startPlanChange).toHaveBeenCalledTimes(1);
    expect(startPlanChange).toHaveBeenCalledWith(
      expect.any(String),
      "team",
      "monthly",
      { confirmPaidPlanChange: true },
    );
    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith("Plan updated to Team."),
    );
    expect(assignSpy).not.toHaveBeenCalled();
    expect(useNativeHarnessLimitDialogStore.getState().notice).toBeNull();
    expect(
      screen.queryByRole("dialog", { name: "Confirm your plan" }),
    ).toBeNull();
  });

  it("sends nothing when the admin cancels", async () => {
    render(<NativeHarnessLimitDialog />);
    await clickUpgrade();
    await userEvent.click(
      within(await waitFor(confirmDialog)).getByRole("button", {
        name: "Cancel",
      }),
    );

    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Confirm your plan" }),
      ).toBeNull(),
    );
    expect(startPlanChange).not.toHaveBeenCalled();
    expect(useNativeHarnessLimitDialogStore.getState().notice).not.toBeNull();
  });

  it("leaves the owner's path as it was", async () => {
    billing.canManageBilling = true;
    startPlanChange.mockResolvedValue({
      kind: "portal",
      portalUrl: "https://billing.stripe.com/p/session_1",
      subscription: { plan: "pro" },
    });
    render(<NativeHarnessLimitDialog />);
    await clickUpgrade();

    await waitFor(() =>
      expect(assignSpy).toHaveBeenCalledWith(
        "https://billing.stripe.com/p/session_1",
      ),
    );
    expect(startPlanChange).toHaveBeenCalledWith(
      expect.any(String),
      "team",
      "monthly",
      { confirmPaidPlanChange: false },
    );
    expect(
      screen.queryByRole("dialog", { name: "Confirm your plan" }),
    ).toBeNull();
  });

  it("still gives a member the request instead of an upgrade", () => {
    billing.canUpgradePlan = false;
    render(<NativeHarnessLimitDialog />);

    expect(screen.queryByRole("button", { name: "Upgrade" })).toBeNull();
    expect(screen.getByTestId("request-upgrade-mail")).toBeInTheDocument();
    expect(startPlanChange).not.toHaveBeenCalled();
  });
});
