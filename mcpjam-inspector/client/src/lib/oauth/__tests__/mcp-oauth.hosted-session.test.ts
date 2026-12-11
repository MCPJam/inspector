import { beforeEach, describe, expect, it, vi } from "vitest";
import { OAUTH_CONNECTIONS_CHANGED } from "@/lib/apis/web/oauth-connections";

const { authFetchMock, getConvexSiteUrlMock } = vi.hoisted(() => ({
  authFetchMock: vi.fn(),
  getConvexSiteUrlMock: vi.fn(),
}));

vi.mock("@/lib/session-token", () => ({
  authFetch: authFetchMock,
}));

vi.mock("@/lib/convex-site-url", () => ({
  getConvexSiteUrl: getConvexSiteUrlMock,
}));

function storeSessionless2026Flow(): void {
  localStorage.setItem("mcp-oauth-issued-state-asana", "expected-state");
  localStorage.setItem("mcp-verifier-asana", "verifier");
  localStorage.setItem(
    "mcp-client-asana",
    JSON.stringify({ client_id: "client-id" })
  );
  localStorage.setItem(
    "mcp-oauth-config-asana",
    JSON.stringify({ protocolVersion: "2025-11-25" })
  );
  localStorage.setItem(
    "mcp-oauth-flow-state-asana",
    JSON.stringify({
      version: 1,
      protocolVersion: "2026-07-28",
      registrationStrategy: "dcr",
      state: {
        recordedIssuer: "https://auth.asana.com",
        authorizationServerMetadata: {
          issuer: "https://auth.asana.com",
          authorization_response_iss_parameter_supported: true,
        },
        authorizationUrl:
          "https://auth.asana.com/authorize?resource=https%3A%2F%2Fmcp.asana.com%2Fsse",
      },
    })
  );
}

