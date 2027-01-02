import { StrictMode } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { ConvexError } from "convex/values";
import { checkProperty } from "@mcpjam/testing/property";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NewSubscriptionCheckout } from "../NewSubscriptionCheckout";
import { PaidPlanChange } from "../PaidPlanChange";

// One action mock serves both components: each test renders only one of them.
const action = vi.fn();
vi.mock("convex/react", () => ({
  useAction: () => action,
}));

// Every mocked call settles on the microtask queue, so draining it is enough.
const settle = () =>
  act(async () => {
    for (let turn = 0; turn < 50; turn++) await Promise.resolve();
  });

const SESSION = { clientSecret: "cs_test_made_up", publishableKey: "pk_test" };

function stripe(outcome: "ready" | "throws" | "actions_error") {
  Object.assign(window, {
    Stripe: () => ({
      initCheckout: () => {
        if (outcome === "throws") throw new Error("stripe said no");
        const element = () => ({ mount: () => {} });
        return {
          createBillingAddressElement: element,
          createTaxIdElement: element,
          createPaymentElement: element,
          on: () => {},
          loadActions: async () =>
            outcome === "actions_error"
              ? { type: "error", error: { message: "no actions" } }
              : {
                  type: "success",
                  actions: {
                    confirm: vi.fn(),
                    getSession: () => ({ status: { type: "open" } }),
                  },
                },
        };
      },
    }),
  });
}

const alreadyPaid = new ConvexError({
  code: "billing_checkout_already_completed",
  message: "already paid",
});
const refusals = [
  new Error("[Request ID: abc] Server Error"),
  new ConvexError({
    code: "billing_checkout_rate_limited",
    message: "Too many checkout attempts.",
  }),
];

function checkout(track: () => void, resumed: boolean) {
  return (
    <NewSubscriptionCheckout
      userId="user-1"
      organizationId="org-1"
      tier="pro"
      interval="annual"
      source="test"
      dueToday="$288"
      currentPlan="free"
      currentState="free"
      track={track}
      onTotals={() => {}}
      onPaid={() => {}}
      onBusyChange={() => {}}
      onAlreadyPaid={() => {}}
      resumed={resumed}
    />
  );
}

const failures = (track: ReturnType<typeof vi.fn>, reason: string) =>
  track.mock.calls.filter(
    ([event, props]) =>
      event === "upgrade_payment_failed" && props.reason === reason,
  ).length;

describe("upgrade load failures reach the funnel", () => {
  afterEach(() => {
    cleanup();
    action.mockReset();
    window.sessionStorage.clear();
    Reflect.deleteProperty(window, "Stripe");
  });

  it("counts a card form that fails to load once, and nothing else", async () => {
    const report = await checkProperty(
      async (draw) => {
        cleanup();
        action.mockReset();
        window.sessionStorage.clear();
        const server = draw.pick(["session", "refusal", "already_paid"]);
        const provider = draw.pick([
          "ready",
          "throws",
          "actions_error",
        ] as const);
        const resumed = draw.pick([false, true]);
        const leaves = draw.pick([false, true]);
        const strict = draw.pick([false, true]);
        if (server === "session") action.mockResolvedValue(SESSION);
        else
          action.mockRejectedValue(
            server === "already_paid" ? alreadyPaid : draw.pick(refusals),
          );
        stripe(provider);
        const track = vi.fn();
        const node = checkout(track, resumed);
        const view = render(strict ? <StrictMode>{node}</StrictMode> : node);
        if (leaves) view.unmount();
        await settle();
        const broken =
          !leaves &&
          (server === "refusal" ||
            (server === "session" && provider !== "ready"));
        draw.saw(broken ? "failed load" : "no failed load");
        const counted = failures(track, "form_load_failed");
        if (counted !== (broken ? 1 : 0))
          return `counted ${counted} for ${server}/${provider} resumed=${resumed} leaves=${leaves} strict=${strict}`;
        if (broken && !screen.queryByRole("alert")) return "no visible error";
        const loaded =
          !leaves && server === "session" && provider === "ready" && !resumed;
        if (
          loaded &&
          screen.getByTestId("upgrade-submit").hasAttribute("disabled")
        )
          return "form never settled";
      },
      { everyCase: true, maxCases: 200 },
    );
    expect(report.saw["failed load"]).toBeGreaterThan(0);
    expect(report.saw["no failed load"]).toBeGreaterThan(0);
  });

  it("counts a plan-change quote that fails to load once, and nothing else", async () => {
    const report = await checkProperty(
      async (draw) => {
        cleanup();
        action.mockReset();
        const fails = draw.pick([false, true]);
        const leaves = draw.pick([false, true]);
        const strict = draw.pick([false, true]);
        if (fails) action.mockRejectedValue(draw.pick(refusals));
        else
          action.mockResolvedValue({
            amountDueCents: 100,
            taxCents: 0,
            currency: "usd",
            card: null,
          });
        const track = vi.fn();
        const node = (
          <PaidPlanChange
            organizationId="org-1"
            tier="team"
            interval="monthly"
            returnUrl="https://app.mcpjam.com/upgrade"
            track={track}
            onTotals={() => {}}
            onLeave={() => {}}
            onBusyChange={() => {}}
          />
        );
        const view = render(strict ? <StrictMode>{node}</StrictMode> : node);
        if (leaves) view.unmount();
        await settle();
        const broken = fails && !leaves;
        draw.saw(broken ? "failed quote" : "no failed quote");
        const counted = failures(track, "quote_load_failed");
        if (counted !== (broken ? 1 : 0))
          return `counted ${counted} fails=${fails} leaves=${leaves} strict=${strict}`;
        if (track.mock.calls.length !== counted)
          return "tracked something else";
      },
      { everyCase: true, maxCases: 20 },
    );
    expect(report.saw["failed quote"]).toBeGreaterThan(0);
    expect(report.saw["no failed quote"]).toBeGreaterThan(0);
  });
});
