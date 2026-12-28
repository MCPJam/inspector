import { canonicalDigest } from "@mcpjam/sdk/contract";
import { captureToolSnapshotForEvalAuthoring } from "../route-helpers.js";
import { getFunctionName } from "convex/server";
import { ConvexHttpClient } from "convex/browser";
import { ConvexError } from "convex/values";
import { describe, expect, it, vi } from "vitest";
import type { ModelMessage } from "ai";
import { managerAccountsAtRun } from "../../../utils/mcp-connections.js";
import { serveMock } from "../../mock/route.js";
import { dialMock, resolvedMock } from "../../mock/__tests__/helpers.js";
import { logger } from "../../../utils/logger";
import { bearerNow, followBearer, startRefreshingBearer } from "../../../utils/run-bearer.js";
import * as scriptedJourney from "../scripted-journey-launch.js";
import {
  createSuiteRunRecorder,
  startSuiteRunWithRecorder,
} from "../recorder.js";

function connectMock() {
  return dialMock((request) =>
    serveMock(
      request,
      "mock",
      {
        kind: "in-process",
        grant: "fixture-grant",
        caller: { authMethod: "authkit_jwt", workosUserId: "member" },
        bearerToken: "fixture-bearer",
        projectId: "proj1",
        profile: { timeoutMs: 5_000 },
      },
      { resolve: async () => resolvedMock({ mockId: "mock" }) },
    ),
  );
}

