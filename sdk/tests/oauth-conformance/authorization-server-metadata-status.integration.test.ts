import { afterEach, describe, expect, it } from "vitest";
import {
  startFakeOAuthMcpServer,
  startFakePlainMcpServer,
  type FakeMcpServer,
  type FakeOAuthMcpServerOptions,
} from "../../../mcpjam-inspector/e2e/fixtures/fake-oauth-mcp-server.js";
import { toConformanceReport } from "../../src/conformance-reporting.js";
import { isAlwaysUnscoredOAuthStep } from "../../src/conformance-score.js";
import { OAuthConformanceTest } from "../../src/oauth-conformance/runner.js";
import type { OAuthConformanceConfig } from "../../src/oauth-conformance/types.js";
import { mintTestCertificate, trustingFetch } from "../support/events-tls.js";

const ID = "oauth_as_metadata_status";
const OAUTH = "/.well-known/oauth-authorization-server";
const OIDC = "/.well-known/openid-configuration";
const PRM = "/.well-known/oauth-protected-resource/mcp";
const tls = mintTestCertificate();
const fetchMetadata = trustingFetch(tls);
const active: FakeMcpServer[] = [];

function startOAuth(options?: FakeOAuthMcpServerOptions) {
  return startFakeOAuthMcpServer({ ...options, https: tls });
}

afterEach(async () => {
  await Promise.all(active.splice(0).map((server) => server.close()));
});

async function run(
  server: FakeMcpServer,
  protocolVersion: OAuthConformanceConfig["protocolVersion"] = "2025-11-25",
  fetchFn?: typeof fetch
) {
  active.push(server);
  const result = await new OAuthConformanceTest({
    serverUrl: server.serverUrl,
    protocolVersion,
    registrationStrategy: "dcr",
    auth: { mode: "headless" },
    oauthConformanceChecks: true,
    __suppressTelemetry: true,
    fetchFn:
      fetchFn ?? (server.origin.startsWith("https:") ? fetchMetadata : fetch),
  }).run();
  return { result, row: result.steps.find((step) => step.step === ID) };
}

function expectDiscovery(server: FakeMcpServer, paths: string[]) {
  expect(
    server.requests.filter(({ path }) => path === OAUTH || path === OIDC)
  ).toEqual(
    paths.map((path) =>
      expect.objectContaining({
        method: "GET",
        path,
        authorization: undefined,
      })
    )
  );
  if (paths.length) {
    expect(server.requests.findIndex(({ path }) => path === PRM)).toBeLessThan(
      server.requests.findIndex(({ path }) => path === paths[0])
    );
  }
}

