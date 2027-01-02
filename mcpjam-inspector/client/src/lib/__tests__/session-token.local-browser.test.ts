import { rememberAccessToken } from "../access-link";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ hosted: false }));
const getApiAuthorizationHeader = vi.hoisted(() =>
  vi.fn<() => Promise<string | null>>(),
);
const currentSessionBearer = vi.hoisted(() =>
  vi.fn<() => Promise<string | null>>(),
);
vi.mock("@/lib/config", () => ({
  get HOSTED_MODE() {
    return state.hosted;
  },
}));
vi.mock("@/lib/apis/web/context", () => ({
  getApiAuthorizationHeader,
  currentSessionBearer,
  resetTokenCache: vi.fn(),
  shouldRetryApiAuth401: vi.fn(() => false),
}));
vi.mock("@/lib/convex-site-url", () => ({ getConvexSiteUrl: () => null }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));

import { authFetch } from "../session-token";

function sentHeaders() {
  return new Headers(vi.mocked(fetch).mock.calls[0]?.[1]?.headers);
}

describe("local browser authentication across deployment modes", () => {
  beforeEach(() => {
    state.hosted = false;
    rememberAccessToken("local-session");
    getApiAuthorizationHeader
      .mockReset()
      .mockResolvedValue("Bearer account-token");
    currentSessionBearer.mockReset().mockResolvedValue("session-token");
    vi.mocked(fetch).mockReset().mockResolvedValue(new Response("{}"));
  });

  afterEach(() => {
    localStorage.clear();
    state.hosted = false;
  });

  it.each([
    ["status", "GET"],
    ["ensure", "POST"],
    ["sessions", "POST"],
    ["token", "POST"],
    ["page-tools", "POST"],
    ["profile/export", "POST"],
  ])("sends both credentials for local/Electron %s", async (path, method) => {
    await authFetch(`/api/mcp/computers/local-browser/${path}`, { method });
    expect(sentHeaders().get("Authorization")).toBe("Bearer account-token");
    expect(sentHeaders().get("X-MCP-Session-Auth")).toBe(
      "Bearer local-session",
    );
  });

  it("preserves consent and a caller-provided account credential", async () => {
    await authFetch("/api/mcp/computers/local-browser/ensure", {
      method: "POST",
      headers: {
        Authorization: "Bearer explicit",
        "X-MCPJam-Browser-Consent": "consent",
      },
    });
    expect(sentHeaders().get("Authorization")).toBe("Bearer explicit");
    expect(sentHeaders().get("X-MCPJam-Browser-Consent")).toBe("consent");
  });

  it("does not fabricate account credentials for an OSS client without a bearer", async () => {
    getApiAuthorizationHeader.mockResolvedValue(null);
    await authFetch("/api/mcp/computers/local-browser/status");
    expect(sentHeaders().get("Authorization")).toBeNull();
    expect(sentHeaders().get("X-MCP-Session-Auth")).toBe(
      "Bearer local-session",
    );
  });

  it("keeps hosted browser requests bearer-only", async () => {
    state.hosted = true;
    await authFetch("/api/web/computers/browser/status");
    expect(sentHeaders().get("Authorization")).toBe("Bearer account-token");
    expect(sentHeaders().get("X-MCP-Session-Auth")).toBeNull();
  });

  it.each([
    "/api/mcp/computers/local-browser-other/status",
    "/api/mcp/toolsmith/list",
    "/api/mcp/events/hooks/demo",
    "/api/apps/mcp-apps/sandbox-proxy",
    "https://example.com/api/apps/mcp-apps/widget-content",
    "//example.com/api/mcp/log-level",
    "/api/mcp/servers",
    "https://example.com/api/mcp/tools/list",
    "https://example.com/api/mcp/computers/local-browser/status",
  ])("does not attach account credentials to %s", async (path) => {
    await authFetch(path);
    expect(getApiAuthorizationHeader).not.toHaveBeenCalled();
    expect(currentSessionBearer).not.toHaveBeenCalled();
    expect(sentHeaders().get("Authorization")).toBeNull();
    if (path.startsWith("https:")) {
      expect(sentHeaders().get("X-MCP-Session-Auth")).toBeNull();
    }
  });

  describe("requests to a connected MCP server", () => {
    it.each([
      "/api/mcp/tools/execute",
      "/api/mcp/list-tools",
      "/api/mcp/log-level",
      "/api/mcp/servers/status/s1",
      "/api/mcp/subscriptions/desired",
      "/api/mcp/server-skills/list",
      "/api/apps/mcp-apps/widget-content",
      "/api/mcp/resources/list?x=1",
      "/api/mcp/resource-templates/list",
      "/api/mcp/prompts/get",
      `${window.location.origin}/api/mcp/tasks/get`,
    ])("carries the signed-in person's newest bearer: %s", async (path) => {
      await authFetch(path, { method: "POST" });
      expect(sentHeaders().get("Authorization")).toBe("Bearer session-token");
      expect(sentHeaders().get("X-MCP-Session-Auth")).toBe(
        "Bearer local-session",
      );
      // The guest-capable lookup could mint a guest session here.
      expect(getApiAuthorizationHeader).not.toHaveBeenCalled();
    });

    it("still goes out signed out or offline", async () => {
      currentSessionBearer.mockResolvedValueOnce(null);
      await authFetch("/api/mcp/tools/list");
      expect(sentHeaders().get("Authorization")).toBeNull();
      vi.mocked(fetch).mockClear();
      currentSessionBearer.mockRejectedValueOnce(new Error("offline"));
      await authFetch("/api/mcp/tools/list");
      expect(sentHeaders().get("Authorization")).toBeNull();
    });

    it("is never sent twice after a 401", async () => {
      vi.mocked(fetch).mockResolvedValue(new Response(null, { status: 401 }));
      await authFetch("/api/mcp/tools/execute", { method: "POST" });
      expect(fetch).toHaveBeenCalledTimes(1);
    });
  });
});
