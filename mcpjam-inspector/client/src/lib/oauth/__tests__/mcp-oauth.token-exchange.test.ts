/**
 * Where a local sign-in with a project's saved client secret redeems its
 * code, end to end through initiateOAuth and handleOAuthCallback: the backend
 * when it can use the token endpoint (see mcp-oauth.test.ts), the browser for
 * a creator whose OAuth server is local, and nowhere for anyone else.
 */
import { render, screen } from "@testing-library/react";
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockDiscoverOAuthServerInfo, mockRunOAuthStateMachine } = vi.hoisted(
  () => ({
    mockDiscoverOAuthServerInfo: vi.fn(),
    mockRunOAuthStateMachine: vi.fn(),
  })
);

vi.mock("@mcpjam/sdk/browser", async () => ({
  ...(await vi.importActual<typeof import("@mcpjam/sdk/browser")>(
    "@mcpjam/sdk/browser"
  )),
  discoverOAuthServerInfo: mockDiscoverOAuthServerInfo,
  runOAuthStateMachine: mockRunOAuthStateMachine,
}));
vi.mock("@/lib/session-token", () => ({ authFetch: vi.fn() }));
vi.mock("@/lib/convex-site-url", () => ({
  getConvexSiteUrl: () => "https://test.convex.site",
}));

const SECRET = "saved-project-secret";
const marker = {
  surface: "project" as const,
  projectId: "proj_local",
  serverId: "srv_keycloak",
  serverName: "keycloak",
  serverUrl: "http://localhost:3000/mcp",
  accessScope: "project_member" as const,
  initiatingUserId: "user_1",
};

