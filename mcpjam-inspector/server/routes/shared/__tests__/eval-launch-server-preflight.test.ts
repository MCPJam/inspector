/**
 * A suite launch whose server cannot be listed is refused before the run
 * exists: starting the run reserves iterations and charges `eval_step`, and
 * the runner would only fail the same server at setup afterwards.
 */

import { ProtocolError, ProtocolErrorCode } from "@modelcontextprotocol/client";
import { ConvexError } from "convex/values";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getFunctionName } from "convex/server";
import * as connections from "../../../utils/mcp-connections.js";

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  mutation: vi.fn(),
  action: vi.fn(),
}));
vi.mock("convex/browser", () => ({
  ConvexHttpClient: class {
    setAuth() {}
    query = mocks.query;
    mutation = mocks.mutation;
    action = mocks.action;
  },
}));

import {
  prepareEvalRun,
  runEvalsWithManager,
  shouldSkipExecution,
} from "../evals";
import { WebRouteError } from "../../web/errors";

function manager(args: {
  listTools: () => Promise<unknown>;
  status: "connected" | "disconnected";
}) {
  return {
    listServers: () => ["s1"],
    hasServer: () => true,
    getConnectionStatus: () => args.status,
    listTools: args.listTools,
  };
}

const request = (overrides: Record<string, unknown> = {}) =>
  ({
    suiteId: "suite-1",
    suiteRerun: true,
    serverIds: ["s1"],
    serverNames: ["Linear"],
    tests: [],
    convexAuthToken: "token",
    orgModelConfig: { providers: [] },
    ...overrides,
  }) as never;

function launch(
  clientManager: ReturnType<typeof manager>,
  overrides: Record<string, unknown> = {},
) {
  return prepareEvalRun(clientManager as never, request(overrides));
}

const disconnected = () =>
  manager({
    listTools: async () => {
      throw new Error('MCP server "s1" is not connected.');
    },
    status: "disconnected",
  });

beforeEach(() => {
  vi.clearAllMocks();
  process.env.CONVEX_URL = "https://test.convex.cloud";
  process.env.CONVEX_HTTP_URL = "https://test.convex.site";
  mocks.query.mockImplementation(async (name: string) => {
    if (name === "testSuites:listTestCases") return [];
    if (name === "testSuites:getTestSuite") {
      return { projectId: "project-1", environment: { servers: ["s1"] } };
    }
    return null;
  });
});

