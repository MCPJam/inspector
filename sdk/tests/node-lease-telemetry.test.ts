import { checkProperty } from "@mcpjam/testing/property";
import { afterEach, expect, it, vi } from "vitest";
import "../src/deployment/node-entry.js";
import { withCliTelemetryPolicy } from "../src/internal/sentry-boundary.js";
import {
  McpjamLeaseClient,
  MCPJAM_PROXY_PLACEHOLDER_ORIGIN,
} from "../src/mcpjam-model-lease.js";

afterEach(() => vi.unstubAllEnvs());

it("rechecks Node opt-outs on lease mint and revoke without adding headers to inference", async () => {
  vi.stubEnv("DO_NOT_TRACK", undefined);
  vi.stubEnv("MCPJAM_TELEMETRY_DISABLED", undefined);
  const { cases, saw } = await checkProperty(
    async (draw) => {
      const origin = draw.pick([
        "https://app.mcpjam.com",
        "https://staging.mcpjam.com",
        "https://custom.example.test",
      ]);
      const hosted = !origin.endsWith(".test");
      const mode = draw.pick(["disabled", "enabled", "later"]);
      let allowed = mode !== "disabled";
      const model = "anthropic/claude-sonnet-4.5";
      const proxyBaseUrl = "https://proxy.example.test/model-proxy/anthropic";
      const mint = origin + "/api/v1/projects/demo/model-leases";
      const sent: Request[] = [];
      const extraHeaders = { DnT: "0", "X-Edge": "fixture" };
      const client = new McpjamLeaseClient({
        baseUrl: origin,
        getAuth: async () => "fixture",
        project: "demo",
        model,
        headers: extraHeaders,
        fetchImpl: async (input, init) => {
          const request = new Request(input, init);
          sent.push(request);
          return Response.json(
            request.url === mint
              ? {
                  lease: "lease",
                  protocol: "anthropic",
                  proxyBaseUrl,
                  expiresAt: Date.now() + 600_000,
                  runId: "run",
                  model,
                }
              : {}
          );
        },
      });
      await withCliTelemetryPolicy(
        () => allowed,
        async () => {
          await client.getLease();
          await client.proxyFetch(
            MCPJAM_PROXY_PLACEHOLDER_ORIGIN + "/v1/messages",
            {
              method: "POST",
              body: "{}",
            }
          );
          if (mode === "later") allowed = false;
          await client.revoke();
        }
      );
      expect(sent.map((request) => request.url)).toEqual([
        mint,
        proxyBaseUrl + "/v1/messages",
        mint + "/revoke",
      ]);
      const [start, inference, end] = sent;
      expect(await start.json()).toMatchObject({ model });
      expect(await end.json()).toEqual({ runId: "run" });
      for (const request of [start, end]) {
        expect(request.method).toBe("POST");
        expect(request.redirect).toBe("error");
        expect(request.headers.get("authorization")).toBe("Bearer fixture");
        expect(request.headers.get("x-edge")).toBe("fixture");
      }
      expect(sent.map((request) => request.headers.get("dnt"))).toEqual([
        hosted && mode === "disabled" ? "1" : "0",
        null,
        hosted && mode !== "enabled" ? "1" : "0",
      ]);
      expect(extraHeaders.DnT).toBe("0");
      expect(inference.headers.get("authorization")).toBeNull();
      expect(inference.headers.get("x-edge")).toBeNull();
      expect(inference.headers.get("x-mcpjam-harness-lease")).toBe("lease");
      draw.saw(hosted ? mode : "custom");
    },
    { everyCase: true, maxCases: 9, maxMs: 2000 }
  );
  expect(cases).toBe(9);
  expect(saw).toEqual({ disabled: 2, enabled: 2, later: 2, custom: 3 });
});
