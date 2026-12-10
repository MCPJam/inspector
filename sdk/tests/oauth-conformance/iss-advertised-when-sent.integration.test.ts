import {
  startFakeOAuthMcpServer,
  startFakePlainMcpServer,
  type FakeMcpServer,
  type FakeOAuthMcpServerOptions,
} from "../../../mcpjam-inspector/e2e/fixtures/fake-oauth-mcp-server.js";
import { OAuthConformanceTest } from "../../src/oauth-conformance/index.js";
import { toConformanceReport } from "../../src/conformance-reporting.js";
import { isAlwaysUnscoredOAuthStep } from "../../src/conformance-score.js";
import { NEW_OAUTH_CHECK_IDS } from "../../src/conformance-new-check-ids.js";
import {
  MCP_PROTOCOL_VERSIONS,
  type McpProtocolVersion,
} from "../../src/mcp-client-manager/mcp-protocol-version.js";
import { mintTestCertificate, trustingFetch } from "../support/events-tls.js";

const CHECK = "oauth_iss_advertised_when_sent";
const FIELD = "authorization_response_iss_parameter_supported";

type Grade = "Pass" | "Fail" | "Skip" | "Warning";

/** A rubric row: how to set the fake server up, and the 2026-07-28 grade. */
const ROWS: Array<{
  row: string;
  server: FakeOAuthMcpServerOptions | "plain";
  modern: Grade;
  message?: string;
}> = [
  {
    row: "P1: the callback has iss and the metadata says true",
    server: {
      authorizationResponseIss: true,
      authorizationServerMetadata: { [FIELD]: true },
    },
    modern: "Pass",
  },
  {
    row: "F1: the callback has iss and the metadata has no field",
    server: { authorizationResponseIss: true },
    modern: "Fail",
    message: `The authorization response had iss, but the authorization server metadata has no ${FIELD}. Set it to true.`,
  },
  {
    row: "F1: the callback has iss and the metadata says false",
    server: {
      authorizationResponseIss: true,
      authorizationServerMetadata: { [FIELD]: false },
    },
    modern: "Fail",
    message: `The authorization response had iss, but the authorization server metadata sets ${FIELD} to false. Set it to true.`,
  },
  {
    row: "S1: the callback has no iss",
    server: {},
    modern: "Skip",
    message:
      "The authorization response had no iss, so this rule does not apply.",
  },
  {
    row: "S1: the server does not ask for OAuth",
    server: "plain",
    modern: "Skip",
    message: "The MCP server does not use OAuth.",
  },
  {
    row: "W1: the authorize page never redirects back",
    server: { authorizeFailure: "no-redirect" },
    modern: "Warning",
    message:
      "Sign-in did not get back to the callback, so there was no authorization response to read. Fix the failed step and run again.",
  },
  // An error callback fails sign-in, but it is still an authorization
  // response, so its iss is graded like any other.
  {
    row: "P1: an error callback has iss and the metadata says true",
    server: {
      authorizeFailure: "error-redirect",
      authorizationResponseIss: true,
      authorizationServerMetadata: { [FIELD]: true },
    },
    modern: "Pass",
  },
  {
    row: "F1: an error callback has iss and the metadata has no field",
    server: {
      authorizeFailure: "error-redirect",
      authorizationResponseIss: true,
    },
    modern: "Fail",
    message: `The authorization response had iss, but the authorization server metadata has no ${FIELD}. Set it to true.`,
  },
  {
    row: "F1: an error callback has iss and the metadata says false",
    server: {
      authorizeFailure: "error-redirect",
      authorizationResponseIss: true,
      authorizationServerMetadata: { [FIELD]: false },
    },
    modern: "Fail",
    message: `The authorization response had iss, but the authorization server metadata sets ${FIELD} to false. Set it to true.`,
  },
  {
    row: "S1: an error callback has no iss",
    server: { authorizeFailure: "error-redirect" },
    modern: "Skip",
    message:
      "The authorization response had no iss, so this rule does not apply.",
  },
];

// The OAuth fake runs over TLS: from 2025-06-18 on, sign-in stops at an
// http: resource (RFC 9728) before it reaches the authorize page.
const certificate = mintTestCertificate();
const fetchFn = trustingFetch(certificate);

const startServer = (
  server: FakeOAuthMcpServerOptions | "plain",
  protocolVersion: McpProtocolVersion
): Promise<FakeMcpServer> =>
  server === "plain"
    ? startFakePlainMcpServer(protocolVersion)
    : startFakeOAuthMcpServer({
        ...server,
        protocolVersion,
        https: certificate,
      });