describe("eval launch server preflight", () => {
  it("refuses a disconnected server before the run is created", async () => {
    const failure = await launch(disconnected()).catch((error) => error);

    expect(failure).toBeInstanceOf(WebRouteError);
    expect(failure).toMatchObject({
      status: 409,
      code: "SERVER_UNREACHABLE",
      message:
        'Could not start eval because "Linear" is not connected. Reconnect the server and try again.',
    });
    expect(mocks.mutation).not.toHaveBeenCalled();
    expect(mocks.action).not.toHaveBeenCalled();
    expect(mocks.query).not.toHaveBeenCalledWith(
      "testSuites:findSuiteRunByIdempotencyKey",
      expect.anything(),
    );
  });

  describe("a keyed retry", () => {
    const answerLookup = (answer: () => Promise<unknown>) => {
      const fallback = mocks.query.getMockImplementation()!;
      mocks.query.mockImplementation(async (name: string, args: unknown) =>
        name === "testSuites:findSuiteRunByIdempotencyKey"
          ? answer()
          : fallback(name, args),
      );
    };

    // Nothing answers the setup queries, so any setup gate that ran would
    // refuse and finalize the run as failed.
    const answerStart = (deduped: boolean) =>
      mocks.mutation.mockImplementation(async (name: string) =>
        name === "testSuites:startTestSuiteRun"
          ? { runId: "run-1", testCases: [], deduped, status: "running" }
          : null,
      );

    it("is handed its in-flight run without executing or failing it", async () => {
      answerLookup(async () => ({ runId: "run-1" }));
      answerStart(true);

      const prepared = await launch(disconnected(), {
        idempotencyKey: "trigger-1",
      });

      expect(mocks.query).toHaveBeenCalledWith(
        "testSuites:findSuiteRunByIdempotencyKey",
        { idempotencyKey: "trigger-1", suiteId: "suite-1" },
      );
      expect(mocks.mutation).toHaveBeenCalledWith(
        "testSuites:startTestSuiteRun",
        expect.objectContaining({
          suiteId: "suite-1",
          idempotencyKey: "trigger-1",
          replayRunId: "run-1",
        }),
      );
      expect(prepared).toMatchObject({
        runId: "run-1",
        deduped: true,
        status: "running",
        serverUnreachable: true,
      });
      expect(shouldSkipExecution(prepared)).toBe(true);
      expect(mocks.mutation.mock.calls.map(([name]) => name)).toEqual([
        "testSuites:startTestSuiteRun",
      ]);
      expect(mocks.action).not.toHaveBeenCalled();
    });

    it("adopts a reachable in-flight run before current setup gates can fail it", async () => {
      answerStart(true);
      const prepared = await launch(manager({ status: "connected", listTools: async () => ({ tools: [] }) }), { idempotencyKey: "same-key" });
      expect(prepared).toMatchObject({ runId: "run-1", deduped: true, status: "running" });
      expect(shouldSkipExecution(prepared)).toBe(true);
      await expect(prepared.execute()).rejects.toThrow(/already has an executor/);
      expect(mocks.action).not.toHaveBeenCalled();
      expect(mocks.mutation.mock.calls.map(([name]) => name)).toEqual(["testSuites:startTestSuiteRun"]);
    });

    it("closes a run the start created instead and keeps the refusal", async () => {
      // The lookup found a run but the start did not dedupe into it, e.g.
      // because that run was deleted in between.
      answerLookup(async () => ({ runId: "run-0" }));
      answerStart(false);

      await expect(
        launch(disconnected(), { idempotencyKey: "trigger-1" }),
      ).rejects.toMatchObject({ status: 409, code: "SERVER_UNREACHABLE" });
      expect(mocks.mutation).toHaveBeenCalledWith(
        "testSuites:markSetupPendingIterationsFailed",
        expect.objectContaining({ runId: "run-1" }),
      );
    });

    it("keeps the refusal when the looked-up run went stale before the start", async () => {
      answerLookup(async () => ({ runId: "run-1" }));
      mocks.mutation.mockImplementation(async (name: string) => {
        if (name === "testSuites:startTestSuiteRun") {
          throw new ConvexError({
            code: "IDEMPOTENCY_REPLAY_STALE",
            message: "The run this idempotencyKey named ended without running.",
          });
        }
        return null;
      });

      await expect(
        launch(disconnected(), { idempotencyKey: "trigger-1" }),
      ).rejects.toMatchObject({ status: 409, code: "SERVER_UNREACHABLE" });
      expect(mocks.mutation.mock.calls.map(([name]) => name)).toEqual([
        "testSuites:startTestSuiteRun",
      ]);
    });

    it("replays without replayRunId on a backend that predates it", async () => {
      answerLookup(async () => ({ runId: "run-1" }));
      mocks.mutation.mockImplementation(
        async (name: string, args: Record<string, unknown>) => {
          if (name !== "testSuites:startTestSuiteRun") return null;
          if ("replayRunId" in args) {
            throw new Error("ArgumentValidationError: Object contains extra field `replayRunId`");
          }
          return { runId: "run-1", testCases: [], deduped: true, status: "running" };
        },
      );

      await expect(
        launch(disconnected(), { idempotencyKey: "trigger-1" }),
      ).resolves.toMatchObject({ runId: "run-1", deduped: true });
    });

    it("is not executed by the inline runner either", async () => {
      answerLookup(async () => ({ runId: "run-1" }));
      answerStart(true);

      await expect(
        runEvalsWithManager(
          disconnected() as never,
          request({ idempotencyKey: "trigger-1" }),
        ),
      ).resolves.toMatchObject({ runId: "run-1" });
    });

    it("with no run under its key is still refused", async () => {
      answerLookup(async () => null);

      await expect(
        launch(disconnected(), { idempotencyKey: "trigger-1" }),
      ).rejects.toMatchObject({ status: 409, code: "SERVER_UNREACHABLE" });
      expect(mocks.mutation).not.toHaveBeenCalled();
    });

    it("is still refused when the backend has no lookup", async () => {
      answerLookup(async () => {
        throw new Error(
          "Could not find public function for 'testSuites:findSuiteRunByIdempotencyKey'",
        );
      });

      await expect(
        launch(disconnected(), { idempotencyKey: "trigger-1" }),
      ).rejects.toMatchObject({ status: 409, code: "SERVER_UNREACHABLE" });
      expect(mocks.mutation).not.toHaveBeenCalled();
    });
  });

  it("refuses a connected server whose tools cannot be listed", async () => {
    const failure = await launch(
      manager({
        listTools: async () => {
          throw new Error("tools/list timed out");
        },
        status: "connected",
      }),
    ).catch((error) => error);

    expect(failure).toMatchObject({
      status: 502,
      code: "SERVER_UNREACHABLE",
      message:
        'Could not start eval because "Linear" failed to list tools. Reconnect the server and try again.',
    });
    expect(mocks.mutation).not.toHaveBeenCalled();
    expect(mocks.action).not.toHaveBeenCalled();
  });

  describe("a resume's launch cap", () => {
    // 31 cases × 10 iterations is 310 LLM calls, over the cap; the stopped
    // run left one of them unfinished, which is all the resume runs.
    const tenCallCase = (id: string) => ({
      _id: id,
      title: id,
      runs: 10,
      models: [{ model: "gpt-4o", provider: "openai" }],
      steps: [{ id: "p", kind: "prompt", prompt: "hi" }],
    });

    let readSourceRun: () => unknown;
    let readResumeSelection: () => unknown;

    beforeEach(() => {
      readSourceRun = () => ({ suiteId: "suite-1" });
      readResumeSelection = () => ({
        caseIds: ["case-3"],
        totalCaseCount: 31,
      });
      mocks.query.mockImplementation(async (ref: unknown) => {
        const name = typeof ref === "string" ? ref : getFunctionName(ref as never);
        if (name === "testSuites:listTestCases") {
          return Array.from({ length: 31 }, (_, i) => tenCallCase(`case-${i}`));
        }
        if (name === "testSuites:getTestSuiteRun") return readSourceRun();
        if (name === "testSuites:getTestSuiteRunResumeSelection") {
          return readResumeSelection();
        }
        if (name === "testSuites:getTestSuite") {
          return { projectId: "project-1", environment: { servers: ["s1"] } };
        }
        return null;
      });
    });

    it.each([
      { explicit: true, serverNames: ["stateless"], name: "stateless" },
      { explicit: true, serverNames: undefined, name: "Mailbox" },
      { explicit: false, serverNames: ["stateless"], name: "stateless" },
    ])("sends the $name binding to Convex only for an explicit resume target ($explicit)", async ({ explicit, serverNames, name }) => {
      mocks.mutation.mockImplementation(async (name: string) =>
        name === "testSuites:startTestSuiteRun"
          ? { runId: "run-1", testCases: [], deduped: true, status: "running" }
          : null,
      );
      const connected = manager({ status: "connected", listTools: async () => ({ tools: [] }) });
      if (!serverNames) vi.spyOn(connections, "managerServerLabel").mockReturnValueOnce("Mailbox");
      await launch(connected, {
        resumeFromRunId: "run-stopped",
        resumeServerOverride: explicit,
        serverNames,
      });

      const start = mocks.mutation.mock.calls.find(([name]) => name === "testSuites:startTestSuiteRun");
      expect(start?.[1].resumeFromRunId).toBe("run-stopped");
      expect(start?.[1].environmentOverride).toEqual(explicit ? {
        servers: [name],
        serverBindings: [{ serverName: name, projectServerId: "s1" }],
      } : undefined);
    });

    it("keeps both ID-only targets when display names collide ignoring case", async () => {
      mocks.mutation.mockResolvedValue({
        runId: "run-1", testCases: [], deduped: true, status: "running",
      });
      const connected = manager({ status: "connected", listTools: async () => ({ tools: [] }) });
      connected.listServers = () => ["s1", "s2"];
      vi.spyOn(connections, "managerServerLabel")
        .mockReturnValueOnce("Mailbox")
        .mockReturnValueOnce("mailbox");
      await launch(connected, {
        resumeFromRunId: "run-stopped",
        resumeServerOverride: true,
        serverIds: ["s1", "s2"],
        serverNames: undefined,
      });
      const start = mocks.mutation.mock.calls.find(([name]) => name === "testSuites:startTestSuiteRun");
      expect(start?.[1].environmentOverride).toEqual({
        servers: ["s1", "s2"],
        serverBindings: [
          { serverName: "s1", projectServerId: "s1" },
          { serverName: "s2", projectServerId: "s2" },
        ],
      });
    });

    it("counts only the source run's unfinished cases", async () => {
      const failure = await launch(disconnected(), {
        resumeFromRunId: "run-stopped",
      }).catch((error) => error);

      // Past the cap, and refused by the next gate instead.
      expect(failure).toMatchObject({ code: "SERVER_UNREACHABLE" });
      expect(mocks.query).toHaveBeenCalledWith(expect.anything(), {
        runId: "run-stopped",
      });
    });

    it("counts the iteration count the source ran with when the resume names none", async () => {
      readSourceRun = () => ({
        suiteId: "suite-1",
        configSnapshot: { tests: [{ runs: 1 }, { runs: 1 }] },
      });
      readResumeSelection = () => ({
        caseIds: Array.from({ length: 31 }, (_, i) => `case-${i}`),
        totalCaseCount: 31,
      });
      const failure = await launch(disconnected(), {
        resumeFromRunId: "run-stopped",
      }).catch((error) => error);

      // 31 cases at the source's one iteration, not the suite's ten.
      expect(failure).toMatchObject({ code: "SERVER_UNREACHABLE" });
    });

    it.each([
      ["is gone", () => null],
      [
        "has grown too large to list its cases",
        () => ({ suiteId: "suite-1", status: "failed" }),
      ],
    ])("returns the run a keyed retry started even after its source %s", async (_label, read) => {
      readSourceRun = read;
      readResumeSelection = () => null;
      const fallback = mocks.query.getMockImplementation()!;
      mocks.query.mockImplementation(async (name: unknown, args: unknown) =>
        name === "testSuites:findSuiteRunByIdempotencyKey"
          ? { runId: "run-1" }
          : fallback(name, args),
      );
      mocks.mutation.mockImplementation(async (name: string) =>
        name === "testSuites:startTestSuiteRun"
          ? { runId: "run-1", testCases: [], deduped: true, status: "running" }
          : null,
      );

      const prepared = await launch(disconnected(), {
        resumeFromRunId: "run-stopped",
        idempotencyKey: "resume-1",
      });

      expect(prepared).toMatchObject({ runId: "run-1", deduped: true });
    });

    it.each(["completed", "failed", "cancelled", "timed_out"])(
      "refuses a %s source too large to list its cases, before the cap is skipped",
      async (status) => {
        readSourceRun = () => ({ suiteId: "suite-1", status });
        readResumeSelection = () => null;
        const failure = await launch(disconnected(), {
          resumeFromRunId: "run-stopped",
        }).catch((error) => error);

        expect(failure).toBeInstanceOf(WebRouteError);
        expect(failure).toMatchObject({
          status: 409,
          message: expect.stringContaining("caseIds"),
          details: { reason: "RESUME_SOURCE_TOO_LARGE" },
        });
        expect(mocks.mutation).not.toHaveBeenCalled();
      },
    );

    it.each([
      ["still running", { status: "running" }],
      ["that ran live skills", { status: "failed", manualSkills: true }],
    ])("leaves a source %s to the backend's refusal", async (_label, run) => {
      readSourceRun = () => ({ suiteId: "suite-1", ...run });
      readResumeSelection = () => null;
      const failure = await launch(disconnected(), {
        resumeFromRunId: "run-stopped",
      }).catch((error) => error);

      expect(failure).toMatchObject({ code: "SERVER_UNREACHABLE" });
    });

    it.each([
      [
        "the caller cannot read",
        () => {
          throw new Error("Test suite run not found or unauthorized");
        },
      ],
      ["that does not exist", () => null],
      ["from another suite", () => ({ suiteId: "suite-2" })],
    ])(
      "answers RESUME_SOURCE_NOT_FOUND for a source %s, before anything is written",
      async (_label, read) => {
        readSourceRun = read;
        const failure = await launch(disconnected(), {
          resumeFromRunId: "run-stopped",
        }).catch((error) => error);

        expect(failure).toBeInstanceOf(WebRouteError);
        expect(failure).toMatchObject({
          status: 404,
          code: "NOT_FOUND",
          details: { reason: "RESUME_SOURCE_NOT_FOUND" },
        });
        expect(mocks.mutation).not.toHaveBeenCalled();
      },
    );

    it("fails the launch, before anything is written, when the selection cannot be read", async () => {
      readResumeSelection = () => {
        throw new Error("Read too much data in a single function execution");
      };
      const failure = await launch(disconnected(), {
        resumeFromRunId: "run-stopped",
      }).catch((error) => error);

      expect(failure).toBeInstanceOf(WebRouteError);
      expect(failure).toMatchObject({
        status: 502,
        message: expect.stringContaining(
          "Could not read which cases this resume would run",
        ),
      });
      expect(mocks.mutation).not.toHaveBeenCalled();
    });

    it("does not read an outage reaching the source as a missing run", async () => {
      readSourceRun = () => {
        throw new Error("fetch failed");
      };
      const failure = await launch(disconnected(), {
        resumeFromRunId: "run-stopped",
      }).catch((error) => error);

      expect(failure).toBeInstanceOf(WebRouteError);
      expect(failure.status).not.toBe(404);
    });

    it.each([
      ["inline tests", { tests: [tenCallCase("inline")] }],
      ["a snapshot refresh", { refreshSnapshot: true }],
      ["caseIds", { caseIds: ["case-3"] }],
    ])(
      "refuses a resume beside %s before anything is written",
      async (_label, overrides) => {
        const failure = await launch(disconnected(), {
          resumeFromRunId: "run-stopped",
          ...overrides,
        }).catch((error) => error);

        expect(failure).toMatchObject({
          status: 400,
          details: { reason: "RESUME_SCOPE_CONFLICT" },
        });
        expect(mocks.query).not.toHaveBeenCalled();
        expect(mocks.mutation).not.toHaveBeenCalled();
      },
    );

    it("still counts the whole suite for a launch that is not a resume", async () => {
      await expect(launch(disconnected())).rejects.toMatchObject({
        status: 400,
        code: "VALIDATION_ERROR",
      });
    });
  });

  it("names what a server said when it refused to list its tools", async () => {
    const refusal = new ProtocolError(
      ProtocolErrorCode.InvalidParams,
      'The mock edits "search", which the real server no longer lists. Update the mock to drop that edit.',
    );
    const failure = await launch(
      manager({
        listTools: async () => {
          throw refusal;
        },
        status: "connected",
      }),
    ).catch((error) => error);

    expect(failure).toMatchObject({
      status: 502,
      code: "SERVER_UNREACHABLE",
      message:
        'Could not start eval because "Linear" failed to list tools: The mock edits "search", which the real server no longer lists. Update the mock to drop that edit.',
    });
  });

  it("still launches a benchmark cell against a disconnected target", async () => {
    await launch(disconnected(), {
      source: "benchmark",
      benchmarkRunId: "bench-1",
    }).catch(() => undefined);

    expect(mocks.mutation).toHaveBeenCalledWith(
      "testSuites:startTestSuiteRun",
      expect.objectContaining({ suiteId: "suite-1" }),
    );
  });
});
