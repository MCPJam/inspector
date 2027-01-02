import { describe, expect, it, vi } from "vitest";
import { scoreFromOAuthResult } from "../../src/conformance-score.js";
import { toConformanceReport } from "../../src/conformance-reporting.js";
import { gradeRecordedMetadata } from "../../src/oauth-conformance/recorded-metadata.js";
import { OAuthConformanceTest } from "../../src/oauth-conformance/runner.js";
import type {
  OAuthConformanceConfig,
  StepResult,
} from "../../src/oauth-conformance/types.js";
import type { OAuthFlowState } from "../../src/oauth/state-machines/types.js";
import { DEFAULT_MCPJAM_CLIENT_ID_METADATA_URL } from "../../src/oauth/client-identity.js";
import { resolveInitializeProtocolVersion } from "../../src/oauth/state-machines/shared/initialize.js";
import * as operations from "../../src/operations.js";

const protocolVersions = [
  "2025-03-26",
  "2025-06-18",
  "2025-11-25",
  "2026-07-28",
] as const;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function runFlow({
  protocolVersion = "2025-11-25",
  registrationStrategy = "preregistered",
  mode = "headless",
  oauthConformanceChecks = true,
  invalidClientError = "invalid_client",
  omitInvalidTokenChallenge = false,
  advertiseRegistration = true,
  clientCredentialsOnlyMetadata = false,
  omitTokenEndpoint = false,
  acceptAnyBearerToken = false,
  anonymous = false,
  anonymousInitialize = false,
  negotiatedVersion,
  invalidTokenResultStatus = 200,
  invalidTokenGatewayStatus,
  invalidTokenSse = false,
  anonymousToolsListSse = false,
  anonymousInitializeSse = false,
  anonymousJsonError = false,
  omitCallbackCounts = false,
  verification,
}: {
  protocolVersion?: OAuthConformanceConfig["protocolVersion"];
  registrationStrategy?: OAuthConformanceConfig["registrationStrategy"];
  mode?: "headless" | "client_credentials";
  oauthConformanceChecks?: boolean;
  invalidClientError?: string;
  omitInvalidTokenChallenge?: boolean;
  advertiseRegistration?: boolean;
  clientCredentialsOnlyMetadata?: boolean;
  omitTokenEndpoint?: boolean;
  acceptAnyBearerToken?: boolean;
  anonymous?: boolean;
  anonymousInitialize?: boolean;
  negotiatedVersion?: OAuthConformanceConfig["protocolVersion"];
  invalidTokenResultStatus?: number;
  invalidTokenGatewayStatus?: number;
  invalidTokenSse?: boolean;
  anonymousToolsListSse?: boolean | "error";
  anonymousInitializeSse?: boolean;
  anonymousJsonError?: boolean;
  omitCallbackCounts?: boolean;
  verification?: OAuthConformanceConfig["verification"];
} = {}) {
  const authServerUrl = "https://auth.example.com";
  const serverUrl = `${authServerUrl}/mcp`;
  const resourceMetadataUrl = `${authServerUrl}/.well-known/oauth-protected-resource/mcp`;
  const redirectUrl = "http://127.0.0.1:3333/callback";
  const registrationRequests: string[] = [];
  const mcpRequests: { authorization: string | null; method: string; protocolVersion: string | null; body: Record<string, unknown> }[] = [];
  const clientId = "registered-client";
  const clientSecret = "registered-secret";
  let preflightAborted = false;

  const fetchFn: typeof fetch = vi.fn(async (input, init) => {
    const url = String(input);
    const headers = new Headers(init?.headers);

    if (url === serverUrl) {
      const authorization = headers.get("Authorization");
      const body = JSON.parse(String(init?.body ?? "{}"));
      mcpRequests.push({
        authorization,
        method: init?.method ?? "GET",
        protocolVersion: headers.get("MCP-Protocol-Version"),
        body,
      });
      const invalidToken = authorization === "Bearer invalid-access-token";
      if (invalidToken && invalidTokenGatewayStatus) {
        return new Response("Gateway unavailable", { status: invalidTokenGatewayStatus });
      }
      if (anonymousJsonError && !authorization) {
        return jsonResponse({ jsonrpc: "2.0", id: body.id, error: { code: -32001, message: "Authorization required" } });
      }
      if (headers.get("Mcp-Session-Id")) {
        return jsonResponse({ error: "unknown_session" }, 404);
      }
      if (omitInvalidTokenChallenge && invalidToken) {
        return new Response(null, { status: 401 });
      }
      const sseReply = body.method === "tools/list" ? anonymousToolsListSse :
        body.method === "initialize" && anonymousInitializeSse;
      if (sseReply && (!authorization || (invalidToken && sseReply === true))) {
        const isPreflight = mcpRequests.length === 1;
        const encoder = new TextEncoder();
        const reply = {
          jsonrpc: "2.0",
          id: body.id,
          ...(sseReply === "error"
            ? { error: { code: -32000, message: "Authorization required" } }
            : { result: body.method === "tools/list" ? { tools: [] } : {
                protocolVersion: resolveInitializeProtocolVersion(protocolVersion),
                serverInfo: { name: "mock-server", version: "1.0.0" },
                capabilities: {},
              } }),
        };
        return new Response(new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(reply)}\n\n`));
            init?.signal?.addEventListener("abort", () => {
              if (isPreflight) preflightAborted = true;
              controller.error(init.signal?.reason);
            }, { once: true });
          },
        }), { headers: { "Content-Type": "text/event-stream" } });
      }
      const anonymousRequest = anonymous || (anonymousInitialize && !authorization && body.method === "initialize");
      if (!anonymousRequest && authorization !== "Bearer access-token" && !(acceptAnyBearerToken && /^Bearer .+/i.test(authorization ?? ""))) {
        return new Response(null, {
          status: 401,
          headers: {
            "WWW-Authenticate": `Bearer resource_metadata="${resourceMetadataUrl}"`,
          },
        });
      }
      if (invalidToken && invalidTokenSse) {
        const encoder = new TextEncoder();
        return new Response(new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ jsonrpc: "2.0", id: body.id, result: {} })}\n\n`));
          },
        }), { headers: { "Content-Type": "text/event-stream" } });
      }
      return jsonResponse({
        jsonrpc: "2.0",
        id: body.id,
        result:
          body.method === "tools/list"
            ? { tools: [] }
            : {
                protocolVersion:
                  resolveInitializeProtocolVersion(protocolVersion),
                serverInfo: { name: "mock-server", version: "1.0.0" },
                capabilities: {},
              },
      }, invalidToken ? invalidTokenResultStatus : 200);
    }

    if (url === resourceMetadataUrl) {
      return anonymous ? jsonResponse({ error: "not_found" }, 404) : jsonResponse({
        resource: serverUrl,
        authorization_servers: [authServerUrl],
      });
    }

    if (url === `${authServerUrl}/.well-known/oauth-authorization-server`) {
      if (clientCredentialsOnlyMetadata) {
        return jsonResponse({
          issuer: authServerUrl,
          ...(omitTokenEndpoint
            ? {}
            : { token_endpoint: `${authServerUrl}/token` }),
          grant_types_supported: ["client_credentials"],
          token_endpoint_auth_methods_supported: [
            "client_secret_basic",
            "client_secret_post",
          ],
          response_types_supported: ["token"],
        });
      }
      return anonymous ? jsonResponse({ error: "not_found" }, 404) : jsonResponse({
        issuer: authServerUrl,
        authorization_endpoint: `${authServerUrl}/authorize`,
        ...(omitTokenEndpoint
          ? {}
          : { token_endpoint: `${authServerUrl}/token` }),
        ...(advertiseRegistration
          ? { registration_endpoint: `${authServerUrl}/register` }
          : {}),
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "client_credentials"],
        token_endpoint_auth_methods_supported: ["client_secret_post", "none"],
        code_challenge_methods_supported: ["S256"],
        client_id_metadata_document_supported: true,
      });
    }

    if (url === DEFAULT_MCPJAM_CLIENT_ID_METADATA_URL) {
      return jsonResponse({
        client_id: DEFAULT_MCPJAM_CLIENT_ID_METADATA_URL,
        client_name: "MCPJam SDK OAuth Conformance",
        redirect_uris: [redirectUrl],
      });
    }

    if (url === `${authServerUrl}/register`) {
      registrationRequests.push(String(init?.body));
      return jsonResponse(
        { client_id: clientId, client_secret: clientSecret },
        201
      );
    }

    if (url.startsWith(`${authServerUrl}/authorize?`)) {
      return jsonResponse({ error: "invalid_redirect_uri" }, 400);
    }

    if (url === `${authServerUrl}/token`) {
      const body = new URLSearchParams(String(init?.body));
      if (body.get("client_id") === "invalid-client-id") {
        return jsonResponse({ error: invalidClientError }, 400);
      }
      if (body.get("redirect_uri")?.includes("invalid=1")) {
        return jsonResponse({ error: "invalid_redirect_uri" }, 400);
      }
      const response = jsonResponse({
        access_token: "access-token",
        token_type: "Bearer",
        expires_in: 3600,
      });
      response.headers.set("Cache-Control", "no-store");
      return response;
    }

    return jsonResponse({ error: "not_found" }, 404);
  });

  const test = new OAuthConformanceTest(
    {
      serverUrl,
      protocolVersion,
      registrationStrategy,
      auth:
        mode === "client_credentials"
          ? { mode, clientId, clientSecret }
          : { mode },
      client: { preregistered: { clientId, clientSecret } },
      redirectUrl,
      fetchFn,
      oauthConformanceChecks,
      verification,
      ...(anonymousToolsListSse || anonymousInitializeSse ? { stepTimeout: 100 } : {}),
    },
    {
      completeHeadlessAuthorization: async (input) => {
        if (!omitCallbackCounts) {
          input.recordCallbackCodeCount?.(1);
          input.recordCallbackStateCount?.(1);
        }
        input.recordCallbackIss?.(undefined);
        return { code: "auth-code" };
      },
      ...(negotiatedVersion ? { resolveAuthenticatedVersion: async () => negotiatedVersion } : {}),
    }
  );

  return { result: await test.run(), registrationRequests, mcpRequests, preflightAborted };
}

