import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  useCreditBalance,
  useCreditOrganizationId,
  useOutOfCredits,
} from "@/hooks/useCreditBalance";
import { writeStoredActiveOrganizationId } from "@/lib/active-organization-storage";
import { useMCPJamLimitDialogStore } from "@/stores/mcpjam-limit-dialog-store";

const mocks = vi.hoisted(() => ({
  convexAuth: {
    isAuthenticated: false,
    isLoading: false,
  },
  workosAuth: {
    user: null as { id: string } | null,
    isLoading: false,
  },
  queryResult: undefined as unknown,
  useQuery: vi.fn(),
}));

vi.mock("convex/react", () => ({
  useConvexAuth: () => mocks.convexAuth,
}));

// The balance is a soft read. Route it through `mocks.useQuery` so the
// assertions keep reading as (name, args), "skip" included.
vi.mock("@/hooks/use-soft-query", () => ({
  useSoftQuery: (name: string, args: unknown) => {
    const result = mocks.useQuery(name, args);
    return result instanceof Error
      ? { data: undefined, error: result }
      : { data: result, error: undefined };
  },
}));

vi.mock("@workos-inc/authkit-react", () => ({
  useAuth: () => mocks.workosAuth,
}));

describe("useCreditBalance", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.convexAuth.isAuthenticated = false;
    mocks.convexAuth.isLoading = false;
    mocks.workosAuth.user = null;
    mocks.workosAuth.isLoading = false;
    mocks.queryResult = {
      paidCreditsRemaining: 0,
      hasPurchaseHistory: false,
      freeDailyPercentUsed: 65,
      freeDailyResetAt: 1_777_777_777_000,
      freeDailyCreditsRemaining: 7,
      freeDailyCreditsTotal: 20,
      walletLocked: false,
    };
    mocks.useQuery.mockImplementation((_name: unknown, args: unknown) =>
      args === "skip" ? undefined : mocks.queryResult
    );
    localStorage.clear();
    useMCPJamLimitDialogStore.setState({
      authStatus: "loading",
      hasPendingLimit: false,
      outOfCreditsHit: false,
      outOfCreditsOrganizationId: null,
      outOfCreditsDismissed: false,
      outOfCreditsDismissedOrganizationId: null,
      balanceOutByOrganization: {},
      isOpen: false,
      intent: null,
      organizationId: null,
      pendingInput: null,
    });
  });

  it("uses the signed-in actor's active organization when no project is known", () => {
    mocks.workosAuth.user = { id: "owner" };
    writeStoredActiveOrganizationId("owner", "org-active");
    writeStoredActiveOrganizationId("other-user", "org-other");

    const { result, rerender } = renderHook(
      ({ projectOrg }: { projectOrg?: string }) => useCreditOrganizationId(projectOrg),
      { initialProps: {} },
    );
    expect(result.current).toBe("org-active");
    rerender({ projectOrg: "org-project" });
    expect(result.current).toBe("org-project");
    mocks.workosAuth.user = null;
    rerender({});
    expect(result.current).toBeUndefined();
  });

  // The sidebar and the chat input read this on every page; a failed balance
  // has to leave them rendering, with no balance and no endless skeleton.
  it("reads a failed balance as settled with no balance, without throwing", () => {
    mocks.convexAuth.isAuthenticated = true;
    mocks.workosAuth.user = { id: "user_123" };
    mocks.useQuery.mockImplementation((_name: unknown, args: unknown) =>
      args === "skip"
        ? undefined
        : new Error("[CONVEX Q(billing:getCreditBalance)] Server Error")
    );

    const { result } = renderHook(() =>
      useCreditBalance({ organizationId: "org-1" })
    );

    expect(result.current.balance).toBeUndefined();
    expect(result.current.isLoading).toBe(false);
  });

  it("does not apply an org-specific limit hit to a different resolved org", () => {
    mocks.convexAuth.isAuthenticated = true;
    mocks.workosAuth.user = { id: "user_123" };
    localStorage.setItem("active-organization-id:user_123", "org-2");
    useMCPJamLimitDialogStore.setState({
      outOfCreditsHit: true,
      outOfCreditsOrganizationId: "org-1",
    });

    const { result } = renderHook(() => useOutOfCredits());

    expect(result.current).toBe(false);
  });

  it("clears the local limit hit once the balance query confirms the org is out", async () => {
    mocks.convexAuth.isAuthenticated = true;
    mocks.workosAuth.user = { id: "user_123" };
    localStorage.setItem("active-organization-id:user_123", "org-1");
    mocks.queryResult = {
      paidCreditsRemaining: 0,
      hasPurchaseHistory: false,
      freeDailyPercentUsed: 100,
      freeDailyResetAt: 1_777_777_777_000,
      freeDailyCreditsRemaining: 0,
      freeDailyCreditsTotal: 20,
      walletLocked: false,
    };
    useMCPJamLimitDialogStore.setState({
      outOfCreditsHit: true,
      outOfCreditsOrganizationId: "org-1",
    });

    const { result } = renderHook(() => useOutOfCredits());

    expect(result.current).toBe(true);
    await waitFor(() => {
      expect(useMCPJamLimitDialogStore.getState().outOfCreditsHit).toBe(false);
    });
  });

  it("ends a dismissed dialog only when the balance goes from empty to funded", () => {
    mocks.convexAuth.isAuthenticated = true;
    mocks.workosAuth.user = { id: "user_123" };
    localStorage.setItem("active-organization-id:user_123", "org-1");
    const balance = (freeDailyCreditsRemaining: number) => ({
      paidCreditsRemaining: 0,
      hasPurchaseHistory: false,
      freeDailyPercentUsed: 100,
      freeDailyResetAt: 1_777_777_777_000,
      freeDailyCreditsRemaining,
      freeDailyCreditsTotal: 20,
      walletLocked: false,
    });
    useMCPJamLimitDialogStore.setState({
      outOfCreditsDismissed: true,
      outOfCreditsDismissedOrganizationId: "org-1",
    });

    // Funded from the start (credits held by in-flight work): still dismissed.
    mocks.queryResult = balance(5);
    const { rerender } = renderHook(() => useOutOfCredits());
    expect(useMCPJamLimitDialogStore.getState().outOfCreditsDismissed).toBe(
      true
    );

    mocks.queryResult = balance(0);
    rerender();
    expect(useMCPJamLimitDialogStore.getState().outOfCreditsDismissed).toBe(
      true
    );

    mocks.queryResult = balance(20);
    rerender();
    expect(useMCPJamLimitDialogStore.getState().outOfCreditsDismissed).toBe(
      false
    );
  });

  it("ends a dismissal on a fresh view when credits came back while none watched", () => {
    mocks.convexAuth.isAuthenticated = true;
    mocks.workosAuth.user = { id: "user_123" };
    localStorage.setItem("active-organization-id:user_123", "org-1");
    // Last read empty by a view that has since unmounted.
    useMCPJamLimitDialogStore.setState({
      outOfCreditsDismissed: true,
      outOfCreditsDismissedOrganizationId: "org-1",
      balanceOutByOrganization: { "org-1": true },
    });

    renderHook(() => useOutOfCredits());

    expect(useMCPJamLimitDialogStore.getState().outOfCreditsDismissed).toBe(
      false
    );
  });

  it("keeps an organization's dismissal when another, funded one is read", () => {
    mocks.convexAuth.isAuthenticated = true;
    mocks.workosAuth.user = { id: "user_123" };
    localStorage.setItem("active-organization-id:user_123", "org-2");
    useMCPJamLimitDialogStore.setState({
      outOfCreditsDismissed: true,
      outOfCreditsDismissedOrganizationId: "org-1",
      balanceOutByOrganization: { "org-1": true },
    });

    renderHook(() => useOutOfCredits());

    expect(useMCPJamLimitDialogStore.getState()).toMatchObject({
      outOfCreditsDismissed: true,
      balanceOutByOrganization: { "org-1": true, "org-2": false },
    });
  });
});


describe("contract credit expiry", () => {
  it("clears a local limit and expires in an open tab", () => {
    vi.useFakeTimers();
    const now = Date.now();
    mocks.convexAuth.isAuthenticated = true;
    mocks.convexAuth.isLoading = false;
    mocks.workosAuth.user = { id: "contract-owner" };
    mocks.workosAuth.isLoading = false;
    mocks.queryResult = { unlimitedCreditsUntil: now + 1000, paidCreditsRemaining: 0,
      freeDailyCreditsRemaining: 0, billingModel: "monthly_per_seat" };
    mocks.useQuery.mockImplementation(() => mocks.queryResult);
    const { result, unmount } = renderHook(() => useOutOfCredits("contract-org"));
    expect(result.current).toBe(false);
    act(() => { vi.advanceTimersByTime(1001); });
    expect(result.current).toBe(true);
    unmount();
    vi.useRealTimers();
  });
});
