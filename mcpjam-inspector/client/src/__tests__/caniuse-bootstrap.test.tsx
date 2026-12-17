import { act, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
const reportBoundaryError = vi.hoisted(() => vi.fn());
const capabilityPage = vi.hoisted(() => vi.fn());
const posthogInit = vi.hoisted(() => vi.fn());

// Analytics starts after the page renders. A test that ends first would leave
// its imports to load the next test's mocks.
const analyticsStarted = () =>
  vi.waitFor(() => expect(posthogInit).toHaveBeenCalled());

beforeEach(() => {
  vi.resetModules();
  reportBoundaryError.mockReset();
  capabilityPage.mockReset();
  posthogInit.mockReset();
  document.body.innerHTML = '<div id="root"></div>';
  vi.doMock("../lib/sentry", () => ({ initSentry: vi.fn() }));
  vi.doMock("../lib/error-reporting", () => ({
    reportBoundaryError,
    reportCaught: vi.fn(),
  }));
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
    expect(reportBoundaryError).toHaveBeenCalledWith(
      expect.objectContaining({ message: "compare crashed" }),
      expect.anything(),
      "caniuse",
    );
    await analyticsStarted();
  } finally {
    logged.mockRestore();
  }
});

it("clears stale consent before PostHog starts and offers the consent controls", async () => {
  const order: string[] = [];
  posthogInit.mockImplementation(() => order.push("init"));
  vi.doMock("../lib/PosthogUtils", () => ({
    getPostHogKey: () => "phc_test",
    getPostHogOptions: () => ({}),
    isPostHogDisabled: false,
  }));
  const prepareAnalyticsConsentStorage = vi.fn(() => order.push("prepare"));
  vi.doMock("../lib/analytics-consent", () => ({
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
