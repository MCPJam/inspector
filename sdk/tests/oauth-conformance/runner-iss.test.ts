import { OAuthConformanceTest } from "../../src/oauth-conformance/index.js";
import { DEFAULT_MCPJAM_CLIENT_ID_METADATA_URL } from "../../src/oauth/client-identity.js";

// RFC 9207 issuer validation in the runner: 2026-07-28 applies all four cases
// before the token request; earlier versions keep their old behavior.

const serverUrl = "https://mcp.example.com/mcp";
const resourceMetadataUrl =
  "https://mcp.example.com/.well-known/oauth-protected-resource/mcp";
const authServerUrl = "https://auth.example.com";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function createFetch(
  issParameterSupported: boolean,
  metadataIssuer = authServerUrl,
  methods = ["S256"]
) {
  const tokenRequests: string[] = [];
  const fetchFn = jest.fn(async (input: unknown, init?: RequestInit) => {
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
        issuer: metadataIssuer,
        authorization_endpoint: `${authServerUrl}/authorize`,
        token_endpoint: `${authServerUrl}/token`,
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: methods,
        client_id_metadata_document_supported: true,
        ...(issParameterSupported
          ? { authorization_response_iss_parameter_supported: true }
          : {}),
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
      tokenRequests.push(url);
      return jsonResponse({
        access_token: "access-token",
        token_type: "Bearer",
        expires_in: 3600,
      });
    }
    if (url === serverUrl) {
      const body = JSON.parse(String(init?.body ?? "{}"));
      return jsonResponse({
        jsonrpc: "2.0",
        id: body.id,
        result: {
          protocolVersion: "2026-07-28",
          serverInfo: { name: "mock-server", version: "1.0.0" },
          capabilities: {},
          tools: [],
          resultType: "complete",
        },
      });
    }
    return jsonResponse({ error: "not found" }, 404);
  });
  return { fetchFn: fetchFn as unknown as typeof fetch, tokenRequests };
}

async function run(options: {
  protocolVersion: "2025-06-18" | "2025-11-25" | "2026-07-28";
  negotiatedVersion?: "2025-06-18" | "2025-11-25" | "2026-07-28";
  methods?: string[];
  issParameterSupported: boolean;
  negotiateAfterLogin?: boolean;
  metadataIssuer?: string;
  iss?: string;
}) {
  const { fetchFn, tokenRequests } = createFetch(
    options.issParameterSupported,
    options.metadataIssuer,
    options.methods
  );
  const resolveAuthenticatedVersion = jest.fn(
    async () => options.negotiatedVersion ?? ("2026-07-28" as const)
  );
  const result = await new OAuthConformanceTest(
    {
      serverUrl,
      protocolVersion: options.protocolVersion,
      registrationStrategy:
        options.protocolVersion === "2025-06-18" ? "preregistered" : "cimd",
      client: { preregistered: { clientId: "registered-client" } },
      auth: { mode: "headless" },
      fetchFn,
      readinessIds: [],
    },
    {
      ...(options.negotiateAfterLogin ? { resolveAuthenticatedVersion } : {}),
      completeHeadlessAuthorization: jest.fn(async () => ({
        code: "auth-code",
        ...(options.iss !== undefined ? { iss: options.iss } : {}),
      })),
    }
  ).run();
  const codeStep = result.steps.find(
    (step) => step.step === "received_authorization_code"
  );
  return { result, codeStep, tokenRequests, resolveAuthenticatedVersion };
}

describe("OAuthConformanceTest RFC 9207 issuer check", () => {
  it("2026-07-28: accepts a matching iss", async () => {
    const { codeStep, tokenRequests } = await run({
      protocolVersion: "2026-07-28",
      issParameterSupported: true,
      iss: authServerUrl,
    });
    expect(codeStep?.status).toBe("passed");
    expect(tokenRequests).toHaveLength(1);
  });

  it.each([true, false])(
    "2026-07-28: rejects a mismatched iss before the token request (advertised: %s)",
    async (issParameterSupported) => {
      const { codeStep, tokenRequests } = await run({
        protocolVersion: "2026-07-28",
        issParameterSupported,
        iss: "https://evil.example.com",
      });
      expect(codeStep?.status).toBe("failed");
      expect(codeStep?.error?.message).toMatch(/does not match the issuer/);
      expect(tokenRequests).toHaveLength(0);
    }
  );

  it("2026-07-28: rejects a missing iss when the server advertises iss support", async () => {
    const { codeStep, tokenRequests } = await run({
      protocolVersion: "2026-07-28",
      issParameterSupported: true,
    });
    expect(codeStep?.status).toBe("failed");
    expect(codeStep?.error?.message).toMatch(
      /did not include an `iss` parameter/
    );
    expect(tokenRequests).toHaveLength(0);
  });

  it("2026-07-28: accepts a missing iss when the server doesn't advertise iss support", async () => {
    const { codeStep, tokenRequests } = await run({
      protocolVersion: "2026-07-28",
      issParameterSupported: false,
    });
    expect(codeStep?.status).toBe("passed");
    expect(tokenRequests).toHaveLength(1);
  });

  it("2025-11-25: keeps accepting a missing iss even when advertised", async () => {
    const { codeStep, tokenRequests } = await run({
      protocolVersion: "2025-11-25",
      issParameterSupported: true,
    });
    expect(codeStep?.status).toBe("passed");
    expect(tokenRequests).toHaveLength(1);
  });
});

