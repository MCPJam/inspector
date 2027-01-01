/**
 * The local conformance run routes resolve `conformance-new-checks` for the
 * caller's bearer, so `authFetch` must attach it. Without it the server
 * answers off for every local user while the browser, which reads the flag
 * with the bearer, shows the new checks.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/apis/web/context", () => ({
  getApiAuthorizationHeader: vi.fn(async () => "Bearer hosted-bearer"),
}));

describe("authFetch bearer on the local conformance routes", () => {
  let sessionToken: typeof import("../session-token");

  beforeEach(async () => {
    vi.resetModules();
    vi.mocked(global.fetch).mockReset();
    vi.mocked(global.fetch).mockResolvedValue(
      new Response("{}", { status: 200 }),
    );
    sessionToken = await import("../session-token");
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function authorizationOf(call: number): string | undefined {
    const init = vi.mocked(global.fetch).mock.calls[call]?.[1];
    return new Headers(init?.headers).get("Authorization") ?? undefined;
  }

  it.each([
    "/api/mcp/conformance/protocol",
    "/api/mcp/conformance/apps",
    "/api/mcp/conformance/tasks",
    "/api/mcp/conformance/oauth/start",
  ])("attaches the bearer to %s", async (path) => {
    await sessionToken.authFetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    expect(authorizationOf(0)).toBe("Bearer hosted-bearer");
  });

  it.each([
    "/api/mcp/conformance-extra",
    "https://untrusted.example/api/mcp/conformance/protocol",
  ])("does not attach the bearer to %s", async (path) => {
    await sessionToken.authFetch(path, { method: "POST" });
    expect(authorizationOf(0)).toBeUndefined();
  });
});
