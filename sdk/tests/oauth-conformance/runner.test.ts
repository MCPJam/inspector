import { OAuthConformanceTest } from "../../src/oauth-conformance/index.js";
import { deriveOAuthRunOutcome } from "../../src/oauth-conformance/runner.js";
import type { OAuthConformanceConfig } from "../../src/oauth-conformance/types.js";
import { toConformanceReport } from "../../src/conformance-reporting.js";
import { DEFAULT_MCPJAM_CLIENT_ID_METADATA_URL } from "../../src/oauth/client-identity.js";
import { MCP_OAUTH_CLIENT_CREDENTIALS_EXTENSION } from "../../src/oauth/state-machines/shared/initialize.js";
import * as operations from "../../src/operations.js";

function jsonResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      ...headers,
    },
  });
}

function createMcpInitializeResponse(
  protocolVersion: string,
  id?: string | number
): Response {
  return jsonResponse({
    jsonrpc: "2.0",
    id,
    result: {
      protocolVersion,
      serverInfo: { name: "mock-server", version: "1.0.0" },
      capabilities: {},
    },
  });
}

describe("deriveOAuthRunOutcome", () => {
  const step = (
    id: string,
    status: "passed" | "failed" | "skipped",
    skipReason?: "not-applicable" | "could-not-run"
  ) =>
    ({
      step: id,
      title: id,
      summary: "",
      status,
      ...(skipReason ? { skipReason } : {}),
      durationMs: 0,
      logs: [],
      httpAttempts: [],
      ...(skipReason === "could-not-run"
        ? { error: { message: `${id} could not run` } }
        : {}),
    }) as any;

  it("reports incomplete, not passed, when an applicable step could not run", () => {
    const derived = deriveOAuthRunOutcome({
      steps: [
        step("request_without_token", "passed"),
        step("oauth_invalid_redirect", "skipped", "could-not-run"),
      ],
      flowComplete: true,
    });

    // The exact gap this closes: the old inline verdict called this "passed"
    // because nothing FAILED, certifying an obligation the run never tested.
    expect(derived.outcome).toBe("incomplete");
    expect(derived.incompleteReason).toContain("oauth_invalid_redirect");
  });

  it("keeps reason-less and not-applicable skips as passes, preserving existing flows", () => {
    const derived = deriveOAuthRunOutcome({
      steps: [
        step("request_without_token", "passed"),
        step("generate_pkce_parameters", "skipped"),
        step("oauth_resource_metadata_challenge", "skipped", "not-applicable"),
      ],
      flowComplete: true,
    });

    expect(derived.outcome).toBe("passed");
  });

  it("keeps OAuth's own states on top: incomplete never outranks not-applicable or an unfinished flow", () => {
    const unrun = [step("x", "skipped", "could-not-run")];

    expect(
      deriveOAuthRunOutcome({
        steps: unrun,
        flowComplete: true,
        notApplicableReason: "server serves without auth",
      }).outcome
    ).toBe("not-applicable");

    expect(
      deriveOAuthRunOutcome({ steps: unrun, flowComplete: false }).outcome
    ).toBe("failed");
  });

  it("still fails on any failed step", () => {
    expect(
      deriveOAuthRunOutcome({
        steps: [step("a", "passed"), step("b", "failed")],
        flowComplete: true,
      }).outcome
    ).toBe("failed");
  });
});