describe("Auto OAuth callback issuer while the MCP version is unknown", () => {
  const auto = {
    protocolVersion: "2025-11-25",
    negotiateAfterLogin: true,
  } as const;

  it.each([
    {
      iss: undefined,
      issParameterSupported: true,
      reason: /did not include an `iss` parameter/,
    },
    {
      iss: "https://other.example",
      issParameterSupported: false,
      reason: /does not match the issuer/,
    },
  ])(
    "stops before exchange for an invalid callback (iss=$iss)",
    async ({ iss, issParameterSupported, reason }) => {
      const { result, codeStep, tokenRequests, resolveAuthenticatedVersion } =
        await run({
          ...auto,
          iss,
          issParameterSupported,
        });
      expect(codeStep?.status).toBe("failed");
      expect(codeStep?.error?.message).toMatch(reason);
      expect(result.outcome).toBe("failed");
      expect(tokenRequests).toHaveLength(0);
      expect(resolveAuthenticatedVersion).not.toHaveBeenCalled();
    }
  );

  it("grades the recorded discovery issuer against the confirmed 2026 revision", async () => {
    const metadataIssuer = authServerUrl + "/tenant";
    const { result } = await run({
      ...auto,
      metadataIssuer,
      iss: metadataIssuer,
      issParameterSupported: true,
    });
    expect(result.protocolVersion).toBe("2026-07-28");
    expect(result.outcome).toBe("failed");
    expect(
      result.steps.find(
        (step) => step.step === "received_authorization_server_metadata"
      )?.status
    ).toBe("failed");
  });

  it.each([
    { iss: authServerUrl, issParameterSupported: true },
    { iss: undefined, issParameterSupported: false },
  ])(
    "accepts the callback and reports the negotiated revision (iss=$iss)",
    async ({ iss, issParameterSupported }) => {
      const { result, codeStep, tokenRequests, resolveAuthenticatedVersion } =
        await run({
          ...auto,
          iss,
          issParameterSupported,
        });
      expect(codeStep?.status).toBe("passed");
      expect(tokenRequests).toHaveLength(1);
      expect(resolveAuthenticatedVersion).toHaveBeenCalledWith("access-token");
      expect(result.outcome).toBe("passed");
      expect(result.protocolVersion).toBe("2026-07-28");
      expect(result.summary).toContain("2026-07-28");
    }
  );
});

describe("OAuth grading after authenticated negotiation", () => {
  it.each([
    { methods: [], status: "failed" },
    { methods: ["plain"], status: "failed" },
    { methods: ["S256"], status: "passed" },
  ])(
    "grades recorded PKCE methods $methods on upgrade",
    async ({ methods, status }) => {
      const { result, tokenRequests } = await run({
        protocolVersion: "2025-06-18",
        negotiatedVersion: "2025-11-25",
        negotiateAfterLogin: true,
        issParameterSupported: false,
        methods,
      });
      expect(tokenRequests).toHaveLength(1);
      expect(result.protocolVersion).toBe("2025-11-25");
      expect(result.outcome).toBe(status);
      expect(
        result.steps.find(
          (step) => step.step === "received_authorization_server_metadata"
        )?.status
      ).toBe(status);
    }
  );

  it("reports the grading version when CIMD cannot switch to June 2025", async () => {
    const { result } = await run({
      protocolVersion: "2025-11-25",
      negotiatedVersion: "2025-06-18",
      negotiateAfterLogin: true,
      issParameterSupported: false,
    });
    expect(result.protocolVersion).toBe("2025-11-25");
    expect(result.outcome).toBe("incomplete");
    expect(result.summary).toContain("negotiated 2025-06-18");
    expect(result.credentials?.accessToken).toBe("access-token");
  });
});
