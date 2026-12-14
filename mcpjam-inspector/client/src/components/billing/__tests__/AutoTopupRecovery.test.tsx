import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AutoTopupRecovery } from "../AutoTopupRecovery";

const { useQuery } = vi.hoisted(() => ({ useQuery: vi.fn() }));
vi.mock("convex/react", () => ({ useQuery, useAction: () => vi.fn() }));
vi.mock("@/hooks/useAutoTopup", () => ({
  useAutoTopup: () => ({
    view: { paymentRecoveryAvailable: true, eligible: true },
    isLoading: false,
  }),
}));
vi.mock("@/lib/app-navigation", () => ({
  buildOrganizationPath: () => "/organizations/org-1/billing",
  useAppNavigate: () => vi.fn(),
  useCurrentSearchParam: () => "attempt",
}));
vi.mock("../AutoTopupDialogBody", () => ({ AutoTopupDialog: () => null }));

describe("AutoTopupRecovery", () => {
  it.each([
    [true, "Your card was declined."],
    [false, "The bank security check didn’t complete."],
  ])(
    "explains a terminal payment failure (declined: %s)",
    (paymentDeclined, message) => {
      useQuery.mockReturnValue({
        attemptId: "attempt",
        organizationName: "Org One",
        status: "failed",
        paymentDeclined,
        amountCents: 900,
        credits: 1000,
        cardLast4: "4242",
        expiresAt: Date.now(),
      });

      render(<AutoTopupRecovery organizationId="org-1" />);
      expect(screen.getByRole("status")).toHaveTextContent(message);
      expect(
        screen.getByRole("button", { name: "Manage auto-reload" }),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: "Confirm payment" }),
      ).not.toBeInTheDocument();
    },
  );
});