describe("OAuthConformanceTest", () => {
  it("passes the 2025-11-25 CIMD flow with a stubbed headless authorization strategy", async () => {
    const serverUrl = "https://mcp.example.com/mcp";
    const resourceMetadataUrl =
      "https://mcp.example.com/.well-known/oauth-protected-resource/mcp";
    const authServerUrl = "https://auth.example.com";

    const fetchFn: typeof fetch = jest.fn(async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);

      if (url === serverUrl && !headers.get("Authorization")) {
        return new Response(null, {
          status: 401,
          headers: {
            "WWW-Authenticate": `Bearer resource_metadata="${resourceMetadataUrl}"`,
          },
        });
      }

      if (url === resourceMetadataUrl) {
        return jsonResponse({
          resource: serverUrl,
          authorization_servers: [authServerUrl],
          scopes_supported: ["openid", "profile", "mcp"],
        });
      }

      if (url === `${authServerUrl}/.well-known/oauth-authorization-server`) {
        return jsonResponse({
          issuer: authServerUrl,
          authorization_endpoint: `${authServerUrl}/authorize`,
          token_endpoint: `${authServerUrl}/token`,
          registration_endpoint: `${authServerUrl}/register`,
          response_types_supported: ["code"],
          grant_types_supported: ["authorization_code", "refresh_token"],
          code_challenge_methods_supported: ["S256"],
          client_id_metadata_document_supported: true,
          scopes_supported: ["openid", "profile", "mcp"],
        });
      }

      if (url === DEFAULT_MCPJAM_CLIENT_ID_METADATA_URL) {
        return jsonResponse({
          client_id: DEFAULT_MCPJAM_CLIENT_ID_METADATA_URL,
          client_name: "MCPJam SDK OAuth Conformance",
          redirect_uris: ["http://127.0.0.1:3333/callback"],
        });
      }

      if (url === `${authServerUrl}/token`) {
        return jsonResponse({
          access_token: "access-token",
          refresh_token: "refresh-token",
          token_type: "Bearer",
          expires_in: 3600,
        });
      }

      if (
        url === serverUrl &&
        headers.get("Authorization") === "Bearer access-token"
      ) {
        return createMcpInitializeResponse("2025-11-25");
      }

      return jsonResponse({ error: "not found" }, 404);
    }) as typeof fetch;

    const test = new OAuthConformanceTest(
      {
        serverUrl,
        protocolVersion: "2025-11-25",
        registrationStrategy: "cimd",
        auth: { mode: "headless" },
        fetchFn,
      },
      {
        completeHeadlessAuthorization: jest.fn(async () => ({
          code: "auth-code",
        })),
      }
    );

    const result = await test.run();

    expect(result.passed).toBe(true);
    expect(result.credentials).toMatchObject({
      clientId: DEFAULT_MCPJAM_CLIENT_ID_METADATA_URL,
      accessToken: "access-token",
      refreshToken: "refresh-token",
      tokenType: "Bearer",
      expiresIn: 3600,
    });
    expect(result.steps.map((step) => step.step)).toEqual([
      "request_without_token",
      "received_401_unauthorized",
      "request_resource_metadata",
      "received_resource_metadata",
      "request_authorization_server_metadata",
      "received_authorization_server_metadata",
      "cimd_prepare",
      "cimd_fetch_request",
      "cimd_metadata_response",
      "received_client_credentials",
      "generate_pkce_parameters",
      "authorization_request",
      "received_authorization_code",
      "token_request",
      "received_access_token",
      "authenticated_mcp_request",
      "complete",
    ]);

    // The metadata does not advertise RFC 9207 `iss`: advice, read off what
    // discovery already fetched.
    expect(result.readiness).toEqual([
      expect.objectContaining({
        id: "readiness-oauth-iss-advertised",
        title: "Authorization Response iss",
        specStrength: "SHOULD",
        details: { issuer: expect.stringContaining("auth.example.com") },
      }),
    ]);
    // Left out, it is not reported.
    const quiet = await new OAuthConformanceTest(
      {
        serverUrl,
        protocolVersion: "2025-11-25",
        registrationStrategy: "cimd",
        auth: { mode: "headless" },
        fetchFn,
        readinessIds: [],
      },
      {
        completeHeadlessAuthorization: jest.fn(async () => ({
          code: "auth-code",
        })),
      }
    ).run();
    expect(quiet.passed).toBe(true);
    expect(quiet.readiness).toBeUndefined();
  });

  it("fails early when CIMD is requested but AS does not advertise client_id_metadata_document_supported", async () => {
    const serverUrl = "https://mcp.example.com/mcp";
    const resourceMetadataUrl =
      "https://mcp.example.com/.well-known/oauth-protected-resource/mcp";
    const authServerUrl = "https://auth.example.com";

    const fetchFn: typeof fetch = jest.fn(async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);

      if (url === serverUrl && !headers.get("Authorization")) {
        return new Response(null, {
          status: 401,
          headers: {
            "WWW-Authenticate": `Bearer resource_metadata="${resourceMetadataUrl}"`,
          },
        });
      }

      if (url === resourceMetadataUrl) {
        return jsonResponse({
          resource: serverUrl,
          authorization_servers: [authServerUrl],
        });
      }

      if (url === `${authServerUrl}/.well-known/oauth-authorization-server`) {
        return jsonResponse({
          issuer: authServerUrl,
          authorization_endpoint: `${authServerUrl}/authorize`,
          token_endpoint: `${authServerUrl}/token`,
          registration_endpoint: `${authServerUrl}/register`,
          response_types_supported: ["code"],
          grant_types_supported: ["authorization_code", "refresh_token"],
          code_challenge_methods_supported: ["S256"],
          // NOTE: client_id_metadata_document_supported is NOT set
        });
      }

      return jsonResponse({ error: "not found" }, 404);
    }) as typeof fetch;

    const test = new OAuthConformanceTest(
      {
        serverUrl,
        protocolVersion: "2025-11-25",
        registrationStrategy: "cimd",
        auth: { mode: "headless" },
        fetchFn,
      },
      {
        completeHeadlessAuthorization: jest.fn(),
      }
    );

    const result = await test.run();

    expect(result.passed).toBe(false);
    const failedStep = result.steps.find((step) => step.status === "failed");
    expect(failedStep).toMatchObject({
      status: "failed",
      error: {
        message: expect.stringContaining(
          "client_id_metadata_document_supported"
        ),
      },
    });
    // Should NOT reach cimd_prepare or authorization_request
    const stepNames = result.steps.map((step) => step.step);
    expect(stepNames).toContain("received_authorization_server_metadata");
    expect(stepNames).not.toContain("cimd_prepare");
    expect(stepNames).not.toContain("authorization_request");
  });

  it("captures multiple authorization server metadata attempts for the 2025-03-26 fallback flow", async () => {
    const serverUrl = "https://legacy.example.com/mcp";
    const rootMetadataUrl =
      "https://legacy.example.com/.well-known/oauth-authorization-server";
    const pathMetadataUrl =
      "https://legacy.example.com/.well-known/oauth-authorization-server/mcp";

    const fetchFn: typeof fetch = jest.fn(async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);

      if (url === pathMetadataUrl) {
        return jsonResponse({ error: "missing" }, 404);
      }

      if (url === rootMetadataUrl) {
        return jsonResponse({
          issuer: "https://legacy.example.com",
          authorization_endpoint: "https://legacy.example.com/authorize",
          token_endpoint: "https://legacy.example.com/token",
          registration_endpoint: "https://legacy.example.com/register",
          response_types_supported: ["code"],
          grant_types_supported: ["authorization_code"],
          token_endpoint_auth_methods_supported: ["none"],
          code_challenge_methods_supported: ["S256"],
        });
      }

      if (url === "https://legacy.example.com/token") {
        return jsonResponse({
          access_token: "legacy-access-token",
          token_type: "Bearer",
          expires_in: 3600,
        });
      }

      if (
        url === serverUrl &&
        headers.get("Authorization") === "Bearer legacy-access-token"
      ) {
        return createMcpInitializeResponse("2024-11-05");
      }

      if (url === serverUrl) {
        return jsonResponse({ error: "not found" }, 404);
      }

      return jsonResponse({ error: "unexpected" }, 404);
    }) as typeof fetch;

    const test = new OAuthConformanceTest(
      {
        serverUrl,
        protocolVersion: "2025-03-26",
        registrationStrategy: "preregistered",
        auth: { mode: "headless" },
        client: {
          preregistered: {
            clientId: "pre-registered-client",
          },
        },
        fetchFn,
      },
      {
        completeHeadlessAuthorization: jest.fn(async () => ({
          code: "legacy-auth-code",
        })),
      }
    );

    const result = await test.run();
    const metadataStep = result.steps.find(
      (step) => step.step === "received_authorization_server_metadata"
    );

    expect(result.passed).toBe(true);
    expect(metadataStep?.httpAttempts).toHaveLength(2);
    expect(
      metadataStep?.httpAttempts.map((attempt) => attempt.request.url)
    ).toEqual([pathMetadataUrl, rootMetadataUrl]);
  });

  it.each(["legacy", "modern", "unavailable"])(
    "verifies a client_credentials grant with %s wire negotiation",
    async (negotiation) => {
      const negotiateModern = negotiation === "modern";
      const serverUrl = "https://mcp.example.com/mcp";
      const resourceMetadataUrl =
        "https://mcp.example.com/.well-known/oauth-protected-resource/mcp";
      const authServerUrl = "https://auth.example.com";
      const mcpRequests: Array<Record<string, any>> = [];
      const resolveAuthenticatedVersion = jest.fn(async () => {
        if (negotiation === "unavailable")
          throw new Error("version request failed");
        return "2026-07-28" as const;
      });

      const fetchFn: typeof fetch = jest.fn(async (input, init) => {
        const url = String(input);
        const headers = new Headers(init?.headers);

        if (url === serverUrl && init?.body) {
          mcpRequests.push(
            JSON.parse(String(init.body)) as Record<string, any>
          );
        }

        if (url === serverUrl && !headers.get("Authorization")) {
          return new Response(null, {
            status: 401,
            headers: {
              "WWW-Authenticate": `Bearer resource_metadata="${resourceMetadataUrl}"`,
            },
          });
        }

        if (url === resourceMetadataUrl) {
          return jsonResponse({
            resource: serverUrl,
            authorization_servers: [authServerUrl],
          });
        }

        if (url === `${authServerUrl}/.well-known/oauth-authorization-server`) {
          return jsonResponse({
            issuer: authServerUrl,
            authorization_endpoint: `${authServerUrl}/authorize`,
            token_endpoint: `${authServerUrl}/token`,
            registration_endpoint: `${authServerUrl}/register`,
            response_types_supported: ["code"],
            grant_types_supported: ["authorization_code", "client_credentials"],
            code_challenge_methods_supported: ["S256"],
          });
        }

        if (url === `${authServerUrl}/register`) {
          return jsonResponse({
            client_id: "registered-client",
            client_secret: "registered-secret",
            token_endpoint_auth_method: "client_secret_post",
          });
        }

        if (url === `${authServerUrl}/token`) {
          const body = String(init?.body ?? "");
          expect(body).toContain("grant_type=client_credentials");
          return jsonResponse({
            access_token: "client-credentials-token",
            token_type: "Bearer",
            expires_in: 3600,
          });
        }

        if (
          url === serverUrl &&
          headers.get("Authorization") === "Bearer client-credentials-token"
        ) {
          if (negotiateModern) {
            expect(headers.get("mcp-protocol-version")).toBe("2026-07-28");
            expect(JSON.parse(String(init?.body)).method).toBe("tools/list");
            return jsonResponse({
              jsonrpc: "2.0",
              id: 2,
              result: { tools: [] },
            });
          }
          return createMcpInitializeResponse("2024-11-05");
        }

        return jsonResponse({ error: "unexpected" }, 404);
      }) as typeof fetch;

      const config = {
        serverUrl,
        protocolVersion: "2025-06-18",
        registrationStrategy: "dcr",
        auth: {
          mode: "client_credentials",
          clientId: "unused-client-id",
          clientSecret: "unused-client-secret",
        },
        fetchFn,
      } satisfies OAuthConformanceConfig;
      const dependencies =
        negotiation === "legacy" ? {} : { resolveAuthenticatedVersion };
      const test = new OAuthConformanceTest(config, dependencies);

      const result = await test.run();

      expect(result.outcome).toBe(
        negotiation === "unavailable" ? "incomplete" : "passed"
      );
      expect(
        result.steps.find((step) => step.step === "generate_pkce_parameters")
          ?.status
      ).toBe("skipped");
      expect(
        result.steps.find((step) => step.step === "authorization_request")
          ?.status
      ).toBe("skipped");
      expect(
        result.steps.find((step) => step.step === "received_authorization_code")
          ?.status
      ).toBe("skipped");
      expect(
        result.steps.find((step) => step.step === "token_request")?.httpAttempts
      ).toHaveLength(1);
      if (negotiation === "unavailable") {
        expect(result.passed).toBe(false);
        expect(
          result.steps.find((step) => step.step === "authenticated_mcp_request")
        ).toMatchObject({
          status: "skipped",
          skipReason: "could-not-run",
        });
        expect(result.summary).toContain("version was not confirmed");
        expect(result.credentials?.accessToken).toBe(
          "client-credentials-token"
        );
        expect(
          result.steps.find((step) => step.step === "received_access_token")
            ?.warnings
        ).toContain(
          "Could not negotiate the authenticated MCP version. Continuing verification with 2025-06-18."
        );
      }
      // Two tokenless probes precede the authenticated verification.
      expect(mcpRequests).toHaveLength(3);
      if (negotiateModern) {
        expect(resolveAuthenticatedVersion).toHaveBeenCalledTimes(1);
        expect(resolveAuthenticatedVersion).toHaveBeenCalledWith(
          "client-credentials-token"
        );
        expect(mcpRequests.at(-1)?.method).toBe("tools/list");
      }
      const legacyRequests = negotiateModern
        ? mcpRequests.slice(0, -1)
        : mcpRequests;
      for (const requestBody of legacyRequests) {
        expect(requestBody).toMatchObject({
          method: "initialize",
          params: {
            protocolVersion: "2024-11-05",
            capabilities: {
              extensions: {
                [MCP_OAUTH_CLIENT_CREDENTIALS_EXTENSION]: {},
              },
            },
          },
        });
      }
      if (negotiation === "legacy") {
        const checked = await new OAuthConformanceTest(
          { ...config, oauthConformanceChecks: true },
          dependencies
        ).run();
        expect(
          checked.steps.find(
            (step) => step.step === "oauth_authorization_response_single_code"
          )
        ).toMatchObject({
          status: "skipped",
          skipReason: "not-applicable",
          error: {
            message: "Client credentials do not use an authorization callback.",
          },
        });
      }
    }
  );

  it("fails client_credentials runs when DCR returns a public client", async () => {
    const serverUrl = "https://mcp.example.com/mcp";
    const resourceMetadataUrl =
      "https://mcp.example.com/.well-known/oauth-protected-resource/mcp";
    const authServerUrl = "https://auth.example.com";

    const fetchFn: typeof fetch = jest.fn(async (input) => {
      const url = String(input);

      if (url === serverUrl) {
        return new Response(null, {
          status: 401,
          headers: {
            "WWW-Authenticate": `Bearer resource_metadata="${resourceMetadataUrl}"`,
          },
        });
      }

      if (url === resourceMetadataUrl) {
        return jsonResponse({
          resource: serverUrl,
          authorization_servers: [authServerUrl],
        });
      }

      if (url === `${authServerUrl}/.well-known/oauth-authorization-server`) {
        return jsonResponse({
          issuer: authServerUrl,
          authorization_endpoint: `${authServerUrl}/authorize`,
          token_endpoint: `${authServerUrl}/token`,
          registration_endpoint: `${authServerUrl}/register`,
          response_types_supported: ["code"],
          grant_types_supported: ["authorization_code", "client_credentials"],
          code_challenge_methods_supported: ["S256"],
        });
      }

      if (url === `${authServerUrl}/register`) {
        return jsonResponse({
          client_id: "registered-client",
          token_endpoint_auth_method: "none",
        });
      }

      return jsonResponse({ error: "unexpected" }, 404);
    }) as typeof fetch;

    const test = new OAuthConformanceTest({
      serverUrl,
      protocolVersion: "2025-06-18",
      registrationStrategy: "dcr",
      auth: {
        mode: "client_credentials",
        clientId: "unused-client-id",
        clientSecret: "unused-client-secret",
      },
      fetchFn,
    });

    const result = await test.run();
    const tokenStep = result.steps.find(
      (step) => step.step === "token_request"
    );

    expect(result.passed).toBe(false);
    expect(tokenStep?.status).toBe("failed");
    expect(tokenStep?.error?.message).toContain("public client");
  });

  it("runs post-auth verification when verification.listTools is true", async () => {
    const serverUrl = "https://mcp.example.com/mcp";
    const resourceMetadataUrl =
      "https://mcp.example.com/.well-known/oauth-protected-resource/mcp";
    const authServerUrl = "https://auth.example.com";

    const fetchFn: typeof fetch = jest.fn(async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);

      if (url === serverUrl && !headers.get("Authorization")) {
        return new Response(null, {
          status: 401,
          headers: {
            "WWW-Authenticate": `Bearer resource_metadata="${resourceMetadataUrl}"`,
          },
        });
      }

      if (url === resourceMetadataUrl) {
        return jsonResponse({
          resource: serverUrl,
          authorization_servers: [authServerUrl],
          scopes_supported: ["openid", "mcp"],
        });
      }

      if (url === `${authServerUrl}/.well-known/oauth-authorization-server`) {
        return jsonResponse({
          issuer: authServerUrl,
          authorization_endpoint: `${authServerUrl}/authorize`,
          token_endpoint: `${authServerUrl}/token`,
          registration_endpoint: `${authServerUrl}/register`,
          response_types_supported: ["code"],
          grant_types_supported: ["authorization_code", "refresh_token"],
          code_challenge_methods_supported: ["S256"],
          client_id_metadata_document_supported: true,
        });
      }

      if (url === DEFAULT_MCPJAM_CLIENT_ID_METADATA_URL) {
        return jsonResponse({
          client_id: DEFAULT_MCPJAM_CLIENT_ID_METADATA_URL,
          client_name: "MCPJam SDK OAuth Conformance",
          redirect_uris: ["http://127.0.0.1:3333/callback"],
        });
      }

      if (url === `${authServerUrl}/token`) {
        return jsonResponse({
          access_token: "verify-access-token",
          refresh_token: "refresh-token",
          token_type: "Bearer",
          expires_in: 3600,
        });
      }

      if (
        url === serverUrl &&
        headers.get("Authorization") === "Bearer verify-access-token"
      ) {
        return createMcpInitializeResponse("2025-11-25");
      }

      return jsonResponse({ error: "not found" }, 404);
    }) as typeof fetch;

    // Mock withEphemeralClient to avoid real MCP connection
    const withEphemeralClientSpy = jest
      .spyOn(operations, "withEphemeralClient")
      .mockImplementation(async (_config, fn) => {
        // Simulate a successful manager callback
        const mockManager = {
          listTools: jest.fn().mockResolvedValue({
            tools: [
              { name: "tool_a", inputSchema: { type: "object" } },
              { name: "tool_b", inputSchema: { type: "object" } },
            ],
          }),
        } as any;
        return fn(mockManager, "__conformance_verify__");
      });

    try {
      const test = new OAuthConformanceTest(
        {
          serverUrl,
          protocolVersion: "2025-11-25",
          registrationStrategy: "cimd",
          auth: { mode: "headless" },
          fetchFn,
          verification: { listTools: true },
        },
        {
          completeHeadlessAuthorization: jest.fn(async () => ({
            code: "auth-code",
          })),
        }
      );

      const result = await test.run();

      expect(result.passed).toBe(true);
      expect(result.verification).toBeDefined();
      expect(result.verification!.listTools).toEqual({
        passed: true,
        toolCount: 2,
        durationMs: expect.any(Number),
      });
      expect(result.steps.map((s) => s.step)).toContain("verify_list_tools");
      expect(
        result.steps.find((s) => s.step === "verify_list_tools")?.status
      ).toBe("passed");

      // Verify withEphemeralClient was called with the access token
      expect(withEphemeralClientSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          url: serverUrl,
          accessToken: "verify-access-token",
        }),
        expect.any(Function),
        expect.any(Object)
      );
    } finally {
      withEphemeralClientSpy.mockRestore();
    }
  });

  it("skips verification when OAuth itself fails", async () => {
    const serverUrl = "https://mcp.example.com/mcp";

    const fetchFn: typeof fetch = jest.fn(async () =>
      jsonResponse({ error: "server error" }, 500)
    ) as typeof fetch;

    const test = new OAuthConformanceTest({
      serverUrl,
      protocolVersion: "2025-06-18",
      registrationStrategy: "dcr",
      auth: { mode: "headless" },
      fetchFn,
      verification: { listTools: true },
    });

    const result = await test.run();

    expect(result.passed).toBe(false);
    expect(result.verification).toBeUndefined();
    expect(result.steps.map((s) => s.step)).not.toContain("verify_list_tools");
  });

  it.each([
    [400, { error: "invalid_client" }, "passed", "passed"],
    [401, { error: "invalid_client" }, "passed", "passed"],
    [400, { error: "invalid_grant" }, "skipped", "incomplete"],
    [400, { error: "invalid_request" }, "skipped", "incomplete"],
    [403, { error: "invalid_grant" }, "skipped", "incomplete"],
    [
      400,
      { access_token: "issued-token", error: "invalid_grant" },
      "failed",
      "failed",
    ],
    [500, { error: "invalid_client" }, "failed", "failed"],
    [403, { error: "invalid_client" }, "failed", "failed"],
    [401, {}, "failed", "failed"],
    [400, "invalid_client", "failed", "failed"],
    [400, { error: 123 }, "failed", "failed"],
    [200, { error: "invalid_client" }, "failed", "failed"],
    [200, { access_token: "issued-token" }, "failed", "failed"],
    [
      400,
      { access_token: "issued-token", error: "invalid_client" },
      "failed",
      "failed",
    ],
  ] as const)(
    "grades an invalid-client response of HTTP %i %j as %s",
    async (httpStatus, responseBody, checkStatus, runOutcome) => {
      const serverUrl = "https://mcp.example.com/mcp";
      const redirectUrl = "http://127.0.0.1:3333/callback";
      const resourceMetadataUrl =
        "https://mcp.example.com/.well-known/oauth-protected-resource/mcp";
      const authServerUrl = "https://auth.example.com";
      const tokenBodies: string[] = [];

      const fetchFn: typeof fetch = jest.fn(async (input, init) => {
        const url = String(input);
        const headers = new Headers(init?.headers);

        if (url === serverUrl && !headers.get("Authorization")) {
          return new Response(null, {
            status: 401,
            headers: {
              "WWW-Authenticate": `Bearer resource_metadata="${resourceMetadataUrl}"`,
            },
          });
        }

        if (url === resourceMetadataUrl) {
          return jsonResponse({
            resource: serverUrl,
            authorization_servers: [authServerUrl],
            scopes_supported: ["openid", "mcp"],
          });
        }

        if (url === `${authServerUrl}/.well-known/oauth-authorization-server`) {
          return jsonResponse({
            issuer: authServerUrl,
            authorization_endpoint: `${authServerUrl}/authorize`,
            token_endpoint: `${authServerUrl}/token`,
            registration_endpoint: `${authServerUrl}/register`,
            response_types_supported: ["code"],
            grant_types_supported: ["authorization_code", "refresh_token"],
            code_challenge_methods_supported: ["S256"],
            client_id_metadata_document_supported: true,
          });
        }

        if (url === `${authServerUrl}/register`) {
          return jsonResponse({ error: "invalid_redirect_uri" }, 400);
        }

        if (url.startsWith(`${authServerUrl}/authorize?`)) {
          const redirectUri = new URL(url).searchParams.get("redirect_uri");
          if (redirectUri?.includes("invalid=1")) {
            return jsonResponse(
              {
                error: "invalid_request",
                error_description: "redirect_uri mismatch",
              },
              400
            );
          }
        }

        if (url === DEFAULT_MCPJAM_CLIENT_ID_METADATA_URL) {
          return jsonResponse({
            client_id: DEFAULT_MCPJAM_CLIENT_ID_METADATA_URL,
            client_name: "MCPJam SDK OAuth Conformance",
            redirect_uris: [redirectUrl],
          });
        }

        if (url === `${authServerUrl}/token`) {
          const body = String(init?.body ?? "");
          tokenBodies.push(body);

          if (body.includes("client_id=invalid-client-id")) {
            return jsonResponse(responseBody, httpStatus);
          }

          if (
            body.includes(
              "redirect_uri=http%3A%2F%2F127.0.0.1%3A3333%2Fcallback%3Finvalid%3D1"
            )
          ) {
            return jsonResponse({ error: "invalid_grant" }, 400);
          }

          return jsonResponse(
            {
              access_token: "access-token",
              // A public client's refresh gets a new refresh token (rotation).
              refresh_token: body.includes("grant_type=refresh_token")
                ? "refresh-token-2"
                : "refresh-token",
              token_type: "Bearer",
              expires_in: 3600,
            },
            200,
            { "Cache-Control": "no-store" }
          );
        }

        if (
          url === serverUrl &&
          headers.get("Authorization") === "Bearer invalid-access-token"
        ) {
          return jsonResponse({ error: "invalid_token" }, 401, {
            "WWW-Authenticate": "Bearer",
          });
        }

        if (
          url === serverUrl &&
          headers.get("Authorization") === "Bearer access-token"
        ) {
          return createMcpInitializeResponse("2025-11-25");
        }

        return jsonResponse({ error: "not found" }, 404);
      }) as typeof fetch;

      const test = new OAuthConformanceTest(
        {
          serverUrl,
          protocolVersion: "2025-11-25",
          registrationStrategy: "cimd",
          auth: { mode: "headless" },
          fetchFn,
          redirectUrl,
          oauthConformanceChecks: true,
        },
        {
          completeHeadlessAuthorization: async (input) => {
            input.recordCallbackCodeCount?.(1);
            input.recordCallbackStateCount?.(1);
            return { code: "auth-code" };
          },
        }
      );

      const result = await test.run();
      const statuses = Object.fromEntries(
        result.steps.map((step) => [step.step, step.status])
      );

      expect(result.outcome).toBe(runOutcome);
      expect(result.passed).toBe(runOutcome === "passed");
      const reported = toConformanceReport(result);
      expect(reported.outcome).toBe(runOutcome);
      const invalidClient = reported.groups[0].cases.find(
        (entry) => entry.id === "oauth_invalid_client"
      );
      expect(invalidClient?.skipReason).toBe(
        checkStatus === "skipped" ? "could-not-run" : undefined
      );
      // Sign-in, invalid client, invalid redirect, the rotation refresh, the
      // token audience check's refresh for another server, and its refresh
      // back for this server.
      expect(tokenBodies).toHaveLength(6);
      expect(statuses.oauth_refresh_token_rotation).toBe("passed");
      expect(statuses.oauth_dcr_http_redirect_uri).toBe("passed");
      expect(statuses.oauth_invalid_client).toBe(checkStatus);
      expect(statuses.oauth_invalid_authorize_redirect).toBe("passed");
      expect(statuses.oauth_invalid_token).toBe("passed");
      expect(statuses.oauth_invalid_redirect).toBe("skipped");
      expect(statuses.oauth_token_format).toBe("passed");
    }
  );

  it("prefers the challenged scope from WWW-Authenticate over scopes_supported", async () => {
    const serverUrl = "https://mcp.example.com/mcp";
    const resourceMetadataUrl =
      "https://mcp.example.com/.well-known/oauth-protected-resource/mcp";
    const authServerUrl = "https://auth.example.com";
    const completeHeadlessAuthorization = jest.fn(
      async ({ authorizationUrl }: { authorizationUrl: string }) => {
        const url = new URL(authorizationUrl);
        expect(url.searchParams.get("scope")).toBe("files:read files:write");
        return { code: "auth-code" };
      }
    );

    const fetchFn: typeof fetch = jest.fn(async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);

      if (url === serverUrl && !headers.get("Authorization")) {
        return new Response(null, {
          status: 401,
          headers: {
            "WWW-Authenticate": `Bearer resource_metadata="${resourceMetadataUrl}", scope="files:read files:write"`,
          },
        });
      }

      if (url === resourceMetadataUrl) {
        return jsonResponse({
          resource: serverUrl,
          authorization_servers: [authServerUrl],
          scopes_supported: ["openid", "profile", "mcp"],
        });
      }

      if (url === `${authServerUrl}/.well-known/oauth-authorization-server`) {
        return jsonResponse({
          issuer: authServerUrl,
          authorization_endpoint: `${authServerUrl}/authorize`,
          token_endpoint: `${authServerUrl}/token`,
          registration_endpoint: `${authServerUrl}/register`,
          response_types_supported: ["code"],
          grant_types_supported: ["authorization_code", "refresh_token"],
          code_challenge_methods_supported: ["S256"],
          client_id_metadata_document_supported: true,
          scopes_supported: ["openid", "profile", "mcp"],
        });
      }

      if (url === DEFAULT_MCPJAM_CLIENT_ID_METADATA_URL) {
        return jsonResponse({
          client_id: DEFAULT_MCPJAM_CLIENT_ID_METADATA_URL,
          client_name: "MCPJam SDK OAuth Conformance",
          redirect_uris: ["http://127.0.0.1:3333/callback"],
        });
      }

      if (url === `${authServerUrl}/token`) {
        return jsonResponse({
          access_token: "scoped-access-token",
          refresh_token: "refresh-token",
          token_type: "Bearer",
          expires_in: 3600,
        });
      }

      if (
        url === serverUrl &&
        headers.get("Authorization") === "Bearer scoped-access-token"
      ) {
        return createMcpInitializeResponse("2025-11-25");
      }

      return jsonResponse({ error: "not found" }, 404);
    }) as typeof fetch;

    const test = new OAuthConformanceTest(
      {
        serverUrl,
        protocolVersion: "2025-11-25",
        registrationStrategy: "cimd",
        auth: { mode: "headless" },
        fetchFn,
      },
      {
        completeHeadlessAuthorization,
      }
    );

    const result = await test.run();

    expect(result.passed).toBe(true);
    expect(completeHeadlessAuthorization).toHaveBeenCalledTimes(1);
  });

  it("fails strict conformance when DCR metadata omits registration_endpoint", async () => {
    const serverUrl = "https://mcp.example.com/mcp";
    const resourceMetadataUrl =
      "https://mcp.example.com/.well-known/oauth-protected-resource/mcp";
    const authServerUrl = "https://auth.example.com";

    const fetchFn: typeof fetch = jest.fn(async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);

      if (url === serverUrl && !headers.get("Authorization")) {
        return new Response(null, {
          status: 401,
          headers: {
            "WWW-Authenticate": `Bearer resource_metadata="${resourceMetadataUrl}"`,
          },
        });
      }

      if (url === resourceMetadataUrl) {
        return jsonResponse({
          resource: serverUrl,
          authorization_servers: [authServerUrl],
        });
      }

      if (url === `${authServerUrl}/.well-known/oauth-authorization-server`) {
        return jsonResponse({
          issuer: authServerUrl,
          authorization_endpoint: `${authServerUrl}/authorize`,
          token_endpoint: `${authServerUrl}/token`,
          response_types_supported: ["code"],
          grant_types_supported: ["authorization_code", "refresh_token"],
          code_challenge_methods_supported: ["S256"],
        });
      }

      return jsonResponse({ error: "not found" }, 404);
    }) as typeof fetch;

    const test = new OAuthConformanceTest({
      serverUrl,
      protocolVersion: "2025-11-25",
      registrationStrategy: "dcr",
      auth: { mode: "headless" },
      fetchFn,
    });

    const result = await test.run();
    const failedStep = result.steps.find((step) => step.status === "failed");

    expect(result.passed).toBe(false);
    expect(failedStep).toMatchObject({
      status: "failed",
      error: {
        message: expect.stringContaining("registration_endpoint"),
      },
    });
  });

  it("fails 2025-11-25 conformance when S256 is not advertised", async () => {
    const serverUrl = "https://mcp.example.com/mcp";
    const resourceMetadataUrl =
      "https://mcp.example.com/.well-known/oauth-protected-resource/mcp";
    const authServerUrl = "https://auth.example.com";

    const fetchFn: typeof fetch = jest.fn(async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);

      if (url === serverUrl && !headers.get("Authorization")) {
        return new Response(null, {
          status: 401,
          headers: {
            "WWW-Authenticate": `Bearer resource_metadata="${resourceMetadataUrl}"`,
          },
        });
      }

      if (url === resourceMetadataUrl) {
        return jsonResponse({
          resource: serverUrl,
          authorization_servers: [authServerUrl],
        });
      }

      if (url === `${authServerUrl}/.well-known/oauth-authorization-server`) {
        return jsonResponse({
          issuer: authServerUrl,
          authorization_endpoint: `${authServerUrl}/authorize`,
          token_endpoint: `${authServerUrl}/token`,
          registration_endpoint: `${authServerUrl}/register`,
          response_types_supported: ["code"],
          grant_types_supported: ["authorization_code", "refresh_token"],
          code_challenge_methods_supported: ["plain"],
          client_id_metadata_document_supported: true,
        });
      }

      return jsonResponse({ error: "not found" }, 404);
    }) as typeof fetch;

    const test = new OAuthConformanceTest({
      serverUrl,
      protocolVersion: "2025-11-25",
      registrationStrategy: "cimd",
      auth: { mode: "headless" },
      fetchFn,
    });

    const result = await test.run();
    const failedStep = result.steps.find((step) => step.status === "failed");

    expect(result.passed).toBe(false);
    expect(failedStep).toMatchObject({
      status: "failed",
      error: {
        message: expect.stringContaining("without S256"),
      },
    });
  });

  it("fails conformance when DCR accepts a non-loopback http redirect URI", async () => {
    const serverUrl = "https://mcp.example.com/mcp";
    const redirectUrl = "http://127.0.0.1:3333/callback";
    const resourceMetadataUrl =
      "https://mcp.example.com/.well-known/oauth-protected-resource/mcp";
    const authServerUrl = "https://auth.example.com";

    const fetchFn: typeof fetch = jest.fn(async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);

      if (url === serverUrl && !headers.get("Authorization")) {
        return new Response(null, {
          status: 401,
          headers: {
            "WWW-Authenticate": `Bearer resource_metadata="${resourceMetadataUrl}"`,
          },
        });
      }

      if (url === resourceMetadataUrl) {
        return jsonResponse({
          resource: serverUrl,
          authorization_servers: [authServerUrl],
        });
      }

      if (url === `${authServerUrl}/.well-known/oauth-authorization-server`) {
        return jsonResponse({
          issuer: authServerUrl,
          authorization_endpoint: `${authServerUrl}/authorize`,
          token_endpoint: `${authServerUrl}/token`,
          registration_endpoint: `${authServerUrl}/register`,
          response_types_supported: ["code"],
          grant_types_supported: ["authorization_code", "refresh_token"],
          code_challenge_methods_supported: ["S256"],
        });
      }

      if (url === `${authServerUrl}/register`) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          redirect_uris?: string[];
        };

        if (body.redirect_uris?.[0] === "http://evil.example/callback") {
          return jsonResponse(
            {
              client_id: "evil-client",
              redirect_uris: body.redirect_uris,
            },
            201
          );
        }

        return jsonResponse(
          {
            client_id: "legit-client",
            redirect_uris: body.redirect_uris,
          },
          201
        );
      }

      if (url === `${authServerUrl}/token`) {
        const body = String(init?.body ?? "");

        if (body.includes("client_id=invalid-client-id")) {
          return jsonResponse({ error: "invalid_client" }, 401);
        }

        if (
          body.includes(
            "redirect_uri=http%3A%2F%2F127.0.0.1%3A3333%2Fcallback%3Finvalid%3D1"
          )
        ) {
          return jsonResponse(
            {
              error: "invalid_request",
              error_description: "redirect_uri mismatch",
            },
            400
          );
        }

        return jsonResponse({
          access_token: "access-token",
          refresh_token: "refresh-token",
          token_type: "Bearer",
          expires_in: 3600,
        });
      }

      if (
        url === serverUrl &&
        headers.get("Authorization") === "Bearer access-token"
      ) {
        return createMcpInitializeResponse("2025-11-25");
      }

      return jsonResponse({ error: "not found" }, 404);
    }) as typeof fetch;

    const test = new OAuthConformanceTest(
      {
        serverUrl,
        protocolVersion: "2025-11-25",
        registrationStrategy: "dcr",
        auth: { mode: "headless" },
        fetchFn,
        redirectUrl,
        oauthConformanceChecks: true,
        verification: { listTools: true },
      },
      {
        completeHeadlessAuthorization: jest.fn(async () => ({
          code: "auth-code",
        })),
      }
    );

    // Verification runs right after sign-in, before the DCR check.
    const withEphemeralClientSpy = jest
      .spyOn(operations, "withEphemeralClient")
      .mockImplementation(async (_config, fn) =>
        fn(
          { listTools: jest.fn().mockResolvedValue({ tools: [] }) } as never,
          "__conformance_verify__"
        )
      );
    const result = await test
      .run()
      .finally(() => withEphemeralClientSpy.mockRestore());
    const dcrCheck = result.steps.find(
      (step) => step.step === "oauth_dcr_http_redirect_uri"
    );

    expect(result.passed).toBe(false);
    expect(dcrCheck).toMatchObject({
      status: "failed",
      error: {
        details: expect.objectContaining({
          redirectUri: "http://evil.example/callback",
          clientId: "evil-client",
        }),
      },
    });
    // A failed check does not hide verification, and verification does not
    // change the check's verdict.
    expect(result.verification?.listTools?.passed).toBe(true);
    expect(
      result.steps.find((step) => step.step === "verify_list_tools")?.status
    ).toBe("passed");
  });
  it.each(["2025-03-26", "2025-06-18", "2025-11-25", "2026-07-28"] as const)(
    "reports a public server as not applicable rather than failed on %s",
    async (protocolVersion) => {
      const serverUrl = "https://public.example.com/mcp";
      const requestedUrls: string[] = [];

      // A server that requires no authorization at all: it serves the
      // unauthenticated initialize or tools/list and never challenges.
      const fetchFn: typeof fetch = jest.fn(async (input, init) => {
        const url = String(input);
        requestedUrls.push(url);
        if (url === serverUrl) {
          const { id, method }: { id: string | number; method: string } =
            JSON.parse(String(init?.body));
          return method === "tools/list"
            ? jsonResponse({
                jsonrpc: "2.0",
                id,
                result: { tools: [], resultType: "complete" },
              })
            : createMcpInitializeResponse("2025-06-18", id);
        }
        return new Response(null, { status: 404 });
      }) as unknown as typeof fetch;

      const test = new OAuthConformanceTest({
        serverUrl,
        protocolVersion,
        registrationStrategy: "dcr",
        fetchFn,
      });

      const result = await test.run();

      // Authorization is OPTIONAL in every revision, so a server that requires
      // none has nothing to violate: not applicable, never a failure.
      expect(result.outcome).toBe("not-applicable");
      expect(result.passed).toBe(false);
      expect(result.steps.some((step) => step.status === "failed")).toBe(false);

      const probeStep = result.steps.find(
        (step) => step.step === "request_without_token"
      );
      expect(probeStep?.status).toBe("skipped");
      expect(probeStep?.skipReason).toBe("not-applicable");
      expect(result.summary).toBe(
        "No login required: the server answered without a token."
      );

      // The regression this fixes: the run used to march into Protected
      // Resource Metadata discovery, 404, and report a hard failure. It now
      // ASKS whether metadata is published — on the server's own origin, at
      // the two well-known paths — and a 404 there is the answer "no OAuth",
      // never a failure. It goes no further than that.
      const prmRequests = requestedUrls.filter((url) =>
        url.includes("oauth-protected-resource")
      );
      expect(
        prmRequests.every((url) =>
          url.startsWith("https://public.example.com/.well-known/")
        )
      ).toBe(true);
      expect(prmRequests.length).toBeLessThanOrEqual(2);
      expect(
        requestedUrls.some((url) => url.includes("oauth-authorization-server"))
      ).toBe(false);
    }
  );

  it.each(["2025-06-18", "2025-11-25", "2026-07-28"] as const)(
    "reports a 200 the flow's own probe got as not applicable, not a passed 401, on %s",
    async (protocolVersion) => {
      const serverUrl = "https://flaky.example.com/mcp";
      const requestedUrls: string[] = [];
      let tokenlessRequests = 0;

      // The pre-flight's request hits a 503, so it is inconclusive and the
      // flow runs; the flow's own probe then gets through with a 200.
      const fetchFn: typeof fetch = jest.fn(async (input) => {
        const url = String(input);
        requestedUrls.push(url);
        if (url !== serverUrl) {
          return new Response(null, { status: 404 });
        }
        tokenlessRequests += 1;
        if (tokenlessRequests === 1) {
          return jsonResponse({ error: "unavailable" }, 503);
        }
        return createMcpInitializeResponse(protocolVersion);
      }) as unknown as typeof fetch;

      const test = new OAuthConformanceTest({
        serverUrl,
        protocolVersion,
        registrationStrategy: "dcr",
        fetchFn,
      });

      const result = await test.run();

      expect(result.outcome).toBe("not-applicable");
      expect(result.steps.some((step) => step.status === "failed")).toBe(false);
      expect(result.steps.map((step) => step.step)).toEqual([
        "request_without_token",
      ]);
      expect(result.steps[0]).toMatchObject({
        status: "skipped",
        skipReason: "not-applicable",
      });
      expect(result.steps[0].httpAttempts.length).toBeGreaterThan(0);
      expect(
        requestedUrls.some((url) => url.includes("oauth-protected-resource"))
      ).toBe(false);
    }
  );

  it.each(["2025-03-26", "2025-06-18", "2025-11-25", "2026-07-28"] as const)(
    "grades a server that requires sign-in when the caller passes its saved token as a custom header, on %s",
    async (protocolVersion) => {
      const serverUrl = "https://secured.example.com/mcp";
      const serverRequests: Array<{
        authorization: string | null;
        trace: string | null;
      }> = [];

      // The local Inspector hands the suite a connection's headers, which
      // carry its saved sign-in. The server accepts that token and challenges
      // a request without one, as every server requiring sign-in does.
      const fetchFn: typeof fetch = jest.fn(async (input, init) => {
        const url = String(input);
        if (url !== serverUrl) {
          return new Response(null, { status: 404 });
        }
        const headers = new Headers(init?.headers);
        const authorization = headers.get("Authorization");
        serverRequests.push({ authorization, trace: headers.get("X-Trace") });
        if (authorization === "Bearer saved-token") {
          return createMcpInitializeResponse(protocolVersion);
        }
        return new Response(null, {
          status: 401,
          headers: {
            "WWW-Authenticate":
              'Bearer resource_metadata="https://secured.example.com/.well-known/oauth-protected-resource/mcp"',
          },
        });
      }) as unknown as typeof fetch;

      const test = new OAuthConformanceTest({
        serverUrl,
        protocolVersion,
        registrationStrategy: "dcr",
        customHeaders: {
          authorization: "Bearer saved-token",
          "X-Trace": "kept",
        },
        fetchFn,
      });

      const result = await test.run();

      expect(result.outcome).not.toBe("not-applicable");
      expect(
        result.steps.some((step) => step.skipReason === "not-applicable")
      ).toBe(false);
      expect(serverRequests.length).toBeGreaterThan(0);
      expect(
        serverRequests.some(
          (request) => request.authorization === "Bearer saved-token"
        )
      ).toBe(false);
      // Only the credential is dropped; the caller's other headers still go.
      expect(serverRequests.every((request) => request.trace === "kept")).toBe(
        true
      );
    }
  );

  it.each(["2025-06-18", "2025-11-25", "2026-07-28"] as const)(
    "keeps grading a server whose pre-flight got 401 when the flow's probe gets 200, on %s",
    async (protocolVersion) => {
      const serverUrl = "https://secured.example.com/mcp";
      const requestedUrls: string[] = [];
      let tokenlessRequests = 0;

      // The pre-flight is challenged, so sign-in is required; the flow's own
      // probe then gets a 200. One 200 cannot undo the 401.
      const fetchFn: typeof fetch = jest.fn(async (input) => {
        const url = String(input);
        requestedUrls.push(url);
        if (url !== serverUrl) {
          return new Response(null, { status: 404 });
        }
        tokenlessRequests += 1;
        if (tokenlessRequests === 1) {
          return new Response(null, {
            status: 401,
            headers: { "WWW-Authenticate": "Bearer" },
          });
        }
        return createMcpInitializeResponse(protocolVersion);
      }) as unknown as typeof fetch;

      const test = new OAuthConformanceTest({
        serverUrl,
        protocolVersion,
        registrationStrategy: "dcr",
        fetchFn,
      });

      const result = await test.run();

      expect(result.outcome).not.toBe("not-applicable");
      expect(
        result.steps.some((step) => step.skipReason === "not-applicable")
      ).toBe(false);
      expect(result.steps.map((step) => step.step)).toContain(
        "received_401_unauthorized"
      );
      expect(
        requestedUrls.some((url) => url.includes("oauth-protected-resource"))
      ).toBe(true);
    }
  );

  it("fails the 401 step on a 403 Bearer challenge but still runs the flow and the extra checks", async () => {
    const serverUrl = "https://mcp.example.com/mcp";
    const resourceMetadataUrl =
      "https://mcp.example.com/.well-known/oauth-protected-resource/mcp";
    const authServerUrl = "https://auth.example.com";

    // The 2025-11-25 CIMD server from the passing flow above, except it
    // answers a request without a token with 403 instead of 401.
    const fetchFn: typeof fetch = jest.fn(async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);

      if (url === serverUrl && !headers.get("Authorization")) {
        return new Response(null, {
          status: 403,
          headers: {
            "WWW-Authenticate": `Bearer resource_metadata="${resourceMetadataUrl}"`,
          },
        });
      }

      if (url === resourceMetadataUrl) {
        return jsonResponse({
          resource: serverUrl,
          authorization_servers: [authServerUrl],
          scopes_supported: ["openid", "profile", "mcp"],
        });
      }

      if (url === `${authServerUrl}/.well-known/oauth-authorization-server`) {
        return jsonResponse({
          issuer: authServerUrl,
          authorization_endpoint: `${authServerUrl}/authorize`,
          token_endpoint: `${authServerUrl}/token`,
          registration_endpoint: `${authServerUrl}/register`,
          response_types_supported: ["code"],
          grant_types_supported: ["authorization_code", "refresh_token"],
          code_challenge_methods_supported: ["S256"],
          client_id_metadata_document_supported: true,
          scopes_supported: ["openid", "profile", "mcp"],
        });
      }

      if (url === DEFAULT_MCPJAM_CLIENT_ID_METADATA_URL) {
        return jsonResponse({
          client_id: DEFAULT_MCPJAM_CLIENT_ID_METADATA_URL,
          client_name: "MCPJam SDK OAuth Conformance",
          redirect_uris: ["http://127.0.0.1:3333/callback"],
        });
      }

      if (url === `${authServerUrl}/token`) {
        return jsonResponse({
          access_token: "access-token",
          refresh_token: "refresh-token",
          token_type: "Bearer",
          expires_in: 3600,
        });
      }

      if (
        url === serverUrl &&
        headers.get("Authorization") === "Bearer access-token"
      ) {
        return createMcpInitializeResponse("2025-11-25");
      }

      return jsonResponse({ error: "not found" }, 404);
    }) as typeof fetch;

    const test = new OAuthConformanceTest(
      {
        serverUrl,
        protocolVersion: "2025-11-25",
        registrationStrategy: "cimd",
        auth: { mode: "headless" },
        oauthConformanceChecks: true,
        fetchFn,
      },
      {
        completeHeadlessAuthorization: jest.fn(async () => ({
          code: "auth-code",
        })),
      }
    );

    const result = await test.run();
    const stepIds = result.steps.map((step) => step.step);

    expect(
      result.steps.find((step) => step.step === "received_401_unauthorized")
    ).toMatchObject({
      status: "failed",
      error: { message: expect.stringContaining("HTTP 403") },
    });
    expect(stepIds).toContain("complete");
    expect(stepIds).toContain("oauth_unauthenticated_challenge");
    expect(result.outcome).toBe("failed");
    expect(result.passed).toBe(false);
  });

  it("reports a stateless 2026-07-28 server without auth as not applicable, not a passed 401", async () => {
    const serverUrl = "https://stateless.example.com/mcp";
    const requestedUrls: string[] = [];

    // A real 2026-07-28 server: it rejects the legacy `initialize` handshake
    // with 400 -32020 and serves the stateless `tools/list` with no token. The
    // pre-flight used to send `initialize`, read the 400 as inconclusive, and
    // run the flow — whose 200 probe then printed a green "401 Unauthorized
    // Received" row.
    const fetchFn: typeof fetch = jest.fn(async (input, init) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url !== serverUrl) {
        return new Response(null, { status: 404 });
      }
      const body = JSON.parse(String(init?.body ?? "{}"));
      if (body.method === "initialize") {
        return jsonResponse(
          {
            jsonrpc: "2.0",
            id: body.id,
            error: {
              code: -32020,
              message:
                "Bad Request: an initialize request (legacy handshake) was sent with a modern MCP-Protocol-Version header",
            },
          },
          400
        );
      }
      return jsonResponse({
        jsonrpc: "2.0",
        id: body.id,
        result: { tools: [], resultType: "complete" },
      });
    }) as unknown as typeof fetch;

    const test = new OAuthConformanceTest({
      serverUrl,
      protocolVersion: "2026-07-28",
      registrationStrategy: "dcr",
      fetchFn,
    });

    const result = await test.run();

    expect(result.outcome).toBe("not-applicable");
    expect(result.steps.some((step) => step.status === "failed")).toBe(false);
    expect(result.steps.map((step) => step.step)).not.toContain(
      "received_401_unauthorized"
    );
    // Only the question "is metadata published?", asked on its own origin.
    const prmRequests = requestedUrls.filter((url) =>
      url.includes("oauth-protected-resource")
    );
    expect(
      prmRequests.every((url) =>
        url.startsWith("https://stateless.example.com/.well-known/")
      )
    ).toBe(true);
    expect(prmRequests.length).toBeLessThanOrEqual(2);
  });

  it.each([
    [
      "describes another endpoint on the same origin",
      {
        resource: "https://gw.example.com/private/mcp",
        authorization_servers: ["https://auth.example.com"],
      },
    ],
    [
      "has no authorization servers",
      { resource: "https://gw.example.com/public/mcp" },
    ],
    ["is an empty object", {}],
  ])(
    "keeps an anonymous server not applicable when the published PRM %s",
    async (_label, rootDocument) => {
      // A shared gateway origin: the path-suffixed document is absent and the
      // root one is not this server's metadata.
      const serverUrl = "https://gw.example.com/public/mcp";
      const fetchFn: typeof fetch = jest.fn(async (input) => {
        const url = String(input);
        if (url === serverUrl) {
          return createMcpInitializeResponse("2025-11-25");
        }
        if (
          url === "https://gw.example.com/.well-known/oauth-protected-resource"
        ) {
          return jsonResponse(rootDocument);
        }
        return new Response(null, { status: 404 });
      }) as unknown as typeof fetch;

      const result = await new OAuthConformanceTest({
        serverUrl,
        protocolVersion: "2025-11-25",
        registrationStrategy: "dcr",
        fetchFn,
      }).run();

      expect(result.outcome).toBe("not-applicable");
      expect(result.steps.some((step) => step.status === "failed")).toBe(false);
    }
  );

  it("grades a server that serves anonymously but publishes PRM, instead of calling it not applicable", async () => {
    // The lazy-authentication shape: the unauthenticated initialize succeeds,
    // and the server still publishes Protected Resource Metadata for the
    // protected tools that ask for sign-in mid-session.
    const serverUrl = "https://lazy.example.com/mcp";
    const resourceMetadataUrl =
      "https://lazy.example.com/.well-known/oauth-protected-resource/mcp";
    const authServerUrl = "https://auth.example.com";

    const fetchFn: typeof fetch = jest.fn(async (input, init) => {
      const url = String(input);
      if (url === serverUrl) {
        // Anonymous AND authenticated requests are both served.
        const { id }: { id: string | number } = JSON.parse(String(init?.body));
        return createMcpInitializeResponse("2025-11-25", id);
      }
      if (url === resourceMetadataUrl) {
        return jsonResponse({
          resource: serverUrl,
          authorization_servers: [authServerUrl],
          scopes_supported: ["mcp"],
        });
      }
      if (url === `${authServerUrl}/.well-known/oauth-authorization-server`) {
        return jsonResponse({
          issuer: authServerUrl,
          authorization_endpoint: `${authServerUrl}/authorize`,
          token_endpoint: `${authServerUrl}/token`,
          registration_endpoint: `${authServerUrl}/register`,
          response_types_supported: ["code"],
          grant_types_supported: ["authorization_code", "refresh_token"],
          code_challenge_methods_supported: ["S256"],
          scopes_supported: ["mcp"],
        });
      }
      if (url === `${authServerUrl}/register`) {
        return jsonResponse(
          {
            client_id: "lazy-client",
            redirect_uris: ["http://127.0.0.1:3333/callback"],
            token_endpoint_auth_method: "none",
          },
          201
        );
      }
      if (url === `${authServerUrl}/token`) {
        return jsonResponse({
          access_token: "access-token",
          token_type: "Bearer",
          expires_in: 3600,
        });
      }
      return jsonResponse({ error: "not found" }, 404);
    }) as typeof fetch;

    const progress: string[] = [];
    const test = new OAuthConformanceTest(
      {
        serverUrl,
        protocolVersion: "2025-11-25",
        registrationStrategy: "dcr",
        auth: { mode: "headless" },
        oauthConformanceChecks: false,
        onProgress: (message) => progress.push(message),
        fetchFn,
      },
      {
        completeHeadlessAuthorization: jest.fn(async () => ({
          code: "auth-code",
        })),
      }
    );

    const result = await test.run();

    // The whole flow ran and passed: a lazy server's sign-in is graded like
    // any other's, starting from proactive discovery.
    expect(result.outcome).toBe("passed");
    const stepIds = result.steps.map((step) => step.step);
    expect(stepIds).toEqual(
      expect.arrayContaining([
        "request_resource_metadata",
        "received_resource_metadata",
        "request_authorization_server_metadata",
        "received_authorization_server_metadata",
      ])
    );
    expect(
      result.steps.find((step) => step.step === "received_resource_metadata")
        ?.status
    ).toBe("passed");
    expect(
      progress.some((line) =>
        /Anonymous access is allowed and OAuth is available/.test(line)
      )
    ).toBe(true);
    expect(result.summary).not.toContain("not applicable");
  });

  it("emits one row per step when a step fails, not a green/red duplicate", async () => {
    const serverUrl = "https://mcp.excalidraw.example/mcp";

    // Challenges with 401 but implements neither discovery mechanism — the
    // shape that used to print "Request Resource Metadata" twice.
    const fetchFn: typeof fetch = jest.fn(async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      if (url === serverUrl && !headers.get("Authorization")) {
        return new Response(null, { status: 401 });
      }
      return new Response(null, { status: 404 });
    }) as unknown as typeof fetch;

    const test = new OAuthConformanceTest({
      serverUrl,
      protocolVersion: "2025-11-25",
      registrationStrategy: "dcr",
      auth: { mode: "headless" },
      fetchFn,
    });

    const result = await test.run();

    expect(result.outcome).toBe("failed");

    const stepIds = result.steps.map((step) => step.step);
    expect(new Set(stepIds).size).toBe(stepIds.length);

    // The surviving row is the failure, and it carries the probe evidence
    // that the transition row never had.
    const metadataSteps = result.steps.filter(
      (step) => step.step === "request_resource_metadata"
    );
    expect(metadataSteps).toHaveLength(1);
    expect(metadataSteps[0]!.status).toBe("failed");
    expect(metadataSteps[0]!.httpAttempts.length).toBeGreaterThan(0);

    // The summary names the step by its human title. Asserted here, where the
    // summary is GENERATED from a real failed step, rather than in a UI test
    // that would only echo back a title handed to it.
    expect(result.summary).toContain("Request Resource Metadata");
    expect(result.summary).not.toContain("request_resource_metadata");
  });

  // A preregistered client whose token endpoint answers invalid_client.
  async function runInvalidClientTokenRejection(clientSecret?: string) {
    const serverUrl = "https://mcp.example.com/mcp";
    const resourceMetadataUrl =
      "https://mcp.example.com/.well-known/oauth-protected-resource/mcp";
    const authServerUrl = "https://auth.example.com";
    const tokenRequests: Array<{ authorization: string | null; body: string }> =
      [];

    const fetchFn: typeof fetch = jest.fn(async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);

      if (url === serverUrl && !headers.get("Authorization")) {
        return new Response(null, {
          status: 401,
          headers: {
            "WWW-Authenticate": `Bearer resource_metadata="${resourceMetadataUrl}"`,
          },
        });
      }

      if (url === resourceMetadataUrl) {
        return jsonResponse({
          resource: serverUrl,
          authorization_servers: [authServerUrl],
        });
      }

      if (url === `${authServerUrl}/.well-known/oauth-authorization-server`) {
        return jsonResponse({
          issuer: authServerUrl,
          authorization_endpoint: `${authServerUrl}/authorize`,
          token_endpoint: `${authServerUrl}/token`,
          response_types_supported: ["code"],
          grant_types_supported: ["authorization_code", "refresh_token"],
          code_challenge_methods_supported: ["S256"],
          token_endpoint_auth_methods_supported: ["client_secret_basic"],
        });
      }

      if (url === `${authServerUrl}/token`) {
        tokenRequests.push({
          authorization: headers.get("Authorization"),
          body: String(init?.body ?? ""),
        });
        return jsonResponse(
          {
            error: "invalid_client",
            error_description: "The client credentials are invalid",
          },
          401
        );
      }

      return jsonResponse({ error: "not found" }, 404);
    }) as typeof fetch;

    const test = new OAuthConformanceTest(
      {
        serverUrl,
        protocolVersion: "2025-11-25",
        registrationStrategy: "preregistered",
        auth: { mode: "headless" },
        client: {
          preregistered: {
            clientId: "prereg-client",
            ...(clientSecret ? { clientSecret } : {}),
          },
        },
        fetchFn,
      },
      {
        completeHeadlessAuthorization: jest.fn(async () => ({
          code: "auth-code",
        })),
      }
    );

    const result = await test.run();
    const tokenStep = result.steps.find(
      (step) => step.step === "token_request"
    );
    return { authServerUrl, result, tokenRequests, tokenStep };
  }

  it("sends a preregistered secret and explains an invalid_client token rejection", async () => {
    const { authServerUrl, result, tokenRequests, tokenStep } =
      await runInvalidClientTokenRejection("prereg-secret");

    expect(tokenRequests).toHaveLength(1);
    expect(tokenRequests[0]!.authorization).toBe(
      `Basic ${btoa("prereg-client:prereg-secret")}`
    );
    expect(tokenRequests[0]!.body).not.toContain("prereg-secret");

    expect(result.passed).toBe(false);
    expect(tokenStep?.status).toBe("failed");
    expect(tokenStep?.error?.message).toBe(
      "The authorization server rejected this run's OAuth client credentials during token exchange. Verify the client ID and secret in server settings."
    );
    const details = String(tokenStep?.error?.details).split("\n");
    expect(details[0]).toBe("Provider code: invalid_client");
    expect(details[1]).toBe(`Endpoint: ${authServerUrl}/token`);
    expect(details[2]).toMatch(
      /^Provider response: Token request failed: 401.*invalid_client: The client credentials are invalid$/
    );
  });

  it("does not point a client that sent no secret at one", async () => {
    const { tokenRequests, tokenStep } = await runInvalidClientTokenRejection();

    expect(tokenRequests[0]!.authorization).toBeNull();
    expect(tokenStep?.error?.message).toBe(
      "The authorization server rejected this run's OAuth client during token exchange. Verify the client ID and how the client is registered."
    );
  });
});

