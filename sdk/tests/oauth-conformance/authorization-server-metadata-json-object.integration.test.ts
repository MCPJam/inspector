import { afterEach, describe, expect, it } from "vitest";
import {
  startFakeOAuthMcpServer,
  startFakePlainMcpServer,
  type FakeMcpServer,
  type FakeOAuthMcpServerOptions,
} from "../../../mcpjam-inspector/e2e/fixtures/fake-oauth-mcp-server.js";
import { toConformanceReport } from "../../src/conformance-reporting.js";
import { scoreFromOAuthResult } from "../../src/conformance-score.js";
import {
  deriveOAuthRunOutcome,
  OAuthConformanceTest,
} from "../../src/oauth-conformance/runner.js";
import type { OAuthConformanceConfig } from "../../src/oauth-conformance/types.js";
import { mintTestCertificate, trustingFetch } from "../support/events-tls.js";

const ID = "oauth_as_metadata_json_object";
const OAUTH = "/.well-known/oauth-authorization-server";
const OIDC = "/.well-known/openid-configuration";
const PRM = "/.well-known/oauth-protected-resource/mcp";
const DISCOVERY = "received_authorization_server_metadata";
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

/** Replace a metadata response, pass everything else through. */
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

function discoveryStatus(result: { steps: Array<{ step: string; status: string }> }) {
  return result.steps.find(({ step }) => step === DISCOVERY)?.status;
}

function failMessage(url: string, what: string) {
  return `The authorization server answered ${url} with HTTP 200, but the body is ${what}, not a JSON object. Return the metadata as a JSON object.`;
}