const VALIDATION = "oauth_token_validated_before_processing";
const REJECTION_FORMAT = "oauth_invalid_token";

const validationCases = [
  { caseId: "P1", fixture: {}, status: "passed" },
  { caseId: "F1", fixture: { acceptAnyBearerToken: true }, status: "failed" },
  { caseId: "S1", fixture: { anonymous: true }, status: "skipped" },
] as const;

describe.each(protocolVersions)("audit-106 on %s", (protocolVersion) => {
  it.each(validationCases)("$caseId grades the validation probe as $status", async ({ fixture, status }) => {
    const { result, mcpRequests } = await runFlow({ protocolVersion, ...fixture });
    const validation = result.steps.find((step) => step.step === VALIDATION);
    const rejectionFormat = result.steps.find((step) => step.step === REJECTION_FORMAT);
    expect(validation).toMatchObject({ status });
    const probeRequests = mcpRequests.filter(({ authorization }) => authorization === "Bearer invalid-access-token");

    if (status === "skipped") {
      expect(validation?.skipReason).toBe("not-applicable");
      expect(probeRequests).toEqual([]);
      return;
    }

    expect(probeRequests).toEqual([
      expect.objectContaining({
        method: "POST",
        protocolVersion: protocolVersion === "2025-03-26" ? null : protocolVersion,
        body: expect.objectContaining({
          jsonrpc: "2.0",
          method: protocolVersion === "2026-07-28" ? "tools/list" : "initialize",
        }),
      }),
    ]);
    expect(mcpRequests.findIndex(({ authorization }) => authorization === "Bearer access-token")).toBeLessThan(mcpRequests.indexOf(probeRequests[0]));
    if (status === "failed") {
      expect(validation?.error?.message).toBe("The server returned a JSON-RPC result for a request with an invalid access token.");
      // The run still fails: an answer that is not HTTP 401 breaks the scored check.
      expect(rejectionFormat).toMatchObject({
        status: "failed",
        error: { message: "The server answered the invalid access token with HTTP 200; expected HTTP 401." },
      });
      expect(result.outcome).toBe("failed");
      const score = scoreFromOAuthResult(result);
      expect(score.pending).toBe(0);
      expect(score.failed).toBe(
        scoreFromOAuthResult(result, { unscoredCheckIds: [VALIDATION] }).failed + 1,
      );
      expect(toConformanceReport(result).groups[0].cases).toContainEqual(
        expect.objectContaining({ id: VALIDATION, status: "failed" }),
      );
    } else {
      expect(rejectionFormat?.status).toBe("passed");
    }
  });
});

