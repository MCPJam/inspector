import { afterEach, describe, expect, it } from "vitest";
import {
  startFakeOAuthMcpServer,
  startFakePlainMcpServer,
  type FakeMcpServer,
  type FakeOAuthMcpServerOptions,
} from "../../../mcpjam-inspector/e2e/fixtures/fake-oauth-mcp-server.js";
import { toConformanceReport } from "../../src/conformance-reporting.js";
import {
  isAlwaysUnscoredOAuthStep,
  scoreFromOAuthResult,
} from "../../src/conformance-score.js";
import {
  deriveOAuthRunOutcome,
  OAuthConformanceTest,
} from "../../src/oauth-conformance/runner.js";
import type { OAuthConformanceConfig } from "../../src/oauth-conformance/types.js";
import { mintTestCertificate, trustingFetch } from "../support/events-tls.js";

const ID = "oauth_as_metadata_content_type";
const OAUTH = "/.well-known/oauth-authorization-server";
const OIDC = "/.well-known/openid-configuration";
const PRM = "/.well-known/oauth-protected-resource/mcp";
const GRADED_VERSIONS = ["2025-06-18", "2025-11-25", "2026-07-28"] as const;
const OIDC_VERSIONS = ["2025-11-25", "2026-07-28"] as const;
const tls = mintTestCertificate();
const fetchMetadata = trustingFetch(tls);
const active: FakeMcpServer[] = [];

type Version = OAuthConformanceConfig["protocolVersion"];

afterEach(async () => {
  await Promise.all(active.splice(0).map((server) => server.close()));
});

async function run(
  server: FakeMcpServer,
  protocolVersion: Version = "2025-11-25",
  fetchFn: typeof fetch = server.origin.startsWith("https:")
    ? fetchMetadata
    : fetch
) {
  active.push(server);
  const result = await new OAuthConformanceTest({
    serverUrl: server.serverUrl,
    protocolVersion,
    registrationStrategy: "dcr",
    auth: { mode: "headless" },
    oauthConformanceChecks: true,
    __suppressTelemetry: true,
    fetchFn,
  }).run();
  return { result, row: result.steps.find((step) => step.step === ID) };
}

function startOAuth(options?: FakeOAuthMcpServerOptions) {
  return startFakeOAuthMcpServer({ ...options, https: tls });
}

/** Discovery's metadata GETs, in order: the check itself sends none. */
function expectDiscovery(server: FakeMcpServer, paths: string[]) {
  expect(
    server.requests.filter(({ path }) => path === OAUTH || path === OIDC)
  ).toEqual(
    paths.map((path) =>
      expect.objectContaining({ method: "GET", path, authorization: undefined })
    )
  );
  if (paths.length) {
    expect(server.requests.findIndex(({ path }) => path === PRM)).toBeLessThan(
      server.requests.findIndex(({ path }) => path === paths[0])
    );
  }
}

/** Replace the RFC 8414 metadata response, pass everything else through. */
function answerMetadataWith(
  server: () => FakeMcpServer,
  respond: (url: string) => Promise<Response> | Response | undefined
): typeof fetch {
  return async (input, init) => {
    const url = String(input);
    if (url.startsWith(server().origin + "/.well-known/")) {
      const replaced = await respond(url);
      if (replaced) return replaced;
    }
    return fetchMetadata(input, init);
  };
}

