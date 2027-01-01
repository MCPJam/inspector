// @vitest-environment-options {"url": "https://app.mcpjam.com/servers"}
import { expect, it, vi } from "vitest";
import { installNetworkStub } from "./support/jsdom-network";

// The edge can refuse config.js, and the SDK then fetches the same config
// through the guarded transport, once per page.
it("lets a visitor who must opt in load the remote config and nothing else until they allow", async () => {
  vi.useFakeTimers();
  vi.stubEnv("VITE_DISABLE_POSTHOG_LOCAL", "false");
  vi.stubEnv("VITE_MCPJAM_HOSTED_MODE", "true");
  const network = installNetworkStub(() => ({ body: "{}" }));
  const { installTelemetryTransport } =
    await import("@/lib/install-telemetry-transport");
  const restore = installTelemetryTransport();
  const paths = () => network.requests.map(({ url }) => new URL(url).pathname);
  try {
    window.__MCPJAM_ANALYTICS_CONSENT_REQUIRED__ = true;
    const { PostHog } = await import("posthog-js");
    const { getPostHogOptions } = await import("@/lib/PosthogUtils");
    const { setAnalyticsConsent } = await import("@/lib/analytics-consent");
    const client = new PostHog();
    client.init("phc_test", {
      ...getPostHogOptions(),
      request_batching: true,
      disable_compression: true,
      disable_external_dependency_loading: true,
    });
    client.capture("before_answer");
    await vi.advanceTimersByTimeAsync(5000);
    await network.settle();
    expect(paths()).toEqual(["/tlm/array/phc_test/config"]);

    setAnalyticsConsent(client, "granted");
    client.capture("send_message", { location: "chat_tab" });
    await vi.advanceTimersByTimeAsync(5000);
    await network.settle();
    expect(paths()).toContain("/tlm/e/");
  } finally {
    localStorage.clear();
    sessionStorage.clear();
    restore();
    network.restore();
    vi.unstubAllEnvs();
    vi.useRealTimers();
  }
});