it("does not blame a check that failed after sign-in when the callback count never arrived", async () => {
  const { result } = await runFlow({
    protocolVersion: "2025-11-25",
    acceptAnyBearerToken: true,
    omitCallbackCounts: true,
  });

  expect(result.steps.find((step) => step.step === "received_authorization_code")?.status).toBe("passed");
  expect(result.steps.find((step) => step.step === REJECTION_FORMAT)?.status).toBe("failed");
  expect(result.steps.find((step) => step.step === "oauth_authorization_response_single_code")).toMatchObject({
    status: "skipped",
    skipReason: "could-not-run",
    error: { message: "The client could not see the callback URL to check for repeated code parameters." },
  });
});

it("grades token refusals when anonymous initialize negotiates to protected tools/list", async () => {
  const { result, mcpRequests } = await runFlow({
    anonymousInitialize: true,
    negotiatedVersion: "2026-07-28",
  });

  expect(result.protocolVersion).toBe("2026-07-28");
  expect(mcpRequests[0]).toMatchObject({ authorization: null, body: { method: "initialize" } });
  expect(result.steps.find((step) => step.step === VALIDATION)?.status).toBe("passed");
  expect(result.steps.find((step) => step.step === REJECTION_FORMAT)?.status).toBe("passed");
  const anonymousToolsList = mcpRequests.findIndex(
    ({ authorization, protocolVersion, body }) =>
      authorization === null && protocolVersion === "2026-07-28" && body.method === "tools/list",
  );
  expect(anonymousToolsList).toBeGreaterThan(0);
  expect(anonymousToolsList).toBeLessThan(
    mcpRequests.findIndex(({ authorization }) => authorization === "Bearer invalid-access-token"),
  );
  expect(mcpRequests.filter(({ authorization }) => authorization === "Bearer invalid-access-token")).toEqual([
    expect.objectContaining({
      protocolVersion: "2026-07-28",
      body: expect.objectContaining({ method: "tools/list", id: 999 }),
    }),
  ]);
});

