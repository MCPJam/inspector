import { SdkErrorCode, SdkHttpError } from "@modelcontextprotocol/client";
import { MCPAuthError } from "@mcpjam/sdk";
import { checkProperty } from "@mcpjam/testing/property";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createMockMcpClientManager, createTestApp } from "./helpers";
import { mockTransportOf } from "../../../utils/mock-servers.js";

beforeEach(() => {
  vi.stubEnv("CONVEX_HTTP_URL", "https://backend.test");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const marker = "private.invalid";
function transport(status: number) {
  return new SdkHttpError(SdkErrorCode.ClientHttpNotImplemented, marker, {
    status,
    statusText: marker,
    text: marker,
  });
}

async function outcome(
  flow: "connect" | "reconnect",
  error: Error,
  authMethod: "auto" | "none",
  mock = false,
) {
  const config = { url: "https://private.invalid/mcp" };
  const name = "private-server";
  const manager = createMockMcpClientManager();
  manager.connectToServer.mockRejectedValueOnce(error);
  const app = createTestApp(manager, ["connect", "servers"]);
  vi.stubGlobal("fetch", async () =>
    Response.json({
      results: {
        srv: {
          ok: true,
          role: "owner",
          accessLevel: "project_member",
          permissions: { chatOnly: false },
          ...(mock && { oauthAccessToken: "fixture-grant" }),
          serverConfig: {
            ...config,
            authMethod,
            transportType: "http",
            ...(mock && {
              mock: { mockId: "mock", version: 1, contentHash: "a".repeat(64) },
            }),
          },
        },
      },
    }),
  );
  const response = await app.request(
    flow === "connect" ? "/api/mcp/connect" : "/api/mcp/servers/reconnect",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer fixture",
      },
      body: JSON.stringify({
        projectId: "project",
        serverId: "srv",
        serverName: name,
      }),
    },
  );
  expect(manager.connectToServer).toHaveBeenCalledTimes(1);
  expect(
    Boolean(mockTransportOf(manager.connectToServer.mock.calls[0][1])),
  ).toBe(mock);
  const result = await response.json();
  expect(JSON.stringify(result)).not.toContain("fixture-grant");
  return { diagnostics: result.normalized?.connectFailure, result, response };
}

it("keeps primary diagnostics when a local SSE fallback asks for sign-in", async () => {
  const { cases, saw } = await checkProperty(
    async (draw) => {
      const primary = draw.pick([
        503,
        500,
        "ENETUNREACH",
        401,
        undefined,
      ] as const);
      const auth = draw.pick(["none", "auto"] as const);
      const flow = draw.pick(["connect", "reconnect"] as const);
      const error = new MCPAuthError(marker, 401, {
        cause: transport(primary === 401 ? 503 : 401),
      });
      if (primary !== undefined) {
        Object.defineProperty(error, "streamableCause", {
          value:
            typeof primary === "number"
              ? transport(primary)
              : Object.assign(new Error(marker), { code: primary }),
        });
      }
      const { diagnostics, result, response } = await outcome(
        flow,
        error,
        auth,
      );
      expect(response.status).toBe(401);
      expect(response.headers.get("X-MCP-Auth-Required")).toBe("oauth");
      expect(result).toMatchObject({
        success: false,
        normalized: { slug: "auth/http_401" },
        ...(auth === "auto"
          ? { oauthRequired: true }
          : { upstreamAuthRequired: true }),
      });
      expect(result).not.toHaveProperty(
        auth === "auto" ? "upstreamAuthRequired" : "oauthRequired",
      );
      const network = primary === "ENETUNREACH";
      const authFailure = primary === 401 || primary === undefined;
      const origin = network
        ? "network"
        : authFailure
          ? "unknown"
          : "user_server";
      draw.saw(origin);
      expect(diagnostics).toMatchObject({
        step: network ? "reach" : "connect",
      });
      expect(diagnostics.origin ?? "unknown").toBe(origin);
      if (primary !== undefined) {
        expect(diagnostics.primaryAttempt).toBe(true);
        expect(diagnostics.upstreamStatus).toBe(network ? undefined : primary);
        expect(diagnostics.causeSlug).toBe(
          network
            ? "transport/fetch_failed"
            : authFailure
              ? "auth/http_401"
              : "server/http_error",
        );
      }
    },
    { everyCase: true, maxCases: 20, maxMs: 1000 },
  );
  expect(cases).toBe(20);
  expect(saw).toEqual({ user_server: 8, network: 4, unknown: 8 });
});

it("only attributes ENETUNREACH to the network for a remote connection", async () => {
  const { cases, saw } = await checkProperty(
    async (draw) => {
      const mock = draw.pick([false, true]);
      const flow = draw.pick(["connect", "reconnect"] as const);
      const cause = Object.assign(new Error(marker), { code: "ENETUNREACH" });
      const error = draw.pick([cause, new TypeError("fetch failed", { cause })]);
      const { diagnostics, response } = await outcome(flow, error, "none", mock);
      expect(response.status).toBe(500);
      expect(diagnostics).toMatchObject({ step: "connect" });
      expect(diagnostics.origin).toBe(mock ? undefined : "network");
      expect(diagnostics.upstreamStatus).toBeUndefined();
      draw.saw(mock ? "mock" : "network");
    },
    { everyCase: true, maxCases: 8, maxMs: 1000 },
  );
  expect(cases).toBe(8);
  expect(saw).toEqual({ network: 4, mock: 4 });
});

it("only attributes a local transport 500 or 503 to a remote target", async () => {
  const { cases, saw } = await checkProperty(
    async (draw) => {
      const mock = draw.pick([true, false]);
      const status = draw.pick([503, 500]);
      const flow = draw.pick(["connect", "reconnect"] as const);
      const cause = transport(status);
      const error = draw.pick([cause, new Error(marker, { cause })]);
      const { diagnostics, result, response } = await outcome(
        flow,
        error,
        "none",
        mock,
      );
      const origin = mock ? "unknown" : "user_server";
      draw.saw(origin);
      expect(response.status).toBe(500);
      expect(diagnostics.step).toBe("connect");
      expect(diagnostics.origin ?? "unknown").toBe(origin);
      expect(result.normalized).toMatchObject({
        origin: mock ? "ambiguous" : "user_server",
        slug: "server/http_error",
        rawCode: status,
      });
    },
    { everyCase: true, maxCases: 16, maxMs: 1000 },
  );
  expect(cases).toBe(16);
  expect(saw).toEqual({ user_server: 8, unknown: 8 });
});
