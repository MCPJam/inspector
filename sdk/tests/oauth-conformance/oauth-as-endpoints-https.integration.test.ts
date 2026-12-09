import {
  startFakeOAuthMcpServer,
  startFakePlainMcpServer,
  type FakeMcpServer,
} from "../../../mcpjam-inspector/e2e/fixtures/fake-oauth-mcp-server.js";
import { OAuthConformanceTest } from "../../src/oauth-conformance/index.js";
import { toConformanceReport } from "../../src/conformance-reporting.js";
import { isAlwaysUnscoredOAuthStep } from "../../src/conformance-score.js";
import {
  MCP_PROTOCOL_VERSIONS,
  type McpProtocolVersion,
} from "../../src/mcp-client-manager/mcp-protocol-version.js";
import { mintTestCertificate, trustingFetch } from "../support/events-tls.js";

/** audit-106 (#8941) is always unscored, so its row adds one pending. */
function auditPending(result: { steps: Array<{ step: string }> }): number {
  return result.steps.some(
    ({ step }) => step === "oauth_token_validated_before_processing",
  )
    ? 1
    : 0;
}

/** Always-unscored rows other than S573 that graded (pending when they do). */
function otherAlwaysUnscoredPending(
  result: { steps: Array<{ step: string; status: string }> },
): number {
  return result.steps.filter(
    ({ step, status }) =>
      step !== "oauth_as_endpoints_https" &&
      status !== "skipped" &&
      isAlwaysUnscoredOAuthStep(step),
  ).length;
}


const CHECK = "oauth_as_endpoints_https";
const METADATA = "/.well-known/oauth-authorization-server";

async function runCheck(
  server: FakeMcpServer,
  fetchFn?: typeof fetch,
  protocolVersion: McpProtocolVersion = "2025-11-25"
) {
  try {
    const result = await new OAuthConformanceTest({
      serverUrl: server.serverUrl,
      protocolVersion,
      registrationStrategy: "dcr",
      auth: { mode: "headless" },
      verification: { profile: { enabled: false } },
      oauthConformanceChecks: true,
      fetchFn,
    }).run();
    return {
      step: result.steps.find((step) => step.step === CHECK),
      result,
    };
  } finally {
    await server.close();
  }
}

function expectDiscoveryBeforeRegistration(server: FakeMcpServer) {
  const metadata = server.requests
    .map(({ method, path, authorization }, index) => ({
      method,
      path,
      authorization,
      index,
    }))
    .filter(({ path }) => path === METADATA);
  expect(metadata).toEqual([
    {
      method: "GET",
      path: METADATA,
      authorization: undefined,
      index: expect.any(Number),
    },
  ]);
  expect(metadata[0]?.index).toBeLessThan(
    server.requests.findIndex(({ path }) => path === "/register")
  );
}