it("skips audit-106 but still grades the 401 check when the open SSE preflight times out and the recheck confirms anonymous access", async () => {
  const { result, mcpRequests, preflightAborted } = await runFlow({
    protocolVersion: "2025-03-26",
    anonymousInitializeSse: true,
  });

  expect(mcpRequests[0]).toMatchObject({ authorization: null, body: { method: "initialize" } });
  expect(preflightAborted).toBe(true);
  expect(result.steps.find((step) => step.step === VALIDATION)).toMatchObject({
    status: "skipped",
    skipReason: "not-applicable",
  });
  expect(result.steps.find((step) => step.step === REJECTION_FORMAT)).toMatchObject({
    status: "failed",
    error: { message: "The server answered the invalid access token with HTTP 200; expected HTTP 401." },
  });
  expect(mcpRequests.filter(({ authorization }) => authorization === "Bearer invalid-access-token")).toHaveLength(1);
});

it("skips audit-106 but still grades the 401 check when negotiated tools/list is public over an open event stream", async () => {
  const { result, mcpRequests } = await runFlow({
    anonymousInitialize: true,
    anonymousToolsListSse: true,
    negotiatedVersion: "2026-07-28",
  });

  expect(result.protocolVersion).toBe("2026-07-28");
  expect(result.steps.find((step) => step.step === VALIDATION)).toMatchObject({
    status: "skipped",
    skipReason: "not-applicable",
  });
  expect(result.steps.find((step) => step.step === REJECTION_FORMAT)).toMatchObject({
    status: "failed",
    error: { message: "The server answered the invalid access token with HTTP 200; expected HTTP 401." },
  });
  expect(mcpRequests.filter(({ authorization }) => authorization === "Bearer invalid-access-token")).toHaveLength(1);
});

