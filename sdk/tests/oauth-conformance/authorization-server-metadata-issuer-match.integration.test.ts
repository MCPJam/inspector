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

const ID = "oauth_as_metadata_issuer_match";
const OAUTH = "/.well-known/oauth-authorization-server";
const OIDC = "/.well-known/openid-configuration";
const PRM = "/.well-known/oauth-protected-resource/mcp";
const DISCOVERY = "received_authorization_server_metadata";
const REQUEST_METADATA = "request_authorization_server_metadata";
const GRADED_VERSIONS = ["2025-06-18", "2025-11-25", "2026-07-28"] as const;
const OIDC_VERSIONS = ["2025-11-25", "2026-07-28"] as const;
const DISCOVERY_STOPPED =
  " Discovery stopped here for the same reason: MCP 2026-07-28 clients must reject metadata whose issuer differs.";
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
    server.requests
      .filter(({ path }) => path.startsWith(OAUTH) || path.startsWith(OIDC))
      .map(({ method, path, authorization }) => ({
        method,
        path,
        authorization,
      }))
  ).toEqual(
    paths.map((path) => ({ method: "GET", path, authorization: undefined }))
  );
  if (paths.length) {
    expect(server.requests.findIndex(({ path }) => path === PRM)).toBeLessThan(
      server.requests.findIndex(({ path }) => path === paths[0])
    );
  }
}

/** Replace a well-known response, pass everything else through. */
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

/** The fixture's own metadata document, with `issuer` replaced. */
async function metadataWithIssuer(server: FakeMcpServer, issuer: unknown) {
  const document = await (await fetchMetadata(server.origin + OAUTH)).json();
  // `undefined` drops the member from the JSON.
  return Response.json({ ...document, issuer });
}

function stepStatus(
  result: { steps: Array<{ step: string; status: string }> },
  id: string
) {
  return result.steps.find(({ step }) => step === id)?.status;
}

function failMessage(
  url: string,
  got: string,
  expected: string,
  rule = "RFC 8414 §3.3"
) {
  return `The authorization server metadata at ${url} has "issuer": ${JSON.stringify(got)}, but discovery built that URL from the issuer ${JSON.stringify(expected)}. ${rule} requires them to be identical, compared as exact strings, so clients must not use this metadata. Set "issuer" to ${JSON.stringify(expected)}.`;
}