describe("oauth_as_metadata_json_object", () => {
  describe.each(GRADED_VERSIONS)("on %s", (version) => {
    it("P1: passes when the metadata body is a JSON object, without refetching it", async () => {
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
      expect(discoveryStatus(result)).toBe("passed");
      expectDiscovery(server, [OAUTH]);
    });

    it('F1: fails when the metadata body is the JSON array "[]"', async () => {
      const server = await startOAuth({
        authorizationServerMetadataResponse: { rawBody: "[]" },
      });
      const { row, result } = await run(server, version);
      expect(row).toMatchObject({
        status: "failed",
        error: { message: failMessage(server.origin + OAUTH, "a JSON array") },
        http: {
          request: { url: server.origin + OAUTH },
          response: { status: 200, body: [] },
        },
      });
      expect(row?.skipReason).toBeUndefined();
      // No URL had a document, so discovery stopped too.
      expect(discoveryStatus(result)).toBeUndefined();
      expect(
        result.steps.find(
          ({ step }) => step === "request_authorization_server_metadata"
        )?.status
      ).toBe("failed");
      expectDiscovery(
        server,
        version === "2025-06-18" ? [OAUTH] : [OAUTH, OIDC]
      );
    });

    it("F1: fails when the metadata body is text that is not JSON", async () => {
      const server = await startOAuth({
        authorizationServerMetadataResponse: { rawBody: "issuer=nope" },
      });
      const { row } = await run(server, version);
      expect(row).toMatchObject({
        status: "failed",
        error: {
          message: failMessage(server.origin + OAUTH, "text"),
        },
        http: { response: { status: 200, body: "issuer=nope" } },
      });
    });
  });

  it.each([
    // A JSON string and broken JSON both reach the grader as text.
    ["{\"issuer\": ", "text"],
    ['"metadata"', "text"],
    ["42", "a JSON number"],
    ["null", "JSON null"],
    ["true", "a JSON boolean"],
    ["[{\"issuer\":\"x\"}]", "a JSON array"],
  ])("fails a 200 body of %s (%s)", async (rawBody, what) => {
    const server = await startOAuth({
      authorizationServerMetadataResponse: { rawBody },
    });
    const { row } = await run(server, "2025-06-18");
    expect(row).toMatchObject({
      status: "failed",
      error: { message: failMessage(server.origin + OAUTH, what) },
    });
  });

  it("fails an empty 200 body", async () => {
    const server = await startOAuth({
      authorizationServerMetadataResponse: { rawBody: "" },
    });
    const { row } = await run(server, "2025-06-18");
    expect(row).toMatchObject({
      status: "failed",
      error: { message: failMessage(server.origin + OAUTH, "empty") },
    });
  });

  it("fails the RFC 8414 answer even when OpenID Connect Discovery later serves the document", async () => {
    let server!: FakeMcpServer;
    server = await startOAuth();
    const { row, result } = await run(
      server,
      "2025-11-25",
      answerMetadataWith(
        () => server,
        (url) =>
          url === server.origin + OAUTH
            ? new Response("[]", {
                status: 200,
                headers: { "Content-Type": "application/json" },
              })
            : undefined
      )
    );
    expect(row).toMatchObject({
      status: "failed",
      error: { message: failMessage(server.origin + OAUTH, "a JSON array") },
      http: { request: { url: server.origin + OAUTH } },
    });
    // Discovery moved on to OIDC and signed in with that document.
    expect(discoveryStatus(result)).toBe("passed");
    expectDiscovery(server, [OIDC]);
  });

  it("passes a JSON object sent with a non-JSON Content-Type (that is S099's finding)", async () => {
    const server = await startOAuth({
      authorizationServerMetadataResponse: { contentType: "text/html" },
    });
    const { row } = await run(server, "2025-06-18");
    expect(row?.status).toBe("passed");
  });

  it("passes a JSON object with leading whitespace and a text/plain Content-Type", async () => {
    let server!: FakeMcpServer;
    server = await startOAuth();
    const { row } = await run(
      server,
      "2025-06-18",
      answerMetadataWith(
        () => server,
        (url) =>
          url === server.origin + OAUTH
            ? new Response(`\n  ${JSON.stringify({ issuer: server.origin })}`, {
                status: 200,
                headers: { "Content-Type": "text/plain" },
              })
            : undefined
      )
    );
    expect(row?.status).toBe("passed");
  });

  it("F1 is unscored: the row is pending and changes neither score nor outcome", async () => {
    // A JSON object that discovery cannot use would also stop the sign-in, so
    // compare two runs whose flows are the same: the non-object answer is
    // RFC 8414's, and OIDC serves the document both times.
    let passingServer!: FakeMcpServer;
    passingServer = await startOAuth();
    let failingServer!: FakeMcpServer;
    failingServer = await startOAuth();
    const rfc8414Answer = (body: string, server: () => FakeMcpServer) =>
      answerMetadataWith(server, (url) =>
        url === server().origin + OAUTH
          ? new Response(body, {
              status: 200,
              headers: { "Content-Type": "application/json" },
            })
          : undefined
      );
    const passing = await run(
      passingServer,
      "2025-11-25",
      rfc8414Answer("{}", () => passingServer)
    );
    const failing = await run(
      failingServer,
      "2025-11-25",
      rfc8414Answer("[]", () => failingServer)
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
    // Pending: audit-106, S573 (oauth_as_endpoints_https) and this row.
    expect(failingScore.pending).toBe(3);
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
    it("skips when metadata is served only through OpenID Connect Discovery", async () => {
      const server = await startOAuth({
        authorizationServerMetadataPath: "openid-only",
      });
      const { row, result } = await run(server, version);
      expect(row).toMatchObject({
        status: "skipped",
        skipReason: "not-applicable",
        error: {
          message:
            "Only OpenID Connect Discovery answered with HTTP 200, not RFC 8414, so this rule does not apply.",
        },
        http: { request: { url: server.origin + OIDC } },
      });
      expect(discoveryStatus(result)).toBe("passed");
      expectDiscovery(server, [OAUTH, OIDC]);
    });

    it("skips even when the OpenID Connect answer is not a JSON object", async () => {
      const server = await startOAuth({
        authorizationServerMetadataPath: "openid-only",
        authorizationServerMetadataResponse: { rawBody: "[]" },
      });
      const { row } = await run(server, version);
      expect(row).toMatchObject({
        status: "skipped",
        skipReason: "not-applicable",
      });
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

  it("skips on 2025-03-26, even for a \"[]\" metadata body", async () => {
    const server = await startOAuth({
      authorizationServerMetadataResponse: { rawBody: "[]" },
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
          "Could not read an HTTP 200 authorization server metadata response to check its body. Check the discovery responses and try again.",
      },
    });
  });

  it("warns, not fails, on a non-object body sent with a status other than 200", async () => {
    let server!: FakeMcpServer;
    server = await startOAuth();
    const { row } = await run(
      server,
      "2025-06-18",
      answerMetadataWith(
        () => server,
        (url) =>
          url === server.origin + OAUTH
            ? new Response("Service Unavailable", { status: 503 })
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
    expect(ids.indexOf(ID)).toBe(ids.indexOf(DISCOVERY) + 1);
  });

  it("puts the row right after the failed discovery step", async () => {
    const server = await startOAuth({
      authorizationServerMetadataResponse: { rawBody: "[]" },
    });
    const { result } = await run(server);
    const ids = result.steps.map(({ step }) => step);
    expect(ids.indexOf(ID)).toBe(
      ids.indexOf("request_authorization_server_metadata") + 1
    );
  });
});
