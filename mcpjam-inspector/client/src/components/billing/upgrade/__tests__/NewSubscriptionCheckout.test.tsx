import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NewSubscriptionCheckout } from "../NewSubscriptionCheckout";
import { readUpgradeReturnTicket } from "../upgrade-storage";

const mockCreate = vi.fn();
vi.mock("convex/react", () => ({
  useAction: () => mockCreate,
}));

const mountTargets: string[] = [];
const mockConfirm = vi.fn();
const mockInitCheckout = vi.fn();

function element(name: string) {
  return {
    mount: (target: HTMLElement) => {
      mountTargets.push(`${name}:${target.dataset.testid}`);
    },
  };
}

function stubStripe() {
  mockInitCheckout.mockImplementation(() => ({
    createBillingAddressElement: () => element("address"),
    createTaxIdElement: () => element("taxId"),
    createPaymentElement: () => element("payment"),
    loadActions: async () => ({
      type: "success",
      actions: {
        confirm: mockConfirm,
        getSession: () => ({
          total: {
            total: { amount: "$288.00" },
            taxExclusive: { amount: "$0.00" },
          },
        }),
      },
    }),
    on: vi.fn(),
  }));
  Object.assign(window, {
    Stripe: () => ({ initCheckout: mockInitCheckout }),
  });
}

function renderCheckout(
  overrides: Partial<Parameters<typeof NewSubscriptionCheckout>[0]> = {},
) {
  const props = {
    organizationId: "org-1",
    tier: "pro" as const,
    interval: "annual" as const,
    source: "test",
    dueToday: "$288",
    currentPlan: "free",
    track: vi.fn(),
    onTotals: vi.fn(),
    onPaid: vi.fn(),
    onBusyChange: vi.fn(),
    ...overrides,
  };
  return { props, ...render(<NewSubscriptionCheckout {...props} />) };
}

describe("NewSubscriptionCheckout", () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    mountTargets.length = 0;
    mockCreate.mockReset();
    mockConfirm.mockReset();
    mockInitCheckout.mockReset();
    mockCreate.mockResolvedValue({
      clientSecret: "cs_secret_1",
      publishableKey: "pk_test_1",
    });
    stubStripe();
  });
  afterEach(() => {
    Reflect.deleteProperty(window, "Stripe");
  });

  it("mounts address, tax ID and payment, and reads the total up front", async () => {
    const { props } = renderCheckout();
    await waitFor(() =>
      expect(screen.getByTestId("upgrade-submit")).toBeEnabled(),
    );
    expect(mountTargets).toEqual([
      "address:upgrade-address",
      "taxId:upgrade-tax-id",
      "payment:upgrade-payment",
    ]);
    expect(props.onTotals).toHaveBeenCalledWith({
      total: "$288.00",
      tax: "$0.00",
    });
  });

  it("reuses the open session instead of creating another", async () => {
    const first = renderCheckout();
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.getByTestId("upgrade-submit")).toBeEnabled(),
    );
    first.unmount();
    renderCheckout();
    await waitFor(() => expect(mockInitCheckout).toHaveBeenCalledTimes(2));
    expect(mockCreate).toHaveBeenCalledTimes(1);
  });

  it("starts a new session when the return path differs", async () => {
    const first = renderCheckout();
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    first.unmount();
    window.history.replaceState(null, "", "/upgrade?return=%2Fevals");
    renderCheckout();
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(2));
    window.history.replaceState(null, "", "/");
  });

  it("records a return ticket and confirms with Stripe", async () => {
    mockConfirm.mockResolvedValue({ type: "success" });
    const { props } = renderCheckout();
    await waitFor(() =>
      expect(screen.getByTestId("upgrade-submit")).toBeEnabled(),
    );
    await userEvent.click(screen.getByTestId("upgrade-submit"));
    expect(mockConfirm).toHaveBeenCalledWith({ redirect: "if_required" });
    expect(props.onPaid).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("upgrade-submit")).toHaveTextContent(
      "Processing payment…",
    );
    expect(props.track).toHaveBeenCalledWith("upgrade_payment_submitted");
    expect(readUpgradeReturnTicket()).toMatchObject({
      organizationId: "org-1",
      tier: "pro",
      fromPlan: "free",
    });
  });

  it("shows Stripe's message when confirmation fails", async () => {
    mockConfirm.mockResolvedValue({
      type: "error",
      error: { message: "Your card was declined." },
    });
    const { props } = renderCheckout();
    await waitFor(() =>
      expect(screen.getByTestId("upgrade-submit")).toBeEnabled(),
    );
    await userEvent.click(screen.getByTestId("upgrade-submit"));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Your card was declined.",
    );
    expect(props.track).toHaveBeenCalledWith("upgrade_payment_failed", {
      reason: "confirm_error",
    });
  });

  it("shows an error when the session can't be created", async () => {
    mockCreate.mockRejectedValue(new Error("Too many checkout attempts."));
    renderCheckout();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Too many checkout attempts.",
    );
    expect(mockInitCheckout).not.toHaveBeenCalled();
  });
});
