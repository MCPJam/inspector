import { afterEach, describe, expect, it, vi } from "vitest";
import { startOAuthConformance } from "../conformance.js";
import { clearAllSessions } from "../../../services/conformance-oauth-sessions.js";

const transport = vi.hoisted(() => vi.fn<typeof fetch>());
vi.mock("../../../utils/pinned-fetch.js", () => ({
  createStreamingPinnedFetch: () => transport,
}));

const server = "https://mcp.example/mcp";
const metadata = "https://mcp.example/.well-known/oauth-protected-resource/mcp";
const issuer = "https://auth.example";
const redirected = "https://metadata.example/document";

afterEach(() => {
  clearAllSessions();
  transport.mockReset();
});

describe("OAuth discovery with saved preferences", () => {
  it.each([
    { mode: "saved", local: "blue", remote: null },
    { mode: "redirect", local: "blue", remote: null },
    { mode: "explicit", local: "green", remote: "green" },
    { mode: "vault denied", local: null, remote: null },
  ])(
    "checks the real runner's $mode headers at the transport",
    async ({ mode, local, remote }) => {
      const seen: { url: string; color: string | null }[] = [];
      transport.mockImplementation(async (input, init) => {
        const url = String(input);
        const color = new Headers(init?.headers).get("x-color");
        seen.push({ url, color });
        if (url === server) {
          return new Response(null, {
            status: 401,
            headers: {
              "WWW-Authenticate": `Bearer resource_metadata="${metadata}"`,
            },
          });
        }
        if (url === metadata) {
          if (mode === "redirect") {
            return new Response(null, {
              status: 307,
              headers: { location: redirected },
            });
          }
          return Response.json({
            resource: server,
            authorization_servers: [issuer],
          });
        }
        if (url.startsWith(issuer + "/")) {
          return new Response(null, {
            status: 302,
            headers: { location: redirected },
          });
        }
        return new Response(null, { status: 404 });
      });

      await startOAuthConformance({
        defaultServerUrl: server,
        defaultCustomHeaders: { "X-Color": "blue" },
        redirectUrl: "https://inspector.example/callback",
        oauthProfile: {
          registrationStrategy: "dcr",
          customHeaders:
            mode === "explicit"
              ? [{ key: "X-Color", value: "green" }]
              : undefined,
        },
        credentialBinding:
          mode === "vault denied"
            ? { headerNames: ["x-color"], boundOrigins: [] }
            : undefined,
      });

      expect(seen).toContainEqual({ url: metadata, color: local });
      if (mode !== "redirect")
        expect(seen).toContainEqual({
          url: issuer + "/.well-known/oauth-authorization-server",
          color: remote,
        });
      if (mode !== "explicit") {
        expect(seen).toContainEqual({ url: redirected, color: null });
        for (const { url, color } of seen) {
          if (new URL(url).origin !== new URL(server).origin)
            expect(color).toBeNull();
        }
      }
    },
  );
});