function metadataDocument(origin: string) {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/authorize`,
    token_endpoint: `${origin}/token`,
    registration_endpoint: `${origin}/register`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    token_endpoint_auth_methods_supported: ["none"],
    code_challenge_methods_supported: ["S256"],
  };
}

describe("oauth_as_metadata_content_type", () => {
  describe.each(GRADED_VERSIONS)("on %s", (version) => {
    it("P1: passes when metadata is sent as application/json, without refetching it", async () => {
      const server = await startOAuth();
      const { row } = await run(server, version);
      expect(row).toMatchObject({
        status: "passed",
        http: {
          request: { url: server.origin + OAUTH },
          response: {
            status: 200,
            headers: { "content-type": "application/json" },
          },
        },
      });
      expect(row?.error).toBeUndefined();
      expectDiscovery(server, [OAUTH]);
    });

    it("F1: fails when the same JSON metadata is sent as text/html", async () => {
      const server = await startOAuth({
        authorizationServerMetadataResponse: { contentType: "text/html" },
      });
      const { row, result } = await run(server, version);
      expect(row).toMatchObject({
        status: "failed",
        error: {
          message:
            'The authorization server returned its metadata with Content-Type "text/html". Use "application/json" instead.',
        },
        http: {
          response: { status: 200, headers: { "content-type": "text/html" } },
        },
      });
      expect(row?.skipReason).toBeUndefined();
      // Discovery still used the JSON body, so the sign-in completed.
      expect(
        result.steps.find(
          ({ step }) => step === "received_authorization_server_metadata"
        )?.status
      ).toBe("passed");
      expectDiscovery(server, [OAUTH]);
    });
  });

  it("F1 is unscored: the row is pending and changes neither score nor outcome", async () => {
    const passing = await run(await startOAuth());
    const failing = await run(
      await startOAuth({
        authorizationServerMetadataResponse: { contentType: "text/html" },
      })
    );
    expect(passing.row?.status).toBe("passed");
    expect(failing.row?.status).toBe("failed");

    const counts = (score: ReturnType<typeof scoreFromOAuthResult>) => ({
      passed: score.passed,
      failed: score.failed,
      couldNotRun: score.couldNotRun,
      notApplicable: score.notApplicable,
      pending: score.pending,
      outcome: score.outcome,
    });
    const passingScore = scoreFromOAuthResult(passing.result);
    const failingScore = scoreFromOAuthResult(failing.result);
    expect(isAlwaysUnscoredOAuthStep(ID)).toBe(true);
    // Each always-unscored row that graded (this one among them), plus audit-106.
    expect(failingScore.pending).toBe(
      failing.result.steps.filter(
        ({ step, status }) =>
          (isAlwaysUnscoredOAuthStep(step) && status !== "skipped") ||
          step === "oauth_token_validated_before_processing"
      ).length
    );
    expect(counts(failingScore)).toEqual(counts(passingScore));
    expect(failing.result.outcome).toBe(passing.result.outcome);
    expect(failing.result.passed).toBe(passing.result.passed);

    const report = toConformanceReport(failing.result);
    expect(report.outcome).toBe(toConformanceReport(passing.result).outcome);
    expect(report.groups[0]?.cases).toContainEqual(
      expect.objectContaining({ id: ID, status: "failed", pending: true })
    );
  });

  it("leaves the run outcome to the scored steps", () => {
    const step = (id: string, status: "passed" | "failed") =>
      ({ step: id, status }) as Parameters<
        typeof deriveOAuthRunOutcome
      >[0]["steps"][number];
    expect(
      deriveOAuthRunOutcome({
        steps: [step("complete", "passed"), step(ID, "failed")],
        flowComplete: true,
      })
    ).toEqual({ outcome: "passed" });
  });

  it.each([
    "application/json; charset=utf-8",
    "Application/JSON",
    "application/json;charset=UTF-8",
  ])(
    "passes %s (parameters allowed, media type case-insensitive)",
    async (contentType) => {
      const server = await startOAuth({
        authorizationServerMetadataResponse: { contentType },
      });
      const { row } = await run(server);
      expect(row?.status).toBe("passed");
    }
  );

  it.each(["application/jwk-set+json", "text/plain", "application/jsonx"])(
    "fails another JSON-looking type: %s",
    async (contentType) => {
      const server = await startOAuth({
        authorizationServerMetadataResponse: { contentType },
      });
      const { row } = await run(server);
      expect(row).toMatchObject({
        status: "failed",
        error: {
          message: `The authorization server returned its metadata with Content-Type "${contentType}". Use "application/json" instead.`,
        },
      });
    }
  );

  it("fails when the metadata response has no Content-Type header", async () => {
    let server!: FakeMcpServer;
    server = await startOAuth();
    const { row } = await run(
      server,
      "2025-11-25",
      answerMetadataWith(
        () => server,
        (url) =>
          url === server.origin + OAUTH
            ? // A byte body gets no default Content-Type from Response.
              new Response(
                new TextEncoder().encode(
                  JSON.stringify(metadataDocument(server.origin))
                ),
                { status: 200 }
              )
            : undefined
      )
    );
    expect(row).toMatchObject({
      status: "failed",
      error: {
        message:
          'The authorization server returned its metadata without a Content-Type header. Send "Content-Type: application/json".',
      },
    });
  });

  it("S1: skips a plain MCP server without looking up authorization server metadata", async () => {
    const server = await startFakePlainMcpServer();
    const { row } = await run(server);
    expect(row).toMatchObject({
      status: "skipped",
      skipReason: "not-applicable",
      error: {
        message:
          "The server does not require authorization, so there is no authorization server metadata to check.",
      },
    });
    expectDiscovery(server, []);
  });

  describe.each(OIDC_VERSIONS)("S2 on %s", (version) => {
    it("skips when metadata is served only through OpenID Connect Discovery", async () => {
      const server = await startOAuth({
        authorizationServerMetadataPath: "openid-only",
        // Even a wrong type there is out of scope: RFC 8414 does not bind it.
        authorizationServerMetadataResponse: { contentType: "text/html" },
      });
      const { row, result } = await run(server, version);
      expect(row).toMatchObject({
        status: "skipped",
        skipReason: "not-applicable",
        error: {
          message:
            "The authorization server metadata came from OpenID Connect Discovery, not RFC 8414, so this rule does not apply.",
        },
        http: { request: { url: server.origin + OIDC } },
      });
      expect(
        result.steps.find(
          ({ step }) => step === "received_authorization_server_metadata"
        )?.status
      ).toBe("passed");
      expectDiscovery(server, [OAUTH, OIDC]);
    });
  });

  it("S2 on 2025-06-18: warns, since every RFC 8414 URL is 404 and there is no response to check", async () => {
    const server = await startOAuth({
      authorizationServerMetadataPath: "openid-only",
    });
    const { row } = await run(server, "2025-06-18");
    expect(row).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
      error: {
        message:
          "Every authorization server metadata URL returned HTTP 404, so there is no metadata response to check. Serve the metadata with HTTP 200 and run again.",
      },
    });
    // 2025-06-18 tries RFC 8414 only; OIDC is never asked.
    expectDiscovery(server, [OAUTH]);
  });

  it("skips on 2025-03-26, even for a text/html metadata response", async () => {
    const server = await startOAuth({
      authorizationServerMetadataResponse: { contentType: "text/html" },
    });
    const { row } = await run(server, "2025-03-26");
    expect(row).toMatchObject({
      status: "skipped",
      skipReason: "not-applicable",
      error: {
        message:
          "MCP 2025-03-26 does not require authorization server metadata.",
      },
    });
  });

  it.each(["application/json", "text/html"])(
    "warns, not grades, metadata sent with HTTP 201 as %s",
    async (contentType) => {
      const server = await startOAuth({
        authorizationServerMetadataResponse: { status: 201, contentType },
      });
      const { row, result } = await run(server, "2025-06-18");
      expect(row).toMatchObject({
        status: "skipped",
        skipReason: "could-not-run",
        error: {
          message:
            "The authorization server returned its metadata with HTTP 201, so its Content-Type was not checked. Return HTTP 200 and run again.",
        },
        http: {
          request: { url: server.origin + OAUTH },
          response: { status: 201 },
        },
      });
      // Discovery still used the 201 document; the status is S098's finding.
      expect(
        result.steps.find(
          ({ step }) => step === "received_authorization_server_metadata"
        )?.status
      ).toBe("passed");
      expectDiscovery(server, [OAUTH]);
    }
  );

  it("warns when a gateway error leaves no metadata response to read", async () => {
    let server!: FakeMcpServer;
    server = await startOAuth();
    const { row } = await run(
      server,
      "2025-11-25",
      answerMetadataWith(
        () => server,
        (url) =>
          url === server.origin + OAUTH
            ? new Response("Bad Gateway", {
                status: 502,
                headers: { "Content-Type": "text/html" },
              })
            : url === server.origin + OIDC
              ? Response.json({ error: "not_found" }, { status: 404 })
              : undefined
      )
    );
    expect(row).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
      error: {
        message:
          "Could not read an authorization server metadata response to check its Content-Type. Check the discovery responses and try again.",
      },
    });
    expect(row?.status).not.toBe("failed");
  });

  it("warns, not fails, on an HTTP 200 JSON error without an issuer", async () => {
    let server!: FakeMcpServer;
    server = await startOAuth();
    const { row } = await run(
      server,
      "2025-06-18",
      answerMetadataWith(
        () => server,
        (url) =>
          url === server.origin + OAUTH
            ? new Response(JSON.stringify({ error: "server_error" }), {
                status: 200,
                headers: { "Content-Type": "text/html" },
              })
            : undefined
      )
    );
    expect(row).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
    });
  });

  it("warns when the metadata request times out", async () => {
    let server!: FakeMcpServer;
    server = await startOAuth();
    const { row } = await run(
      server,
      "2025-06-18",
      answerMetadataWith(
        () => server,
        (url) =>
          url === server.origin + OAUTH
            ? Promise.reject(new DOMException("Timed out", "AbortError"))
            : undefined
      )
    );
    expect(row).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
      httpAttempts: [
        { error: { message: expect.stringContaining("Step timed out") } },
      ],
    });
  });

  it("puts the row right after the discovery step", async () => {
    const server = await startOAuth();
    const { result } = await run(server);
    const ids = result.steps.map(({ step }) => step);
    expect(ids.indexOf(ID)).toBe(
      ids.indexOf("received_authorization_server_metadata") + 1
    );
  });
});
