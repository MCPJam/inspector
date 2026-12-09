import { describe, expect, it } from "vitest";
import {
  startFakeOAuthMcpServer,
  startFakePlainMcpServer,
} from "../../../mcpjam-inspector/e2e/fixtures/fake-oauth-mcp-server.js";
import { toConformanceReport } from "../../src/conformance-reporting.js";
import { OAuthConformanceTest } from "../../src/oauth-conformance/runner.js";
import { mintTestCertificate, trustingFetch } from "../support/events-tls.js";

const checkId = "oauth_token_response_no_store";
const callback = "http://127.0.0.1:3333/callback";
// MCP 2025-06-18 and later require an https resource (RFC 9728).
const certificate = mintTestCertificate();

describe.each(["2025-03-26", "2025-06-18", "2025-11-25", "2026-07-28"] as const)(
  "MCP %s",
  (protocolVersion) => {
    it.each([
      { scenario: "P1", header: "no-store", status: "passed" },
      {
        scenario: "P1: in a directive list",
        header: "private, No-Store",
        status: "passed",
      },
      {
        scenario: "F1",
        status: "failed",
        message:
          "The successful token response did not include the Cache-Control: no-store directive.",
      },
      {
        scenario: "F1: without the directive",
        header: 'private, example="cache, no-store, hint"',
        status: "failed",
        message:
          "The successful token response did not include the Cache-Control: no-store directive.",
      },
      {
        scenario: "F1: with a similarly named directive",
        header: "x-no-store, no-store=value",
        status: "failed",
        message:
          "The successful token response did not include the Cache-Control: no-store directive.",
      },
      {
        scenario: "S1",
        plain: true,
        status: "skipped",
        skipReason: "not-applicable",
      },
      {
        scenario: "W1",
        tokenFailure: { error: "invalid_grant" },
        status: "skipped",
        skipReason: "could-not-run",
        message: "No successful OAuth token response was available to check.",
      },
    ] as const)(
      "grades $scenario without making an additional token request",
      async (scenario) => {
        const { status } = scenario;
        const header = "header" in scenario ? scenario.header : undefined;
        const plain = "plain" in scenario && scenario.plain;
        const tokenFailure =
          "tokenFailure" in scenario ? scenario.tokenFailure : undefined;
        const server = await (plain
          ? startFakePlainMcpServer()
          : startFakeOAuthMcpServer({
              tokenResponseHeaders: header
                ? { "Cache-Control": header }
                : undefined,
              tokenFailure,
              https: certificate,
            }));
        try {
          const result = await new OAuthConformanceTest({
            serverUrl: server.serverUrl,
            protocolVersion,
            registrationStrategy: "preregistered",
            client: { preregistered: { clientId: "test-client" } },
            auth: { mode: "headless" },
            redirectUrl: callback,
            oauthConformanceChecks: true,
            allowPrivateNetwork: true,
            fetchFn: plain ? undefined : trustingFetch(certificate),
            readinessIds: [],
            __suppressTelemetry: true,
          }).run();

          const authorizations = server.requests.filter(
            ({ path, query }) =>
              path === "/authorize" && query.redirect_uri === callback
          );
          const exchanges = server.requests.filter(
            ({ path, body }) =>
              path === "/token" &&
              typeof body === "object" &&
              body !== null &&
              "client_id" in body &&
              body.client_id === "test-client" &&
              "redirect_uri" in body &&
              body.redirect_uri === callback
          );
          expect(server.requests[0]).toMatchObject({
            path: "/mcp",
            method: "POST",
          });
          expect(authorizations).toHaveLength(plain ? 0 : 1);
          expect(exchanges).toHaveLength(plain ? 0 : 1);
          if (exchanges[0]) {
            expect(server.requests.indexOf(exchanges[0])).toBeGreaterThan(
              server.requests.indexOf(authorizations[0]!)
            );
            expect(exchanges[0]).toMatchObject({
              method: "POST",
              headers: { "content-type": "application/x-www-form-urlencoded" },
              body: { grant_type: "authorization_code", redirect_uri: callback },
            });
          }

          const rows = result.steps.filter(({ step }) => step === checkId);
          expect(rows).toHaveLength(1);
          expect(rows[0]?.status).toBe(status);
          expect(rows[0]?.skipReason).toBe(
            "skipReason" in scenario ? scenario.skipReason : undefined
          );
          if ("message" in scenario)
            expect(rows[0]?.error?.message).toBe(scenario.message);
          // Always unscored: reported pending once it grades; a skipped row is
          // left out of the pending count.
          const reportCase = toConformanceReport(result).groups[0]?.cases.find(
            ({ id }) => id === checkId
          );
          expect(reportCase?.status).toBe(status);
          expect(reportCase?.pending).toBe(status === "skipped" ? undefined : true);
        } finally {
          await server.close();
        }
      }
    );
  }
);