// Lazy OAuth: initialize works with no token, and sign-in is still offered.
// A signed-in client sends its token on every request, so a fake token must
// still get HTTP 401 there.
it.each([
  { name: "refuses", acceptAnyBearerToken: false, rejection: "passed", outcome: "passed" },
  { name: "accepts", acceptAnyBearerToken: true, rejection: "failed", outcome: "failed" },
] as const)("grades the 401 check on a lazy OAuth server that $name a fake token", async ({ acceptAnyBearerToken, rejection, outcome }) => {
  const { result, mcpRequests } = await runFlow({ anonymousInitialize: true, acceptAnyBearerToken });

  expect(result.steps.find((step) => step.step === VALIDATION)).toMatchObject({
    status: "skipped",
    skipReason: "not-applicable",
  });
  expect(result.steps.find((step) => step.step === REJECTION_FORMAT)?.status).toBe(rejection);
  expect(result.outcome).toBe(outcome);
  expect(mcpRequests.filter(({ authorization }) => authorization === "Bearer invalid-access-token")).toHaveLength(1);
});

it("runs both token checks when negotiated tools/list returns an anonymous SSE error with HTTP 200", async () => {
  const { result, mcpRequests } = await runFlow({
    anonymousInitialize: true,
    anonymousToolsListSse: "error",
    negotiatedVersion: "2026-07-28",
  });

  expect(result.protocolVersion).toBe("2026-07-28");
  for (const id of [VALIDATION, REJECTION_FORMAT]) {
    expect(result.steps.find((step) => step.step === id)?.status).toBe("passed");
  }
  expect(mcpRequests.filter(({ authorization }) => authorization === "Bearer invalid-access-token")).toHaveLength(1);
});

it("fails validation and still grades the rejection format when a 401 carries a result", async () => {
  const { result } = await runFlow({ acceptAnyBearerToken: true, invalidTokenResultStatus: 401 });
  expect(result.steps.find((step) => step.step === VALIDATION)?.status).toBe("failed");
  expect(result.steps.find((step) => step.step === REJECTION_FORMAT)).toMatchObject({
    status: "failed",
    error: { message: expect.stringContaining("omitted the WWW-Authenticate: Bearer challenge") },
  });
});

it("grades the flow when a request without a token gets HTTP 200 with a JSON-RPC error", async () => {
  const { result, mcpRequests } = await runFlow({ anonymousJsonError: true });
  expect(result.outcome).toBe("passed");
  for (const id of [VALIDATION, REJECTION_FORMAT]) {
    expect(result.steps.find((step) => step.step === id)?.status).toBe("passed");
  }
  expect(mcpRequests.filter(({ authorization }) => authorization === "Bearer invalid-access-token")).toHaveLength(1);
});

it("does not mistake an HTTP gateway failure for a token refusal", async () => {
  const { result } = await runFlow({ invalidTokenGatewayStatus: 502 });
  expect(result.steps.find((step) => step.step === VALIDATION)).toMatchObject({
    status: "skipped",
    skipReason: "could-not-run",
    error: { message: "The response did not show whether the server validated the access token." },
  });
  expect(result.steps.find((step) => step.step === REJECTION_FORMAT)).toMatchObject({
    status: "failed",
    error: { message: "The server answered the invalid access token with HTTP 502; expected HTTP 401." },
  });
  expect(result.outcome).toBe("failed");
});

it("records a JSON-RPC result on an event stream without waiting for it to close", async () => {
  const { result } = await runFlow({ acceptAnyBearerToken: true, invalidTokenSse: true });
  expect(result.steps.find((step) => step.step === VALIDATION)?.status).toBe("failed");
});

it("leaves client_credentials incomplete on invalid_grant", async () => {
  const { result } = await runFlow({
    mode: "client_credentials",
    invalidClientError: "invalid_grant",
  });
  expect(result.outcome).toBe("incomplete");
  expect(
    result.steps.find((step) => step.step === "oauth_invalid_client")
  ).toMatchObject({
    status: "skipped",
    skipReason: "could-not-run",
  });
});

