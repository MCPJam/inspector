import {
  startFakeOAuthMcpServer,
  startFakePlainMcpServer,
  type FakeMcpServer,
} from "../../../mcpjam-inspector/e2e/fixtures/fake-oauth-mcp-server.js";
import { OAuthConformanceTest } from "../../src/oauth-conformance/index.js";
import { gradeResourceServerUrls } from "../../src/oauth-conformance/checks/oauth-resource-urls-https.js";
import {
  MCP_PROTOCOL_VERSIONS,
  type McpProtocolVersion,
} from "../../src/mcp-client-manager/mcp-protocol-version.js";
import { mintTestCertificate, trustingFetch } from "../support/events-tls.js";

const CHECK = "oauth_resource_urls_https";
const MODERN_VERSIONS = MCP_PROTOCOL_VERSIONS.filter(
  (version) => version !== "2025-03-26"
);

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

const statusOf = (
  result: { steps: Array<{ step: string; status: string }> },
  id: string
) => result.steps.find(({ step }) => step === id)?.status;

describe("oauth_resource_urls_https: MCP server URLs use HTTPS", () => {
  it.each(MCP_PROTOCOL_VERSIONS)(
    "passes when the MCP server uses HTTPS (%s)",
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
      expect(step).toMatchObject({ status: "passed", httpAttempts: [] });
    }
  );

  it("fails when only the final resource metadata URL uses HTTP", async () => {
    const certificate = mintTestCertificate();
    const server = await startFakeOAuthMcpServer({ https: certificate });
    const fetchFixture = trustingFetch(certificate);
    const { step } = await runCheck(server, async (input, init) => {
      const response = await fetchFixture(input, init);
      if (!response.url.includes("/.well-known/oauth-protected-resource")) {
        return response;
      }
      return Object.defineProperty(response, "url", {
        value: response.url.replace("https:", "http:"),
      });
    });
    expect(step).toMatchObject({
      status: "failed",
      error: {
        message:
          "These MCP server URLs must use HTTPS: protected resource metadata URL.",
      },
    });
  });

  it.each(MODERN_VERSIONS)(
    "fails an HTTP MCP server and still finishes sign-in (%s)",
    async (protocolVersion) => {
      const server = await startFakeOAuthMcpServer({ protocolVersion });

      const { step, result } = await runCheck(
        server,
        undefined,
        protocolVersion
      );
      expect(step).toMatchObject({
        status: "failed",
        error: {
          message:
            "These MCP server URLs must use HTTPS: MCP server URL, protected resource metadata URL, resource in protected resource metadata.",
        },
      });
      // The scheme no longer stops discovery: the flow reaches a token.
      expect(statusOf(result, "received_resource_metadata")).toBe("passed");
      expect(statusOf(result, "token_request")).toBe("passed");
    }
  );

  it.each(MODERN_VERSIONS)(
    "fails an HTTPS MCP server whose resource metadata names an HTTP resource (%s)",
    async (protocolVersion) => {
      const certificate = mintTestCertificate();
      const server = await startFakeOAuthMcpServer({
        https: certificate,
        protocolVersion,
        protectedResourceMetadata: { resource: "http://127.0.0.1/mcp" },
      });

      const { step, result } = await runCheck(
        server,
        trustingFetch(certificate),
        protocolVersion
      );
      expect(step).toMatchObject({
        status: "failed",
        error: {
          message:
            "These MCP server URLs must use HTTPS: resource in protected resource metadata.",
        },
      });
      // Another origin is still rejected, so discovery stops there.
      expect(statusOf(result, "request_resource_metadata")).toBe("failed");
    }
  );

  it("fails an HTTP MCP server on 2025-03-26, which has no resource metadata", async () => {
    const protocolVersion = "2025-03-26";
    const server = await startFakeOAuthMcpServer({ protocolVersion });

    const { step } = await runCheck(server, undefined, protocolVersion);
    expect(step).toMatchObject({
      status: "failed",
      error: {
        message: "These MCP server URLs must use HTTPS: MCP server URL.",
      },
    });
  });

  it("fails an HTTP MCP server even when sign-in fails", async () => {
    const server = await startFakeOAuthMcpServer({ tokenFailure: {} });

    const { step, result } = await runCheck(server);
    expect(statusOf(result, "token_request")).toBe("failed");
    expect(step?.status).toBe("failed");
  });

  it.each(MCP_PROTOCOL_VERSIONS)(
    "skips when the MCP server does not use OAuth (%s)",
    async (protocolVersion) => {
      const server = await startFakePlainMcpServer(protocolVersion);

      const { step } = await runCheck(server, undefined, protocolVersion);
      expect(step).toMatchObject({
        status: "skipped",
        skipReason: "not-applicable",
      });
    }
  );
});

describe("gradeResourceServerUrls", () => {
  it("names only the URLs that are not https, and counts a bad URL", () => {
    expect(
      gradeResourceServerUrls({
        serverUrl: "https://mcp.example.com/mcp",
        resourceMetadataUrl: "not a url",
        resource: "http://mcp.example.com/mcp",
      })
    ).toEqual({
      status: "failed",
      error: {
        message:
          "These MCP server URLs must use HTTPS: protected resource metadata URL, resource in protected resource metadata.",
      },
    });
  });

  it("ignores a missing or blank resource", () => {
    expect(
      gradeResourceServerUrls({
        serverUrl: "https://mcp.example.com/mcp",
        resource: " ",
      })
    ).toEqual({ status: "passed" });
  });
});
