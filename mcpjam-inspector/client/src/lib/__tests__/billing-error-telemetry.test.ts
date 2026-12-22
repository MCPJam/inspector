import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const trackMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/analytics", () => ({ track: trackMock }));

// The 10-second merge lives in module state, so each test gets a fresh module.
const load = () => import("../billing-error-telemetry");

beforeEach(() => {
  vi.resetModules();
  trackMock.mockReset();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-03T12:00:00Z"));
  window.history.replaceState({}, "", "/");
});

afterEach(() => {
  vi.useRealTimers();
});

describe("trackBillingErrorShown", () => {
  it("sends the refusal with closed values and the refusing organization", async () => {
    const { trackBillingErrorShown } = await load();
    trackBillingErrorShown({
      errorCode: "credits_exhausted",
      backendCode: "user_rate_limit",
      limitKind: "credits",
      display: "dialog",
      activity: "swarm",
      organizationId: "org-1",
      plan: "free",
      role: "owner",
    });

    expect(trackMock).toHaveBeenCalledExactlyOnceWith("billing_error_shown", {
      error_code: "credits_exhausted",
      backend_code: "user_rate_limit",
      limit_kind: "credits",
      surface: "web",
      activity: "swarm",
      display: "dialog",
      plan: "free",
      role: "owner",
      organization_id: "org-1",
    });
  });

  it("maps values outside the vocabulary and names the tab when the screen does not", async () => {
    window.history.replaceState({}, "", "/chat");
    const { trackBillingErrorShown } = await load();
    trackBillingErrorShown({
      errorCode: "credits_exhausted",
      backendCode: "some_new_code",
      display: "dialog",
      plan: "starter",
      role: "billing_admin",
    });

    expect(trackMock).toHaveBeenCalledWith(
      "billing_error_shown",
      expect.objectContaining({
        backend_code: "other",
        activity: "chat",
        plan: "unknown",
        role: "unknown",
        organization_id: null,
      }),
    );
  });

  it("counts the same code once within 10 seconds", async () => {
    const { trackBillingErrorShown } = await load();
    const refusal = {
      errorCode: "credits_exhausted",
      display: "dialog",
    } as const;

    trackBillingErrorShown(refusal);
    vi.advanceTimersByTime(9_999);
    trackBillingErrorShown(refusal);
    trackBillingErrorShown({ ...refusal, errorCode: "PLATFORM_FEE_REQUIRED" });
    vi.advanceTimersByTime(10_000);
    trackBillingErrorShown(refusal);

    expect(
      trackMock.mock.calls.map(([, props]) => props.error_code),
    ).toEqual([
      "credits_exhausted",
      "PLATFORM_FEE_REQUIRED",
      "credits_exhausted",
    ]);
  });
});

describe("the active organization", () => {
  it("fills in what the screen does not know", async () => {
    const { setBillingErrorContext, trackBillingErrorShown, trackBillingErrorAction } = await load();
    setBillingErrorContext({ organizationId: "org-1", plan: "team", role: "admin" });
    trackBillingErrorShown({ errorCode: "PLATFORM_FEE_REQUIRED", display: "message", plan: "free" });
    trackBillingErrorAction({ errorCode: "PLATFORM_FEE_REQUIRED", action: "upgrade" });

    expect(trackMock.mock.calls.map(([, props]) => props)).toEqual([
      expect.objectContaining({ organization_id: "org-1", plan: "free", role: "admin" }),
      expect.objectContaining({ organization_id: "org-1" }),
    ]);
  });

  it("says nothing about another organization's plan or role", async () => {
    const { setBillingErrorContext, trackBillingErrorShown } = await load();
    setBillingErrorContext({ organizationId: "org-1", plan: "team", role: "admin" });
    trackBillingErrorShown({ errorCode: "credits_exhausted", display: "dialog", organizationId: "org-2" });

    expect(trackMock).toHaveBeenCalledWith(
      "billing_error_shown",
      expect.objectContaining({ organization_id: "org-2", plan: "unknown", role: "unknown" }),
    );
  });
});

describe("trackBillingErrorAction", () => {
  it("sends what the person did next", async () => {
    window.history.replaceState({}, "", "/evals");
    const { trackBillingErrorAction } = await load();
    trackBillingErrorAction({
      errorCode: "credits_exhausted",
      action: "dismissed",
      organizationId: "org-1",
    });

    expect(trackMock).toHaveBeenCalledExactlyOnceWith("billing_error_action", {
      error_code: "credits_exhausted",
      action: "dismissed",
      surface: "web",
      activity: "evals",
      organization_id: "org-1",
    });
  });
});

describe("trackChatBannerRefusal", () => {
  it("reports the billing banners by the code the banner reads", async () => {
    const { trackChatBannerRefusal } = await load();
    for (const code of [
      "platform_free_budget_exhausted",
      "spend_budget_reached",
      "free_tier_model_restricted",
      "auto_topup_declined",
    ])
      trackChatBannerRefusal(code);

    expect(
      trackMock.mock.calls.map(([, props]) => [
        props.error_code,
        props.backend_code,
        props.display,
        props.activity,
      ]),
    ).toEqual([
      ["platform_free_budget_exhausted", "platform_free_budget_exhausted", "banner", "chat"],
      ["ORGANIZATION_SPEND_BUDGET_REACHED", "spend_budget_reached", "banner", "chat"],
      ["free_tier_model_restricted", "free_tier_model_restricted", "banner", "chat"],
      ["auto_topup_declined", "auto_topup_declined", "banner", "chat"],
    ]);
  });

  it("says nothing for any other chat error", async () => {
    const { trackChatBannerRefusal } = await load();
    for (const code of [undefined, "model_retired", "user_rate_limit", "account_suspended"])
      trackChatBannerRefusal(code);

    expect(trackMock).not.toHaveBeenCalled();
  });
});
