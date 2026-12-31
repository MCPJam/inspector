// @vitest-environment-options {"url": "https://app.mcpjam.com/servers"}
import { checkProperty, type Property } from "@mcpjam/testing/property";
import { afterAll, expect, it, vi } from "vitest";
import { installNetworkStub } from "./support/jsdom-network";

// Both SDKs retain their transports at import time.
const network = installNetworkStub(() => ({ body: "{}" }));
afterAll(() => network.restore());

const surfaces = ["npm", "docker", "web", "desktop", "dev"] as const;
const preferences = ["default", "browser", "server", "build", "gpc"] as const;

const checkPrivacy: Property = async (draw) => {
  const surface = draw.pick(surfaces);
  const preference = draw.pick(preferences);
  const consent = draw.pick(["unset", "granted", "denied"]);
  const hosted = surface === "web";
  const desktop = surface === "desktop";
  const track = preference === "default";
  const usage = track && consent !== "denied";
  const reports = track && (hosted || desktop);
  draw.saw(reports ? "reports" : "no reports");
  draw.saw(usage ? "usage" : "no usage");

  vi.resetModules();
  vi.stubGlobal("__BUILD_SURFACE__", surface);
  vi.stubEnv("PROD", surface !== "dev");
  vi.stubEnv("VITE_MCPJAM_HOSTED_MODE", String(hosted));
  vi.stubEnv("VITE_DISABLE_POSTHOG_LOCAL", String(preference === "build"));
  vi.stubEnv("VITE_DISABLE_SENTRY", "false");
  vi.stubGlobal("isElectron", desktop || surface === "dev");
  vi.stubGlobal("electronAPI", { sentry: { isDisabled: async () => false } });
  vi.stubGlobal("__MCP_RUNTIME_CONFIG__", {
    doNotTrack: preference === "server",
  });
  Object.defineProperty(navigator, "doNotTrack", {
    configurable: true,
    value: preference === "browser" ? "1" : "0",
  });
  Object.defineProperty(navigator, "globalPrivacyControl", {
    configurable: true,
    value: preference === "gpc",
  });
  const { initSentry } = await import("@/lib/sentry");
  const { getPostHogOptions } = await import("@/lib/PosthogUtils");
  const Sentry = await import("@sentry/react");
  const { PostHog } = await import("posthog-js");
  const key = "phc_test";
  if (consent === "granted")
    localStorage.setItem("__ph_opt_in_out_" + key, "1");
  if (consent === "denied") localStorage.setItem("__ph_opt_in_out_" + key, "0");
  const mark = network.requests.length;
  initSentry();
  const options = getPostHogOptions({ "evaluate-enabled": true });
  const client = new PostHog();
  client.init(key, {
    ...options,
    bootstrap: { ...options.bootstrap, distinctID: "fixture" },
    request_batching: false,
    disable_compression: true,
  });
  try {
    Sentry.captureException(new TypeError("PRIVATE_SENTINEL"));
    // Direct sends bypass the SDK's beforeSend hook.
    Sentry.getClient()?.sendEvent({
      exception: { values: [{ type: "Error", value: "PRIVATE_SENTINEL" }] },
    });
    Sentry.startSpan({ name: "test", forceTransaction: true }, () => {});
    client.capture("send_message", { location: "chat_tab" });
    client.capture("$exception", { $exception_type: "TypeError" });
    expect(client.has_opted_out_capturing()).toBe(!usage);
    if (consent === "granted")
      expect(localStorage.getItem("__ph_opt_in_out_" + key)).toBe("1");
    expect(client.getFeatureFlag("evaluate-enabled")).toBe(true);
    await Sentry.flush(1000);
    await network.settle();
    const requests = network.since(mark);
    const wire = requests
      .map(({ body }) => new TextDecoder().decode(body ?? undefined))
      .join("\n");
    expect(wire).not.toContain("PRIVATE_SENTINEL");
    expect(wire.match(/"type":"event"/g) ?? []).toHaveLength(reports ? 2 : 0);
    expect(wire.includes('"type":"transaction"')).toBe(
      preference === "default" || preference === "build",
    );
    expect(wire.includes("send_message")).toBe(usage);
    expect(wire.includes("$exception")).toBe(reports && usage);
    expect(Sentry.getClient()?.getOptions().replaysSessionSampleRate).toBe(
      track && hosted ? 1 : 0,
    );
    if (preference !== "default" && preference !== "build")
      expect(requests.map((request) => request.transport)).toEqual([]);
  } finally {
    await Sentry.close(1000);
    Sentry.getIsolationScope().clear();
    localStorage.clear();
    sessionStorage.clear();
    Reflect.deleteProperty(navigator, "doNotTrack");
    Reflect.deleteProperty(navigator, "globalPrivacyControl");
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
};

it("enforces surface and opt-out rules at SDK egress", async () => {
  const report = await checkProperty(checkPrivacy, {
    everyCase: true,
    maxCases: 75,
  });
  expect(report.cases).toBe(75);
  expect(report.saw).toEqual({
    reports: 6,
    "no reports": 69,
    usage: 10,
    "no usage": 65,
  });
}, 30000);

it.each([
  [0, 0, 0],
  [1, 0, 0],
  [2, 1, 0],
  [2, 1, 1],
  [2, 2, 1],
  [2, 3, 1],
  [3, 0, 0],
])("replays privacy case %i %i %i alone", async (...replay) => {
  await checkProperty(checkPrivacy, { replay });
});
