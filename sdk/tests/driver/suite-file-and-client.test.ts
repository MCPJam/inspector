/**
 * `runSuiteFile` and `EvalSuite.runWithClient` end to end over the driver
 * fixtures: the MRTR server's plain `echo` tool, the scripted LLM reached
 * through the built-in `openai` provider (BYOK) or an MCPJam lease (hosted),
 * and the fake MCPJam backend for identity, payments, leases, the saved
 * client and result uploads. No fetch is mocked, and the online-accounting
 * boundary the unit setup mocks is restored.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
vi.hoisted(() => vi.resetModules());
vi.unmock("../../src/eval-run-start.js");
vi.unmock("../../src/eval-iteration-payment.js");

import { EvalSuite } from "../../src/EvalSuite.js";
import { EvalTest } from "../../src/EvalTest.js";
import { MCPClientManager } from "../../src/mcp-client-manager/index.js";
import {
  renderStructuredRunJUnitXml,
  renderStructuredRunJson,
} from "../../src/structured-reporting.js";
import { SuiteFileRunError } from "../../src/suite-file-run/errors.js";
import { formatLocalEvalRunSummary } from "../../src/suite-file-run/report.js";
import { runSuiteFile } from "../../src/suite-file-run/run-suite-file.js";
import type { RunSuiteFileOptions } from "../../src/suite-file-run/types.js";
import {
  FAKE_MCPJAM_SAVED_CLIENT,
  startFakeMcpjam,
} from "./fixtures/fake-mcpjam.js";
import { startMrtrServer } from "./fixtures/mrtr-server.js";
import { startScriptedLlm } from "./fixtures/scripted-llm.js";

/** One case the scripted model passes, one whose assertion it never meets. */
const SUITE = `schemaVersion: "2"
mode: agentWorkflow
reportingMode: standard
suite:
  id: s_driver_fixture
  name: driver fixture suite
target:
  servers:
    - name: fixture
defaults:
  judge:
    enabled: false
  model: openai/gpt-5-mini
  iterations: 1
  passThreshold: 1
  validity: {}
cases:
  - id: c_echoes
    title: echoes through the fixture server
    steps:
      - id: s1
        kind: prompt
        prompt: Please echo hello
      - id: a1
        kind: assert
        assertion:
          type: toolCalledAtLeastOnce
          toolName: echo
  - id: c_never_echoes
    title: expects an echo the model never makes
    steps:
      - id: s1
        kind: prompt
        prompt: Just say hi
      - id: a1
        kind: assert
        assertion:
          type: toolCalledAtLeastOnce
          toolName: echo
`;

const API_KEY = "sk_test_fixture";
const PROJECT = "proj_fixture";

let llm: Awaited<ReturnType<typeof startScriptedLlm>>;
let mrtr: Awaited<ReturnType<typeof startMrtrServer>>;
let mcpjam: Awaited<ReturnType<typeof startFakeMcpjam>>;

beforeAll(async () => {
  [llm, mrtr] = await Promise.all([
    startScriptedLlm([
      {
        match: "echo",
        toolCalls: [{ name: "echo", arguments: { text: "hello" } }],
        text: "echoed",
      },
      { text: "hi" },
    ]),
    startMrtrServer(),
  ]);
});
afterAll(async () => {
  await Promise.all([llm.close(), mrtr.close()]);
});
beforeEach(async () => {
  mcpjam = await startFakeMcpjam({ modelProxyUrl: llm.baseUrl });
  llm.hits.length = 0;
  // Identity for a run handed no MCPJam connection, as the CLI resolves it.
  vi.stubEnv("MCPJAM_API_KEY", API_KEY);
  vi.stubEnv("MCPJAM_BASE_URL", mcpjam.baseUrl);
  vi.stubEnv("MCPJAM_API_URL", "");
  vi.stubEnv("MCPJAM_PROJECT_ID", "");
  // An acknowledged upload prints its run link.
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await mcpjam.close();
});