it.each([
  ["passed", {}],
  ["incomplete", { mode: "client_credentials", invalidClientError: "invalid_grant" }],
] as const)(
  "grades every check the same and fails the run when post-auth verification fails (%s without it)",
  async (baseline, options) => {
    const withoutVerification = (await runFlow(options)).result;
    // Verification's MCP client connects, but tools/list fails.
    let verifications = 0;
    const spy = vi.spyOn(operations, "withEphemeralClient").mockImplementation(
      async (_config, fn) => {
        verifications += 1;
        return fn(
          {
            listTools: async () => {
              throw new Error("tools/list failed");
            },
          } as never,
          "__conformance_verify__"
        );
      }
    );
    const { result } = await runFlow({
      ...options,
      verification: { listTools: true },
    }).finally(() => spy.mockRestore());
    const graded = (run: typeof result) =>
      run.steps
        .filter((step) => !step.step.startsWith("verify_"))
        .map(({ step, status, skipReason }) => ({ step, status, skipReason }));

    expect(withoutVerification.outcome).toBe(baseline);
    expect(withoutVerification.incompleteReason !== undefined).toBe(
      baseline === "incomplete"
    );
    expect(verifications).toBe(1);
    expect(graded(result)).toEqual(graded(withoutVerification));
    expect(
      result.steps.find((step) => step.step === "verify_list_tools")
    ).toMatchObject({ status: "failed" });
    expect(result.outcome).toBe("failed");
    expect(result.passed).toBe(false);
    expect(result.incompleteReason).toBeUndefined();
  }
);

it("fails the run when only the invalid-token response lacks a Bearer challenge", async () => {
  const { result } = await runFlow({ omitInvalidTokenChallenge: true });
  expect(result.steps.find((step) => step.step === VALIDATION)?.status).toBe("passed");
  const failures = result.steps.filter((step) => step.status === "failed");
  expect(failures.map((step) => step.step)).toEqual(["oauth_invalid_token"]);
  expect(result.outcome).toBe("failed");
  expect(scoreFromOAuthResult(result).outcome).toBe("failed");
});

describe.each(["headless", "client_credentials"] as const)(
  "pre-registered OAuth checks with %s authentication",
  (mode) => {
    it.each(protocolVersions)(
      "skips DCR without sending a registration request on %s",
      async (protocolVersion) => {
        const { result, registrationRequests } = await runFlow({
          protocolVersion,
          mode,
        });

        expect(registrationRequests).toEqual([]);
        expect(
          result.steps.find(
            (step) => step.step === "oauth_dcr_http_redirect_uri"
          )
        ).toMatchObject({
          status: "skipped",
          skipReason: "not-applicable",
          durationMs: 0,
          httpAttempts: [],
          error: {
            message:
              "Dynamic client registration checks do not apply to pre-registered clients",
          },
        });
        for (const check of [
          "oauth_invalid_client",
          "oauth_invalid_token",
          "oauth_token_format",
          "oauth_token_response_no_store",
        ]) {
          expect(result.steps.find((step) => step.step === check)?.status).toBe(
            "passed"
          );
        }
        if (mode === "headless") {
          for (const check of [
            "oauth_invalid_authorize_redirect",
            "oauth_invalid_redirect",
          ]) {
            expect(
              result.steps.find((step) => step.step === check)?.status
            ).toBe("passed");
          }
        }
        expect(result.outcome).toBe("passed");
        expect(result.passed).toBe(true);
        const score = scoreFromOAuthResult(result);
        const withoutDcr = scoreFromOAuthResult({
          ...result,
          steps: result.steps.filter(
            (step) => step.step !== "oauth_dcr_http_redirect_uri"
          ),
        });
        expect(score.score).toBe(100);
        expect(score.applicable).toBe(withoutDcr.applicable);
        expect(score.notApplicable).toBe(withoutDcr.notApplicable + 1);
      }
    );
  }
);

it.each(["dcr", "cimd"] as const)(
  "keeps the advertised DCR policy check running for %s",
  async (registrationStrategy) => {
    const { result, registrationRequests } = await runFlow({
      registrationStrategy,
    });

    expect(registrationRequests.map((body) => JSON.parse(body))).toContainEqual(
      expect.objectContaining({
        redirect_uris: ["http://evil.example/callback"],
      })
    );
    expect(
      result.steps.find((step) => step.step === "oauth_dcr_http_redirect_uri")
        ?.status
    ).toBe("failed");
    expect(result.outcome).toBe("failed");
  }
);

it("marks DCR inapplicable for pre-reg even without an advertised endpoint", async () => {
  const { result, registrationRequests } = await runFlow({
    advertiseRegistration: false,
  });

  expect(registrationRequests).toEqual([]);
  expect(
    result.steps.find((step) => step.step === "oauth_dcr_http_redirect_uri")
  ).toMatchObject({ status: "skipped", skipReason: "not-applicable" });
  expect(result.outcome).toBe("passed");
});

