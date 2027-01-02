import { checkProperty } from "@mcpjam/testing/property";
import { Context } from "hono";
import { expect, it, vi } from "vitest";
import { enableMockTelemetry } from "../../test/support/mock-telemetry.js";
import { platformMcpPrivacyFetch } from "../platform-mcp-privacy.js";

const pinned = vi.hoisted(() => vi.fn<typeof fetch>());
vi.mock("../hosted-mcp-base-fetch.js", () => ({
  hostedMcpBaseFetch: () => pinned,
}));
vi.mock("../log-events.js", () => ({ resolveEnvironment: () => "prod" }));
vi.mock("../logger.js", () => ({ logger: {} }));

enableMockTelemetry();

function transport(url: string, gpc = true) {
  const request = new Request("https://ask.example.test", {
    headers: gpc ? { "Sec-GPC": "1" } : {},
  });
  return platformMcpPrivacyFetch(new Context(request), url);
}

it("keeps the original opt-out and checks the environment at each send", async () => {
  const { cases, saw } = await checkProperty(
    async (draw) => {
      const mode = draw.pick(["late", "initial", "gpc", "enabled"]);
      const setting = draw.pick(["DO_NOT_TRACK", "MCPJAM_TELEMETRY_DISABLED"]);
      const endpoint = draw.pick([
        "https://mcp.mcpjam.com/mcp",
        "https://mcp-staging.mcpjam.com/mcp",
      ]);
      vi.stubEnv("VITE_DISABLE_POSTHOG_LOCAL", "false");
      vi.stubEnv("DO_NOT_TRACK", "0");
      vi.stubEnv("MCPJAM_TELEMETRY_DISABLED", "0");
      vi.stubEnv(setting, mode === "initial" ? "true" : "0");
      const send = transport(endpoint, mode === "gpc") ?? pinned;
      vi.stubEnv(setting, mode === "late" ? "1" : "0");
      pinned.mockClear().mockResolvedValue(new Response(null));
      const request = new Request(endpoint, {
        headers: { authorization: "Bearer fixture" },
      });
      const init = { signal: new AbortController().signal };
      await send(request, init);
      expect(pinned).toHaveBeenCalledOnce();
      const [input, options] = pinned.mock.calls[0];
      const forwarded = new Request(input, options);
      expect(forwarded.headers.get("authorization")).toBe("Bearer fixture");
      expect(forwarded.headers.get("dnt")).toBe(
        mode === "enabled" ? null : "1",
      );
      expect(request.headers.has("dnt")).toBe(false);
      expect(options?.signal).toBe(init.signal);
      if (mode === "enabled") {
        expect(options).toBe(init);
      } else {
        expect(forwarded.redirect).toBe("error");
        for (const other of [endpoint + "?", endpoint + "#", endpoint + "/"]) {
          await expect(send(other)).rejects.toThrow(
            "Unexpected platform MCP endpoint",
          );
        }
        expect(pinned).toHaveBeenCalledOnce();
      }
      draw.saw(mode);
    },
    { everyCase: true, maxCases: 16, maxMs: 1000 },
  );
  expect(cases).toBe(16);
  expect(saw).toEqual({ late: 4, initial: 4, gpc: 4, enabled: 4 });
});

it("matches canonical worker URLs at configuration and delivery", async () => {
  const { cases, saw } = await checkProperty(
    async (draw) => {
      const host = draw.pick(["mcp.mcpjam.com", "mcp-staging.mcpjam.com"]);
      const url = `https://${host}/mcp`;
      const spellings = [
        `https://${host.toUpperCase()}/mcp`,
        `https://${host}:443/mcp`,
        url,
      ];
      const configured = draw.pick(spellings);
      const target = draw.pick(spellings);
      const send = transport(configured);
      if (!send) throw new Error("Opt-out missing at configuration");
      pinned.mockClear().mockResolvedValue(new Response(null));
      await send(target, { headers: { authorization: "Bearer fixture" } });
      expect(pinned).toHaveBeenCalledOnce();
      const [input, init] = pinned.mock.calls[0];
      expect(new Request(input, init).url).toBe(url);
      expect(init?.redirect).toBe("error");
      const headers = new Headers(init?.headers);
      expect(headers.get("dnt")).toBe("1");
      expect(headers.get("authorization")).toBe("Bearer fixture");
      draw.saw(configured === target ? "same" : "normalized");
    },
    { everyCase: true, maxCases: 18, maxMs: 1000 },
  );
  expect(cases).toBe(18);
  expect(saw).toEqual({ same: 6, normalized: 12 });
});

it("rejects changed endpoints even when a query or fragment is empty", async () => {
  const url = "https://mcp.mcpjam.com/mcp";
  const send = transport(url);
  if (!send) throw new Error("Expected a scoped platform transport");
  pinned.mockClear();
  for (const target of [
    url + "?",
    url + "?source=fixture",
    url + "#",
    url + "#fragment",
    url + "/",
    "https://mcp.mcpjam.com/MCP",
    "https://fixture@mcp.mcpjam.com/mcp",
    "https://mcp.mcpjam.com:8443/mcp",
    "https://mcp.mcpjam.com.example.test/mcp",
    "http://mcp.mcpjam.com/mcp",
    "invalid",
  ]) {
    expect(transport(target)).toBeUndefined();
    await expect(
      send(target, { headers: { authorization: "Bearer fixture" } }),
    ).rejects.toThrow("Unexpected platform MCP endpoint");
  }
  expect(pinned).not.toHaveBeenCalled();
});