const fixtureServer = () => ({
  config: { url: mrtr.url, mcpProtocolVersion: "2026-07-28" as const },
  source: "driver-fixture",
});

/** BYOK through the built-in `openai` provider, pointed at the scripted LLM. */
const byok = (
  extra: Partial<RunSuiteFileOptions> = {}
): RunSuiteFileOptions => ({
  servers: { fixture: fixtureServer() },
  inference: {
    mode: "byok",
    providerKeys: { openai: "sk-openai-fixture" },
    baseUrls: { openai: llm.baseUrl },
  },
  ...extra,
});

describe("runSuiteFile against the fixtures", () => {
  it("passes a BYOK case; MCPJam is asked only to start the run and pay", async () => {
    const result = await runSuiteFile(SUITE, byok({ caseIds: ["c_echoes"] }));

    expect(result).toMatchObject({
      verdict: "passed",
      passed: true,
      termination: "completed",
      complete: true,
    });
    const [only] = result.cases;
    expect(only).toMatchObject({ caseId: "c_echoes", rail: "byok" });
    expect(only?.iterations[0]).toMatchObject({
      status: "completed",
      taskVerdict: "passed",
      toolCalls: [{ toolName: "echo", arguments: { text: "hello" } }],
    });
    // The AI SDK's OpenAI provider speaks the Responses API: one call for
    // the tool, one after its result.
    expect(llm.hits).toEqual([
      { path: "/v1/responses" },
      { path: "/v1/responses" },
    ]);
    expect(mcpjam.calls).toMatchObject({
      startRuns: 1,
      payments: 1,
      runStarts: [{ project: "default" }],
      leases: [],
      reports: [],
      other: [],
    });
  });

  it("fails a case whose assertion can't pass, with a report every renderer takes", async () => {
    const result = await runSuiteFile(
      SUITE,
      byok({ caseIds: ["c_never_echoes"] })
    );

    expect(result.verdict).toBe("failed");
    expect(result.termination).toBe("completed");
    expect(result.decision?.reasons).toEqual(["casePassRateBelowThreshold"]);
    expect(result.cases[0]?.iterations[0]).toMatchObject({
      status: "completed",
      taskVerdict: "failed",
      toolCalls: [],
    });
    expect(renderStructuredRunJson(result.report)).toMatchObject({
      kind: "eval-local-run",
      verdict: "failed",
    });
    const junit = renderStructuredRunJUnitXml(result.report);
    expect(junit).toContain('<testsuites name="eval-local-run"');
    expect(junit).toContain('failures="1"');
    const summary = formatLocalEvalRunSummary(result.report);
    expect(summary).toContain("Local run — FAILED");
    expect(summary).toContain('tool "echo" was never called');
  });

  it("runs on MCPJam-hosted inference through a lease the fake mints and revokes", async () => {
    const result = await runSuiteFile(SUITE, {
      servers: { fixture: fixtureServer() },
      caseIds: ["c_echoes"],
      inference: {
        mode: "mcpjam",
        resolveMcpjam: async () => ({
          baseUrl: mcpjam.baseUrl,
          projectId: PROJECT,
          getAuth: async () => API_KEY,
        }),
      },
    });

    expect(result.verdict).toBe("passed");
    expect(result.cases[0]).toMatchObject({
      rail: "mcpjam",
      effectiveModel: "mcpjam/openai/gpt-5-mini",
    });
    expect(mcpjam.calls).toMatchObject({
      runStarts: [{ project: PROJECT }],
      payments: 1,
      leases: [{ project: PROJECT, model: "openai/gpt-5-mini" }],
      revokes: ["lease_1_run"],
      other: [],
    });
    // The proxy request carries the lease, never a provider key.
    expect(llm.hits).toEqual([
      { path: "/v1/responses", lease: "lease_1" },
      { path: "/v1/responses", lease: "lease_1" },
    ]);
  });

  it("refuses an invalid file with a SuiteFileRunError before anything is sent", async () => {
    const error = await runSuiteFile(
      'schemaVersion: "2"\ncases: nope\n',
      byok()
    ).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(SuiteFileRunError);
    expect(error).toMatchObject({
      code: "SUITE_FILE_INVALID",
      phase: "validation",
      category: "usage",
      details: {
        problems: expect.arrayContaining([
          expect.objectContaining({ pointer: "cases" }),
        ]),
      },
    });
    expect(mcpjam.calls.startRuns).toBe(0);
    expect(llm.hits).toEqual([]);
  });

  it("refuses a BYOK run with no MCPJam credential: every run resolves identity", async () => {
    vi.stubEnv("MCPJAM_API_KEY", "");
    vi.stubEnv("MCPJAM_AUTH_FILE", `/tmp/missing-auth-${crypto.randomUUID()}`);

    await expect(runSuiteFile(SUITE, byok())).rejects.toMatchObject({
      name: "SuiteFileRunError",
      code: "CREDENTIALS_MISSING",
      phase: "setup",
      category: "credentials",
    });
    expect(mcpjam.calls.startRuns).toBe(0);
    expect(llm.hits).toEqual([]);
  });
});