it("does not add a DCR result when OAuth conformance checks are disabled", async () => {
  const { result, registrationRequests } = await runFlow({
    oauthConformanceChecks: false,
  });

  expect(registrationRequests).toEqual([]);
  expect(
    result.steps.some((step) => step.step === "oauth_dcr_http_redirect_uri")
  ).toBe(false);
  expect(result.outcome).toBe("passed");
});

describe("client_credentials-only authorization server metadata (#8794)", () => {
  it.each(protocolVersions)(
    "passes in client_credentials mode without authorization_endpoint, code response type, or PKCE on %s",
    async (protocolVersion) => {
      const { result } = await runFlow({
        protocolVersion,
        mode: "client_credentials",
        clientCredentialsOnlyMetadata: true,
      });

      expect(result.outcome).toBe("passed");
      expect(result.passed).toBe(true);
      expect(
        result.steps.find((step) => step.step === "token_request")?.status
      ).toBe("passed");
    }
  );

  it.each(protocolVersions)(
    "still rejects missing authorization_endpoint in authorization_code (headless) mode on %s",
    async (protocolVersion) => {
      const { result } = await runFlow({
        protocolVersion,
        mode: "headless",
        clientCredentialsOnlyMetadata: true,
      });

      expect(result.outcome).toBe("failed");
      expect(result.passed).toBe(false);
      expect(
        result.steps.find(
          (step) => step.step === "request_authorization_server_metadata"
        )?.error?.message
      ).toContain("authorization_endpoint");
    }
  );

  it("still requires token_endpoint in client_credentials mode", async () => {
    const { result } = await runFlow({
      protocolVersion: "2025-11-25",
      mode: "client_credentials",
      clientCredentialsOnlyMetadata: true,
      omitTokenEndpoint: true,
    });

    expect(result.outcome).toBe("failed");
    expect(result.passed).toBe(false);
    expect(
      result.steps.find(
        (step) => step.step === "request_authorization_server_metadata"
      )?.error?.message
    ).toContain("token_endpoint");
  });

  it("keeps recorded metadata passing when renegotiating protocol version in client_credentials mode", async () => {
    const { result } = await runFlow({
      protocolVersion: "2026-07-28",
      mode: "client_credentials",
      clientCredentialsOnlyMetadata: true,
      negotiatedVersion: "2025-11-25",
    });

    expect(result.outcome).toBe("passed");
    expect(result.passed).toBe(true);
    expect(
      result.steps.find(
        (step) => step.step === "received_authorization_server_metadata"
      )
    ).toMatchObject({ status: "passed" });
  });

  it("still enforces PKCE S256 in gradeRecordedMetadata for authorization-code modes and issuer matching in client_credentials mode", () => {
    const makeStep = (): StepResult => ({
      step: "received_authorization_server_metadata",
      title: "Received Authorization Server Metadata",
      status: "passed",
      durationMs: 1,
      logs: [],
      httpAttempts: [],
      teachableMoments: [],
    });
    const baseState = {
      authorizationServerUrl: "https://auth.example.com",
      authorizationServerMetadata: {
        issuer: "https://auth.example.com",
        token_endpoint: "https://auth.example.com/token",
      },
    } as unknown as OAuthFlowState;

    const ccSteps = [makeStep()];
    gradeRecordedMetadata(ccSteps, baseState, "2025-11-25", "client_credentials");
    expect(ccSteps[0].status).toBe("passed");

    const headlessSteps = [makeStep()];
    gradeRecordedMetadata(headlessSteps, baseState, "2025-11-25", "headless");
    expect(headlessSteps[0].status).toBe("failed");
    expect(headlessSteps[0].error?.message).toContain("PKCE");

    const badIssuerSteps = [makeStep()];
    gradeRecordedMetadata(
      badIssuerSteps,
      {
        ...baseState,
        authorizationServerMetadata: {
          ...baseState.authorizationServerMetadata,
          issuer: "https://other.example.com",
        },
      } as unknown as OAuthFlowState,
      "2026-07-28",
      "client_credentials"
    );
    expect(badIssuerSteps[0].status).toBe("failed");
    expect(badIssuerSteps[0].error?.message).toContain("issuer");
  });
});
