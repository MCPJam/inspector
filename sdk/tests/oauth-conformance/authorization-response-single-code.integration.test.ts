import { OAuthConformanceTest } from "../../src/oauth-conformance/runner.js";
import { toConformanceReport } from "../../src/conformance-reporting.js";
import { isAlwaysUnscoredOAuthStep } from "../../src/conformance-score.js";
import { startOAuthFixture } from "../driver/fixtures/oauth-server.js";

const checkId = "oauth_authorization_response_single_code";
const callback = "http://127.0.0.1:3333/callback";

describe("S091: one code in the OAuth authorization response", () => {
  it.each([
    { test: "P1", response: "one", status: "passed", skipReason: undefined },
    {
      test: "F1",
      response: "duplicate",
      status: "failed",
      skipReason: undefined,
    },
    {
      test: "S1",
      response: "plain",
      status: "skipped",
      skipReason: "not-applicable",
    },
    {
      test: "W1",
      response: "no-redirect",
      status: "skipped",
      skipReason: "could-not-run",
    },
  ] as const)("$test: $response", async ({ response, status, skipReason }) => {
    const fixture = await startOAuthFixture({
      authorizationResponse: response,
    });
    const wire: Array<{
      path: string;
      method: string;
      authorization: string | null;
      redirectUri: string | null;
    }> = [];
    try {
      const result = await new OAuthConformanceTest({
        serverUrl: fixture.url,
        protocolVersion: "2025-03-26",
        registrationStrategy: "preregistered",
        client: { preregistered: { clientId: "test-client" } },
        auth: { mode: "headless" },
        redirectUrl: callback,
        oauthConformanceChecks: true,
        readinessIds: [],
        fetchFn: (url, init) => {
          const target = new URL(String(url));
          wire.push({
            path: target.pathname,
            method: init?.method ?? "GET",
            authorization: new Headers(init?.headers).get("authorization"),
            redirectUri: target.searchParams.get("redirect_uri"),
          });
          return fetch(url, init);
        },
      }).run();
      const checks = result.steps.filter((step) => step.step === checkId);
      expect(checks).toHaveLength(1);
      expect(isAlwaysUnscoredOAuthStep(checkId)).toBe(true);
      expect(checks[0]?.status).toBe(status);
      expect(checks[0]?.skipReason).toBe(skipReason);
      if (response === "duplicate") {
        expect(checks[0]?.error?.message).toBe(
          "The authorization response included the code parameter more than once."
        );
      }
      if (response === "no-redirect") {
        expect(checks[0]?.error?.message).toBe(
          "An earlier step failed, so this check did not run. Fix that step and run again."
        );
      }
      if (response === "plain") {
        expect(checks[0]?.error?.message).toBe(
          "The server did not require sign-in, so there was no authorization callback."
        );
      }
      const report = toConformanceReport(result);
      const reportCase = report.groups[0]?.cases.find(
        (entry) => entry.id === checkId
      );
      expect(reportCase?.status).toBe(status);
      // Always unscored: pending once it grades; a skipped row is left out.
      expect(reportCase?.pending).toBe(status === "skipped" ? undefined : true);
      // Each always-unscored row that graded (S091 among them), plus audit-106.
      expect(report.score?.pending).toBe(
        result.steps.filter(
          (step) =>
            (isAlwaysUnscoredOAuthStep(step.step) &&
              step.status !== "skipped") ||
            step.step === "oauth_token_validated_before_processing"
        ).length
      );
      expect(wire[0]).toMatchObject({
        path: "/mcp",
        method: "POST",
        authorization: null,
      });
      const authorization = wire.filter(
        ({ path, redirectUri }) =>
          path === "/authorize" && redirectUri === callback
      );
      expect(authorization).toEqual(
        response === "plain"
          ? []
          : [
              {
                path: "/authorize",
                method: "GET",
                authorization: null,
                redirectUri: callback,
              },
            ]
      );
      expect(wire.some(({ path }) => path === "/callback")).toBe(false);
      const tokenIndex = wire.findIndex(({ path }) => path === "/token");
      if (response === "one" || response === "duplicate") {
        expect(tokenIndex).toBeGreaterThan(
          wire.findIndex(({ path }) => path === "/authorize")
        );
      } else {
        expect(tokenIndex).toBe(-1);
      }
    } finally {
      await fixture.close();
    }
  });
});
