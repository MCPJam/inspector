/**
 * The hosted bearer on the two report routes the Reports tab writes through,
 * and off the paths beside them.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/apis/web/context", () => ({
  getApiAuthorizationHeader: vi.fn(async () => "Bearer hosted-bearer"),
}));

vi.mock("@/lib/convex-site-url", () => ({
  getConvexSiteUrl: () => "https://outstanding-fennec-304.convex.site",
}));

describe("authFetch bearer on report routes", () => {
  let sessionToken: typeof import("../session-token");

  beforeEach(async () => {
    vi.resetModules();
    delete (window as { __MCP_SESSION_TOKEN__?: string }).__MCP_SESSION_TOKEN__;
    vi.mocked(global.fetch).mockReset();
    vi.mocked(global.fetch).mockResolvedValue(
      new Response("{}", { status: 200 }),
    );
    sessionToken = await import("../session-token");
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function authorization(call: number): string | undefined {
    const init = vi.mocked(global.fetch).mock.calls[call]?.[1] as
      RequestInit | undefined;
    return (init?.headers as Record<string, string> | undefined)?.Authorization;
  }

  for (const path of [
    "/api/v1/projects/proj_1/reports",
    "/api/v1/projects/proj_1/reports/rep_1/continue",
  ]) {
    it(`attaches the bearer to ${path}`, async () => {
      await sessionToken.authFetch(path, { method: "POST" });
      expect(authorization(0)).toBe("Bearer hosted-bearer");
    });
  }

  for (const path of [
    "/api/v1/projects/proj_1/reports-export",
    "/api/v1/projects/proj_1/reports/rep_1/versions",
    "/api/v1/projects/proj_1/reports/rep_1/continue/now",
    "/api/v1/projects/proj_1/servers/srv_1/reports",
  ]) {
    it(`does not attach the bearer to ${path}`, async () => {
      await sessionToken.authFetch(path, { method: "POST" });
      expect(authorization(0)).toBeUndefined();
    });
  }
});