describe("oauth_as_metadata_status", () => {
  it("P1: passes on HTTP 200 without refetching authorization server metadata", async () => {
    const server = await startOAuth();
    const { row } = await run(server);
    expect(row).toMatchObject({
      status: "passed",
      http: { response: { status: 200 } },
    });
    expectDiscovery(server, [OAUTH]);
  });

  it("F1: fails alongside discovery when every metadata URL answers HTTP 404", async () => {
    const server = await startOAuth({
      authorizationServerMetadataResponse: { status: 404 },
    });
    const { row, result } = await run(server);
    expect(row).toMatchObject({
      status: "failed",
      error: {
        message:
          "All authorization server metadata URLs returned HTTP 404. Serve metadata with HTTP 200 at a supported discovery URL.",
      },
    });
    expect(
      result.steps
        .filter(({ status }) => status === "failed")
        .map(({ step }) => step)
    ).toEqual(["request_authorization_server_metadata", ID]);
    expectDiscovery(server, [OAUTH, OIDC]);
  });

  it("keeps a blocked discovery failed when S098 is unscored", async () => {
    const server = await startOAuth({
      authorizationServerMetadataResponse: { status: 404 },
    });
    const { result } = await run(server);
    const report = toConformanceReport(result, {
      oauthUnscoredCheckIds: [ID],
    });
    expect(report.outcome).toBe("failed");
  });

  it("lands unscored: a Fail is pending and changes neither the score nor the outcome", async () => {
    expect(isAlwaysUnscoredOAuthStep(ID)).toBe(true);
    const failing = await run(
      await startOAuth({ authorizationServerMetadataResponse: { status: 201 } })
    );
    const baseline = await run(await startOAuth());
    expect(failing.row?.status).toBe("failed");
    expect(baseline.row?.status).toBe("passed");
    expect(failing.result.outcome).toBe(baseline.result.outcome);
    const report = toConformanceReport(failing.result);
    const baselineReport = toConformanceReport(baseline.result);
    expect(report.outcome).toBe(baselineReport.outcome);
    // Pending counts can differ: S099 (content type) skips on a 201, so it is
    // pending only in the baseline. Count each run's own pending rows.
    const pendingRows = (result: typeof failing.result) =>
      result.steps.filter(
        ({ step, status }) =>
          (isAlwaysUnscoredOAuthStep(step) && status !== "skipped") ||
          step === "oauth_token_validated_before_processing"
      ).length;
    expect(report.score).toMatchObject({
      passed: baselineReport.score?.passed,
      failed: baselineReport.score?.failed,
      pending: pendingRows(failing.result),
    });
    expect(baselineReport.score?.pending).toBe(pendingRows(baseline.result));
    for (const entry of [report, baselineReport]) {
      expect(
        entry.groups
          .flatMap((group) => group.cases)
          .find((check) => check.id === ID)?.pending
      ).toBe(true);
    }
  });

  it("does not pass for an HTTP 200 JSON error without an issuer", async () => {
    const server = await startOAuth();
    const { result, row } = await run(server, "2025-11-25", (input, init) =>
      String(input) === server.origin + OAUTH
        ? Promise.resolve(Response.json({ error: "server_error" }))
        : fetchMetadata(input, init)
    );
    expect(result.outcome).toBe("failed");
    expect(row).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
      http: { response: { status: 200 } },
    });
  });

  it("S1: skips a plain MCP server without looking up authorization server metadata", async () => {
    const server = await startFakePlainMcpServer();
    const { row } = await run(server);
    expect(row).toMatchObject({
      status: "skipped",
      skipReason: "not-applicable",
    });
    expectDiscovery(server, []);
  });

  it("skips on 2025-03-26 even when metadata returns 200", async () => {
    const { row } = await run(await startOAuth(), "2025-03-26");
    expect(row).toMatchObject({
      status: "skipped",
      skipReason: "not-applicable",
    });
  });

  it("passes when OpenID Connect discovery answers HTTP 200 after an OAuth 404", async () => {
    const server = await startOAuth({
      authorizationServerMetadataResponse: { status: 404, oidcStatus: 200 },
    });
    const { row } = await run(server);
    expect(row).toMatchObject({
      status: "passed",
      http: { response: { status: 200 } },
    });
    expectDiscovery(server, [OAUTH, OIDC]);
  });

  it("fails when the metadata document is sent with HTTP 201", async () => {
    const server = await startOAuth({
      authorizationServerMetadataResponse: { status: 201 },
    });
    const { row } = await run(server);
    expect(row).toMatchObject({
      status: "failed",
      error: {
        message:
          "The authorization server returned its metadata with HTTP 201. Return HTTP 200 instead.",
      },
    });
    expectDiscovery(server, [OAUTH]);
  });

  it("warns when a gateway response leaves discovery inconclusive", async () => {
    const server = await startOAuth({
      authorizationServerMetadataResponse: { status: 502, oidcStatus: 404 },
    });
    const { row } = await run(server);
    expect(row).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
      error: {
        message:
          "Could not verify the authorization server metadata status. Check the discovery responses and try again.",
      },
    });
    expectDiscovery(server, [OAUTH, OIDC]);
  });

  it("warns when metadata transport times out instead of returning a status", async () => {
    const server = await startOAuth({
      authorizationServerMetadataResponse: { status: 404 },
    });
    const { row } = await run(server, "2025-11-25", (input, init) => {
      if (String(input) === server.origin + OAUTH) {
        return Promise.reject(new DOMException("Timed out", "AbortError"));
      }
      return fetchMetadata(input, init);
    });
    expect(row).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
      httpAttempts: [
        { error: { message: expect.stringContaining("Step timed out") } },
        { response: { status: 404 } },
      ],
    });
    expectDiscovery(server, [OIDC]);
  });
});
