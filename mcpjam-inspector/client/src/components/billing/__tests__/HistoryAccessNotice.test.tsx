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
const mockTrack = vi.fn();

vi.mock("@/lib/analytics", () => ({
  track: (...args: unknown[]) => mockTrack(...args),
}));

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

  it("renders exact 7-day notice, tracks impression once, and tracks upgrade click", () => {
    setFreeHistoryAccessState({ organizationId: "org_free", isLimited: true });

    const { rerender } = render(<HistoryAccessNotice surface="swarms" />);

    expect(screen.getByTestId("history-access-notice")).toBeInTheDocument();
    expect(screen.getByText(HISTORY_ACCESS_UPGRADE_COPY)).toBeInTheDocument();
    expect(HISTORY_ACCESS_UPGRADE_COPY).toBe(
      "Showing the last 7 days. Upgrade to access full history.",
    );
    expect(HISTORY_ACCESS_EMPTY_COPY).toBe(
      "You can only view the last 7 days of history on the Free plan. Upgrade to access full history.",
    );
    expect(HISTORY_ACCESS_EXPIRED_LINK_COPY).toBe(
      "This page is outside your Free plan's 7-day history window.",
    );
    expect(HISTORY_ACCESS_UPGRADE_COPY).not.toContain("—");
    expect(HISTORY_ACCESS_EMPTY_COPY).not.toContain("—");
    expect(HISTORY_ACCESS_EXPIRED_LINK_COPY).not.toContain("—");

    rerender(<HistoryAccessNotice surface="swarms" />);
    expect(mockTrack).toHaveBeenCalledTimes(1);
    expect(mockTrack).toHaveBeenCalledWith("plan_limit_history_notice_shown", {
      location: "swarms",
      organization_id: "org_free",
      surface: "swarms",
      variant: "banner",
      context: "list",
    });

    fireEvent.click(screen.getByRole("button", { name: "Upgrade" }));
    expect(mockTrack).toHaveBeenCalledWith(
      "plan_limit_history_upgrade_clicked",
      {
        location: "swarms",
        organization_id: "org_free",
        surface: "swarms",
        variant: "banner",
        context: "list",
      },
    );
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
        <HistoryAccessErrorBoundary surface="conformance">
          <ThrowLimited />
        </HistoryAccessErrorBoundary>,
      );
      expect(screen.getByTestId("history-access-blocked")).toBeInTheDocument();
      expect(
        screen.getByText(HISTORY_ACCESS_EXPIRED_LINK_COPY),
      ).toBeInTheDocument();
      expect(mockTrack).toHaveBeenCalledWith(
        "plan_limit_history_expired_link_shown",
        {
          location: "conformance",
          organization_id: "org_free",
          surface: "conformance",
        },
      );
      fireEvent.click(screen.getByRole("button", { name: "Upgrade" }));
      expect(mockTrack).toHaveBeenCalledWith(
        "plan_limit_history_upgrade_clicked",
        {
          location: "conformance",
          organization_id: "org_free",
          surface: "conformance",
          variant: "expired_link",
          context: "expired_link",
        },
      );
      expect(mockNavigateApp).toHaveBeenCalledWith(
        "/organizations/org_free/plans",
      );
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });
});
