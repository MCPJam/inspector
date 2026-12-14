import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ConvexError } from "convex/values";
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
let sessionStatus: "open" | "complete" = "open";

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
          status: { type: sessionStatus },
          total: {
            total: { amount: "$288.00" },
            taxExclusive: { amount: "$0.00", minorUnitsAmount: 0 },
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
    userId: "user-1",
    organizationId: "org-1",
    tier: "pro" as const,
    interval: "annual" as const,
    source: "test",
    dueToday: "$288",
    currentPlan: "free",
    currentState: "free" as const,
    track: vi.fn(),
    onTotals: vi.fn(),
    onPaid: vi.fn(),
    onBusyChange: vi.fn(),
    onAlreadyPaid: vi.fn(),
    ...overrides,
  };
  return { props, ...render(<NewSubscriptionCheckout {...props} />) };
}

describe("NewSubscriptionCheckout", () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    sessionStatus = "open";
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
      taxMinor: 0,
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
    expect(props.onPaid).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-1", fromPlan: "free" }),
    );
    expect(screen.getByTestId("upgrade-submit")).toHaveTextContent(
      "Processing payment…",
    );
    expect(props.track).toHaveBeenCalledWith("upgrade_payment_submitted", {
      redirect: false,
    });
    expect(readUpgradeReturnTicket("user-1")).toMatchObject({
      organizationId: "org-1",
      tier: "pro",
      fromPlan: "free",
      fromState: "free",
      session: { clientSecret: "cs_secret_1", publishableKey: "pk_test_1" },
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
    expect(props.track).not.toHaveBeenCalledWith(
      "upgrade_payment_submitted",
      expect.anything(),
    );
    expect(readUpgradeReturnTicket("user-1")).toBeNull();
  });

  it("says the buyer can leave after 30 s of processing a paid-in-place card", async () => {
    mockConfirm.mockResolvedValue({ type: "success" });
    renderCheckout();
    await waitFor(() =>
      expect(screen.getByTestId("upgrade-submit")).toBeEnabled(),
    );
    await userEvent.click(screen.getByTestId("upgrade-submit"));
    const note = screen.getByText(/This usually takes a few seconds/);
    fireEvent.animationEnd(note);
    expect(screen.getByTestId("upgrade-processing-slow")).toHaveTextContent(
      "You can leave this page",
    );
  });

  it("hands off to processing when the server says this org already paid", async () => {
    mockCreate.mockRejectedValue(
      new ConvexError({
        code: "billing_checkout_already_completed",
        message: "already paid",
      }),
    );
    const { props } = renderCheckout();
    await waitFor(() => expect(props.onAlreadyPaid).toHaveBeenCalled());
    expect(mountTargets).toEqual([]);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows the backend's message, not Convex's raw server error", async () => {
    mockCreate.mockRejectedValue(
      new ConvexError({
        code: "billing_checkout_rate_limited",
        message: "Too many checkout attempts. Try again in 30 seconds.",
      }),
    );
    renderCheckout();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Too many checkout attempts. Try again in 30 seconds.",
    );
  });

  it("falls back to a plain message for an unexpected server error", async () => {
    mockCreate.mockRejectedValue(new Error("[Request ID: abc] Server Error"));
    renderCheckout();
    const alert = await screen.findByRole("alert");
    expect(alert).not.toHaveTextContent("Server Error");
  });

  const ticketSession = {
    clientSecret: "cs_secret_paid",
    publishableKey: "pk_test_1",
  };

  it("after a redirect, waits when the ticket's session is complete", async () => {
    sessionStatus = "complete";
    const onResumed = vi.fn();
    renderCheckout({ resumed: true, resumeSession: ticketSession, onResumed });
    await waitFor(() => expect(onResumed).toHaveBeenCalledWith("complete"));
    expect(mockInitCheckout).toHaveBeenCalledWith(
      expect.objectContaining({ clientSecret: "cs_secret_paid" }),
    );
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it("after a redirect, offers a retry on the same session when it is still open", async () => {
    const onResumed = vi.fn();
    const { props } = renderCheckout({
      resumed: true,
      resumeSession: ticketSession,
      onResumed,
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Your payment didn't go through.",
    );
    expect(onResumed).toHaveBeenCalledWith("retry");
    expect(props.track).toHaveBeenCalledWith("upgrade_payment_failed", {
      reason: "redirect_incomplete",
    });
    await waitFor(() =>
      expect(screen.getByTestId("upgrade-submit")).toBeEnabled(),
    );
    expect(mockInitCheckout).toHaveBeenCalledTimes(1);
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it("after a redirect without the ticket's session, shows an error and a fresh form", async () => {
    const onResumed = vi.fn();
    renderCheckout({ resumed: true, onResumed });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "We couldn't check your payment with Stripe.",
    );
    expect(onResumed).toHaveBeenCalledWith("retry");
    await waitFor(() =>
      expect(screen.getByTestId("upgrade-submit")).toBeEnabled(),
    );
    expect(mockCreate).toHaveBeenCalledTimes(1);
  });

  it("after a redirect, shows an error and a fresh form when Stripe can't read the session", async () => {
    stubStripe();
    const working = mockInitCheckout.getMockImplementation()!;
    mockInitCheckout
      .mockImplementationOnce(() => {
        throw new Error("No such checkout session");
      })
      .mockImplementation(working);
    const onResumed = vi.fn();
    const { props } = renderCheckout({
      resumed: true,
      resumeSession: ticketSession,
      onResumed,
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "We couldn't check your payment with Stripe.",
    );
    expect(onResumed).toHaveBeenCalledWith("retry");
    expect(props.track).toHaveBeenCalledWith("upgrade_payment_failed", {
      reason: "redirect_unreadable",
    });
    await waitFor(() =>
      expect(screen.getByTestId("upgrade-submit")).toBeEnabled(),
    );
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
