import { StrictMode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PaidPlanChange } from "../PaidPlanChange";

const actions = {
  preview: vi.fn(),
  confirm: vi.fn(),
  abandon: vi.fn(),
};
vi.mock("convex/react", () => ({
  useAction: (ref: unknown) => {
    const name = String(
      (ref as Record<symbol, unknown>)[Symbol.for("functionName")] ?? ref,
    );
    if (name.includes("preview")) return actions.preview;
    if (name.includes("confirm")) return actions.confirm;
    return actions.abandon;
  },
}));

const stripe = {
  authenticate: vi.fn(),
  createPaymentMethod: vi.fn(),
  mount: vi.fn(),
};
vi.mock("../plan-change-stripe", () => ({
  authenticatePlanChange: (...args: unknown[]) => stripe.authenticate(...args),
  mountPlanChangeCard: async () => (
    stripe.mount(),
    {
      createPaymentMethod: () => stripe.createPaymentMethod(),
      destroy: () => {},
    }
  ),
}));
vi.mock("../stripe-appearance", () => ({ buildStripeAppearance: () => ({}) }));

const preview = {
  prorationDate: 1_800_000_000,
  amountDueCents: 13_200,
  subtotalCents: 13_200,
  taxCents: 0,
  currency: "usd",
  nextRenewalUnitAmountCents: 24_900,
  card: { brand: "visa", last4: "4242", expMonth: 12, expYear: 2099 },
  publishableKey: "pk_test_x",
};

function renderChange() {
  const onPaid = vi.fn();
  const track = vi.fn();
  render(
    <PaidPlanChange
      organizationId="org-1"
      tier="team"
      interval="monthly"
      track={track}
      onTotals={() => {}}
      onPaid={onPaid}
      onBusyChange={vi.fn()}
    />,
  );
  return { onPaid, track };
}

describe("PaidPlanChange", () => {
  beforeEach(() => {
    Object.values(actions).forEach((fn) => fn.mockReset());
    Object.values(stripe).forEach((fn) => fn.mockReset());
    actions.preview.mockResolvedValue(preview);
  });

  it("charges the saved card with the previewed amount", async () => {
    actions.confirm.mockResolvedValue({
      status: "paid",
      stripeInvoiceId: "in_1",
    });
    const { onPaid } = renderChange();
    expect(await screen.findByText("•••• 4242")).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: "Confirm and pay $132.00" }),
    );
    await waitFor(() => expect(onPaid).toHaveBeenCalled());
    expect(
      screen.getByRole("button", { name: "Processing payment…" }),
    ).toBeDisabled();
    expect(actions.confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        prorationDate: preview.prorationDate,
        expectedAmountDueCents: 13_200,
        attemptId: expect.any(String),
        paymentMethodId: undefined,
      }),
    );
  });

  it("runs 3-D Secure once and voids the charge when it fails", async () => {
    actions.confirm.mockResolvedValue({
      status: "requires_action",
      clientSecret: "pi_secret",
      publishableKey: "pk_test_x",
      stripeInvoiceId: "in_2",
    });
    stripe.authenticate.mockRejectedValue(new Error("Authentication failed."));
    actions.abandon.mockResolvedValue({ status: "voided" });
    const { onPaid, track } = renderChange();
    await userEvent.click(
      await screen.findByRole("button", { name: /Confirm and pay/ }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Authentication failed.",
    );
    expect(stripe.authenticate).toHaveBeenCalledTimes(1);
    expect(actions.abandon).toHaveBeenCalledWith({
      organizationId: "org-1",
      stripeInvoiceId: "in_2",
    });
    expect(track).toHaveBeenCalledWith("upgrade_3ds_shown");
    expect(onPaid).not.toHaveBeenCalled();
  });

  it("re-quotes after amount_changed without remounting the card form", async () => {
    actions.preview
      .mockResolvedValueOnce({ ...preview, card: null })
      .mockResolvedValue({ ...preview, card: null, amountDueCents: 14_000 });
    actions.confirm.mockResolvedValueOnce({ status: "amount_changed" });
    stripe.createPaymentMethod.mockResolvedValue("pm_new");
    renderChange();
    expect(await screen.findByTestId("plan-change-card")).toBeInTheDocument();
    await waitFor(() => expect(stripe.mount).toHaveBeenCalledTimes(1));
    await userEvent.click(
      screen.getByRole("button", { name: /Confirm and pay/ }),
    );
    expect(
      await screen.findByRole("button", { name: "Confirm and pay $140.00" }),
    ).toBeInTheDocument();
    expect(actions.preview).toHaveBeenCalledTimes(2);
    expect(stripe.mount).toHaveBeenCalledTimes(1);
  });

  it("asks for a card when none is saved and sends the new card", async () => {
    actions.preview.mockResolvedValue({ ...preview, card: null });
    actions.confirm.mockResolvedValue({
      status: "paid",
      stripeInvoiceId: null,
    });
    stripe.createPaymentMethod.mockResolvedValue("pm_new");
    const { onPaid } = renderChange();
    expect(await screen.findByTestId("plan-change-card")).toBeInTheDocument();
    await waitFor(() =>
      expect(stripe.createPaymentMethod).not.toHaveBeenCalled(),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    await userEvent.click(
      screen.getByRole("button", { name: /Confirm and pay/ }),
    );
    await waitFor(() => expect(onPaid).toHaveBeenCalled());
    expect(actions.confirm).toHaveBeenCalledWith(
      expect.objectContaining({ paymentMethodId: "pm_new" }),
    );
  });

  it("shows the backend's decline message and keeps the plan", async () => {
    actions.confirm.mockResolvedValue({
      status: "failed",
      reason: "card_declined",
      message: "Your card was declined. Try a different card.",
    });
    const { onPaid } = renderChange();
    await userEvent.click(
      await screen.findByRole("button", { name: /Confirm and pay/ }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Your card was declined.",
    );
    expect(onPaid).not.toHaveBeenCalled();
  });
  it("drops a quote that lands after the interval switched away", async () => {
    let resolve: (value: typeof preview) => void = () => {};
    actions.preview.mockReturnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const onTotals = vi.fn();
    const view = render(
      <PaidPlanChange
        organizationId="org-1"
        tier="team"
        interval="monthly"
        track={vi.fn()}
        onTotals={onTotals}
        onPaid={vi.fn()}
        onBusyChange={vi.fn()}
      />,
    );
    view.unmount();
    resolve(preview);
    await new Promise((done) => setTimeout(done, 0));
    expect(onTotals).not.toHaveBeenCalled();
  });
  it("shows the quote under StrictMode's ref re-attach", async () => {
    render(
      <StrictMode>
        <PaidPlanChange
          organizationId="org-1"
          tier="team"
          interval="monthly"
          track={vi.fn()}
          onTotals={() => {}}
          onPaid={vi.fn()}
          onBusyChange={vi.fn()}
        />
      </StrictMode>,
    );
    expect(
      await screen.findByRole("button", { name: "Confirm and pay $132.00" }),
    ).toBeInTheDocument();
  });
});