function discovery(tokenEndpoint: string, serverUrl: string) {
  const issuer = new URL(tokenEndpoint).origin;
  return {
    authorizationServerUrl: issuer,
    resourceMetadataUrl: `${issuer}/.well-known/oauth-protected-resource`,
    resourceMetadata: {
      resource: serverUrl,
      authorization_servers: [issuer],
    },
    authorizationServerMetadata: {
      issuer,
      authorization_endpoint: `${issuer}/authorize`,
      token_endpoint: tokenEndpoint,
      response_types_supported: ["code"],
    },
  };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("saved-secret token exchange route (local Inspector)", () => {
  let authFetch: ReturnType<typeof vi.fn>;
  let revealStatus: number;
  let revealError: { error: string; code?: string };
  let exchangedWith: Array<string | undefined>;

  async function signIn(tokenEndpoint: string, serverUrl = marker.serverUrl) {
    mockDiscoverOAuthServerInfo.mockResolvedValue(
      discovery(tokenEndpoint, serverUrl)
    );
    const { writeHostedOAuthPendingMarker } = await import(
      "@/lib/hosted-oauth-callback"
    );
    writeHostedOAuthPendingMarker({ ...marker, serverUrl });
    const { initiateOAuth } = await import("../mcp-oauth");
    return initiateOAuth({
      serverName: marker.serverName,
      serverUrl,
      clientId: "keycloak-client",
      hasClientSecret: true,
      protocolVersion: "2025-11-25",
    });
  }

  const calls = (path: string) =>
    authFetch.mock.calls.filter(([url]) => String(url) === path).length;

  beforeEach(async () => {
    vi.resetModules();
    localStorage.clear();
    sessionStorage.clear();
    vi.unstubAllEnvs();
    vi.stubEnv("VITE_MCPJAM_HOSTED_MODE", "false");
    revealStatus = 200;
    revealError = {
      error: "Only the user who added this server can reveal its client secret.",
    };
    exchangedWith = [];
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 401 })));

    authFetch = (await import("@/lib/session-token")).authFetch as ReturnType<
      typeof vi.fn
    >;
    authFetch.mockReset();
    authFetch.mockImplementation(async (url: string) => {
      if (url === "/api/web/oauth/client-secret") {
        return revealStatus === 200
          ? json({ success: true, clientSecret: SECRET })
          : json(revealError, revealStatus);
      }
      if (url === "/api/web/oauth/session") {
        return json({ success: true, sessionId: "session-1" });
      }
      return json({ success: true, kind: "generic", expiresAt: null });
    });
    (await import("@/lib/apis/web/context")).setApiContext({
      projectId: marker.projectId,
      serverIdsByName: { [marker.serverName]: marker.serverId },
      getAccessToken: async () => null,
    });

    mockRunOAuthStateMachine.mockImplementation(async (config: any) => {
      const getState = config.getState ?? (() => config.state);
      const credentials = await config.loadPreregisteredCredentials();
      if (!config.onAuthorizationRequest) {
        exchangedWith.push(credentials.clientSecret);
        config.updateState({ accessToken: "access", currentStep: "complete" });
        return { completed: true, redirected: false, state: getState() };
      }
      const discovered = await mockDiscoverOAuthServerInfo();
      config.updateState({
        ...discovered,
        clientId: credentials.clientId,
        codeVerifier: "verifier",
        state: "flow-state",
        authorizationUrl: `${discovered.authorizationServerUrl}/authorize`,
      });
      try {
        await config.onAuthorizationRequest({
          authorizationUrl: getState().authorizationUrl,
        });
      } catch (error) {
        return {
          completed: false,
          redirected: false,
          state: getState(),
          error: { message: (error as Error).message },
        };
      }
      return { completed: false, redirected: true, state: getState() };
    });

    const { MCPOAuthProvider } = await import("../mcp-oauth");
    vi.spyOn(MCPOAuthProvider.prototype, "redirectToAuthorization")
      .mockResolvedValue(undefined);
  });

  it.each([
    ["http://localhost:8080/realms/dev/token", "https://mcp.example.com/mcp"],
    ["https://auth.example.com/token", "http://localhost:3000/mcp"],
    ["https://auth.example.com/token", "https://100.100.10.1/mcp"],
    ["https://auth.example.com/token", "https://mcp.vpn.internal/mcp"],
  ])("uses the browser for a creator using %s with %s", async (tokenEndpoint, serverUrl) => {
    const result = await signIn(tokenEndpoint, serverUrl);

    expect(result.success).toBe(true);
    expect(calls("/api/web/oauth/session")).toBe(0);
    expect(calls("/api/web/oauth/client-secret")).toBe(1);
    const storedFlow = localStorage.getItem("mcp-oauth-flow-state-keycloak");
    expect(storedFlow).not.toContain(SECRET);
    expect(JSON.parse(String(storedFlow)).tokenExchange).toEqual({
      route: "browser",
      savedSecretTarget: { projectId: marker.projectId, serverId: marker.serverId },
    });

    const { handleOAuthCallback } = await import("../mcp-oauth");
    const callback = await handleOAuthCallback("code", {
      callbackState: "flow-state",
    });

    expect(callback.success).toBe(true);
    expect(exchangedWith).toEqual([SECRET]);
    expect(calls("/api/web/oauth/client-secret")).toBe(2);
  });

  it.each([
    [
      "structured",
      { code: "not_server_creator", error: "Creator access required." },
    ],
    [
      "legacy",
      { error: "Only the user who added this server can reveal its client secret." },
    ],
  ] as const)(
    "stops a teammate before redirect on a %s creator-only refusal",
    async (_contract, refusal) => {
      revealStatus = 403;
      revealError = refusal;
      const { MCPOAuthProvider } = await import("../mcp-oauth");
      const { SAVED_SECRET_UNREACHABLE_ERROR } = await import(
        "../token-exchange-route"
      );

      const result = await signIn("https://auth.example.com/token");

      expect(result).toMatchObject({
        success: false,
        error: SAVED_SECRET_UNREACHABLE_ERROR,
      });
      expect(
        MCPOAuthProvider.prototype.redirectToAuthorization
      ).not.toHaveBeenCalled();
      expect(calls("/api/web/oauth/session")).toBe(0);
    }
  );

  it("uses the backend for a public MCP server and IdP without reading the secret", async () => {
    const result = await signIn(
      "https://auth.example.com/token",
      "https://mcp.example.com/mcp"
    );

    expect(result.success).toBe(true);
    expect(calls("/api/web/oauth/session")).toBe(1);
    expect(calls("/api/web/oauth/client-secret")).toBe(0);
  });

  it("shows the complete export policy guidance on the connection error card", async () => {
    revealStatus = 403;
    revealError = {
      code: "export_denied",
      error:
        "Your organization lets only MCPJam-hosted connections use its saved credentials, so they can't be sent to a local app, a browser, or a sandbox. Ask an organization admin to turn on Allow credential export in Organization settings under Security.",
    };

    const result = await signIn("https://auth.example.com/token");

    expect(result.success).toBe(false);
    expect(calls("/api/web/oauth/session")).toBe(0);
    const { ErrorCard } = await import("@/components/ui/error-card");
    render(
      createElement(ErrorCard, {
        error: result.error ?? "",
        density: "row",
        open: true,
      })
    );
    expect(
      screen.getByText(
        "Your organization blocks local use of saved credentials. Ask an organization admin to turn on Allow credential export in Organization settings under Security."
      )
    ).toBeVisible();
    expect(screen.queryByText("Raw error")).not.toBeInTheDocument();
  });

  it.each([
    [403, "destination_mismatch", "The server URL changed. Re-save the client secret."],
    [500, "internal_error", "Could not load the saved client secret."],
  ])("shows the actual reveal refusal for %s %s", async (status, code, error) => {
    revealStatus = status;
    revealError = { error, code };
    const { SAVED_SECRET_UNREACHABLE_ERROR } = await import(
      "../token-exchange-route"
    );

    const result = await signIn("http://127.0.0.1:8080/token");

    expect(result.success).toBe(false);
    expect(result.error).toBe(error);
    expect(result.error).not.toBe(SAVED_SECRET_UNREACHABLE_ERROR);
    expect(calls("/api/web/oauth/session")).toBe(0);
  });
});
