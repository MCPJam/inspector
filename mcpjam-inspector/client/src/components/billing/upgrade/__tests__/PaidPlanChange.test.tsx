import { StrictMode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PaidPlanChange } from "../PaidPlanChange";

const actions = { preview: vi.fn(), start: vi.fn() };
vi.mock("convex/react", () => ({
  useAction: (ref: unknown) => {
    const name = String(
      (ref as Record<symbol, unknown>)[Symbol.for("functionName")] ?? ref,
    );
    return name.includes("preview") ? actions.preview : actions.start;
  },
}));

const preview = {
  prorationDate: 1_800_000_000,
  amountDueCents: 13_200,
  subtotalCents: 12_000,
  taxCents: 1_200,
  currency: "usd",
  nextRenewalUnitAmountCents: 24_900,
  nextInvoice: null as null | {
    amountCents: number;
    prorationCents: number;
    taxCents: number;
    dueAt: number;
  },
  card: { brand: "visa", last4: "4242", expMonth: 12, expYear: 2099 },
};

function renderChange(overrides: { onTotals?: () => void } = {}) {
  const onLeave = vi.fn();
  const track = vi.fn();
  const view = render(
    <PaidPlanChange
      organizationId="org-1"
      tier="team"
      interval="monthly"
      returnUrl="https://app.mcpjam.com/upgrade?plan=team"
      track={track}
      onTotals={overrides.onTotals ?? (() => {})}
      onLeave={onLeave}
      onBusyChange={vi.fn()}
    />,
  );
  return { onLeave, track, view };
}

describe("PaidPlanChange", () => {
  const assign = vi.fn();
  beforeEach(() => {
    Object.values(actions).forEach((fn) => fn.mockReset());
    assign.mockReset();
    actions.preview.mockResolvedValue(preview);
    vi.stubGlobal("location", { ...window.location, assign });
  });

  it("shows Stripe's preview and the saved card without charging", async () => {
    const onTotals = vi.fn();
    renderChange({ onTotals });
    expect(
      await screen.findByRole("button", { name: "Continue to confirm" }),
    ).toBeInTheDocument();
    expect(screen.getByText("•••• 4242")).toBeInTheDocument();
    expect(onTotals).toHaveBeenCalledWith({
      total: "$132.00",
      tax: "$12.00",
      taxMinor: 1_200,
    });
    expect(actions.start).not.toHaveBeenCalled();
    expect(
      screen.getByText(/Stripe charges your card \$132\.00 when you confirm/),
    ).toBeInTheDocument();
  });

  it("says nothing is due today when Stripe defers the proration", async () => {
    actions.preview.mockResolvedValue({
      ...preview,
      amountDueCents: 0,
      taxCents: 0,
      nextInvoice: {
        amountCents: 46_897,
        prorationCents: 21_997,
        taxCents: 0,
        dueAt: Date.UTC(2027, 0, 2, 12) / 1000,
      },
    });
    const onTotals = vi.fn();
    renderChange({ onTotals });
    expect(
      await screen.findByText(
        "Nothing is charged today. Your plan changes when you confirm on the next page. Your Jan 2, 2027 invoice of $468.97 includes $219.97 for the rest of this billing period.",
      ),
    ).toBeInTheDocument();
    expect(onTotals).toHaveBeenCalledWith({
      total: "$0.00",
      tax: "$0.00",
      taxMinor: 0,
    });
  });

  it("opens Stripe's confirm page for the change and returns to /upgrade", async () => {
    actions.start.mockResolvedValue({
      kind: "portal",
      portalUrl: "https://billing.stripe.com/p/session/x",
    });
    const { onLeave, track } = renderChange();
    await userEvent.click(
      await screen.findByRole("button", { name: "Continue to confirm" }),
    );
    await waitFor(() =>
      expect(assign).toHaveBeenCalledWith(
        "https://billing.stripe.com/p/session/x",
      ),
    );
    expect(actions.start).toHaveBeenCalledWith({
      organizationId: "org-1",
      tier: "team",
      billingInterval: "monthly",
      returnUrl: "https://app.mcpjam.com/upgrade?plan=team",
    });
    expect(onLeave).toHaveBeenCalledWith(true);
    expect(track).toHaveBeenCalledWith("upgrade_payment_submitted", {
      destination: "stripe_portal",
    });
  });

  it("stays on the page with an error when Stripe can't be opened", async () => {
    actions.start.mockRejectedValue(new Error("boom"));
    const { onLeave, track } = renderChange();
    await userEvent.click(
      await screen.findByRole("button", { name: "Continue to confirm" }),
    );
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(onLeave).not.toHaveBeenCalled();
    expect(assign).not.toHaveBeenCalled();
    expect(track).toHaveBeenCalledWith("upgrade_payment_failed", {
      reason: "portal_start_failed",
    });
    expect(
      screen.getByRole("button", { name: "Continue to confirm" }),
    ).toBeEnabled();
  });

  it("drops a quote that lands after the interval switched away", async () => {
    let resolve: (value: typeof preview) => void = () => {};
    actions.preview.mockReturnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const onTotals = vi.fn();
    const { view } = renderChange({ onTotals });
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
          returnUrl="https://app.mcpjam.com/upgrade"
          track={vi.fn()}
          onTotals={() => {}}
          onLeave={vi.fn()}
          onBusyChange={vi.fn()}
        />
      </StrictMode>,
    );
    expect(
      await screen.findByRole("button", { name: "Continue to confirm" }),
    ).toBeInTheDocument();
  });
});
