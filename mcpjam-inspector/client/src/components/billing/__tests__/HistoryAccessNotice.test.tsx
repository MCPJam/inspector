import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { ConvexError } from "convex/values";
import type { PremiumnessState } from "@/hooks/useOrganizationBilling";
import {
  HistoryAccessNotice,
  isFreeHistoryAccessLimited,
  setFreeHistoryAccessState,
} from "../HistoryAccessNotice";
import {
  getBillingErrorMessage,
  HISTORY_ACCESS_LIMITED_ERROR_CODE,
  HISTORY_ACCESS_UPGRADE_COPY,
  isHistoryAccessLimitedError,
} from "@/lib/billing-entitlements";

const mockNavigate = vi.fn();

vi.mock("@/lib/app-navigation", () => ({
  useAppNavigate: () => mockNavigate,
  buildOrganizationPath: (orgId: string, section: string) =>
    `/organizations/${orgId}/${section}`,
}));

function makePremiumness(
  overrides: Partial<PremiumnessState> = {},
): PremiumnessState {
  return {
    plan: "free",
    enforcementState: "active",
    effectivePlan: "free",
    billingInterval: null,
    source: "free",
    decisionRequired: false,
    gates: [],
    ...overrides,
  };
}

describe("HistoryAccessNotice", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setFreeHistoryAccessState({ organizationId: null, isLimited: false });
  });

  it("enforces Free history limit only when billing enforcement is active and outside trial", () => {
    expect(isFreeHistoryAccessLimited(makePremiumness())).toBe(true);
    expect(
      isFreeHistoryAccessLimited(
        makePremiumness({ enforcementState: "disabled" }),
      ),
    ).toBe(false);
    expect(
      isFreeHistoryAccessLimited(makePremiumness({ effectivePlan: "pro" })),
    ).toBe(false);
    expect(
      isFreeHistoryAccessLimited(makePremiumness({ source: "trial" })),
    ).toBe(false);
    expect(isFreeHistoryAccessLimited(undefined)).toBe(false);
  });

  it("renders exact 7-day notice and navigates to plans on Free", () => {
    setFreeHistoryAccessState({ organizationId: "org_free", isLimited: true });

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

  it("renders compact variant on Free with explicit organizationId", () => {
    setFreeHistoryAccessState({ organizationId: "org_free", isLimited: true });

    render(<HistoryAccessNotice variant="compact" organizationId="org_123" />);
    expect(screen.getByText(HISTORY_ACCESS_UPGRADE_COPY)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Upgrade" }));
    expect(mockNavigate).toHaveBeenCalledWith("/organizations/org_123/plans");
  });

  it("hides notice when history access is unlimited", () => {
    setFreeHistoryAccessState({ organizationId: "org_pro", isLimited: false });
    render(<HistoryAccessNotice />);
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
