import { checkProperty } from "@mcpjam/testing/property";
import { act, renderHook } from "@testing-library/react";
import { expect, vi } from "vitest";
import { setApiContext } from "@/lib/apis/web/context";
import { serverCheckQueue } from "@/lib/server-check-queue";
import { itWithClock } from "@/test/clock";
import { useHostedOAuthGate } from "../use-hosted-oauth-gate";

vi.mock("@/lib/config", () => ({ HOSTED_MODE: true }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("@/lib/oauth/mcp-oauth", () => ({
  getStoredTokens: () => ({ access_token: "synthetic" }),
}));

const servers = [{
  serverId: "s",
  serverName: "demo",
  useOAuth: true,
  serverUrl: null,
  clientId: null,
  oauthScopes: null,
}];

itWithClock("lets only the queue retry refusals, even after exhaustion", async ({ advance }) => {
  const { cases, saw } = await checkProperty(
    async (draw) => {
      const status = draw.pick([503, 429]);
      const scenario = draw.pick(["unverified", "exhausted", "recovers", "transient"]);
      const start = Date.now();
      const sent: number[] = [];
      const jitter = vi.spyOn(Math, "random").mockReturnValue(0);
      setApiContext({
        projectId: "project",
        serverIdsByName: { demo: "s" },
        taskOwnerId: "owner",
        isAuthenticated: true,
        hasSession: true,
        getAccessToken: async () => "synthetic",
      });
      vi.stubGlobal("fetch", async (url: string) => {
        expect(url).toBe("/api/web/servers/validate");
        sent.push(Date.now() - start);
        if (sent.length > 1 && scenario !== "exhausted")
          return Response.json({ success: true });
        if (scenario === "transient") throw new TypeError("transient");
        const headers = new Headers({ "Retry-After": "2" });
        if (scenario !== "unverified")
          headers.set("x-mcpjam-error-origin", "mcpjam");
        return Response.json({
          code: status === 429 ? "RATE_LIMITED" : "INTERNAL_ERROR",
          details: { reason: status === 429 ? "SERVER_CHECK_QUEUE_TIMEOUT" : "SERVER_CHECK_QUEUE_UNAVAILABLE" },
        }, { status, headers });
      });
      const view = renderHook(() =>
        useHostedOAuthGate({ surface: "project", pendingKey: "pending", servers }),
      );
      try {
        await act(() => advance(125_000));
        const expected = {
          unverified: [0],
          exhausted: Array.from({ length: 60 }, (_, i) => 2000 * i),
          recovers: [0, 2000],
          transient: [0, 400],
        }[scenario];
        expect(sent).toEqual(expected);
        const state = view.result.current.oauthStateByServerId.s?.status;
        expect(state).toBe(scenario === "recovers" || scenario === "transient" ? "ready" : "error");
        draw.saw(scenario);
        draw.saw(String(status));
      } finally {
        view.unmount();
        serverCheckQueue.cancelAll();
        setApiContext(null);
        jitter.mockRestore();
        vi.unstubAllGlobals();
      }
    },
    { everyCase: true, maxCases: 8, maxMs: 4000 },
  );
  expect(cases).toBe(8);
  expect(saw).toEqual({ 503: 4, 429: 4, unverified: 2, exhausted: 2, recovers: 2, transient: 2 });
});
