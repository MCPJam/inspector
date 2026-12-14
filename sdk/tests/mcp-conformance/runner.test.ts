import {
  CHECK_ERAS,
  MCP_CHECK_IDS,
  MCPConformanceTest,
} from "../../src/mcp-conformance/index.js";
import {
  conformanceProfile,
  CONFORMANCE_CHECKER_VERSION,
} from "../../src/conformance-profile.js";
import { scoreFromProtocolResult } from "../../src/conformance-score.js";
import { startConformanceMockServer } from "../mock-servers/conformance-mcp-server.js";

describe("MCPConformanceTest", () => {
  // The output-schema check is a legacy-era check too, but this mock server's
  // tools declare no outputSchema, so it has nothing to grade here.
  const OUTPUT_SCHEMA_CHECK = "modern-tool-output-schema-conformant";
  const META_PREFIX_CHECK = "meta-key-prefix-format";
  // The progress checks run on every revision, but only with their own tool
  // (`progressProbe`), and this run names none.
  const PROGRESS_CHECKS: ReadonlyArray<keyof typeof CHECK_ERAS> = [
    "progress-values-increase",
    "progress-token-from-active-request",
    "progress-only-while-in-progress",
  ];
  const LOGGING_CAPABILITY_CHECK = "logging-capability-declared";
  const PROMPT_RESOURCE_URI_CHECK = "prompt-embedded-resource-uri-valid";
  const PROMPT_MIME_CHECK = "prompt-embedded-resource-mime-type";
  const PROMPT_CONTENT_CHECK = "prompt-embedded-resource-text-or-blob";
  const PROMPT_IMAGE_CHECK = "prompt-image-data-base64";
  const PROMPT_AUDIO_CHECK = "prompt-audio-data-base64";
  const PROMPT_IMAGE_MIME_CHECK = "prompt-image-mime-type-valid";
  const PROMPT_AUDIO_MIME_CHECK = "prompt-audio-mime-type-valid";
  // The mock accepts every notification, so there is no refusal to grade.
  const NOTIFICATION_REFUSAL_CHECK = "notification-refusal-http-error";
  const appliesToThisServer = (id: keyof typeof CHECK_ERAS) =>
    CHECK_ERAS[id].includes("legacy") &&
    id !== OUTPUT_SCHEMA_CHECK &&
    id !== META_PREFIX_CHECK &&
    id !== "meta-key-prefix-label-edges" &&
    !PROGRESS_CHECKS.includes(id);

  it("passes the full conformance suite against the dedicated mock server", async () => {
    const mockServer = await startConformanceMockServer();

    try {
      const test = new MCPConformanceTest({
        serverUrl: mockServer.url,
        checkTimeout: 10_000,
      });

      const result = await test.run();

      expect(result.passed).toBe(true);
      expect(result.checks).toHaveLength(MCP_CHECK_IDS.length);
      // On a legacy server each applicable check passes unless it needs a
      // probe the fixture does not provide. Modern-only checks are era-skipped.
      for (const check of result.checks) {
        const applies = appliesToThisServer(check.id);
        const expectedStatus =
          applies &&
          check.id !== "meta-key-prefix-label-chars" &&
          check.id !== LOGGING_CAPABILITY_CHECK &&
          check.id !== PROMPT_RESOURCE_URI_CHECK &&
          check.id !== PROMPT_MIME_CHECK &&
          check.id !== PROMPT_CONTENT_CHECK &&
          check.id !== PROMPT_IMAGE_CHECK &&
          check.id !== PROMPT_AUDIO_CHECK &&
          check.id !== PROMPT_IMAGE_MIME_CHECK &&
          check.id !== PROMPT_AUDIO_MIME_CHECK &&
          check.id !== NOTIFICATION_REFUSAL_CHECK
            ? "passed"
            : "skipped";
        expect([check.id, check.status]).toEqual([
          check.id,
          expectedStatus,
        ]);
      }
      expect(
        result.checks.find((check) => check.id === LOGGING_CAPABILITY_CHECK),
      ).toMatchObject({ status: "skipped", skipReason: "could-not-run" });
      expect(
        result.checks.find((check) => check.id === NOTIFICATION_REFUSAL_CHECK),
      ).toMatchObject({ status: "skipped", skipReason: "not-applicable" });
      // The output-schema check runs on this revision, lists the tools, and
      // finds that none declares an outputSchema.
      expect(
        result.checks.find((check) => check.id === OUTPUT_SCHEMA_CHECK),
      ).toMatchObject({ status: "skipped", skipReason: "not-applicable" });
      // The mock sends no prefixed metadata keys.
      for (const id of [META_PREFIX_CHECK, "meta-key-prefix-label-edges"]) {
        expect(result.checks.find((check) => check.id === id)).toMatchObject({
          status: "skipped",
          skipReason: "not-applicable",
        });
      }
      // No progress tool is picked: a setup gap that costs nothing.
      for (const id of PROGRESS_CHECKS) {
        expect(result.checks.find((check) => check.id === id)).toMatchObject({
          status: "skipped",
          skipReason: "could-not-run",
          details: { missingInput: "progressProbe" },
        });
      }
      // No prompt is selected, so the embedded resource URI check is a setup
      // gap: it could not run, but it does not hold the verdict back.
      expect(
        result.checks.find((check) => check.id === PROMPT_RESOURCE_URI_CHECK),
      ).toMatchObject({
        status: "skipped",
        skipReason: "could-not-run",
        details: { missingInput: "promptSelection" },
      });
      for (const id of [
        PROMPT_MIME_CHECK,
        PROMPT_CONTENT_CHECK,
        PROMPT_IMAGE_CHECK,
        PROMPT_AUDIO_CHECK,
        PROMPT_IMAGE_MIME_CHECK,
        PROMPT_AUDIO_MIME_CHECK,
      ]) {
        expect(result.checks.find((check) => check.id === id)).toMatchObject({
          status: "skipped",
          skipReason: "could-not-run",
          details: { missingInput: "promptSelection" },
        });
      }
      // Readiness is advisory only: it never contributes to the verdict.
      expect(
        result.readiness.every((item) => item.severity === "warning"),
      ).toBe(true);
      // The mock's dashboard tool carries a valid _meta.ui key, and its
      // replies are UTF-8.
      expect(result.categorySummary.core.passed).toBe(8);
      // The three era-neutral protocol checks, late cancellation and the
      // invalid version header check pass on this legacy fixture.
      expect(result.categorySummary.protocol.passed).toBe(5);
      expect(result.categorySummary.tools.passed).toBe(2);
      expect(result.categorySummary.prompts.passed).toBe(1);
      // `resources-list`, `resource-uri-valid` and the URI scheme check: the
      // mock lists valid URIs.
      expect(result.categorySummary.resources.passed).toBe(3);
      expect(result.categorySummary.security.passed).toBe(1);
      expect(result.categorySummary.transport.passed).toBe(6);

      // The run stamps which checks remain outside the frozen scoring profile.
      const profile = conformanceProfile("mcp-protocol");
      expect(result.profile).toMatchObject({
        profileId: "mcp-protocol",
        profileVersion: profile.version,
        checkerVersion: CONFORMANCE_CHECKER_VERSION,
        pendingCheckIds: [
          "completions-capability-declared",
          "late-cancellation-tolerated",
          "messages-utf8-encoded",
          "meta-key-prefix-label-chars",
          "modern-missing-client-capabilities-rejected",
          "modern-missing-envelope-status-400",
          "modern-missing-meta-rejected",
          "modern-missing-name-header-status",
          "modern-missing-protocol-version-rejected",
          "modern-no-requests-on-listen-stream",
          "modern-no-server-requests-on-stream",
          "modern-param-header-not-expected-when-absent",
          "modern-server-requests-use-mrtr",
          "notification-refusal-http-error",
          "progress-only-while-in-progress",
          "progress-token-from-active-request",
          "protocol-version-header-invalid-rejected",
        ],
      });
      // The digest is stamped only because the schema pass actually ran.
      expect(result.profile?.schemaDigest).toMatch(/^[0-9a-f]{64}$/);
      const score = scoreFromProtocolResult(result);
      expect(score.pending).toBe(17);
      // The new checks remain pending; checks needing absent probes are
      // nonblocking and do not enter the score.
      const legacyScored = result.checks.filter(
        (check) =>
          appliesToThisServer(check.id) &&
          !result.profile?.pendingCheckIds?.includes(check.id) &&
          check.skipReason !== "could-not-run",
      ).length;
      expect(score.applicable).toBe(legacyScored);
    } finally {
      await mockServer.stop();
    }
  });

  it("skips optional capabilities and accepts tools/prompts without descriptions", async () => {
    const mockServer = await startConformanceMockServer({
      omitLogging: true,
      omitCompletion: true,
      omitToolDescriptions: ["test_simple_text"],
      omitPromptDescriptions: ["test_simple_prompt"],
    });

    try {
      const test = new MCPConformanceTest({
        serverUrl: mockServer.url,
        checkTimeout: 10_000,
        checkIds: [
          "logging-set-level",
          "completion-complete",
          "tools-list",
          "prompts-list",
        ],
      });

      const result = await test.run();
      const statuses = Object.fromEntries(
        result.checks.map((check) => [check.id, check.status]),
      );

      expect(result.passed).toBe(true);
      expect(statuses).toEqual({
        "logging-set-level": "skipped",
        "completion-complete": "skipped",
        "tools-list": "passed",
        "prompts-list": "passed",
      });
    } finally {
      await mockServer.stop();
    }
  });

  it("modern run + connect failure + all-legacy-only selection surfaces a failure, not a pass", async () => {
    // Modern era, but the only selected client check (`ping`) is legacy-only,
    // so it is era-skipped for this run. The server is unreachable, so
    // `withEphemeralClient` throws. Without the connect-failure anchor, every
    // check would be era-skipped and the run would silently report `passed`.
    const test = new MCPConformanceTest({
      serverUrl: "http://127.0.0.1:1/mcp",
      protocolVersion: "2026-07-28",
      checkTimeout: 3_000,
      checkIds: ["ping"],
    });

    const result = await test.run();

    expect(result.passed).toBe(false);

    // Assert the anchor itself, not just "something failed": the connect
    // failure is pinned to the first selected check (`ping`). A bare
    // `failed.length >= 1` would also pass if `ping` had failed for an
    // unrelated reason or a different check failed, masking a missing anchor.
    const ping = result.checks.find((check) => check.id === "ping");
    expect(ping?.status).toBe("failed");
    // And exactly the anchored check failed — no other check masks a missing
    // anchor, and none is left era-skipped-into-a-silent-pass.
    const failed = result.checks.filter((check) => check.status === "failed");
    expect(failed.map((check) => check.id)).toEqual(["ping"]);
  });

  it("treats stateless Streamable HTTP servers as supported transport variants", async () => {
    const mockServer = await startConformanceMockServer({
      statelessTransport: true,
    });

    try {
      const test = new MCPConformanceTest({
        serverUrl: mockServer.url,
        checkTimeout: 10_000,
        checkIds: [
          "server-sse-polling-session",
          "server-sse-streams-functional",
        ],
      });

      const result = await test.run();
      const statuses = Object.fromEntries(
        result.checks.map((check) => [check.id, check.status]),
      );

      expect(result.passed).toBe(true);
      expect(statuses).toEqual({
        "server-sse-polling-session": "skipped",
        "server-sse-streams-functional": "passed",
      });
    } finally {
      await mockServer.stop();
    }
  });
});
