import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { ConvexError } from "convex/values";
import type { PremiumnessState } from "@/hooks/useOrganizationBilling";
import {
  HistoryAccessErrorBoundary,
  HistoryAccessNotice,
  isFreeHistoryAccessLimited,
  setFreeHistoryAccessState,
} from "../HistoryAccessNotice";
import {
  getBillingErrorMessage,
  HISTORY_ACCESS_EMPTY_COPY,
  HISTORY_ACCESS_EXPIRED_LINK_COPY,
  HISTORY_ACCESS_LIMITED_ERROR_CODE,
  HISTORY_ACCESS_UPGRADE_COPY,
  isHistoryAccessLimitedError,
} from "@/lib/billing-entitlements";

const mockNavigate = vi.fn();
const mockNavigateApp = vi.fn();

vi.mock("@/lib/app-navigation", () => ({
  useAppNavigate: () => mockNavigate,
  navigateApp: (...args: unknown[]) => mockNavigateApp(...args),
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
      "Showing the last 7 days of history. Upgrade to access full history.",
    );
    expect(HISTORY_ACCESS_EMPTY_COPY).toBe(
      "You can only view the last 7 days of history with your Free plan. Upgrade to access full history.",
    );
    expect(HISTORY_ACCESS_EXPIRED_LINK_COPY).toBe(
      "This page is outside your Free plan's 7-day history window.",
    );
    expect(HISTORY_ACCESS_UPGRADE_COPY).not.toContain("—");
    expect(HISTORY_ACCESS_EMPTY_COPY).not.toContain("—");
    expect(HISTORY_ACCESS_EXPIRED_LINK_COPY).not.toContain("—");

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

  it("renders empty-history copy when context is empty", () => {
    setFreeHistoryAccessState({ organizationId: "org_free", isLimited: true });

    render(<HistoryAccessNotice context="empty" />);
    expect(screen.getByText(HISTORY_ACCESS_EMPTY_COPY)).toBeInTheDocument();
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
      "This page is outside your Free plan's 7-day history window.",
    );
  });

  it("recovers from HISTORY_ACCESS_LIMITED errors with upgrade action", () => {
    setFreeHistoryAccessState({ organizationId: "org_free", isLimited: true });
    function ThrowLimited(): null {
      throw new ConvexError({
        code: HISTORY_ACCESS_LIMITED_ERROR_CODE,
        message: HISTORY_ACCESS_EXPIRED_LINK_COPY,
      });
    }
    const consoleErrorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    try {
      render(
        <HistoryAccessErrorBoundary>
          <ThrowLimited />
        </HistoryAccessErrorBoundary>,
      );
      expect(screen.getByTestId("history-access-blocked")).toBeInTheDocument();
      expect(
        screen.getByText(HISTORY_ACCESS_EXPIRED_LINK_COPY),
      ).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Upgrade" }));
      expect(mockNavigateApp).toHaveBeenCalledWith(
        "/organizations/org_free/plans",
      );
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });
});
