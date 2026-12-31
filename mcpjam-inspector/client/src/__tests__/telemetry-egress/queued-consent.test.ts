// @vitest-environment-options {"url": "https://app.mcpjam.com/servers"}
import { checkProperty } from "@mcpjam/testing/property";
import { expect, it, vi } from "vitest";
import { installNetworkStub } from "./support/jsdom-network";

it("rechecks PostHog consent for queued events and recordings", async () => {
  vi.useFakeTimers();
  vi.stubEnv("VITE_DISABLE_POSTHOG_LOCAL", "false");
  vi.stubEnv("VITE_MCPJAM_HOSTED_MODE", "true");
  const network = installNetworkStub(() => ({ body: "{}" }));
  const { installTelemetryTransport } =
    await import("@/lib/install-telemetry-transport");
  const restore = installTelemetryTransport();
  const { PostHog } = await import("posthog-js");
  const { getPostHogOptions } = await import("@/lib/PosthogUtils");
  const { setSessionPrivacy } = await import("@/lib/session-privacy");
  setSessionPrivacy("full");
  try {
    const { cases, saw } = await checkProperty(
      async (draw) => {
        const delivery = draw.pick(["unload", "fetch", "XHR"]);
        const choice = draw.pick([
          "allow",
          "opt-out",
          "other tab",
          "unreadable",
        ]);
        const key = "phc_test";
        const client = new PostHog();
        localStorage.clear();
        sessionStorage.clear();
        client.init(key, {
          ...getPostHogOptions(),
          bootstrap: { distinctID: "fixture" },
          api_transport: delivery === "XHR" ? "XHR" : "fetch",
          request_batching: true,
          disable_compression: true,
          advanced_disable_flags: true,
          disable_external_dependency_loading: true,
        });
        const mark = network.requests.length;
        expect(
          client.capture("send_message", { location: "chat_tab" }),
        ).toBeDefined();
        expect(
          client.capture(
            "$snapshot",
            { $snapshot_data: [{ type: 3, timestamp: Date.now(), data: {} }] },
            {
              _url: window.location.origin + "/tlm/s/",
              _batchKey: "recordings",
            },
          ),
        ).toBeDefined();
        expect(network.since(mark)).toHaveLength(0);
        if (choice === "opt-out") client.opt_out_capturing();
        if (choice === "other tab")
          localStorage.setItem("__ph_opt_in_out_" + key, "0");
        if (choice === "unreadable") {
          vi.spyOn(client, "has_opted_out_capturing").mockImplementation(() => {
            throw new Error("Preference unavailable");
          });
        } else {
          expect(client.has_opted_out_capturing()).toBe(choice !== "allow");
        }
        if (delivery === "unload") client._handle_unload();
        else await vi.advanceTimersByTimeAsync(5000);
        await network.settle();
        const sent = network.since(mark);
        draw.saw(choice);
        expect(sent.map(({ url }) => new URL(url).pathname).sort()).toEqual(
          choice === "allow" ? ["/tlm/e/", "/tlm/s/"] : [],
        );
        for (const request of sent)
          expect(request.transport).toBe(delivery === "XHR" ? "xhr" : "fetch");
      },
      { everyCase: true, maxCases: 12 },
    );
    expect(cases).toBe(12);
    expect(saw).toEqual({
      allow: 3,
      "opt-out": 3,
      "other tab": 3,
      unreadable: 3,
    });
  } finally {
    setSessionPrivacy("off");
    localStorage.clear();
    sessionStorage.clear();
    restore();
    network.restore();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.useRealTimers();
  }
});
