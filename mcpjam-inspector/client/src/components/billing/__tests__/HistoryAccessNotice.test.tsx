import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { ConvexError } from "convex/values";
import {
  HistoryAccessNotice,
  setActiveBillingOrganizationId,
} from "../HistoryAccessNotice";
import {
  getBillingErrorMessage,
  HISTORY_ACCESS_LIMITED_ERROR_CODE,
  HISTORY_ACCESS_UPGRADE_COPY,
  isHistoryAccessLimitedError,
} from "@/lib/billing-entitlements";

const mockNavigate = vi.fn();
const mockUseOrganizationBillingStatus = vi.fn();

vi.mock("@/lib/app-navigation", () => ({
  useAppNavigate: () => mockNavigate,
  buildOrganizationPath: (orgId: string, section: string) =>
    `/organizations/${orgId}/${section}`,
}));

vi.mock("@/hooks/useOrganizationBilling", () => ({
  useOrganizationBillingStatus: (...args: unknown[]) =>
    mockUseOrganizationBillingStatus(...args),
}));

describe("HistoryAccessNotice", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setActiveBillingOrganizationId("org_free");
  });

  it("renders exact 7-day notice and navigates to plans on Free", () => {
    mockUseOrganizationBillingStatus.mockReturnValue({
      billingConfigured: true,
      effectivePlan: "free",
      trialStatus: "none",
      canManageBilling: true,
    });

    render(<HistoryAccessNotice />);

    expect(screen.getByTestId("history-access-notice")).toBeInTheDocument();
    expect(screen.getByText(HISTORY_ACCESS_UPGRADE_COPY)).toBeInTheDocument();
    expect(HISTORY_ACCESS_UPGRADE_COPY).toBe(
      "Last 7 days. Upgrade to access full history.",
    );
    expect(HISTORY_ACCESS_UPGRADE_COPY).not.toContain("—");

    fireEvent.click(screen.getByRole("button", { name: "Upgrade" }));
    expect(mockNavigate).toHaveBeenCalledWith("/organizations/org_free/plans");
  });

  it("renders compact variant on Free", () => {
    mockUseOrganizationBillingStatus.mockReturnValue({
      billingConfigured: true,
      effectivePlan: "free",
      trialStatus: "none",
      canManageBilling: true,
    });

    render(<HistoryAccessNotice variant="compact" organizationId="org_123" />);
    expect(screen.getByText(HISTORY_ACCESS_UPGRADE_COPY)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Upgrade" }));
    expect(mockNavigate).toHaveBeenCalledWith("/organizations/org_123/plans");
  });

  it("hides notice on paid plans and active trials", () => {
    mockUseOrganizationBillingStatus.mockReturnValue({
      billingConfigured: true,
      effectivePlan: "pro",
      trialStatus: "none",
      canManageBilling: true,
    });
    const { rerender } = render(<HistoryAccessNotice />);
    expect(
      screen.queryByTestId("history-access-notice"),
    ).not.toBeInTheDocument();

    mockUseOrganizationBillingStatus.mockReturnValue({
      billingConfigured: true,
      effectivePlan: "free",
      trialStatus: "active",
      canManageBilling: true,
    });
    rerender(<HistoryAccessNotice />);
    expect(
      screen.queryByTestId("history-access-notice"),
    ).not.toBeInTheDocument();
  });

  it("classifies HISTORY_ACCESS_LIMITED billing errors with exact copy", () => {
    const err = new ConvexError({
      code: HISTORY_ACCESS_LIMITED_ERROR_CODE,
      message: HISTORY_ACCESS_UPGRADE_COPY,
    });
    expect(isHistoryAccessLimitedError(err)).toBe(true);
    expect(getBillingErrorMessage(err, "Fallback")).toBe(
      "Last 7 days. Upgrade to access full history.",
    );
  });
});