async function run(
  server: FakeMcpServer,
  protocolVersion: McpProtocolVersion,
  newChecks = true
) {
  try {
    return await new OAuthConformanceTest({
      serverUrl: server.serverUrl,
      protocolVersion,
      registrationStrategy: "dcr",
      auth: { mode: "headless" },
      verification: { profile: { enabled: false } },
      oauthConformanceChecks: true,
      readinessIds: [],
      fetchFn,
      ...(newChecks ? { __newChecks: true } : {}),
    }).run();
  } finally {
    await server.close();
  }
}

function gradeOf(step: { status: string; skipReason?: string } | undefined) {
  if (!step) return "no step";
  if (step.status === "passed") return "Pass";
  if (step.status === "failed") return "Fail";
  return step.skipReason === "could-not-run" ? "Warning" : "Skip";
}

describe("S306: iss in the authorization response is advertised in metadata", () => {
  it("is behind the conformance-new-checks flag and unscored", () => {
    expect(NEW_OAUTH_CHECK_IDS).toContain(CHECK);
    expect(isAlwaysUnscoredOAuthStep(CHECK)).toBe(true);
  });

  describe.each(MCP_PROTOCOL_VERSIONS)("%s", (protocolVersion) => {
    const isModern = protocolVersion === "2026-07-28";

    it.each(ROWS)("$row", async ({ server, modern, message }) => {
      const fake = await startServer(server, protocolVersion);
      const result = await run(fake, protocolVersion);
      const trace = result.steps
        .map(
          ({ step, status, error }) =>
            `${step}: ${status}${error ? ` (${error.message})` : ""}`
        )
        .join("\n");

      const steps = result.steps.filter(({ step }) => step === CHECK);
      expect(steps, trace).toHaveLength(1);
      // The rule starts in 2026-07-28: every row skips before it.
      expect(gradeOf(steps[0]), trace).toBe(isModern ? modern : "Skip");
      expect(steps[0]?.error?.message).toBe(
        isModern ? message : "This rule starts with MCP 2026-07-28."
      );
      // The check reads what the run already has and sends nothing.
      expect(steps[0]?.httpAttempts).toEqual([]);

      const authorize = fake.requests.filter(
        ({ path }) => path === "/authorize"
      );
      const token = fake.requests.filter(({ path }) => path === "/token");
      if (server === "plain") {
        expect(authorize).toEqual([]);
      } else if (server.authorizeFailure) {
        expect(authorize.length, trace).toBeGreaterThan(0);
        expect(token).toEqual([]);
        // Grading the callback never rescues the sign-in.
        const signIn = result.steps.find(
          ({ step }) => step === "received_authorization_code"
        );
        expect(signIn?.status, trace).toBe("failed");
        if (server.authorizeFailure === "error-redirect") {
          expect(signIn?.error?.message).toBe(
            "Authorization server redirected to the callback URL without a code parameter"
          );
        }
      } else {
        // Sign-in went through: the row is about the callback, not a
        // sign-in that stopped early.
        expect(token.length, trace).toBeGreaterThan(0);
      }

      // Unscored: a graded row is pending and never changes the score.
      const reported = toConformanceReport(result).groups[0]?.cases.find(
        ({ id }) => id === CHECK
      );
      const graded = isModern && (modern === "Pass" || modern === "Fail");
      expect(reported?.pending).toBe(graded ? true : undefined);
    });

    it("leaves no step when the flag is off", async () => {
      const fake = await startServer(
        { authorizationResponseIss: true },
        protocolVersion
      );
      const result = await run(fake, protocolVersion, false);
      expect(result.steps.some(({ step }) => step === CHECK)).toBe(false);
      expect(
        toConformanceReport(result).groups.flatMap(({ cases }) =>
          cases.filter(({ id }) => id === CHECK)
        )
      ).toEqual([]);
    });
  });

  it("grades the callback even when its iss is not the metadata issuer", async () => {
    // 2026-07-28 stops sign-in on a mismatched iss; the callback was still
    // seen, so the metadata rule can be graded.
    const fake = await startFakeOAuthMcpServer({
      protocolVersion: "2026-07-28",
      https: certificate,
    });
    try {
      const result = await new OAuthConformanceTest(
        {
          serverUrl: fake.serverUrl,
          protocolVersion: "2026-07-28",
          registrationStrategy: "dcr",
          auth: { mode: "headless" },
          verification: { profile: { enabled: false } },
          oauthConformanceChecks: true,
          readinessIds: [],
          fetchFn,
          __newChecks: true,
        },
        {
          completeHeadlessAuthorization: async () => ({
            code: "code",
            iss: "https://other.example",
          }),
        }
      ).run();
      expect(
        result.steps.find(({ step }) => step === "received_authorization_code")
          ?.status
      ).toBe("failed");
      expect(gradeOf(result.steps.find(({ step }) => step === CHECK))).toBe(
        "Fail"
      );
    } finally {
      await fake.close();
    }
  });
});