describe("OAuth profile conformance", () => {
  it.each([
    [{ id: "opaque" }, { id: "opaque" }, { id: "opaque" }, true, true],
    [{ id: " " }, { id: " " }, { id: " " }, true, false],
    [
      { id: "opaque", extra: true },
      { id: "opaque" },
      { id: "opaque" },
      true,
      false,
    ],
    [{ id: "A" }, { id: "B" }, { id: "A" }, true, false],
    [{ id: "A" }, { id: "A" }, { id: "B" }, true, false],
    [{ id: "A" }, { id: "A" }, { id: "A" }, false, true],
  ])(
    "verifies profile shape, stability and refresh (enabled=%s)",
    async (first, second, refreshed, enabled, expectedPass) => {
      const serverUrl = "https://mcp.example.com/mcp";
      const resourceMetadataUrl =
        "https://mcp.example.com/.well-known/oauth-protected-resource/mcp";
      const authServerUrl = "https://auth.example.com";

      const fetchFn: typeof fetch = jest.fn(async (input, init) => {
        const url = String(input);
        const headers = new Headers(init?.headers);

        if (url === serverUrl && !headers.get("Authorization")) {
          return new Response(null, {
            status: 401,
            headers: {
              "WWW-Authenticate": `Bearer resource_metadata="${resourceMetadataUrl}"`,
            },
          });
        }

        if (url === resourceMetadataUrl) {
          return jsonResponse({
            resource: serverUrl,
            authorization_servers: [authServerUrl],
            scopes_supported: ["openid", "mcp"],
          });
        }

        if (url === `${authServerUrl}/.well-known/oauth-authorization-server`) {
          return jsonResponse({
            issuer: authServerUrl,
            authorization_endpoint: `${authServerUrl}/authorize`,
            token_endpoint: `${authServerUrl}/token`,
            registration_endpoint: `${authServerUrl}/register`,
            response_types_supported: ["code"],
            grant_types_supported: ["authorization_code", "refresh_token"],
            code_challenge_methods_supported: ["S256"],
            client_id_metadata_document_supported: true,
          });
        }

        if (url === DEFAULT_MCPJAM_CLIENT_ID_METADATA_URL) {
          return jsonResponse({
            client_id: DEFAULT_MCPJAM_CLIENT_ID_METADATA_URL,
            client_name: "MCPJam SDK OAuth Conformance",
            redirect_uris: ["http://127.0.0.1:3333/callback"],
          });
        }

        if (url === `${authServerUrl}/token`) {
          return jsonResponse({
            access_token: "verify-access-token",
            refresh_token: "refresh-token",
            token_type: "Bearer",
            expires_in: 3600,
          });
        }

        if (
          url === serverUrl &&
          headers.get("Authorization") === "Bearer verify-access-token"
        ) {
          return createMcpInitializeResponse("2025-11-25");
        }

        return jsonResponse({ error: "not found" }, 404);
      }) as typeof fetch;

      const executeTool = jest
        .fn()
        .mockResolvedValueOnce({ structuredContent: first })
        .mockResolvedValueOnce({ structuredContent: second })
        .mockResolvedValue({ structuredContent: refreshed });
      const mockManager = {
        listTools: jest.fn().mockResolvedValue({
          tools: [
            {
              name: "whoami",
              _meta: { "openai/profile": true },
              inputSchema: { type: "object", properties: {} },
            },
          ],
        }),
        executeTool,
      };
      const spy = jest
        .spyOn(operations, "withEphemeralClient")
        .mockImplementation(async (_config, fn) =>
          fn(mockManager as any, "verify")
        );
      try {
        const test = new OAuthConformanceTest(
          {
            serverUrl,
            protocolVersion: "2025-11-25",
            registrationStrategy: "cimd",
            auth: { mode: "headless" },
            fetchFn,
            verification: {
              listTools: true,
              profile: { enabled: enabled as boolean },
            },
          },
          {
            completeHeadlessAuthorization: jest.fn(async () => ({
              code: "auth-code",
            })),
          }
        );
        const result = await test.run();
        expect(result.passed).toBe(expectedPass);
        if (!enabled) expect(executeTool).not.toHaveBeenCalled();
        else
          expect(
            result.steps.some((step) => step.step === "verify_profile_shape")
          ).toBe(true);
        if (enabled && expectedPass)
          expect(
            result.steps.find(
              (step) => step.step === "verify_profile_stable_after_refresh"
            )?.status
          ).toBe("passed");
      } finally {
        spy.mockRestore();
      }
    }
  );
});