describe("oauth_as_metadata_issuer_match", () => {
  describe.each(GRADED_VERSIONS)("on %s", (version) => {
    it("P1: passes when the metadata issuer is the URL discovery started from, without refetching it", async () => {
      const server = await startOAuth();
      const { row, result } = await run(server, version);
      expect(row).toMatchObject({
        status: "passed",
        http: {
          request: { url: server.origin + OAUTH },
          response: { status: 200, body: { issuer: server.origin } },
        },
      });
      expect(row?.error).toBeUndefined();
      expect(row?.skipReason).toBeUndefined();
      expect(stepStatus(result, DISCOVERY)).toBe("passed");
      expectDiscovery(server, [OAUTH]);
    });

    it("F1: fails when the metadata issuer is a different URL, naming both", async () => {
      const server = await startOAuth({
        authorizationServerMetadata: { issuer: "https://other.example" },
      });
      const { row, result } = await run(server, version);
      const message = failMessage(
        server.origin + OAUTH,
        "https://other.example",
        server.origin
      );
      expect(row).toMatchObject({
        status: "failed",
        error: {
          message:
            version === "2026-07-28" ? message + DISCOVERY_STOPPED : message,
        },
        http: {
          request: { url: server.origin + OAUTH },
          response: { status: 200, body: { issuer: "https://other.example" } },
        },
      });
      expect(row?.skipReason).toBeUndefined();
      expectDiscovery(server, [OAUTH]);
      if (version === "2026-07-28") {
        // Its state machine refuses the metadata itself, naming both values.
        const discovery = result.steps.find(
          ({ step }) => step === REQUEST_METADATA
        );
        expect(discovery?.status).toBe("failed");
        expect(discovery?.error?.message).toContain(
          `(expected "${server.origin}", got "https://other.example")`
        );
        expect(stepStatus(result, DISCOVERY)).toBeUndefined();
      } else {
        // Earlier machines do not compare the issuer, so the flow goes on.
        expect(stepStatus(result, DISCOVERY)).toBe("passed");
        expect(stepStatus(result, "complete")).toBe("passed");
      }
    });

    it("fails an issuer that differs only by a trailing slash", async () => {
      let server!: FakeMcpServer;
      server = await startOAuth();
      const { row } = await run(
        server,
        version,
        answerMetadataWith(
          () => server,
          (url) =>
            url === server.origin + OAUTH
              ? metadataWithIssuer(server, server.origin + "/")
              : undefined
        )
      );
      const message = failMessage(
        server.origin + OAUTH,
        server.origin + "/",
        server.origin
      ).replace(
        ' Set "issuer"',
        ' The only difference is a trailing slash. Set "issuer"'
      );
      expect(row).toMatchObject({
        status: "failed",
        error: {
          message:
            version === "2026-07-28" ? message + DISCOVERY_STOPPED : message,
        },
      });
    });

    it("fails an issuer whose scheme differs only in letter case", async () => {
      let server!: FakeMcpServer;
      server = await startOAuth();
      const issuer = server.origin.replace("https://", "HTTPS://");
      const { row } = await run(
        server,
        version,
        answerMetadataWith(
          () => server,
          (url) =>
            url === server.origin + OAUTH
              ? metadataWithIssuer(server, issuer)
              : undefined
        )
      );
      expect(row?.status).toBe("failed");
      expect(row?.error?.message).toContain(
        `has "issuer": ${JSON.stringify(issuer)}`
      );
    });

    it("fails the origin-root issuer of a path-scoped authorization server", async () => {
      let server!: FakeMcpServer;
      server = await startOAuth();
      const tenant = () => server.origin + "/tenant1";
      const { row, result } = await run(
        server,
        version,
        answerMetadataWith(
          () => server,
          (url) =>
            url === server.origin + PRM
              ? Response.json({
                  resource: server.origin + "/mcp",
                  authorization_servers: [tenant()],
                })
              : url === server.origin + OAUTH + "/tenant1"
                ? metadataWithIssuer(server, server.origin)
                : undefined
        )
      );
      const message = failMessage(
        server.origin + OAUTH + "/tenant1",
        server.origin,
        tenant()
      );
      expect(row).toMatchObject({
        status: "failed",
        error: {
          message:
            version === "2026-07-28" ? message + DISCOVERY_STOPPED : message,
        },
      });
      if (version === "2026-07-28") {
        // The connect-time opt-in is off in conformance runs.
        expect(
          result.steps.find(({ step }) => step === REQUEST_METADATA)?.error
            ?.message
        ).toContain('Enable "Path-scoped authorization server"');
      }
    });
  });

  it("fails a metadata document with no issuer", async () => {
    let server!: FakeMcpServer;
    server = await startOAuth();
    const { row, result } = await run(
      server,
      "2025-11-25",
      answerMetadataWith(
        () => server,
        (url) =>
          url === server.origin + OAUTH
            ? metadataWithIssuer(server, undefined)
            : undefined
      )
    );
    expect(row).toMatchObject({
      status: "failed",
      error: {
        message: `The authorization server metadata at ${server.origin + OAUTH} has no "issuer" string, so it cannot match the issuer ${JSON.stringify(server.origin)} that discovery built that URL from. RFC 8414 §3.3 requires them to be identical. Set "issuer" to ${JSON.stringify(server.origin)}.`,
      },
    });
    expect(stepStatus(result, REQUEST_METADATA)).toBe("failed");
  });

  it("F1 is unscored: the row is pending and changes neither score nor outcome", async () => {
    const passingServer = await startOAuth();
    const failingServer = await startOAuth({
      authorizationServerMetadata: { issuer: "https://other.example" },
    });
    const passing = await run(passingServer, "2025-11-25");
    const failing = await run(failingServer, "2025-11-25");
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
    it("passes an OpenID Connect Discovery document whose issuer is the URL discovery started from", async () => {
      const server = await startOAuth({
        authorizationServerMetadataPath: "openid-only",
      });
      const { row, result } = await run(server, version);
      expect(row).toMatchObject({
        status: "passed",
        http: {
          request: { url: server.origin + OIDC },
          response: { status: 200, body: { issuer: server.origin } },
        },
      });
      expect(row?.error).toBeUndefined();
      expect(row?.skipReason).toBeUndefined();
      expect(stepStatus(result, DISCOVERY)).toBe("passed");
      expectDiscovery(server, [OAUTH, OIDC]);
    });

    it("fails an OpenID Connect Discovery document with a different issuer, citing OpenID Connect Discovery §4.3", async () => {
      const server = await startOAuth({
        authorizationServerMetadataPath: "openid-only",
        authorizationServerMetadata: { issuer: "https://other.example" },
      });
      const { row, result } = await run(server, version);
      const message = failMessage(
        server.origin + OIDC,
        "https://other.example",
        server.origin,
        "OpenID Connect Discovery §4.3"
      );
      expect(row).toMatchObject({
        status: "failed",
        error: {
          message:
            version === "2026-07-28" ? message + DISCOVERY_STOPPED : message,
        },
        http: {
          request: { url: server.origin + OIDC },
          response: { status: 200, body: { issuer: "https://other.example" } },
        },
      });
      expect(row?.skipReason).toBeUndefined();
      expectDiscovery(server, [OAUTH, OIDC]);
      if (version === "2026-07-28") {
        // Its state machine refuses an OpenID Connect document the same way.
        const discovery = result.steps.find(
          ({ step }) => step === REQUEST_METADATA
        );
        expect(discovery?.status).toBe("failed");
        expect(discovery?.error?.message).toContain(
          `(expected "${server.origin}", got "https://other.example")`
        );
        expect(stepStatus(result, DISCOVERY)).toBeUndefined();
      } else {
        // 2025-11-25's machine does not compare the issuer, so the flow goes on.
        expect(stepStatus(result, DISCOVERY)).toBe("passed");
        expect(stepStatus(result, "complete")).toBe("passed");
      }
    });
  });

  it("fails an OpenID Connect Discovery document with no issuer, citing OpenID Connect Discovery §4.3", async () => {
    let server!: FakeMcpServer;
    server = await startOAuth();
    const { row } = await run(
      server,
      "2025-11-25",
      answerMetadataWith(
        () => server,
        (url) =>
          url === server.origin + OAUTH
            ? Response.json({ error: "not_found" }, { status: 404 })
            : url === server.origin + OIDC
              ? metadataWithIssuer(server, undefined)
              : undefined
      )
    );
    expect(row).toMatchObject({
      status: "failed",
      error: {
        message: `The authorization server metadata at ${server.origin + OIDC} has no "issuer" string, so it cannot match the issuer ${JSON.stringify(server.origin)} that discovery built that URL from. OpenID Connect Discovery §4.3 requires them to be identical. Set "issuer" to ${JSON.stringify(server.origin)}.`,
      },
      http: { request: { url: server.origin + OIDC } },
    });
  });

  it("S2 on 2025-06-18: skips, since every RFC 8414 URL is 404 and there is no response to check", async () => {
    const server = await startOAuth({
      authorizationServerMetadataPath: "openid-only",
    });
    const { row } = await run(server, "2025-06-18");
    expect(row).toMatchObject({
      status: "skipped",
      skipReason: "not-applicable",
      error: {
        message:
          "Every authorization server metadata URL returned HTTP 404, so there is no metadata response to check.",
      },
    });
    // 2025-06-18 tries RFC 8414 only; OIDC is never asked.
    expectDiscovery(server, [OAUTH]);
  });

  it('skips on 2025-03-26, even for an issuer of "https://other.example"', async () => {
    const server = await startOAuth({
      authorizationServerMetadata: { issuer: "https://other.example" },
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

  it("warns when a gateway error leaves no metadata document to read", async () => {
    let server!: FakeMcpServer;
    server = await startOAuth();
    const { row } = await run(
      server,
      "2025-11-25",
      answerMetadataWith(
        () => server,
        (url) =>
          url === server.origin + OAUTH
            ? new Response("<h1>Bad Gateway</h1>", {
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
          "Could not read an authorization server metadata document to compare its issuer. Check the discovery responses and try again.",
      },
    });
  });

  it("warns, not fails, when the metadata body is not a JSON object", async () => {
    let server!: FakeMcpServer;
    server = await startOAuth();
    const { row } = await run(
      server,
      "2025-06-18",
      answerMetadataWith(
        () => server,
        (url) =>
          url === server.origin + OAUTH
            ? new Response("<html>login</html>", {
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

  it("puts the row with the metadata checks after the discovery step", async () => {
    const server = await startOAuth();
    const { result } = await run(server);
    const ids = result.steps.map(({ step }) => step);
    // The other metadata checks (S098, S099, S100) put their rows here too.
    const after = ids.indexOf(DISCOVERY) + 1;
    expect(ids.slice(after, after + 4)).toContain(ID);
  });

  it("puts the row with the metadata checks after the failed discovery step", async () => {
    const server = await startOAuth({
      authorizationServerMetadata: { issuer: "https://other.example" },
    });
    const { result } = await run(server, "2026-07-28");
    const ids = result.steps.map(({ step }) => step);
    const after = ids.indexOf(REQUEST_METADATA) + 1;
    expect(ids.slice(after, after + 4)).toContain(ID);
  });
});
