import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";

const { toastSuccessMock, toastInfoMock, billing } = vi.hoisted(() => ({
  toastSuccessMock: vi.fn(),
  toastInfoMock: vi.fn(),
  billing: {
    status: undefined as
      | { plan: string; billingInterval?: string | null }
      | undefined,
    byOrg: {} as Record<string, { plan: string; billingInterval?: string }>,
  },
}));

vi.mock("sonner", () => ({
  toast: { success: toastSuccessMock, info: toastInfoMock, error: vi.fn() },
}));

vi.mock("@/hooks/useOrganizationBilling", () => ({
  useOrganizationBillingStatus: (organizationId: string | null) =>
    organizationId
      ? (billing.byOrg[organizationId] ?? billing.status)
      : undefined,
}));

import {
  PLAN_CHECKOUT_PENDING_MESSAGE,
  PLAN_CHECKOUT_SUCCESS_MESSAGE,
  usePlanCheckoutReturn,
  withPlanCheckoutTarget,
} from "../usePlanCheckoutReturn";

/** A finished checkout's params, as the backend returns them. */
const bought = (plan: "pro" | "team", interval: "monthly" | "annual") => {
  const url = new URL(
    withPlanCheckoutTarget("https://app.test/", plan, interval),
  );
  url.searchParams.set("plan_checkout", "success");
  return url.search;
};

function visit(search: string) {
  window.history.replaceState(null, "", `/organizations/org_1/plans${search}`);
}

afterEach(() => {
  toastSuccessMock.mockReset();
  toastInfoMock.mockReset();
  billing.status = undefined;
  billing.byOrg = {};
  window.history.replaceState(null, "", "/");
});

describe("usePlanCheckoutReturn", () => {
  it("waits for billing to show the new plan before telling the person to go back to their agent", () => {
    visit(`${bought("pro", "monthly")}&tab=plans`);
    billing.status = { plan: "free", billingInterval: null };
    const { rerender } = renderHook(() => usePlanCheckoutReturn("org_1"));
    expect(toastInfoMock).toHaveBeenCalledWith(
      PLAN_CHECKOUT_PENDING_MESSAGE,
      expect.objectContaining({ id: expect.any(String) }),
    );
    expect(toastSuccessMock).not.toHaveBeenCalled();
    // The marker is cleared, other params kept, so a reload says nothing.
    expect(window.location.search).toBe("?tab=plans");

    billing.status = { plan: "pro", billingInterval: "monthly" };
    rerender();
    expect(toastSuccessMock).toHaveBeenCalledTimes(1);
    expect(toastSuccessMock).toHaveBeenCalledWith(
      PLAN_CHECKOUT_SUCCESS_MESSAGE,
      { id: toastInfoMock.mock.calls[0]![1].id },
    );
  });

  it("confirms a plan that billing already shows on the first read", () => {
    visit(bought("pro", "annual"));
    billing.status = { plan: "pro", billingInterval: "annual" };
    const { rerender } = renderHook(() => usePlanCheckoutReturn("org_1"));
    rerender();
    expect(toastSuccessMock).toHaveBeenCalledTimes(1);
  });

  it("clears a cancelled checkout's target and says nothing", () => {
    visit("?plan_checkout_target=pro_monthly&tab=plans");
    billing.status = { plan: "pro", billingInterval: "monthly" };
    renderHook(() => usePlanCheckoutReturn("org_1"));
    expect(toastInfoMock).not.toHaveBeenCalled();
    expect(toastSuccessMock).not.toHaveBeenCalled();
    expect(window.location.search).toBe("?tab=plans");
  });

  it("confirms only the organization whose checkout returned", () => {
    visit(bought("pro", "monthly"));
    billing.byOrg = {
      org_a: { plan: "free" },
      org_b: { plan: "pro", billingInterval: "monthly" },
    };
    const { rerender } = renderHook(
      ({ organizationId }) => usePlanCheckoutReturn(organizationId),
      { initialProps: { organizationId: "org_a" } },
    );

    rerender({ organizationId: "org_b" });
    expect(toastSuccessMock).not.toHaveBeenCalled();

    billing.byOrg.org_a = { plan: "pro", billingInterval: "monthly" };
    rerender({ organizationId: "org_b" });
    expect(toastSuccessMock).toHaveBeenCalledTimes(1);
  });

  it("waits for a paid organization's plan to change before confirming", () => {
    visit(bought("team", "monthly"));
    billing.status = { plan: "pro", billingInterval: "monthly" };
    const { rerender } = renderHook(() => usePlanCheckoutReturn("org_1"));
    rerender();
    expect(toastInfoMock).toHaveBeenCalledTimes(1);
    expect(toastSuccessMock).not.toHaveBeenCalled();

    billing.status = { plan: "team", billingInterval: "monthly" };
    rerender();
    expect(toastSuccessMock).toHaveBeenCalledTimes(1);
  });

  it("confirms a billing interval change on the same plan", () => {
    visit(bought("pro", "annual"));
    billing.status = { plan: "pro", billingInterval: "monthly" };
    const { rerender } = renderHook(() => usePlanCheckoutReturn("org_1"));
    rerender();
    expect(toastSuccessMock).not.toHaveBeenCalled();

    billing.status = { plan: "pro", billingInterval: "annual" };
    rerender();
    expect(toastSuccessMock).toHaveBeenCalledTimes(1);
  });

  it("leaves the marker to the page outside an organization", () => {
    window.history.replaceState(null, "", "/upgrade?plan_checkout=success");
    billing.status = { plan: "pro" };
    renderHook(() => usePlanCheckoutReturn(null));
    expect(toastInfoMock).not.toHaveBeenCalled();
    expect(toastSuccessMock).not.toHaveBeenCalled();
    expect(window.location.search).toBe("?plan_checkout=success");
  });

  it("leaves a limit-wall upgrade to its own confirmation", () => {
    visit("?plan_checkout=success&upgrade=return");
    billing.status = { plan: "pro" };
    renderHook(() => usePlanCheckoutReturn("org_1"));
    expect(toastInfoMock).not.toHaveBeenCalled();
    expect(toastSuccessMock).not.toHaveBeenCalled();
    expect(window.location.search).toBe("?upgrade=return");
  });

  it("keeps the router's history entry and the hash when clearing the marker", () => {
    const routerState = { usr: { from: "evals" }, key: "abc123", idx: 4 };
    window.history.replaceState(
      routerState,
      "",
      "/organizations/org_1/plans?plan_checkout=success&tab=plans#billing",
    );
    renderHook(() => usePlanCheckoutReturn("org_1"));
    expect(window.history.state).toEqual(routerState);
    expect(window.location.search).toBe("?tab=plans");
    expect(window.location.hash).toBe("#billing");
  });

  it("says nothing on a return without the success marker", () => {
    visit("?tab=plans");
    billing.status = { plan: "pro" };
    renderHook(() => usePlanCheckoutReturn("org_1"));
    expect(toastInfoMock).not.toHaveBeenCalled();
    expect(toastSuccessMock).not.toHaveBeenCalled();
    expect(window.location.search).toBe("?tab=plans");
  });
});
