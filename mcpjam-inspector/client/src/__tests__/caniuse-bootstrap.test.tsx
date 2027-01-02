import { act, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
const reportCaught = vi.hoisted(() => vi.fn());
const capabilityPage = vi.hoisted(() => vi.fn());
const posthogInit = vi.hoisted(() => vi.fn());
const loadedSdk = () => ({
  __loaded: true,
  has_opted_out_capturing: () => false,
});

// Analytics starts after the page renders. A test that ends first would leave
// its imports to load the next test's mocks.
const analyticsStarted = () =>
  vi.waitFor(() => expect(posthogInit).toHaveBeenCalled());

beforeEach(() => {
  vi.resetModules();
  reportCaught.mockReset();
  capabilityPage.mockReset();
  posthogInit.mockReset().mockImplementation(loadedSdk);
  document.body.innerHTML = '<div id="root"></div>';
  vi.doMock("../lib/sentry", () => ({ initSentry: vi.fn() }));
  vi.doMock("../lib/error-reporting", () => ({ reportCaught }));
  vi.doMock("posthog-js", () => ({ default: { init: posthogInit } }));
  vi.doMock("../lib/posthog-bundled-extensions", () => ({
    preloadPosthogBundledExtensions: vi.fn(async () => {}),
  }));
  vi.doMock("../lib/server-feature-flags", () => ({
    loadBootstrapFeatureFlags: vi.fn(async () => ({})),
  }));
  vi.doMock("../components/hosts/comparison/CaniuseComparePage", () => ({
    CaniuseComparePage: () => {
      throw new Error("compare crashed");
    },
  }));
  vi.doMock("../components/hosts/comparison/CaniuseCapabilityPage", () => ({
    CaniuseCapabilityPage: (props: { capabilitySlug?: string }) => {
      capabilityPage(props.capabilitySlug);
      return <h1>Capability page</h1>;
    },
  }));
});

it.each(["permitted", "opted-out", "failed"])(
  "settles early catalog telemetry when PostHog is %s",
  async (outcome) => {
    const capture = vi.fn();
    const { handleCaniuseDegradation } =
      await import("../lib/host-compat/caniuse-analytics");
    vi.doMock("../lib/PosthogUtils", () => ({
      getPostHogKey: vi.fn(),
      getPostHogOptions: vi.fn(),
      isPostHogDisabled: false,
    }));
    const init = vi.fn(() => {
      handleCaniuseDegradation(capture);
      if (outcome === "failed") throw new Error("init failed");
      return {
        __loaded: true,
        has_opted_out_capturing: () => outcome === "opted-out",
      };
    });
    vi.doMock("posthog-js", () => ({ default: { init } }));
    window.history.replaceState({}, "", "/capabilities/elicitation");
    await act(async () => {
      await import("../caniuse-bootstrap");
      await vi.waitFor(() => expect(init).toHaveBeenCalledOnce());
    });
    expect(capture).toHaveBeenCalledTimes(outcome === "permitted" ? 1 : 0);
    expect(await screen.findByText("Capability page")).toBeTruthy();
  },
);

it("renders the capability page with its slug", async () => {
  window.history.replaceState({}, "", "/capabilities/elicitation");
  await act(async () => {
    await import("../caniuse-bootstrap");
  });
  expect(await screen.findByText("Capability page")).toBeTruthy();
  expect(capabilityPage).toHaveBeenCalledWith("elicitation");
  await analyticsStarted();
});

it("reports a crashing page and shows the error fallback", async () => {
  window.history.replaceState({}, "", "/");
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await act(async () => {
      await import("../caniuse-bootstrap");
    });
    expect(await screen.findByText("Something went wrong")).toBeTruthy();
    // The root boundary reports through the Inspector's services.
    expect(reportCaught).toHaveBeenCalledWith(
      expect.objectContaining({ message: "compare crashed" }),
      expect.objectContaining({ source: "react_boundary:caniuse" }),
    );
    await analyticsStarted();
  } finally {
    logged.mockRestore();
  }
});

it("clears stale consent before PostHog starts and offers the consent controls", async () => {
  const order: string[] = [];
  posthogInit.mockImplementation(() => {
    order.push("init");
    return loadedSdk();
  });
  vi.doMock("../lib/PosthogUtils", () => ({
    getPostHogKey: () => "phc_test",
    getPostHogOptions: () => ({}),
    isPostHogDisabled: false,
  }));
  const prepareAnalyticsConsentStorage = vi.fn(() => order.push("prepare"));
  // The page services import session privacy, which subscribes to consent.
  vi.doMock("../lib/analytics-consent", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../lib/analytics-consent")>()),
    prepareAnalyticsConsentStorage,
  }));
  vi.doMock("../components/legal/StandaloneAnalyticsConsent", () => ({
    StandaloneAnalyticsConsent: (props: { client: unknown }) => (
      <p>{props.client ? "Consent controls" : "No client"}</p>
    ),
  }));
  window.history.replaceState({}, "", "/capabilities/elicitation");
  await act(async () => {
    await import("../caniuse-bootstrap");
  });
  expect(await screen.findByText("Consent controls")).toBeTruthy();
  expect(prepareAnalyticsConsentStorage).toHaveBeenCalledWith("phc_test");
  expect(order).toEqual(["prepare", "init"]);
});
