/**
 * The hosted bearer on the reads "Save as test case" and Record make to
 * propose a case from a chat, and off the rest of the chat-session API.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/apis/web/context", () => ({
  getApiAuthorizationHeader: vi.fn(async () => "Bearer hosted-bearer"),
}));

vi.mock("@/lib/convex-site-url", () => ({
  getConvexSiteUrl: () => "https://outstanding-fennec-304.convex.site",
}));

describe("authFetch bearer on the session-case reads", () => {
  let sessionToken: typeof import("../session-token");

  beforeEach(async () => {
    vi.resetModules();
    vi.mocked(global.fetch).mockReset();
    vi.mocked(global.fetch).mockResolvedValue(new Response("{}", { status: 200 }));
    sessionToken = await import("../session-token");
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function authorizationOf(call: number): string | undefined {
    const init = vi.mocked(global.fetch).mock.calls[call]?.[1] as RequestInit;
    return ((init?.headers ?? {}) as Record<string, string>).Authorization;
  }

  it.each([
    "/api/v1/chat-sessions/t973fs6f?projectId=jx82&afterMessageIndex=4",
    "/api/v1/chat-sessions/t973fs6f/trace?limit=20&includeSpans=true&includeAppRecording=true",
    "/api/v1/projects/jx82/servers",
  ])("attaches it to %s", async (path) => {
    await sessionToken.authFetch(path, { method: "GET" });
    expect(authorizationOf(0)).toBe("Bearer hosted-bearer");
  });

  it.each([
    "/api/v1/chat-sessions/t973fs6f/export",
    "/api/v1/chat-sessions",
    "/api/v1/projects/jx82/servers/s58f/revisions/2",
    "/api/v1/projects/jx82/eval-suites",
  ])("leaves it off %s", async (path) => {
    await sessionToken.authFetch(path, { method: "GET" });
    expect(authorizationOf(0)).toBeUndefined();
  });
});