describe("startSuiteRunWithRecorder", () => {
  it("sends the unauthenticated round mock's empty account row to the experiment writer", async () => {
    const manager = await connectMock();
    const client = new ConvexHttpClient("https://experiment.test");
    const request = {
      version: 1 as const,
      requestKey: "unchanged",
      climbId: "climb",
      baselineRunId: "original",
      parentRunId: "original",
      mockServerId: "mock",
      mockVersion: 1,
      kind: "baseline" as const,
      summary: "Unchanged reference mock",
      removals: [],
    };
    const member = new ConvexHttpClient("https://member.test");
    const mutation = vi.spyOn(member, "mutation").mockResolvedValue({
      runId: "round",
      testCases: [],
      experimentOrigin: { ...request, serverId: "real" },
    });
    vi.spyOn(client, "action").mockResolvedValue(undefined);
    try {
      await startSuiteRunWithRecorder({
        convexClient: client,
        suiteId: "suite",
        accountsAtRun: managerAccountsAtRun(manager),
        experiment: {
          admissionClient: member,
          request,
          serverId: "real",
          register: async () => ({ number: 0, ownsExecution: true }),
        },
      });
      const [fn, args] = mutation.mock.calls[0]!;
      expect(getFunctionName(fn)).toBe("testSuites:startExperimentRun");
      expect(args).toMatchObject({
        launch: { accountsAtRun: [{ serverId: "mock", connectionIds: [] }] },
      });
    } finally {
      await manager.disconnectAllServers();
    }
  });

  it("admits trace evidence for a mixed ordinary cell, not legacy or duplicate starts", async () => {
    const client = new ConvexHttpClient("https://admission.test");
    const start = vi
      .spyOn(client, "mutation")
      .mockResolvedValue({ runId: "run", testCases: [] });
    vi.spyOn(client, "action").mockResolvedValue(undefined);
    vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "synthetic-test-service");
    const manager = await connectMock();
    const args = { convexClient: client, suiteId: "suite" };
    const benchmark = {
      subject: "member",
      admissionClient: client,
      binding: { run: null, bearer: () => "" },
      cellIndex: 1,
      review: {
        request: { suiteId: "suite", projectId: "project", repetitions: 1 },
        requestKey: "test",
        allowanceId: "budget",
        planHash: "plan",
        inputHash: "input",
        pins: [
          { testCaseId: "journey", evalScenarioRevisionId: "revision" },
          { testCaseId: "ordinary" },
        ],
      },
    };
    try {
      expect(
        (await startSuiteRunWithRecorder(args)).recorder.reviewedBenchmarkCell,
      ).toBeUndefined();
      const discovery = await captureToolSnapshotForEvalAuthoring(manager, ["mock"]);
      expect(discovery.toolSnapshot.servers[0]?.initialize?.serverInfo?.version).toBeTruthy();
      const { recorder } = await startSuiteRunWithRecorder({
        ...args,
        ...discovery,
        benchmark,
      });
      const sent = start.mock.calls[1]![1]!;
      expect(sent.benchmarkProof.discoveryHash).toBe(canonicalDigest({
        toolSnapshot: sent.toolSnapshot,
        toolSnapshotDebug: sent.toolSnapshotDebug,
      }));
      expect(recorder.reviewedBenchmarkCell).toBe(true);
      expect(recorder.benchmarkJourney).toBeUndefined();
      const worker = new ConvexHttpClient("https://worker.test");
      vi.spyOn(worker, "action").mockResolvedValue(undefined);
      const journey = await startSuiteRunWithRecorder({
        ...args,
        ...discovery,
        convexClient: worker,
        benchmark: { ...benchmark, cellIndex: 0 },
        scenarioSelection: { runner: "scripted-v1", pins: [{ testCaseId: "journey", evalScenarioRevisionId: "revision" }] },
      });
      expect(start).toHaveBeenCalledTimes(3);
      expect(journey.recorder.benchmarkJourney?.dispatchClient).toBe(worker);
      const failure = new Error("final preview verification failed");
      const verifyCompletion = vi.fn().mockRejectedValue(failure);
      const preview = await startSuiteRunWithRecorder({
        ...args,
        ...discovery,
        benchmark: {
          ...benchmark,
          preview: {
            kind: "preview",
            serverId: "mock",
            buildId: "v1",
            catalogHash: "a".repeat(64),
          },
          verifyCompletion,
        },
      });
      await expect(preview.recorder.finalize({ status: "completed" })).rejects.toBe(failure);
      expect(verifyCompletion).toHaveBeenCalledOnce();
      expect(start.mock.calls.at(-1)?.[1]).toMatchObject({
        runId: "run",
        status: "failed",
        notes: "Check the approved preview build and read-only tools before retrying.",
      });
      start.mockResolvedValueOnce({
        runId: "run",
        testCases: [],
        deduped: true,
      });
      expect(
        (await startSuiteRunWithRecorder({ ...args, benchmark })).recorder
          .reviewedBenchmarkCell,
      ).toBeUndefined();
    } finally {
      vi.unstubAllEnvs();
      await manager.disconnectAllServers();
    }
  });

  it("uses the original member credential for Journey admission after worker renewal", async () => {
    const admissionClient = new ConvexHttpClient("https://admission.test");
    admissionClient.setAuth("member-bearer");
    const worker = new ConvexHttpClient("https://worker.test");
    const workerAuth = vi.spyOn(worker, "setAuth");
    const renewal = startRefreshingBearer({
      initial: "member-bearer",
      refresh: async () => "delegated-worker-bearer",
    });
    followBearer(renewal, (token) => worker.setAuth(token));
    const renewed = new Promise<void>((resolve) => renewal.onRenew(() => resolve()));
    const sign = vi.spyOn(scriptedJourney, "signJourneyLaunch").mockReturnValue({
      mockVersion: 1, expiresAt: 1000, signature: "test-proof",
    });
    const admitted = vi.spyOn(admissionClient, "mutation").mockResolvedValue({
      runId: "run", testCases: [], journeyMockRun: { runId: "scope", epoch: 1, version: 1 },
      configSnapshot: { defaultPredicates: [] },
    });
    const reserve = vi.spyOn(worker, "action").mockResolvedValue(undefined);
    const workerMutation = vi.spyOn(worker, "mutation").mockRejectedValue(new Error("Delegated admission is forbidden"));
    const binding = { run: null, bearer: () => bearerNow(renewal) };
    try {
      await renewed;
      await startSuiteRunWithRecorder({
        convexClient: worker,
        suiteId: "suite",
        scenarioSelection: { runner: "scripted-v1", pins: [{ testCaseId: "case", evalScenarioRevisionId: "revision" }] },
        journey: { subject: "member", mockVersion: 1, admissionClient, binding },
      });
      expect(workerAuth).toHaveBeenLastCalledWith("delegated-worker-bearer");
      expect(admitted).toHaveBeenCalledExactlyOnceWith("testSuites:startTestSuiteRun", expect.objectContaining({
        scenarioSelection: { runner: "scripted-v1", pins: [{ testCaseId: "case", evalScenarioRevisionId: "revision" }] },
      }));
      expect(workerMutation).not.toHaveBeenCalled();
      expect(reserve).toHaveBeenCalledExactlyOnceWith("testSuites:startSuiteRunIterations", { runId: "run" });
      expect(binding.run).toMatchObject({ runId: "scope", epoch: 1 });
    } finally {
      renewal.stop();
      sign.mockRestore();
    }
  });

  it("takes matching rules and the execution decision from the stored response on retry", async () => {
    const client = new ConvexHttpClient("https://replay.test");
    const matchOptions = { argumentMatching: "exact" };
    const response = {
      runId: "match-run",
      useResolvedMatchOptions: true,
      configSnapshot: { defaultPredicates: [] },
      testCases: [{
        title: "Echo",
        query: "Echo the fixture",
        models: [{ model: "test-model", provider: "openai" }],
        matchOptions,
      }],
    };
    vi.spyOn(client, "mutation")
      .mockResolvedValueOnce(response)
      .mockResolvedValueOnce({ ...response, deduped: true });
    const startIterations = vi.spyOn(client, "action").mockResolvedValue(undefined);
    const launch = (argumentMatching: "exact" | "partial") => startSuiteRunWithRecorder({
      convexClient: client,
      suiteId: "suite",
      idempotencyKey: "match-fixture",
      matchOptionsOverride: { argumentMatching },
    });
    const first = await launch("exact");
    const retry = await launch("partial");
    expect(first.config.tests).toMatchObject([{ matchOptions, useResolvedMatchOptions: true }]);
    expect(retry.config.tests).toEqual(first.config.tests);
    expect(retry.deduped).toBe(true);
    expect(startIterations).toHaveBeenCalledOnce();
  });

  it("registers a pinned experiment before reserving usage, without generic fallback", async () => {
    const client = new ConvexHttpClient("https://experiment.test");
    const request = {
      version: 1 as const, requestKey: "key", climbId: "c", parentRunId: "parent", baselineRunId: "original",
      mockServerId: "mock", mockVersion: 2, summary: "Remove lookup", kind: "change" as const,
      removals: [{kind: "tool" as const, name: "lookup"}],
    };
    const register = vi.fn().mockRejectedValue(new Error("Registration refused"));
    const mutation = vi.spyOn(client, "mutation").mockResolvedValue({
      runId: "r", testCases: [], experimentOrigin: { ...request, serverId: "real" },
    });
    const action = vi.spyOn(client, "action");
    const start = () => startSuiteRunWithRecorder({ convexClient: client, suiteId: "s", experiment: { request, register, serverId: "real" } });
    await expect(start()).rejects.toThrow("Registration refused");
    expect(getFunctionName(mutation.mock.calls[0][0])).toBe("testSuites:startExperimentRun");
    expect(mutation.mock.calls[0][1]).toMatchObject({ launch: { suiteId: "s" }, experiment: request });
    expect(register).toHaveBeenCalledWith("r");
    mutation.mockResolvedValueOnce({ runId: "r", testCases: [] });
    await expect(start()).rejects.toThrow("pinned mock");
    expect(register).toHaveBeenCalledTimes(1);
    mutation.mockResolvedValueOnce({
      runId: "r", testCases: [], deduped: true, status: "running",
      experimentOrigin: { ...request, serverId: "real" },
    });
    register.mockResolvedValueOnce({ number: 1, ownsExecution: false });
    await expect(start()).resolves.toMatchObject({ deduped: true, recorder: { experiment: { number: 1 } } });
    expect(register).toHaveBeenCalledTimes(2);
    expect(mutation).toHaveBeenCalledTimes(3);
    expect(action).not.toHaveBeenCalled();
  });

  it("recovers a lost writer response and lets only the winning registration reserve", async () => {
    const client = new ConvexHttpClient("https://experiment.test");
    const request = {
      version: 1 as const, requestKey: "key", climbId: "c", parentRunId: "source", baselineRunId: "source",
      mockServerId: "mock", mockVersion: 1, summary: "Unchanged", kind: "baseline" as const, removals: [],
    };
    const response = {
      runId: "r", testCases: [], configSnapshot: { defaultPredicates: [] }, status: "running",
      experimentOrigin: { ...request, serverId: "real" },
    };
    const mutation = vi.spyOn(client, "mutation")
      .mockRejectedValueOnce(new Error("Writer reply lost"))
      .mockResolvedValueOnce({ ...response, deduped: true })
      .mockResolvedValueOnce({ ...response, deduped: false });
    const action = vi.spyOn(client, "action").mockResolvedValue(undefined);
    const query = vi.spyOn(client, "query").mockResolvedValue({
      configSnapshot: {
        environment: {
          serverBindings: [{ projectServerId: "real", serverName: "Original name" }],
        },
      },
    });
    const register = vi.fn()
      .mockResolvedValueOnce({ number: 0, ownsExecution: true })
      .mockResolvedValueOnce({ number: 0, ownsExecution: false });
    const start = () => startSuiteRunWithRecorder({
      convexClient: client, suiteId: "suite", experiment: { request, register, serverId: "real" },
    });
    await expect(start()).rejects.toThrow("Writer reply lost");
    const results = await Promise.all([start(), start()]);
    expect(results.map(r => r.deduped)).toEqual([false, true]);
    expect(results.map(r => r.recorder.climbServerInstructionLabel)).toEqual([
      { serverId: "mock", label: "Original name" },
      undefined,
    ]);
    expect(query).toHaveBeenCalledOnce();
    expect(getFunctionName(query.mock.calls[0][0])).toBe("testSuites:getTestSuiteRun");
    expect(query.mock.calls[0][1]).toEqual({ runId: "source" });
    expect(action).toHaveBeenCalledExactlyOnceWith("testSuites:startSuiteRunIterations", { runId: "r" });
    expect(register.mock.invocationCallOrder[0]).toBeLessThan(action.mock.invocationCallOrder[0]);
    expect(mutation.mock.calls.map(([fn]) => getFunctionName(fn)))
      .toEqual(Array(3).fill("testSuites:startExperimentRun"));
    mutation.mockResolvedValueOnce({ ...response, experimentOrigin: {
      ...response.experimentOrigin, removals: [{ kind: "tool", name: "other" }],
    } });
    await expect(start()).rejects.toThrow("pinned mock");
    mutation.mockResolvedValueOnce(response);
    register.mockResolvedValueOnce({ number: 0 });
    await expect(start()).rejects.toThrow("did not confirm");
    expect(action).toHaveBeenCalledOnce();
  });

  it.each(["pending", "running", "grading", "completed"])("does not prepare iterations again for a replay in %s", async (status) => {
    const client = new ConvexHttpClient("https://replay.test");
    const mutation = vi.spyOn(client, "mutation").mockResolvedValue({ runId: "existing-run", testCases: [], deduped: true, status });
    const action = vi.spyOn(client, "action").mockRejectedValue(new Error("A replay must not reserve usage or finalize the run"));
    const result = await startSuiteRunWithRecorder({ convexClient: client, suiteId: "suite-1", idempotencyKey: "same-key" });
    expect(result).toMatchObject({ runId: "existing-run", deduped: true, status });
    expect(mutation).toHaveBeenCalledTimes(1);
    expect(action).not.toHaveBeenCalled();
  });
  it("forwards the GitHub server replacement and omits undefined overrides", async () => {
    const action = vi.fn().mockResolvedValue(undefined);
    const mutation = vi
      .fn()
      .mockResolvedValue({ runId: "run-1", testCases: [] });
    const githubCheckServerOverride = [
      { serverName: "gh-check-trigger-1", projectServerId: "server-1" },
    ];

    await startSuiteRunWithRecorder({
      convexClient: { mutation, action } as any,
      suiteId: "suite-1",
      source: "github_check",
      githubCheckServerOverride,
    });
    expect(mutation.mock.calls[0][1]).toMatchObject({
      source: "github_check",
      githubCheckServerOverride,
    });
    expect(mutation.mock.calls[0][1]).not.toHaveProperty("environmentOverride");

    mutation.mockClear();
    await startSuiteRunWithRecorder({
      convexClient: { mutation, action } as any,
      suiteId: "suite-1",
    });
    expect(mutation.mock.calls[0][1]).not.toHaveProperty(
      "githubCheckServerOverride",
    );
  });

  it("forwards the run's accounts, and starts without them on a backend that predates them", async () => {
    const action = vi.fn().mockResolvedValue(undefined);
    const accountsAtRun = [{ serverId: "asana", connectionIds: ["dummy"] }];
    const mutation = vi
      .fn()
      .mockRejectedValueOnce(
        new Error(
          "ArgumentValidationError: Object contains extra field `accountsAtRun` that is not in the validator.",
        ),
      )
      .mockResolvedValue({ runId: "run-1", testCases: [] });

    await startSuiteRunWithRecorder({
      convexClient: { mutation, action } as any,
      suiteId: "suite-1",
      accountsAtRun,
    });

    expect(mutation).toHaveBeenCalledTimes(2);
    expect(mutation.mock.calls[0][1]).toMatchObject({ accountsAtRun });
    expect(mutation.mock.calls[1][1]).not.toHaveProperty("accountsAtRun");
  });

  it("forwards per-run import approvals, and omits the key when there are none", async () => {
    // The mutation args are RECONSTRUCTED field by field in this function, so
    // a field nobody names here never reaches Convex — and an approval that
    // never arrives surfaces to the caller as the backend refusing a run they
    // did approve. Asserting the exact args is the only thing that catches it.
    const action = vi.fn().mockResolvedValue(undefined);
    const mutation = vi
      .fn()
      .mockResolvedValue({ runId: "run-1", testCases: [] });
    const convexClient = { mutation, action } as any;
    const importApprovals = [
      { testCaseId: "tc-1", reason: "Reviewed against the upstream rubric." },
    ];

    await startSuiteRunWithRecorder({
      convexClient,
      suiteId: "suite-1",
      serverIds: ["alpha"],
      importApprovals,
    });
    expect(mutation.mock.calls[0][1]).toMatchObject({ importApprovals });

    mutation.mockClear();
    await startSuiteRunWithRecorder({
      convexClient,
      suiteId: "suite-1",
      serverIds: ["alpha"],
    });
    // Absent rather than `[]`: an empty array is a claim ("I approved
    // nothing"), and the backend reads the two differently.
    expect("importApprovals" in mutation.mock.calls[0][1]).toBe(false);
  });

  it("forwards the benchmark parent id that licenses the hidden source", async () => {
    // Same reconstruction hazard as the approvals above, with a sharper edge:
    // `startTestSuiteRun` refuses `source: 'benchmark'` unless it also receives
    // the `benchmarkRunId` of a live parent run (mcpjam-backend#1160). A field
    // nobody names here never reaches Convex, and dropping THIS one fails every
    // benchmark child at the mutation.
    const action = vi.fn().mockResolvedValue(undefined);
    const mutation = vi
      .fn()
      .mockResolvedValue({ runId: "run-1", testCases: [] });
    const convexClient = { mutation, action } as any;

    await startSuiteRunWithRecorder({
      convexClient,
      suiteId: "suite-1",
      serverIds: ["alpha"],
      source: "benchmark",
      benchmarkRunId: "brun-1",
    });
    expect(mutation.mock.calls[0][1]).toMatchObject({
      source: "benchmark",
      benchmarkRunId: "brun-1",
    });

    mutation.mockClear();
    await startSuiteRunWithRecorder({
      convexClient,
      suiteId: "suite-1",
      serverIds: ["alpha"],
      source: "api",
    });
    // Meaningless without the hidden source, so it is absent rather than
    // `undefined` — the mutation takes an id, not a placeholder.
    expect("benchmarkRunId" in mutation.mock.calls[0][1]).toBe(false);
  });

  it("forwards tool snapshot metadata when creating a suite run", async () => {
    const actionMock = vi.fn().mockResolvedValue(undefined);
    const mutationMock = vi
      .fn()
      .mockResolvedValueOnce({
        runId: "run-1",
        testCases: [
          {
            _id: "tc-1",
            title: "Bootstrap search",
            query: "Search for yesterday's tasks",
            model: "gpt-5",
            provider: "openai",
            runs: 1,
            intent: "Bootstrap task search",
            steps: [
              {
                id: "s1",
                kind: "prompt",
                prompt: "Search for yesterday's tasks",
              },
            ],
            expectedToolCalls: [
              {
                toolName: "bootstrap",
                arguments: {},
              },
            ],
          },
        ],
      })
      .mockResolvedValueOnce(undefined);

    const convexClient = {
      mutation: mutationMock,
      action: actionMock,
    } as any;

    const toolSnapshot = {
      version: 1,
      capturedAt: 123,
      servers: [
        {
          serverId: "alpha",
          tools: [
            {
              name: "bootstrap",
              description: "Call this before using search.",
              inputSchema: {
                type: "object",
                $schema: "https://json-schema.org/draft/2020-12/schema",
              },
            },
          ],
        },
      ],
    };
    const toolSnapshotDebug = {
      captureResult: {
        status: "complete",
        serverCount: 1,
        toolCount: 1,
        failedServerCount: 0,
        failedServerIds: [],
      },
      promptSection: "# Available MCP Tools",
      promptSectionTruncated: false,
      promptSectionMaxChars: 30000,
      fallbackReason: null,
      fullSnapshot: toolSnapshot,
    };
    const sanitizedToolSnapshot = {
      version: 1,
      capturedAt: 123,
      servers: [
        {
          serverId: "alpha",
          tools: [
            {
              name: "bootstrap",
              description: "Call this before using search.",
              inputSchema: {
                type: "object",
                __convexReserved__schema:
                  "https://json-schema.org/draft/2020-12/schema",
              },
            },
          ],
        },
      ],
    };
    const sanitizedToolSnapshotDebug = {
      captureResult: {
        status: "complete",
        serverCount: 1,
        toolCount: 1,
        failedServerCount: 0,
        failedServerIds: [],
      },
      promptSection: "# Available MCP Tools",
      promptSectionTruncated: false,
      promptSectionMaxChars: 30000,
      fallbackReason: null,
      fullSnapshot: sanitizedToolSnapshot,
    };

    const result = await startSuiteRunWithRecorder({
      convexClient,
      suiteId: "suite-1",
      serverIds: ["alpha"],
      toolSnapshot,
      toolSnapshotDebug,
    });

    expect(mutationMock).toHaveBeenNthCalledWith(
      1,
      "testSuites:startTestSuiteRun",
      expect.objectContaining({
        suiteId: "suite-1",
        toolSnapshot: sanitizedToolSnapshot,
        toolSnapshotDebug: sanitizedToolSnapshotDebug,
      }),
    );
    expect(actionMock).toHaveBeenCalledWith(
      "testSuites:startSuiteRunIterations",
      { runId: "run-1" },
    );
    expect(result).toEqual(
      expect.objectContaining({
        runId: "run-1",
        suiteId: "suite-1",
        config: {
          tests: [
            {
              title: "Bootstrap search",
              query: "Search for yesterday's tasks",
              model: "gpt-5",
              provider: "openai",
              runs: 1,
              intent: "Bootstrap task search",
              expectedToolCalls: [
                {
                  toolName: "bootstrap",
                  arguments: {},
                },
              ],
              isNegativeTest: undefined,
              expectedOutput: undefined,
              steps: [
                {
                  id: "s1",
                  kind: "prompt",
                  prompt: "Search for yesterday's tasks",
                },
              ],
              advancedConfig: undefined,
              testCaseId: "tc-1",
            },
          ],
          environment: {
            servers: ["alpha"],
          },
        },
      }),
    );
  });

  it.each(["local", "hosted"] as const)("uses the backend's frozen %s venue for fresh and deduped runs", async (venue) => {
    for (const deduped of [false, true]) {
      const result = await startSuiteRunWithRecorder({
        convexClient: { mutation: vi.fn().mockResolvedValue({
          runId: "run-1", testCases: [], deduped, status: "running",
          configSnapshot: { environment: { servers: [] }, executionVenue: venue },
        }), action: vi.fn() } as any,
        suiteId: "suite-1", serverIds: [], runtimeVenue: venue === "local" ? "hosted" : "local",
      });
      expect(result.harnessRuntimeVenue).toBe(venue);
    }
  });

  it("returns the mode the run row records, and the requested one from a backend that returns none", async () => {
    const start = (response: Record<string, unknown>, mode?: "live" | "frozen") =>
      startSuiteRunWithRecorder({
        convexClient: { mutation: vi.fn().mockResolvedValue({
          runId: "run-1", testCases: [], deduped: false, status: "running",
          configSnapshot: { environment: { servers: [] } }, ...response,
        }), action: vi.fn() } as any,
        suiteId: "suite-1", serverIds: [], replayedFromRunId: "source-run",
        ...(mode ? { mode } : {}),
      });
    // A mode-less replay of a frozen run is stored frozen; that is what runs.
    expect((await start({ mode: "frozen" })).mode).toBe("frozen");
    expect((await start({ mode: "live" }, "frozen")).mode).toBe("live");
    expect((await start({}, "frozen")).mode).toBe("frozen");
    expect((await start({})).mode).toBeUndefined();
  });

  it("runs against the environment Convex snapshotted for the suite run", async () => {
    const snapshotEnvironment = {
      servers: ["friendly-server-name"],
      serverBindings: [
        {
          serverName: "friendly-server-name",
          projectServerId: "project-server-id",
        },
      ],
    };
    const actionMock = vi.fn().mockResolvedValue(undefined);
    const mutationMock = vi
      .fn()
      .mockResolvedValueOnce({
        runId: "run-1",
        configSnapshot: {
          environment: snapshotEnvironment,
        },
        testCases: [
          {
            _id: "tc-1",
            title: "Snapshot server",
            query: "Use the pinned server",
            model: "gpt-5",
            provider: "openai",
            runs: 1,
            expectedToolCalls: [],
          },
        ],
      })
      .mockResolvedValueOnce(undefined);

    const result = await startSuiteRunWithRecorder({
      convexClient: { mutation: mutationMock, action: actionMock } as any,
      suiteId: "suite-1",
      serverIds: ["request-server"],
    });

    expect(result.config.environment).toEqual(snapshotEnvironment);
  });

  it("forwards all three environment preconditions to the start mutation", async () => {
    // The revision alone does not make an environment launch atomic: the env
    // pins a hostId (not a config) and optionally an attachment, both
    // dereferenced live, so a host rotation or server-group edit drifts the
    // resolution at an UNCHANGED revision. All three echoes must reach Convex
    // or that drift is undetectable.
    const actionMock = vi.fn().mockResolvedValue(undefined);
    const mutationMock = vi
      .fn()
      .mockResolvedValueOnce({ runId: "run-1", testCases: [] })
      .mockResolvedValueOnce(undefined);

    await startSuiteRunWithRecorder({
      convexClient: { mutation: mutationMock, action: actionMock } as any,
      suiteId: "suite-1",
      serverIds: ["ps_1", "ps_plugin"],
      environmentId: "env-1",
      expectedEnvironmentRevision: 4,
      expectedEnvironmentHostConfigId: "hc_1",
      expectedEnvironmentServerIds: ["ps_1", "ps_plugin"],
    });

    expect(mutationMock).toHaveBeenNthCalledWith(
      1,
      "testSuites:startTestSuiteRun",
      expect.objectContaining({
        environmentId: "env-1",
        expectedEnvironmentRevision: 4,
        expectedEnvironmentHostConfigId: "hc_1",
        expectedEnvironmentServerIds: ["ps_1", "ps_plugin"],
      }),
    );
  });

  it("omits the environment preconditions entirely for a non-environment run", async () => {
    const actionMock = vi.fn().mockResolvedValue(undefined);
    const mutationMock = vi
      .fn()
      .mockResolvedValueOnce({ runId: "run-1", testCases: [] })
      .mockResolvedValueOnce(undefined);

    await startSuiteRunWithRecorder({
      convexClient: { mutation: mutationMock, action: actionMock } as any,
      suiteId: "suite-1",
      serverIds: ["alpha"],
    });

    const args = mutationMock.mock.calls[0][1];
    expect(args).not.toHaveProperty("environmentId");
    expect(args).not.toHaveProperty("expectedEnvironmentRevision");
    expect(args).not.toHaveProperty("expectedEnvironmentHostConfigId");
    expect(args).not.toHaveProperty("expectedEnvironmentServerIds");
  });

  it("translates a host-drift rejection into the 409 that names the cause", async () => {
    const { ConvexError } = await import("convex/values");
    const actionMock = vi.fn().mockResolvedValue(undefined);
    const mutationMock = vi
      .fn()
      .mockRejectedValueOnce(new ConvexError({ code: "ENV_HOST_DRIFT" }));

    await expect(
      startSuiteRunWithRecorder({
        convexClient: { mutation: mutationMock, action: actionMock } as any,
        suiteId: "suite-1",
        serverIds: ["ps_1"],
        environmentId: "env-1",
        expectedEnvironmentRevision: 4,
        expectedEnvironmentHostConfigId: "hc_1",
        expectedEnvironmentServerIds: ["ps_1"],
      }),
    ).rejects.toMatchObject({
      status: 409,
      message: expect.stringMatching(/host or server group changed/i),
    });
  });

  it("translates a revision conflict even when only the drift echoes were sent", async () => {
    // The gate is "any echo present", not "revision present" — a launch that
    // echoed only host config / servers still needs its conflict translated
    // rather than surfacing as a raw 500.
    const { ConvexError } = await import("convex/values");
    const actionMock = vi.fn().mockResolvedValue(undefined);
    const mutationMock = vi
      .fn()
      .mockRejectedValueOnce(
        new ConvexError({ code: "ENV_REVISION_CONFLICT" }),
      );

    await expect(
      startSuiteRunWithRecorder({
        convexClient: { mutation: mutationMock, action: actionMock } as any,
        suiteId: "suite-1",
        serverIds: ["ps_1"],
        environmentId: "env-1",
        expectedEnvironmentHostConfigId: "hc_1",
      }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it("translates ENV_MODEL_REQUIRED into a branchable 409, with no echoes sent", async () => {
    // The backend refuses a headless launch whose environment resolves to no
    // model. Untranslated it reaches the caller as a bare Convex rejection —
    // reading as an internal fault rather than the one-field misconfiguration
    // it is. NOT gated on the drift echoes: this refusal is a property of the
    // environment itself, not of a precondition we sent.
    const { ConvexError } = await import("convex/values");
    const actionMock = vi.fn().mockResolvedValue(undefined);
    const mutationMock = vi.fn().mockRejectedValueOnce(
      new ConvexError({
        code: "ENV_MODEL_REQUIRED",
        message: 'Environment "Prod" has no model to run.',
        details: { environmentId: "env-1", hostId: "h1" },
      }),
    );

    await expect(
      startSuiteRunWithRecorder({
        convexClient: { mutation: mutationMock, action: actionMock } as any,
        suiteId: "suite-1",
        serverIds: ["ps_1"],
        environmentId: "env-1",
      }),
    ).rejects.toMatchObject({
      status: 409,
      message: 'Environment "Prod" has no model to run.',
      details: {
        code: "ENV_MODEL_REQUIRED",
        environmentId: "env-1",
        // The same slug the v1 environments resolve route emits, so a caller
        // branching on `details.reason` gets one answer from either surface.
        reason: "environment_model_required",
      },
    });
  });

  it("forwards a rerun's lineage only when one is asked for", async () => {
    const action = vi.fn().mockResolvedValue(undefined);
    const mutation = vi
      .fn()
      .mockResolvedValue({ runId: "run-1", testCases: [] });
    const convexClient = { mutation, action } as any;

    await startSuiteRunWithRecorder({
      convexClient,
      suiteId: "suite-1",
      replayedFromRunId: "source-run",
      rerunOfRunId: "source-run",
      rerunScope: "failed_cases",
    });
    expect(mutation.mock.calls[0][1]).toMatchObject({
      replayedFromRunId: "source-run",
      rerunOfRunId: "source-run",
      rerunScope: "failed_cases",
    });

    mutation.mockClear();
    await startSuiteRunWithRecorder({
      convexClient,
      suiteId: "suite-1",
      replayedFromRunId: "source-run",
    });
    // An ordinary replay sends exactly the args it always sent.
    expect(mutation.mock.calls[0][1]).not.toHaveProperty("rerunOfRunId");
    expect(mutation.mock.calls[0][1]).not.toHaveProperty("rerunScope");
  });

  it.each([
    ["RERUN_NOTHING_TO_RERUN", 409],
    ["RERUN_SOURCE_NOT_TERMINAL", 409],
    ["RERUN_SOURCE_SUITE_MISMATCH", 400],
  ])(
    "translates a %s rerun refusal into a %i naming the reason",
    async (code, status) => {
      const { ConvexError } = await import("convex/values");
      const mutation = vi
        .fn()
        .mockRejectedValueOnce(
          new ConvexError({ code, message: "The backend says why." }),
        );
      await expect(
        startSuiteRunWithRecorder({
          convexClient: { mutation, action: vi.fn() } as any,
          suiteId: "suite-1",
          replayedFromRunId: "source-run",
          rerunOfRunId: "source-run",
          rerunScope: "failed_cases",
        }),
      ).rejects.toMatchObject({
        status,
        message: "The backend says why.",
        details: { reason: code },
      });
    },
  );

  it("marks the suite run failed when iteration precreate fails", async () => {
    // The precreate is an ACTION now, so the failure under test belongs to it.
    const actionMock = vi
      .fn()
      .mockRejectedValueOnce(new Error("validation exploded"));
    const mutationMock = vi
      .fn()
      .mockResolvedValueOnce({
        runId: "run-1",
        testCases: [
          {
            _id: "tc-1",
            title: "Broken setup",
            query: "Try setup",
            model: "gpt-5",
            provider: "openai",
            runs: 1,
            expectedToolCalls: [],
          },
        ],
      })
      .mockResolvedValueOnce(undefined);

    const failure = await startSuiteRunWithRecorder({
      convexClient: { mutation: mutationMock, action: actionMock } as any,
      suiteId: "suite-1",
      serverIds: ["alpha"],
    }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe(
      "Could not start eval because MCPJam failed to prepare the test attempts. Try again.",
    );
    // The failure text is recorded on the run and logged; the response
    // carries only the run id (MJ-020, MJ-021).
    expect((failure as { details?: unknown }).details).toEqual({
      runId: "run-1",
    });

    expect(actionMock).toHaveBeenCalledWith(
      "testSuites:startSuiteRunIterations",
      { runId: "run-1" },
    );
    expect(mutationMock).toHaveBeenNthCalledWith(
      2,
      "testSuites:markSetupPendingIterationsFailed",
      { runId: "run-1", error: "validation exploded" },
    );
    // One lower than before: the precreate left the mutation sequence.
    expect(mutationMock).toHaveBeenNthCalledWith(
      3,
      "testSuites:updateTestSuiteRun",
      {
        runId: "run-1",
        status: "failed",
        summary: undefined,
        notes: "Failed to prepare eval test attempts.",
      },
    );
  });

  it.each([
    // A budget refusal has no retry time, so it is not a 429: the v1 spec
    // promises `Retry-After` on every 429.
    ["PLATFORM_FEE_REQUIRED", 403, "FORBIDDEN", "reason"],
    ["ORGANIZATION_SPEND_BUDGET_REACHED", 403, "FORBIDDEN", "reason"],
    ["billing_limit_reached", 402, "BILLING_LIMIT_REACHED", "code"],
    ["org_keys_required", 403, "FORBIDDEN", "code"],
  ])(
    "answers the %s precreate refusal with a %i, without paging",
    async (backendCode, status, code, detailsKey) => {
      const { ConvexError } = await import("convex/values");
      const errorSpy = vi.spyOn(logger, "error").mockImplementation(() => {});
      const warnSpy = vi.spyOn(logger, "warn").mockImplementation(() => {});
      const action = vi.fn().mockRejectedValueOnce(
        new ConvexError({
          code: backendCode,
          message: "The backend says why.",
        }),
      );
      const mutation = vi
        .fn()
        .mockResolvedValueOnce({ runId: "run-1", testCases: [] })
        .mockResolvedValue(undefined);

      try {
        await expect(
          startSuiteRunWithRecorder({
            convexClient: { mutation, action } as any,
            suiteId: "suite-1",
          }),
        ).rejects.toMatchObject({
          status,
          code,
          message: "The backend says why.",
          details: { [detailsKey]: backendCode },
        });

        expect(errorSpy).not.toHaveBeenCalled();
        expect(warnSpy).toHaveBeenCalledWith(
          "[evals] Suite run iterations refused",
          expect.objectContaining({
            runId: "run-1",
            status,
            reason: backendCode,
          }),
        );
        // A refused run still ends failed rather than pending.
        expect(mutation).toHaveBeenCalledWith(
          "testSuites:updateTestSuiteRun",
          expect.objectContaining({ runId: "run-1", status: "failed" }),
        );
      } finally {
        errorSpy.mockRestore();
        warnSpy.mockRestore();
      }
    },
  );

  it("answers a run start refused over the spend budget with a 403", async () => {
    const { ConvexError } = await import("convex/values");
    const action = vi.fn();
    const mutation = vi.fn().mockRejectedValueOnce(
      new ConvexError({
        code: "ORGANIZATION_SPEND_BUDGET_REACHED",
        message: "The backend says why.",
      }),
    );

    await expect(
      startSuiteRunWithRecorder({
        convexClient: { mutation, action } as any,
        suiteId: "suite-1",
      }),
    ).rejects.toMatchObject({
      status: 403,
      code: "FORBIDDEN",
      message: "The backend says why.",
      details: { reason: "ORGANIZATION_SPEND_BUDGET_REACHED" },
    });
    // Refused before the run row exists, so nothing is pre-created.
    expect(action).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "answers a keyed refusal returned as a value like the thrown one, with idempotentReplay %s",
    async (idempotentReplay) => {
      const payload = {
        code: "ORGANIZATION_SPEND_BUDGET_REACHED",
        message: "The backend says why.",
      };
      const thrown = vi.fn().mockRejectedValueOnce(new ConvexError(payload));
      const returned = vi.fn().mockResolvedValueOnce({
        status: "refused",
        code: payload.code,
        message: payload.message,
        data: { ...payload, idempotentReplay },
      });
      const launch = (mutation: typeof thrown) =>
        startSuiteRunWithRecorder({
          convexClient: { mutation, action: vi.fn() } as any,
          suiteId: "suite-1",
          idempotencyKey: "key-1",
        }).catch((error: unknown) => error);

      const fromThrow = (await launch(thrown)) as {
        status: number;
        code: string;
        message: string;
        details: Record<string, unknown>;
      };
      const fromValue = await launch(returned);

      expect(returned.mock.calls[0][1]).toMatchObject({
        idempotencyKey: "key-1",
        refusalAsValue: true,
      });
      expect(fromValue).toMatchObject({
        status: fromThrow.status,
        code: fromThrow.code,
        message: fromThrow.message,
        details: { ...fromThrow.details, idempotentReplay },
      });
    },
  );

  it("answers a replay whose servers changed with a 409 and what moved", async () => {
    const { ConvexError } = await import("convex/values");
    const before = {
      environmentId: null,
      hostId: "host-1",
      servers: [{ name: "Linear", serverId: "s1" }],
    };
    const after = { ...before, environmentId: "env-1", hostId: null };
    const action = vi.fn();
    const mutation = vi.fn().mockRejectedValue(
      new ConvexError({
        code: "LAUNCH_SERVERS_CHANGED",
        message: "This suite's servers changed.",
        details: { before, after },
      }),
    );

    await expect(
      startSuiteRunWithRecorder({
        convexClient: { mutation, action } as any,
        suiteId: "suite-1",
        idempotencyKey: "key-1",
      }),
    ).rejects.toMatchObject({
      status: 409,
      code: "CONFLICT",
      message: "This suite's servers changed.",
      details: { reason: "LAUNCH_SERVERS_CHANGED", before, after },
    });
    expect(action).not.toHaveBeenCalled();
  });

  it("asks for refusals as values only on a keyed start", async () => {
    const mutation = vi.fn().mockResolvedValue({ runId: "run-1", testCases: [] });
    await startSuiteRunWithRecorder({
      convexClient: { mutation, action: vi.fn() } as any,
      suiteId: "suite-1",
    });
    expect(mutation.mock.calls[0][1]).not.toHaveProperty("refusalAsValue");
  });

  it("keeps PLATFORM_FEE_UNAVAILABLE on the retryable 500 path", async () => {
    const { ConvexError } = await import("convex/values");
    const errorSpy = vi.spyOn(logger, "error").mockImplementation(() => {});
    const action = vi
      .fn()
      .mockRejectedValueOnce(
        new ConvexError({ code: "PLATFORM_FEE_UNAVAILABLE" }),
      );
    const mutation = vi
      .fn()
      .mockResolvedValueOnce({ runId: "run-1", testCases: [] })
      .mockResolvedValue(undefined);

    try {
      await expect(
        startSuiteRunWithRecorder({
          convexClient: { mutation, action } as any,
          suiteId: "suite-1",
        }),
      ).rejects.toMatchObject({ status: 500, details: { runId: "run-1" } });
      expect(errorSpy).toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
    }
  });
});

describe("createSuiteRunRecorder", () => {
  it("awaits runtime-start acknowledgement before returning a native iteration", async () => {
    const startError = new Error("runtime start rejected");
    const query = vi.fn(async (ref: string) => {
      if (ref === "testSuites:getTestSuiteRun") return { status: "running" };
      if (ref === "testSuites:getTestSuiteRunDetails") {
        return {
          iterations: [
            {
              _id: "iter1",
              testCaseId: "tc1",
              iterationNumber: 1,
              hostConfigId: "case-host-config",
            },
          ],
        };
      }
      throw new Error(`unexpected query ${ref}`);
    });
    const mutation = vi.fn(async (ref: string) => {
      if (ref === "testSuites:recordEvalIterationRuntimeStart") {
        throw startError;
      }
      return undefined;
    });
    const recorder = createSuiteRunRecorder({
      convexClient: { query, mutation } as any,
      suiteId: "suite-1",
      runId: "run-1",
    });

    await recorder.beginExecutionAttempt?.({
      caseCount: 1,
      repetitionCount: 1,
      renderConcurrencyLimit: 2,
      modelIdentifiers: [],
    });

    await expect(
      recorder.startIteration({
        testCaseId: "tc1",
        iterationNumber: 1,
        startedAt: Date.now(),
        requireRuntimeStartAck: true,
      }),
    ).resolves.toBe("iter1");
    expect(mutation).not.toHaveBeenCalledWith("testSuites:startTestIteration", expect.anything());
    expect(mutation).toHaveBeenCalledWith("testSuites:recordEvalIterationRuntimeStart",
      expect.objectContaining({ admitNativeHarness: true, iterationId: "iter1" }));
    expect(mutation).toHaveBeenCalledWith(expect.anything(),
      { iterationId: "iter1", attemptId: expect.any(String), error: startError.message });
    expect(recorder.nativeStartRefusalFor?.("iter1")?.message).toBe(startError.message);
    expect(recorder.executionAttemptIdFor?.("iter1")).toBeUndefined();
  });

  it("returns the host config id materialized on the iteration record", async () => {
    const query = vi.fn(async (ref: string) => {
      if (ref === "testSuites:getTestSuiteRunDetails") {
        return {
          iterations: [
            {
              _id: "iter1",
              testCaseId: "tc1",
              iterationNumber: 1,
              hostConfigId: "case-host-config",
            },
          ],
        };
      }
      throw new Error(`unexpected query ${ref}`);
    });
    const mutation = vi.fn(async () => undefined);
    const recorder = createSuiteRunRecorder({
      convexClient: { query, mutation } as any,
      suiteId: "suite-1",
      runId: "run-1",
    });

    const iterationId = await recorder.startIteration({
      testCaseId: "tc1",
      iterationNumber: 1,
      startedAt: Date.now(),
    });

    expect(iterationId).toBe("iter1");
    expect(recorder.hostConfigIdFor?.("iter1")).toBe("case-host-config");
  });

  it("does not delay result persistence when runtime timing writes hang", async () => {
    vi.useFakeTimers();
    try {
      const query = vi.fn(async (ref: string) => {
        if (ref === "testSuites:getTestSuiteRun") return { status: "running" };
        if (ref === "testSuites:getTestSuiteRunDetails") {
          return {
            iterations: [
              { _id: "iter1", testCaseId: "tc1", iterationNumber: 1 },
            ],
          };
        }
        if (ref === "testSuites:getTestIteration") {
          return { status: "running" };
        }
        throw new Error(`unexpected query ${ref}`);
      });
      const mutation = vi.fn((ref: string) => {
        if (
          ref === "testSuites:recordEvalIterationRuntimeStart" ||
          ref === "testSuites:recordEvalIterationRuntimeEnd"
        ) {
          return new Promise(() => {});
        }
        return Promise.resolve(undefined);
      });
      const action = vi.fn(async (ref: string) => {
        if (ref === "testSuites:appendEvalTurnTrace") {
          return { skipped: false };
        }
        if (ref === "testSuites:updateTestIteration") return {};
        if (ref === "testSuites:lockEvalSession") {
          return { skipped: false, locked: true, alreadyLocked: false };
        }
        throw new Error(`unexpected action ${ref}`);
      });
      const recorder = createSuiteRunRecorder({
        convexClient: { query, mutation, action } as any,
        suiteId: "suite-1",
        runId: "run-1",
      });

      await recorder.beginExecutionAttempt?.({
        caseCount: 1,
        repetitionCount: 1,
        renderConcurrencyLimit: 2,
        modelIdentifiers: [],
      });
      const iterationId = await recorder.startIteration({
        testCaseId: "tc1",
        iterationNumber: 1,
        startedAt: Date.now(),
      });
      await recorder.finishIteration({
        iterationId,
        passed: true,
        status: "completed",
        toolsCalled: [],
        usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
        messages: [{ role: "user", content: "hi" } as ModelMessage],
      });

      expect(action).toHaveBeenCalledWith(
        "testSuites:updateTestIteration",
        expect.any(Object),
      );
      await vi.advanceTimersByTimeAsync(2_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a delayed native callback on the attempt that admitted its iteration", async () => {
    const client = new ConvexHttpClient("https://attempt.test");
    const query = vi.spyOn(client, "query");
    query
      .mockResolvedValueOnce({ status: "running" })
      .mockResolvedValueOnce({
        iterations: [{ _id: "iter1", testCaseId: "tc1", iterationNumber: 1 }],
      })
      .mockResolvedValueOnce({ status: "running" })
      .mockResolvedValueOnce({
        iterations: [{ _id: "iter1", testCaseId: "tc1", iterationNumber: 1 }],
      })
      .mockResolvedValueOnce({ status: "running" });
    vi.spyOn(client, "mutation").mockResolvedValue(undefined);
    const action = vi.spyOn(client, "action").mockResolvedValue(undefined);
    const oldWorker = createSuiteRunRecorder({
      convexClient: client,
      suiteId: "suite-1",
      runId: "run-1",
    });
    await oldWorker.beginExecutionAttempt?.({
      caseCount: 1,
      repetitionCount: 1,
      renderConcurrencyLimit: 1,
      modelIdentifiers: [],
    });
    const iterationId = await oldWorker.startIteration({
      testCaseId: "tc1",
      iterationNumber: 1,
      startedAt: Date.now(),
      executionType: "harness",
      requireRuntimeStartAck: true,
    });
    const oldAttemptId = oldWorker.executionAttemptIdFor?.("iter1");

    const replacementWorker = createSuiteRunRecorder({
      convexClient: client,
      suiteId: "suite-1",
      runId: "run-1",
    });
    await replacementWorker.beginExecutionAttempt?.({
      caseCount: 1,
      repetitionCount: 1,
      renderConcurrencyLimit: 1,
      modelIdentifiers: [],
    });
    await replacementWorker.startIteration({
      testCaseId: "tc1",
      iterationNumber: 1,
      startedAt: Date.now(),
      executionType: "harness",
      requireRuntimeStartAck: true,
    });
    const currentAttemptId = replacementWorker.executionAttemptIdFor?.("iter1");

    expect(oldAttemptId).toBeDefined();
    expect(currentAttemptId).toBeDefined();
    expect(oldAttemptId).not.toBe(currentAttemptId);
    await oldWorker.finishIteration({
      iterationId,
      passed: true,
      status: "completed",
      toolsCalled: [],
      usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      messages: [{ role: "user", content: "the old worker finished" }],
    });

    const writes = action.mock.calls.filter(([ref]) =>
      [
        "testSuites:appendEvalTurnTrace",
        "testSuites:updateTestIteration",
        "testSuites:lockEvalSession",
      ].includes(String(ref)),
    );
    expect(writes.map(([, args]) => args.attemptId)).toEqual([
      oldAttemptId,
      oldAttemptId,
      oldAttemptId,
    ]);
  });

  it("keeps execution available when runtime telemetry cannot start", async () => {
    const query = vi.fn(async (ref: string) => {
      if (ref === "testSuites:getTestSuiteRun") return { status: "running" };
      if (ref === "testSuites:getTestSuiteRunDetails") {
        return {
          iterations: [{ _id: "iter1", testCaseId: "tc1", iterationNumber: 1 }],
        };
      }
      throw new Error(`unexpected query ${ref}`);
    });
    const mutation = vi.fn(async (ref: string) => {
      if (ref === "testSuites:beginEvalRuntimeAttempt") {
        throw new Error("telemetry unavailable");
      }
      return undefined;
    });
    const recorder = createSuiteRunRecorder({
      convexClient: { query, mutation } as any,
      suiteId: "suite-1",
      runId: "run-1",
    });

    await expect(
      recorder.beginExecutionAttempt?.({
        caseCount: 1,
        repetitionCount: 1,
        renderConcurrencyLimit: 2,
        modelIdentifiers: [],
      }),
    ).resolves.toBeUndefined();
    await expect(
      recorder.startIteration({
        testCaseId: "tc1",
        iterationNumber: 1,
        startedAt: Date.now(),
      }),
    ).resolves.toBe("iter1");
    expect(
      mutation.mock.calls.some(
        ([ref]) => ref === "testSuites:recordEvalIterationRuntimeStart",
      ),
    ).toBe(false);
  });

  it("finalizes a credit stop without its recovery on a backend that predates the field", async () => {
    const mutation = vi
      .fn()
      .mockRejectedValueOnce(
        new Error(
          "ArgumentValidationError: Object contains extra field `creditRecovery` that is not in the validator.",
        ),
      )
      .mockResolvedValue(undefined);
    const recorder = createSuiteRunRecorder({
      convexClient: { mutation } as any,
      suiteId: "suite-1",
      runId: "run-1",
    });
    const creditRecovery = {
      version: 1 as const,
      reason: "allowance_exhausted" as const,
      action: "buy_credits" as const,
      actor: "caller" as const,
      url: "https://app.mcpjam.com/billing",
    };

    await recorder.finalize({
      status: "failed",
      notes: "Out of MCPJam credits.",
      creditRecovery,
    });

    expect(mutation).toHaveBeenCalledTimes(2);
    expect(mutation.mock.calls[0]).toEqual([
      "testSuites:updateTestSuiteRun",
      expect.objectContaining({ status: "failed", creditRecovery }),
    ]);
    expect(mutation.mock.calls[1]![1]).toMatchObject({
      runId: "run-1",
      status: "failed",
      notes: "Out of MCPJam credits.",
    });
    expect(mutation.mock.calls[1]![1]).not.toHaveProperty("creditRecovery");
  });

  it("finalizes a credit stop without its recovery when the backend rejects a key inside it", async () => {
    const mutation = vi
      .fn()
      .mockRejectedValueOnce(
        new Error(
          "ArgumentValidationError: Object contains extra field `retryAfterSeconds` that is not in the validator.\nPath: .creditRecovery",
        ),
      )
      .mockResolvedValue(undefined);
    const recorder = createSuiteRunRecorder({
      convexClient: { mutation } as any,
      suiteId: "suite-1",
      runId: "run-1",
    });

    await recorder.finalize({
      status: "failed",
      notes: "Out of MCPJam credits.",
      creditRecovery: {
        version: 1,
        reason: "allowance_exhausted",
        action: "buy_credits",
        actor: "caller",
        url: "https://app.mcpjam.com/billing",
      },
    });

    expect(mutation).toHaveBeenCalledTimes(2);
    expect(mutation.mock.calls[1]![1]).toMatchObject({
      runId: "run-1",
      status: "failed",
    });
    expect(mutation.mock.calls[1]![1]).not.toHaveProperty("creditRecovery");
  });

  it("does not retry a finalize whose failure has nothing to do with the recovery", async () => {
    const errorSpy = vi.spyOn(logger, "error").mockImplementation(() => {});
    const mutation = vi.fn().mockRejectedValue(new Error("fetch failed"));
    const recorder = createSuiteRunRecorder({
      convexClient: { mutation } as any,
      suiteId: "suite-1",
      runId: "run-1",
    });

    await recorder.finalize({
      status: "failed",
      creditRecovery: {
        version: 1,
        reason: "allowance_exhausted",
        action: "buy_credits",
        actor: "caller",
        url: "https://app.mcpjam.com/billing",
      },
    });

    expect(mutation).toHaveBeenCalledTimes(1);
    errorSpy.mockRestore();
  });

  it.each([false, true])("records one attempt and closes timing before uploading iteration results (runtime timeout: %s)", async (timeout) => {
    const query = vi.fn(async (ref: string) => {
      if (ref === "testSuites:getTestSuiteRun") return { status: "running" };
      if (ref === "testSuites:getTestSuiteRunDetails") {
        return {
          iterations: [{ _id: "iter1", testCaseId: "tc1", iterationNumber: 1 }],
        };
      }
      if (ref === "testSuites:getTestIteration") return { status: "running" };
      throw new Error(`unexpected query ${ref}`);
    });
    let endWrites = 0;
    const mutation = vi.fn(async (ref: string, _args: unknown) => {
      if (ref === "testSuites:recordEvalIterationRuntimeEnd") {
        endWrites++;
        if (timeout && endWrites === 1) throw new Error("Mutation timed out after 1s");
      }
    });
    const action = vi.fn(async (ref: string) => {
      if (ref === "testSuites:appendEvalTurnTrace") return { skipped: false };
      if (ref === "testSuites:updateTestIteration") return {};
      if (ref === "testSuites:lockEvalSession") {
        return { skipped: false, locked: true, alreadyLocked: false };
      }
      throw new Error(`unexpected action ${ref}`);
    });
    const recorder = createSuiteRunRecorder({
      convexClient: { query, mutation, action } as any,
      suiteId: "suite-1",
      runId: "run-1",
    });

    await recorder.beginExecutionAttempt?.({
      caseCount: 1,
      repetitionCount: 1,
      renderConcurrencyLimit: 2,
      modelIdentifiers: [{ provider: "openai", model: "gpt-5" }],
    });
    const iterationId = await recorder.startIteration({
      testCaseId: "tc1",
      iterationNumber: 1,
      startedAt: Date.now(),
      executionType: "model",
    });
    await recorder.finishIteration({
      iterationId,
      passed: true,
      status: "completed",
      toolsCalled: [],
      usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      messages: [{ role: "user", content: "hi" } as ModelMessage],
    });
    await recorder.finalize({ status: "completed" });

    const refs = mutation.mock.calls.map(([ref]) => ref);
    expect(refs).toContain("testSuites:beginEvalRuntimeAttempt");
    expect(refs).toContain("testSuites:recordEvalIterationRuntimeStart");
    expect(endWrites).toBe(timeout ? 2 : 1);
    expect(refs).toContain("testSuites:finalizeEvalRuntimeAttempt");
    expect(refs.indexOf("testSuites:finalizeEvalRuntimeAttempt")).toBeLessThan(
      refs.indexOf("testSuites:updateTestSuiteRun"),
    );
    const endCall = mutation.mock.calls.find(
      ([ref]) => ref === "testSuites:recordEvalIterationRuntimeEnd",
    );
    expect(endCall?.[1]).toMatchObject({
      iterationId: "iter1",
      executionType: "model",
      executionOutcome: "completed",
    });
    expect((endCall?.[1] as any).endOffsetMs).toBeGreaterThanOrEqual(
      (endCall?.[1] as any).startOffsetMs,
    );
  });

  describe("pairing the pre-created row", () => {
    const backendSnapshot = (model: string) => ({
      title: "Case",
      // The backend stores the case's first prompt, wherever it sits.
      query: "Say OK.",
      model,
      provider: "anthropic",
    });
    const startWith = async (
      iterations: unknown[],
      args: Parameters<
        ReturnType<typeof createSuiteRunRecorder>["startIteration"]
      >[0],
    ) => {
      const query = vi.fn(async (ref: string) => {
        if (ref === "testSuites:getTestSuiteRunDetails") return { iterations };
        throw new Error(`unexpected query ${ref}`);
      });
      const mutation = vi.fn(async () => undefined);
      const recorder = createSuiteRunRecorder({
        convexClient: { query, mutation } as any,
        suiteId: "suite-1",
        runId: "run-1",
      });
      return { iterationId: await recorder.startIteration(args), mutation };
    };

    it("pairs a case that starts with a tool call, whose query the runner synthesizes", async () => {
      const { iterationId, mutation } = await startWith(
        [
          {
            _id: "iter-sonnet",
            testCaseId: "tc1",
            iterationNumber: 1,
            testCaseSnapshot: backendSnapshot("claude-sonnet-4.5"),
          },
          {
            _id: "iter-haiku",
            testCaseId: "tc1",
            iterationNumber: 1,
            testCaseSnapshot: backendSnapshot("claude-haiku-4.5"),
          },
        ],
        {
          testCaseId: "tc1",
          testCaseSnapshot: {
            ...backendSnapshot("claude-haiku-4.5"),
            query: 'Pinned tool call: read_me on "excalidraw"',
            expectedToolCalls: [],
          },
          iterationNumber: 1,
          startedAt: Date.now(),
        },
      );

      expect(iterationId).toBe("iter-haiku");
      expect(mutation).toHaveBeenCalledWith("testSuites:startTestIteration", {
        iterationId: "iter-haiku",
      });
    });

    it("pairs each of two cases with the same title and prompt with its own row", async () => {
      const { iterationId } = await startWith(
        [
          {
            _id: "iter-a",
            testCaseId: "tc-a",
            iterationNumber: 1,
            testCaseSnapshot: backendSnapshot("claude-haiku-4.5"),
          },
          {
            _id: "iter-b",
            testCaseId: "tc-b",
            iterationNumber: 1,
            testCaseSnapshot: backendSnapshot("claude-haiku-4.5"),
          },
        ],
        {
          testCaseId: "tc-b",
          testCaseSnapshot: {
            ...backendSnapshot("claude-haiku-4.5"),
            expectedToolCalls: [],
          },
          iterationNumber: 1,
          startedAt: Date.now(),
        },
      );

      expect(iterationId).toBe("iter-b");
    });

    it("keeps pairing rows without a case id by snapshot, as replays of SDK runs create them", async () => {
      const { iterationId } = await startWith(
        [
          {
            _id: "iter-first",
            iterationNumber: 1,
            testCaseSnapshot: {
              ...backendSnapshot("claude-haiku-4.5"),
              title: "First",
            },
          },
          {
            _id: "iter-second",
            iterationNumber: 1,
            testCaseSnapshot: {
              ...backendSnapshot("claude-haiku-4.5"),
              title: "Second",
            },
          },
        ],
        {
          testCaseSnapshot: {
            ...backendSnapshot("claude-haiku-4.5"),
            title: "Second",
            expectedToolCalls: [],
          },
          iterationNumber: 1,
          startedAt: Date.now(),
        },
      );

      expect(iterationId).toBe("iter-second");
    });

    it("pairs the requested iteration of the case", async () => {
      const row = (id: string, iterationNumber: number) => ({
        _id: id,
        testCaseId: "tc1",
        iterationNumber,
        testCaseSnapshot: backendSnapshot("claude-haiku-4.5"),
      });
      const { iterationId } = await startWith(
        [row("iter-1", 1), row("iter-2", 2)],
        {
          testCaseId: "tc1",
          testCaseSnapshot: {
            ...backendSnapshot("claude-haiku-4.5"),
            expectedToolCalls: [],
          },
          iterationNumber: 2,
          startedAt: Date.now(),
        },
      );

      expect(iterationId).toBe("iter-2");
    });

    it("tells apart one model configured under two providers", async () => {
      const row = (id: string, provider: string) => ({
        _id: id,
        testCaseId: "tc1",
        iterationNumber: 1,
        testCaseSnapshot: { ...backendSnapshot("gpt-4o"), provider },
      });
      const { iterationId } = await startWith(
        [row("iter-openai", "openai"), row("iter-azure", "azure")],
        {
          testCaseId: "tc1",
          testCaseSnapshot: {
            ...backendSnapshot("gpt-4o"),
            provider: "azure",
            expectedToolCalls: [],
          },
          iterationNumber: 1,
          startedAt: Date.now(),
        },
      );

      expect(iterationId).toBe("iter-azure");
    });

    it("pairs nothing when neither the test nor the row has a case id", async () => {
      const { iterationId } = await startWith(
        [
          {
            _id: "other-case",
            iterationNumber: 1,
            testCaseSnapshot: backendSnapshot("claude-haiku-4.5"),
          },
        ],
        { iterationNumber: 1, startedAt: Date.now() },
      );

      expect(iterationId).toBeUndefined();
    });
  });

  it("treats a run whose details answer null as deleted, without logging a pairing miss", async () => {
    // A deleted run answers null (PLB-52) rather than throwing "not found".
    const query = vi.fn(async (ref: string) => {
      if (ref === "testSuites:getTestSuiteRunDetails") return null;
      throw new Error(`unexpected query ${ref}`);
    });
    const recorder = createSuiteRunRecorder({
      convexClient: { query, mutation: vi.fn() } as any,
      suiteId: "suite-1",
      runId: "run-1",
    });
    const errorSpy = vi.spyOn(logger, "error");
    const start = () =>
      recorder.startIteration({
        testCaseId: "tc1",
        iterationNumber: 1,
        startedAt: Date.now(),
      });

    expect(await start()).toBeUndefined();
    expect(await start()).toBeUndefined();
    const pairingMisses = errorSpy.mock.calls.filter(
      ([message]) =>
        message === "[evals] Could not find pre-created iteration for",
    );
    errorSpy.mockRestore();

    expect(pairingMisses).toHaveLength(0);
    expect(recorder.isRunDeleted?.()).toBe(true);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("flips runDeleted when finishIteration's shared finalize sees 'not found', short-circuiting subsequent startIteration", async () => {
    // Pre-check getTestIteration returns running; updateTestIteration throws
    // "not found" → shared finalizeEvalIteration fires `onRunDeleted` →
    // recorder's `runDeleted` flag flips → next `startIteration` no-ops
    // without ever querying Convex.
    const query = vi.fn(async (ref: string) => {
      if (ref === "testSuites:getTestIteration") {
        return { status: "running" };
      }
      throw new Error(`unexpected query ${ref}`);
    });
    const action = vi.fn(async (ref: string) => {
      if (ref === "testSuites:appendEvalTurnTrace") {
        return { skipped: false };
      }
      if (ref === "testSuites:updateTestIteration") {
        throw new Error("iteration not found");
      }
      if (ref === "testSuites:lockEvalSession") {
        return { skipped: false, locked: true, alreadyLocked: false };
      }
      throw new Error(`unexpected action ${ref}`);
    });
    const mutation = vi.fn();
    const convexClient = { query, action, mutation } as any;

    const recorder = createSuiteRunRecorder({
      convexClient,
      suiteId: "suite-1",
      runId: "run-1",
    });

    await recorder.finishIteration({
      iterationId: "iter1",
      passed: true,
      status: "completed",
      toolsCalled: [],
      usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      messages: [{ role: "user", content: "hi" } as ModelMessage],
    });

    // The action threw "not found"; the runDeleted callback should have
    // fired. Confirm by calling startIteration and asserting it
    // short-circuits (no Convex calls).
    const queryCallsBefore = query.mock.calls.length;
    const mutationCallsBefore = mutation.mock.calls.length;
    const result = await recorder.startIteration({
      testCaseId: "tc1",
      iterationNumber: 1,
      startedAt: Date.now(),
    });
    expect(result).toBeUndefined();
    expect(query.mock.calls.length).toBe(queryCallsBefore);
    expect(mutation.mock.calls.length).toBe(mutationCallsBefore);
  });
});


it("answers a capacity refusal without retrying admission or starting work", async () => {
  const client = new ConvexHttpClient("https://capacity.test");
  const mutation = vi.spyOn(client, "mutation").mockRejectedValue(new ConvexError({
    kind: "at_capacity", resource: "eval_runs", message: "Eval capacity reached. Try again after another eval finishes.",
  }));
  const action = vi.spyOn(client, "action");
  await expect(startSuiteRunWithRecorder({ convexClient: client, suiteId: "suite-1" })).rejects.toMatchObject({
    status: 429, code: "RATE_LIMITED",
    headers: { "Retry-After": "1" },
    details: { code: "at_capacity", resource: "eval_runs", retryAfterMs: 1000 },
  });
  expect(mutation).toHaveBeenCalledTimes(1);
  expect(action).not.toHaveBeenCalled();
});