describe("S573: authorization server endpoints use HTTPS", () => {
  it.each(MCP_PROTOCOL_VERSIONS)(
    "P1 (%s): passes when the metadata and endpoints use HTTPS",
    async (protocolVersion) => {
      const certificate = mintTestCertificate();
      const server = await startFakeOAuthMcpServer({
        https: certificate,
        protocolVersion,
      });

      const { step } = await runCheck(
        server,
        trustingFetch(certificate),
        protocolVersion
      );
      expect(step).toMatchObject({
        status: "passed",
        httpAttempts: [],
      });
      expectDiscoveryBeforeRegistration(server);
    }
  );

  it("ignores absent and non-string endpoint values", async () => {
    const certificate = mintTestCertificate();
    const server = await startFakeOAuthMcpServer({
      https: certificate,
      authorizationServerMetadata: {
        revocation_endpoint: null,
        jwks_uri: "",
        check_session_iframe: " ",
        mtls_endpoint_aliases: {
          token_endpoint: 42,
          revocation_endpoint: null,
        },
      },
    });

    const { step } = await runCheck(server, trustingFetch(certificate));
    expect(step?.status).toBe("passed");
  });

  it.each(MCP_PROTOCOL_VERSIONS)(
    "F1 (%s): fails when the authorization server advertises HTTP URLs",
    async (protocolVersion) => {
      const certificate = mintTestCertificate();
      const authorizationServer = await startFakeOAuthMcpServer({
        protocolVersion,
      });
      try {
        const resource =
          protocolVersion === "2025-03-26"
            ? authorizationServer
            : await startFakeOAuthMcpServer({
                https: certificate,
                protocolVersion,
                protectedResourceMetadata: {
                  authorization_servers: [authorizationServer.origin],
                },
              });

        const { step, result } = await runCheck(
          resource,
          trustingFetch(certificate),
          protocolVersion
        );
        expect(step).toMatchObject({
          status: "failed",
          error: {
            message: expect.stringMatching(
              /HTTPS.*metadata URL.*token_endpoint/
            ),
          },
          httpAttempts: [],
        });
        expectDiscoveryBeforeRegistration(authorizationServer);
        const report = toConformanceReport(result);
        expect(
          report.groups[0]?.cases.find(({ id }) => id === CHECK)
        ).toMatchObject({
          status: "failed",
          pending: true,
        });
        expect(report.score?.pending).toBe(
          1 + auditPending(result) + otherAlwaysUnscoredPending(result),
        );
      } finally {
        await authorizationServer.close();
      }
    }
  );

  it("fails when the transport only reports the HTTP landing URL", async () => {
    const certificate = mintTestCertificate();
    const server = await startFakeOAuthMcpServer({ https: certificate });
    const fetchFixture = trustingFetch(certificate);
    const { step } = await runCheck(server, async (input, init) => {
      const response = await fetchFixture(input, init);
      if (input !== `${server.origin}${METADATA}`) return response;

      const metadataResponse = new Response(response.body, response);
      Object.defineProperty(metadataResponse, "url", {
        value: new URL(`http://127.0.0.1${METADATA}`).href,
      });
      return metadataResponse;
    });

    expect(step).toMatchObject({
      status: "failed",
      error: {
        message:
          "These authorization server URLs must use HTTPS: authorization server metadata URL.",
      },
      httpAttempts: [],
    });
  });

  it("fails for the default HTTP endpoints when legacy metadata discovery returns 404", async () => {
    const protocolVersion = "2025-03-26";
    const server = await startFakeOAuthMcpServer({
      protocolVersion,
      omitAuthorizationServerMetadata: true,
    });

    const { step, result } = await runCheck(server, undefined, protocolVersion);
    const discovery = result.steps.find(
      ({ step }) => step === "received_authorization_server_metadata"
    );
    expect(discovery?.httpAttempts.length).toBeGreaterThan(0);
    expect(
      discovery?.httpAttempts.map(({ response }) => response?.status)
    ).toEqual(discovery?.httpAttempts.map(() => 404));
    expect(step).toMatchObject({
      status: "failed",
      error: {
        message:
          "These authorization server URLs must use HTTPS: authorization_endpoint, token_endpoint, registration_endpoint.",
      },
    });
  });

  it("skips when legacy metadata discovery returns 404 and the default endpoints use HTTPS", async () => {
    const protocolVersion = "2025-03-26";
    const certificate = mintTestCertificate();
    const server = await startFakeOAuthMcpServer({
      protocolVersion,
      https: certificate,
      omitAuthorizationServerMetadata: true,
    });

    const { step, result } = await runCheck(
      server,
      trustingFetch(certificate),
      protocolVersion
    );
    expect(
      result.steps.find(
        ({ step }) => step === "received_authorization_server_metadata"
      )
    ).toMatchObject({ status: "passed" });
    expect(step).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
    });
    expect(toConformanceReport(result).score?.pending).toBe(
      auditPending(result) + otherAlwaysUnscoredPending(result),
    );
  });

  it("fails for an unused HTTP endpoint even when sign-in fails later", async () => {
    const certificate = mintTestCertificate();
    const server = await startFakeOAuthMcpServer({
      https: certificate,
      authorizationServerMetadata: {
        jwks_uri: "http://127.0.0.1/keys",
        mtls_endpoint_aliases: {
          token_endpoint: "http://127.0.0.1/mtls-token",
        },
      },
      tokenFailure: {},
    });
    const { step, result } = await runCheck(server, trustingFetch(certificate));

    expect(step).toMatchObject({
      status: "failed",
      error: {
        message:
          "These authorization server URLs must use HTTPS: jwks_uri, mtls_endpoint_aliases.token_endpoint.",
      },
      httpAttempts: [],
    });
    expect(
      result.steps.find(({ step }) => step === "token_request")?.status
    ).toBe("failed");
    expect(
      server.requests.some(
        ({ path }) => path === "/keys" || path === "/mtls-token"
      )
    ).toBe(false);
  });

  it.each(MCP_PROTOCOL_VERSIONS)(
    "S1 (%s): skips when the MCP server has no authorization server",
    async (protocolVersion) => {
      const server = await startFakePlainMcpServer(protocolVersion);

      const { step } = await runCheck(server, undefined, protocolVersion);
      expect(step).toMatchObject({
        status: "skipped",
        skipReason: "not-applicable",
        httpAttempts: [],
      });
      expect(
        server.requests.map(({ method, path, authorization }) => [
          method,
          path,
          authorization,
        ])
      ).toEqual([
        ["POST", "/mcp", undefined],
        ["GET", "/.well-known/oauth-protected-resource/mcp", undefined],
        ["GET", "/.well-known/oauth-protected-resource", undefined],
      ]);
    }
  );
});