describe("mcp-oauth hosted callback sessions", () => {
  beforeEach(() => {
    vi.resetModules();
    authFetchMock.mockReset();
    getConvexSiteUrlMock.mockReset();
    getConvexSiteUrlMock.mockReturnValue("https://test.convex.site");
    localStorage.clear();
    sessionStorage.clear();
  });

  it("completes hosted callbacks with a shared session id without local verifier state", async () => {
    authFetchMock.mockImplementation((url: string) => {
      if (url === "https://test.convex.site/web/oauth/session/progress") {
        return Promise.resolve(
          new Response(JSON.stringify({ success: false, error: "not found" }), {
            status: 404,
            headers: { "Content-Type": "application/json" },
          })
        );
      }

      if (url === "https://test.convex.site/web/oauth/complete") {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              success: true,
              expiresAt: 123,
              protocolVersion: "2026-07-28",
            }),
            {
              status: 200,
              headers: { "Content-Type": "application/json" },
            }
          )
        );
      }

      throw new Error(`Unexpected authFetch URL: ${url}`);
    });

    const { completeHostedOAuthCallback } = await import("../mcp-oauth");
    const accountsChanged = vi.fn();
    window.addEventListener(OAUTH_CONNECTIONS_CHANGED, accountsChanged);
    let result: Awaited<ReturnType<typeof completeHostedOAuthCallback>>;
    try {
      result = await completeHostedOAuthCallback(
        {
          surface: "project",
          projectId: "ws_1",
          serverId: "srv_asana",
          serverName: "asana",
          serverUrl: "https://mcp.asana.com/sse",
          sessionId: "hosted-session-1",
          accessScope: "project_member",
          scenarioId: null,
          returnPath: "#servers",
          startedAt: Date.now(),
        },
        "oauth-code",
        {
          callbackState: "oauth-state-1",
          callbackIss: "https://auth.asana.com",
        }
      );
      expect(result.success).toBe(true);
      expect(accountsChanged).toHaveBeenCalledOnce();
    } finally {
      window.removeEventListener(OAUTH_CONNECTIONS_CHANGED, accountsChanged);
    }

    expect(result.expiresAt).toBe(123);
    expect(result.serverConfig?.mcpProtocolVersion).toBe("2026-07-28");
    expect(authFetchMock).toHaveBeenCalledWith(
      "https://test.convex.site/web/oauth/complete",
      expect.any(Object)
    );

    const completeCall = authFetchMock.mock.calls.find(
      ([url]) => url === "https://test.convex.site/web/oauth/complete"
    );
    expect(completeCall).toBeDefined();

    const [, requestInit] = completeCall as [string, RequestInit];
    const sentBody = JSON.parse(String(requestInit.body));
    expect(sentBody).toEqual({
      projectId: "ws_1",
      serverId: "srv_asana",
      code: "oauth-code",
      // RFC 9207 iss threaded through for backend exact-match validation.
      iss: "https://auth.asana.com",
      oauthResourceUrl: "https://mcp.asana.com/sse",
      state: "oauth-state-1",
      sessionId: "hosted-session-1",
      accessScope: "project_member",
    });
  });

  it("records and returns the same formatted hosted callback error", async () => {
    authFetchMock.mockImplementation((url: string) => {
      if (url === "https://test.convex.site/web/oauth/session/progress") {
        return Promise.resolve(
          new Response(JSON.stringify({ success: false, error: "not found" }), {
            status: 404,
            headers: { "Content-Type": "application/json" },
          })
        );
      }

      if (url === "https://test.convex.site/web/oauth/complete") {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              success: false,
              error:
                "Uncaught InvalidGrantError: Token is not active\n    at async exchangeGenericAuthorizationCode",
            }),
            {
              status: 400,
              headers: { "Content-Type": "application/json" },
            }
          )
        );
      }

      throw new Error(`Unexpected authFetch URL: ${url}`);
    });

    const { completeHostedOAuthCallback } = await import("../mcp-oauth");
    const result = await completeHostedOAuthCallback(
      {
        surface: "project",
        projectId: "ws_1",
        serverId: "srv_asana",
        serverName: "asana",
        serverUrl: "https://mcp.asana.com/sse",
        sessionId: "hosted-session-1",
        accessScope: "project_member",
        scenarioId: null,
        returnPath: "#servers",
        startedAt: Date.now(),
      },
      "oauth-code",
      { callbackState: "oauth-state-1" }
    );

    const expectedError =
      "OAuth token exchange failed (invalid_grant): the authorization server rejected the authorization code. Check whether the code expired or was reused, and whether the redirect URI, client ID, and PKCE verifier match. Server response: Token is not active";
    expect(result.success).toBe(false);
    expect(result.error).toBe(expectedError);
    expect(result.oauthTrace?.error).toBe(expectedError);
    expect(
      result.oauthTrace?.steps.find((step) => step.status === "error")?.error
    ).toBe(expectedError);
  });

  it("uses the flow session version for sessionless completion and reconnect", async () => {
    storeSessionless2026Flow();
    authFetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          success: true,
          protocolVersion: "2026-07-28",
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }
      )
    );

    const { completeHostedOAuthCallback } = await import("../mcp-oauth");
    const result = await completeHostedOAuthCallback(
      {
        surface: "project",
        projectId: "ws_1",
        serverId: "srv_asana",
        serverName: "asana",
        serverUrl: "https://mcp.asana.com/sse",
        accessScope: "project_member",
        scenarioId: null,
        returnPath: "#servers",
        startedAt: Date.now(),
      },
      "oauth-code",
      {
        callbackState: "expected-state",
        callbackIss: "https://auth.asana.com",
      }
    );

    expect(result).toMatchObject({ success: true });
    expect(result.serverConfig?.mcpProtocolVersion).toBe("2026-07-28");
    const completeCall = authFetchMock.mock.calls.find(
      ([url]) => url === "https://test.convex.site/web/oauth/complete"
    );
    const sentBody = JSON.parse(
      String((completeCall?.[1] as RequestInit | undefined)?.body)
    );
    expect(sentBody.protocolVersion).toBe("2026-07-28");
    expect(sentBody.iss).toBe("https://auth.asana.com");
  });

  it.each([
    {
      name: "missing",
      callbackIss: undefined,
      backendError:
        "OAuth issuer validation failed (RFC 9207): callback omitted `iss`.",
    },
    {
      name: "mismatched",
      callbackIss: "https://evil.example.com",
      backendError:
        "OAuth issuer validation failed (RFC 9207): callback `iss` does not match the recorded issuer.",
    },
  ])(
    "rejects a sessionless 2026 hosted callback with a $name issuer",
    async ({ callbackIss, backendError }) => {
      storeSessionless2026Flow();
      authFetchMock.mockResolvedValue(
        new Response(JSON.stringify({ success: false, error: backendError }), {
          status: 400,
          headers: { "Content-Type": "application/json" },
        })
      );

      const { completeHostedOAuthCallback } = await import("../mcp-oauth");
      const result = await completeHostedOAuthCallback(
        {
          surface: "project",
          projectId: "ws_1",
          serverId: "srv_asana",
          serverName: "asana",
          serverUrl: "https://mcp.asana.com/sse",
          accessScope: "project_member",
          scenarioId: null,
          returnPath: "#servers",
          startedAt: Date.now(),
        },
        "oauth-code",
        {
          callbackState: "expected-state",
          callbackIss,
        }
      );

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/issuer validation failed.*RFC 9207/i);
      const completeCall = authFetchMock.mock.calls.find(
        ([url]) => url === "https://test.convex.site/web/oauth/complete"
      );
      const sentBody = JSON.parse(
        String((completeCall?.[1] as RequestInit | undefined)?.body)
      );
      expect(sentBody.protocolVersion).toBe("2026-07-28");
      expect(sentBody.iss).toBe(callbackIss);
    }
  );

  it("rejects a sessionless hosted callback when state does not match", async () => {
    localStorage.setItem("mcp-oauth-issued-state-asana", "expected-state");
    localStorage.setItem("mcp-verifier-asana", "verifier");
    localStorage.setItem(
      "mcp-client-asana",
      JSON.stringify({ client_id: "client-id" })
    );

    const { completeHostedOAuthCallback } = await import("../mcp-oauth");
    const result = await completeHostedOAuthCallback(
      {
        surface: "project",
        projectId: "ws_1",
        serverId: "srv_asana",
        serverName: "asana",
        serverUrl: "https://mcp.asana.com/sse",
        accessScope: "project_member",
        scenarioId: null,
        returnPath: "#servers",
        startedAt: Date.now(),
      },
      "oauth-code",
      { callbackState: "attacker-state" }
    );
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/state.*mismatch/i);
    expect(authFetchMock).not.toHaveBeenCalled();
  });

  it("allows hosted callbacks to complete when the provider omits state", async () => {
    authFetchMock.mockImplementation((url: string) => {
      if (url === "https://test.convex.site/web/oauth/session/progress") {
        return Promise.resolve(
          new Response(JSON.stringify({ success: false, error: "not found" }), {
            status: 404,
            headers: { "Content-Type": "application/json" },
          })
        );
      }

      if (url === "https://test.convex.site/web/oauth/complete") {
        return Promise.resolve(
          new Response(JSON.stringify({ success: true, expiresAt: 789 }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          })
        );
      }

      throw new Error(`Unexpected authFetch URL: ${url}`);
    });

    const { completeHostedOAuthCallback } = await import("../mcp-oauth");
    const result = await completeHostedOAuthCallback(
      {
        surface: "project",
        projectId: "ws_1",
        serverId: "srv_asana",
        serverName: "asana",
        serverUrl: "https://mcp.asana.com/sse",
        sessionId: "hosted-session-1",
        accessScope: "project_member",
        scenarioId: null,
        returnPath: "#servers",
        startedAt: Date.now(),
      },
      "oauth-code"
    );

    expect(result.success).toBe(true);
    expect(result.expiresAt).toBe(789);

    const completeCall = authFetchMock.mock.calls.find(
      ([url]) => url === "https://test.convex.site/web/oauth/complete"
    );
    expect(completeCall).toBeDefined();

    const [, requestInit] = completeCall as [string, RequestInit];
    const sentBody = JSON.parse(String(requestInit.body));
    expect(sentBody).toEqual({
      projectId: "ws_1",
      serverId: "srv_asana",
      code: "oauth-code",
      oauthResourceUrl: "https://mcp.asana.com/sse",
      sessionId: "hosted-session-1",
      accessScope: "project_member",
    });
  });

  it("replays the exact resource from the stored authorization request during hosted completion", async () => {
    authFetchMock.mockImplementation((url: string) => {
      if (url === "https://test.convex.site/web/oauth/session/progress") {
        return Promise.resolve(
          new Response(JSON.stringify({ success: false, error: "not found" }), {
            status: 404,
            headers: { "Content-Type": "application/json" },
          })
        );
      }

      if (url === "https://test.convex.site/web/oauth/complete") {
        return Promise.resolve(
          new Response(JSON.stringify({ success: true, expiresAt: 321 }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          })
        );
      }

      throw new Error(`Unexpected authFetch URL: ${url}`);
    });

    localStorage.setItem(
      "mcp-oauth-flow-state-linear",
      JSON.stringify({
        version: 1,
        protocolVersion: "2025-11-25",
        registrationStrategy: "cimd",
        state: {
          authorizationUrl:
            "https://auth.linear.app/authorize?client_id=client_123&resource=https%3A%2F%2Fmcp.linear.app%2Fmcp",
        },
      }),
    );

    const { completeHostedOAuthCallback } = await import("../mcp-oauth");
    const result = await completeHostedOAuthCallback(
      {
        surface: "project",
        projectId: "ws_1",
        serverId: "srv_linear",
        serverName: "linear",
        serverUrl: "https://mcp.linear.app",
        sessionId: "hosted-session-1",
        accessScope: "project_member",
        scenarioId: null,
        returnPath: "#servers",
        startedAt: Date.now(),
      },
      "oauth-code",
      {
        callbackState: "oauth-state-linear",
      },
    );

    expect(result.success).toBe(true);
    expect(result.oauthResourceUrl).toBe("https://mcp.linear.app/mcp");

    const completeCall = authFetchMock.mock.calls.find(
      ([url]) => url === "https://test.convex.site/web/oauth/complete"
    );
    expect(completeCall).toBeDefined();

    const [, requestInit] = completeCall as [string, RequestInit];
    const sentBody = JSON.parse(String(requestInit.body));
    expect(sentBody).toMatchObject({
      projectId: "ws_1",
      serverId: "srv_linear",
      code: "oauth-code",
      oauthResourceUrl: "https://mcp.linear.app/mcp",
      sessionId: "hosted-session-1",
      state: "oauth-state-linear",
      accessScope: "project_member",
    });
  });

  it("rejects cross-origin resources from the stored hosted authorization request", async () => {
    localStorage.setItem(
      "mcp-oauth-flow-state-linear",
      JSON.stringify({
        version: 1,
        protocolVersion: "2025-11-25",
        registrationStrategy: "cimd",
        state: {
          authorizationUrl:
            "https://auth.linear.app/authorize?client_id=client_123&resource=https%3A%2F%2Fevil.example%2Fmcp",
        },
      }),
    );

    const { completeHostedOAuthCallback } = await import("../mcp-oauth");
    const result = await completeHostedOAuthCallback(
      {
        surface: "project",
        projectId: "ws_1",
        serverId: "srv_linear",
        serverName: "linear",
        serverUrl: "https://mcp.linear.app",
        sessionId: "hosted-session-1",
        accessScope: "project_member",
        scenarioId: null,
        returnPath: "#servers",
        startedAt: Date.now(),
      },
      "oauth-code",
      {
        callbackState: "oauth-state-linear",
      },
    );

    expect(result.success).toBe(false);
    expect(result.error).toContain(
      "Rejected OAuth resource indicator"
    );
    expect(authFetchMock).not.toHaveBeenCalledWith(
      "https://test.convex.site/web/oauth/complete",
      expect.any(Object),
    );
  });

  it("polls hosted session progress and emits live trace updates while the callback completes", async () => {
    vi.useFakeTimers();
    try {
      const progressTrace = {
        version: 1,
        source: "hosted_callback",
        currentStep: "token_request",
        steps: [
          {
            step: "received_authorization_code",
            title: "Authorization Code Received",
            status: "success",
            startedAt: 1,
            completedAt: 2,
          },
          {
            step: "token_request",
            title: "Request Tokens with Authorization Code",
            status: "pending",
            startedAt: 3,
          },
        ],
        httpHistory: [],
      } as const;

      let resolveCompleteResponse: ((response: Response) => void) | undefined;
      const completeResponsePromise = new Promise<Response>((resolve) => {
        resolveCompleteResponse = resolve;
      });

      authFetchMock.mockImplementation((url: string) => {
        if (url === "https://test.convex.site/web/oauth/session/progress") {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                success: true,
                sessionId: "hosted-session-1",
                status: "running",
                updatedAt: 101,
                oauthTrace: progressTrace,
              }),
              {
                status: 200,
                headers: { "Content-Type": "application/json" },
              }
            )
          );
        }

        if (url === "https://test.convex.site/web/oauth/complete") {
          return completeResponsePromise;
        }

        throw new Error(`Unexpected authFetch URL: ${url}`);
      });

      const onTraceUpdate = vi.fn();
      const { completeHostedOAuthCallback } = await import("../mcp-oauth");
      const resultPromise = completeHostedOAuthCallback(
        {
          surface: "project",
          projectId: "ws_1",
          serverId: "srv_asana",
          serverName: "asana",
          serverUrl: "https://mcp.asana.com/sse",
          sessionId: "hosted-session-1",
          accessScope: "project_member",
          scenarioId: null,
          returnPath: "#servers",
          startedAt: Date.now(),
        },
        "oauth-code",
        { callbackState: "oauth-state-2", onTraceUpdate }
      );

      await vi.waitFor(() =>
        expect(authFetchMock).toHaveBeenCalledWith(
          "https://test.convex.site/web/oauth/session/progress",
          expect.any(Object)
        )
      );
      await vi.waitFor(() =>
        expect(
          onTraceUpdate.mock.calls.some(([trace]) =>
            trace.steps.some(
              (step) =>
                step.step === "token_request" && step.status === "pending"
            )
          )
        ).toBe(true)
      );

      resolveCompleteResponse?.(
        new Response(JSON.stringify({ success: true, expiresAt: 456 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      );

      await vi.advanceTimersByTimeAsync(300);
      const result = await resultPromise;

      expect(result.success).toBe(true);
      expect(result.expiresAt).toBe(456);
      expect(authFetchMock).toHaveBeenCalledWith(
        "https://test.convex.site/web/oauth/complete",
        expect.any(Object)
      );
      expect(result.oauthTrace?.steps.map((step) => step.step)).toEqual([
        ...new Set(result.oauthTrace?.steps.map((step) => step.step)),
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ["project", "Reconnect from the server card to try again."],
    ["scenario", "Select Authorize again to retry."],
    ["score", "Start the scan again."],
  ] as const)("stops waiting for %s completion after a terminal progress failure", async (surface, recovery) => {
    vi.useFakeTimers();
    try {
      const failureTrace = {
        version: 1,
        source: "hosted_callback",
        currentStep: "token_request",
        steps: [
          {
            step: "received_authorization_code",
            title: "Authorization Code Received",
            status: "success",
            startedAt: 1,
            completedAt: 2,
          },
          {
            step: "token_request",
            title: "Request Tokens with Authorization Code",
            status: "error",
            startedAt: 3,
            completedAt: 4,
            error:
              "Requested resource was not included in the authorization request",
          },
        ],
        httpHistory: [],
        error:
          "Requested resource was not included in the authorization request",
      } as const;

      authFetchMock.mockImplementation((url: string) => {
        if (url === "https://test.convex.site/web/oauth/session/progress") {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                success: true,
                sessionId: "hosted-session-1",
                status: "failed",
                updatedAt: 201,
                completedAt: 202,
                lastError:
                  "Requested resource was not included in the authorization request",
                oauthTrace: failureTrace,
              }),
              {
                status: 200,
                headers: { "Content-Type": "application/json" },
              }
            )
          );
        }

        if (url === "https://test.convex.site/web/oauth/complete") {
          return new Promise<Response>(() => {
            // Intentionally unresolved: terminal progress should end the callback.
          });
        }

        throw new Error(`Unexpected authFetch URL: ${url}`);
      });

      const onTraceUpdate = vi.fn();
      const { completeHostedOAuthCallback } = await import("../mcp-oauth");
      const resultPromise = completeHostedOAuthCallback(
        {
          surface,
          projectId: "ws_1",
          serverId: "srv_linear",
          serverName: "linear",
          serverUrl: "https://mcp.linear.app/mcp",
          sessionId: "hosted-session-1",
          accessScope: surface === "project" ? "project_member" : undefined,
          scenarioId: surface === "scenario" ? "scenario-1" : null,
          returnPath: surface === "score" ? "/embed/score" : "#servers",
          startedAt: Date.now(),
        },
        "oauth-code",
        { callbackState: "oauth-state-3", onTraceUpdate }
      );

      await vi.waitFor(() =>
        expect(authFetchMock).toHaveBeenCalledWith(
          "https://test.convex.site/web/oauth/session/progress",
          expect.any(Object)
        )
      );
      await vi.advanceTimersByTimeAsync(300);

      const result = await resultPromise;

      expect(result.success).toBe(false);
      expect(result.error).toBe(
        `Sign-in could not finish. ${recovery}`
      );
      expect(
        onTraceUpdate.mock.calls.some(([trace]) =>
          trace.steps.some(
            (step) => step.step === "token_request" && step.status === "error"
          )
        )
      ).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