describe("EvalSuite.runWithClient against the fixtures", () => {
  it("runs a suite with the saved client and saves its results to the fake", async () => {
    const manager = new MCPClientManager();
    await manager.connectToServer("fixture", fixtureServer().config);
    const suite = new EvalSuite({ name: "saved client checks" });
    suite.add(
      new EvalTest({
        id: "c_echo",
        name: "echoes",
        test: async (client) =>
          (await client.run("Please echo hello")).hasToolCall("echo"),
      })
    );
    try {
      const result = await suite.runWithClient(
        {
          client: "My client",
          projectId: PROJECT,
          apiKey: API_KEY,
          manager,
          baseUrl: mcpjam.baseUrl,
        },
        { iterations: 2 }
      );

      expect(result.aggregate).toMatchObject({ iterations: 2, successes: 2 });
      expect(suite.getReportingReceipt()).toMatchObject({
        state: "persisted",
        report: { runId: "run_1", result: "passed" },
      });
    } finally {
      await manager.disconnectAllServers();
    }

    expect(mcpjam.calls).toMatchObject({
      clientReads: [{ project: PROJECT, client: "My client" }],
      runStarts: [{ project: PROJECT }],
      payments: 2,
      leases: [{ project: PROJECT, model: "openai/gpt-5-mini" }],
      revokes: ["lease_1_run"],
      other: [],
    });
    const [upload] = mcpjam.calls.reports;
    expect(upload).toMatchObject({
      path: "report",
      project: PROJECT,
      status: 200,
      body: {
        suiteName: "saved client checks",
        selectedClient: {
          id: FAKE_MCPJAM_SAVED_CLIENT.id,
          name: "My client",
          configId: FAKE_MCPJAM_SAVED_CLIENT.configId,
          versionId: FAKE_MCPJAM_SAVED_CLIENT.versionId,
          versionNumber: 3,
        },
        results: [
          { caseId: "c_echo", passed: true, provider: "mcpjam" },
          { caseId: "c_echo", passed: true, provider: "mcpjam" },
        ],
      },
    });
    // Two iterations, each a tool call and an answer, all on the lease.
    expect(llm.hits).toHaveLength(4);
    expect(new Set(llm.hits.map((hit) => hit.lease))).toEqual(
      new Set(["lease_1"])
    );
  });

  it("refuses a saved client the project doesn't have before anything runs", async () => {
    const suite = new EvalSuite({ name: "saved client checks" });
    suite.add(
      new EvalTest({ id: "c_noop", name: "noop", test: async () => true })
    );

    await expect(
      suite.runWithClient(
        {
          client: "Unknown client",
          projectId: PROJECT,
          apiKey: API_KEY,
          manager: new MCPClientManager(),
          baseUrl: mcpjam.baseUrl,
        },
        { iterations: 1 }
      )
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(mcpjam.calls.clientReads).toHaveLength(1);
    expect(mcpjam.calls.startRuns).toBe(0);
  });
});
