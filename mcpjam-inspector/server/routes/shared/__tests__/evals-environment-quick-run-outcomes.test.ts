import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getFunctionName } from "convex/server";
import { MCPClientManager } from "@mcpjam/sdk";
import { createMockMcpClientManager } from "../../mcp/__tests__/helpers/mock-mcp-client-manager.js";

const queryMock = vi.hoisted(() => vi.fn());
const actionMock = vi.hoisted(() => vi.fn());
const mutationMock = vi.hoisted(() => vi.fn(async () => null));
const streamTestCaseMock = vi.hoisted(() => vi.fn());
const runEvalSuiteMock = vi.hoisted(() => vi.fn());

vi.mock("convex/browser", () => ({
  ConvexHttpClient: class MockConvexHttpClient {
    setAuth = vi.fn();
    query = (...args: unknown[]) => queryMock(...args);
    mutation = (...args: unknown[]) => mutationMock(...(args as []));
    action = (...args: unknown[]) => actionMock(...args);
  },
}));

vi.mock("../../../services/evals-runner", async () => {
  const actual = await vi.importActual<
    typeof import("../../../services/evals-runner")
  >("../../../services/evals-runner");
  return {
    ...actual,
    streamTestCase: (...args: unknown[]) => streamTestCaseMock(...args),
    runEvalSuiteWithAiSdk: (...args: unknown[]) => runEvalSuiteMock(...args),
  };
});

vi.mock("../../../utils/org-model-config", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../../utils/org-model-config")>(),
  resolveOrgModelConfig: vi.fn(async () => ({
    aiKeyPolicy: { requireOrgKeys: false }, providers: [],
  })),
}));

import {
  runEvalTestCaseWithManager,
  streamEvalTestCaseWithManager,
} from "../evals";

const RESOLVED = {
  environmentRef: { environmentId: "env-1", name: "Prod", revision: 3 },
  hostId: "host-1",
  hostName: "Claude",
  hostConfigId: "cfg-live",
  effectiveModelId: "openai/gpt-5",
  modelSource: "environment",
  selectedServerIds: ["srv-1"],
  effectiveServerIds: ["srv-1"],
  pluginVersions: [],
  servers: [{ serverId: "srv-1", name: "billing" }],
  serverAttachmentId: "group-1",
};

const EXECUTION = {
  environmentRef: { environmentId: "env-1", name: "Prod", revision: 3 },
  hostId: "host-1",
  hostConfig: {
    id: "cfg-base",
    hostStyle: "claude",
    modelId: "openai/gpt-5",
    systemPrompt: "Frozen prompt.",
    temperature: 0.2,
    serverIds: ["srv-1"],
  },
  hostConfigId: "cfg-iteration",
  model: "openai/gpt-5",
  provider: "openai",
  modelSource: "environment",
  selectedServerIds: ["srv-1"],
  pluginServerIds: [],
  effectiveServerIds: ["srv-1"],
  pluginVersions: [],
  pinnedSkillCount: 0,
};

const clientManagerMocks = createMockMcpClientManager({
  listServers: vi.fn(() => ["srv-1"]),
  hasServer: vi.fn((id: string) => id === "srv-1"),
  getToolsForAiSdk: vi.fn(async () => ({})),
  listTools: vi.fn(async () => ({ tools: [] })),
  getConnectionStatus: vi.fn(() => "connected"),
});
const clientManager = Object.assign(new MCPClientManager(), clientManagerMocks);

let iterationRows: Record<string, unknown> = {};

function baseRequest(runs = 2) {
  return {
    testCaseId: "case-1",
    projectId: "project-1",
    environmentId: "env-1",
    convexAuthToken: "token",
    modelApiKeys: { openai: "sk-test" },
    testCaseOverrides: { query: "Refund the last charge", runs },
  } as Parameters<typeof streamEvalTestCaseWithManager>[1];
}

function commitResponse(iterationIds: string[]) {
  return { iterationIds, execution: EXECUTION, replayed: false };
}

function setCommittedIds(iterationIds: string[]) {
  actionMock.mockImplementation(async (name: string) =>
    name === "testSuites:startQuickRunIterations"
      ? commitResponse(iterationIds)
      : null,
  );
}

async function drain(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = "";
  for (let i = 0; i < 64; i++) {
    const { done, value } = await reader.read();
    if (done) return text;
    text += decoder.decode(value);
  }
  throw new Error("stream did not finish");
}

async function runQuickRun(
  kind: "buffered" | "streamed",
  request: Parameters<typeof streamEvalTestCaseWithManager>[1],
): Promise<Record<string, unknown>> {
  if (kind === "buffered") {
    return await runEvalTestCaseWithManager(clientManager, request) as Record<string, unknown>;
  }
  const stream = await streamEvalTestCaseWithManager(clientManager, request);
  const eventLine = (await drain(stream))
    .split(/\r?\n/)
    .find((line) => line.startsWith("data:") && line.includes('"type":"complete"'));
  if (!eventLine) throw new Error("quick run did not emit a complete event");
  return JSON.parse(eventLine.replace(/^data:\s*/, "")) as Record<string, unknown>;
}

describe("environment Quick outcome reporting", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    iterationRows = {};
    process.env.CONVEX_URL = "https://example.convex.cloud";
    process.env.CONVEX_HTTP_URL = "https://example.convex.site";
    clientManagerMocks.listTools.mockReset().mockResolvedValue({ tools: [] });
    clientManagerMocks.getConnectionStatus.mockReset().mockReturnValue("connected");
    queryMock.mockImplementation(async (
      ref: string | Parameters<typeof getFunctionName>[0],
      args?: unknown,
    ) => {
      const name = typeof ref === "string" ? ref : getFunctionName(ref);
      const queryArgs = args && typeof args === "object"
        ? args as Record<string, unknown>
        : {};
      if (name === "projectEnvironments:resolveEnvironmentForLaunch") return RESOLVED;
      if (name === "testSuites:getTestCase") {
        return {
          _id: "case-1",
          title: "Refund",
          query: "Refund",
          testSuiteId: "suite-1",
          projectId: "project-1",
          models: [{ model: "openai/gpt-5-mini", provider: "openai" }],
        };
      }
      if (name === "testSuites:getSuiteRunServerSelection") {
        return { serverIds: ["srv-1"], serverNames: ["billing"] };
      }
      if (name === "hosts:getHost") {
        return { config: { hostStyle: "claude", systemPrompt: "Live." } };
      }
      if (name === "testSuites:getQuickRunPinnedSkills") {
        return { pinnedSkills: [], skillsExcluded: false };
      }
      if (name === "testSuites:resolveQuickRunPluginServersForExecution") {
        return { servers: [], unavailable: [], droppedSnapshotServerIds: [] };
      }
      if (name === "testSuites:getTestIteration") {
        return typeof queryArgs.iterationId === "string"
          ? iterationRows[queryArgs.iterationId] ?? null
          : null;
      }
      if (name === "testSuites:listTestIterations") return [];
      return null;
    });
    setCommittedIds(["iter-1", "iter-2"]);
    streamTestCaseMock.mockResolvedValue([]);
    runEvalSuiteMock.mockResolvedValue({ quickRunIterationOutcomes: [] });
  });

  afterEach(() => {
    delete process.env.CONVEX_URL;
    delete process.env.CONVEX_HTTP_URL;
  });

  it.each(["buffered", "streamed"] as const)(
    "%s maps ID-less infrastructure and left-recording outcomes to terminal failures",
    async (kind) => {
      setCommittedIds(["iter-1"]);
      for (const marker of [
        { infraError: { message: "proxy failed" } },
        { leftRecording: true },
      ]) {
        const outcome = { evaluation: { passed: false }, ...marker };
        runEvalSuiteMock.mockResolvedValue({
          quickRunIterationOutcomes: [outcome],
        });
        streamTestCaseMock.mockResolvedValue([outcome]);
        const result = await runQuickRun(kind, baseRequest(1));
        expect(result).toMatchObject({
          iteration: null,
          executionSummary: {
            total: 1,
            failed: 1,
            skipped: 0,
            unavailable: 0,
            inProgress: 0,
            iterations: [
              {
                status: "leftRecording" in marker ? "left_recording" : "failed",
              },
            ],
          },
        });
        if (kind === "buffered") expect(result.success).toBe(false);
        else expect(result.iterationId).toBeUndefined();
      }
    },
  );

  it.each(["buffered", "streamed"] as const)(
    "%s does not turn an ID-less timeout into an assertion failure",
    async (kind) => {
      setCommittedIds(["iter-1"]);
      const outcome = {
        evaluation: { passed: false },
        timedOut: true,
      };
      runEvalSuiteMock.mockResolvedValue({ quickRunIterationOutcomes: [outcome] });
      streamTestCaseMock.mockResolvedValue([outcome]);
      const result = await runQuickRun(kind, baseRequest(1));
      expect(result).toMatchObject({
        iteration: null,
        executionSummary: {
          failed: 1,
          completed: 0,
          inProgress: 0,
          iterations: [{ status: "timed_out", result: "timed_out" }],
        },
      });
      if (kind === "buffered") expect(result.success).toBe(false);
    },
  );

  it.each(["buffered", "streamed"] as const)(
    "%s retains an ID-less credit-skipped attempt",
    async (kind) => {
      setCommittedIds(["iter-1"]);
      runEvalSuiteMock.mockResolvedValue({
        quickRunIterationOutcomes: [{
          evaluation: { passed: false },
          skipped: true,
        }],
      });
      streamTestCaseMock.mockResolvedValue([{
        evaluation: { passed: false },
        skipped: true,
      }]);
      const result = await runQuickRun(kind, baseRequest(1));
      expect(result).toMatchObject({
        iteration: null,
        executionSummary: {
          total: 1,
          failed: 0,
          skipped: 1,
          unavailable: 0,
          inProgress: 0,
          iterations: [{ status: "skipped" }],
        },
      });
    },
  );

  it.each(["buffered", "streamed"] as const)(
    "%s keeps a missing first row unavailable instead of substituting a later row",
    async (kind) => {
      setCommittedIds(["iter-1", "iter-2"]);
      iterationRows = {
        "iter-2": { _id: "iter-2", status: "completed", result: "passed" },
      };
      runEvalSuiteMock.mockResolvedValue({
        quickRunIterationOutcomes: [
          { evaluation: { passed: true } },
          { evaluation: { passed: true } },
        ],
      });
      const result = await runQuickRun(kind, baseRequest(2));
      expect(result.iteration).toBeNull();
      expect(result).toMatchObject({
        executionSummary: {
          total: 2,
          completed: 1,
          failed: 0,
          unavailable: 1,
          inProgress: 0,
          iterations: [
            { status: "unavailable" },
            { iterationId: "iter-2", status: "completed" },
          ],
        },
      });
      if (kind === "streamed") expect(result.iterationId).toBeUndefined();
    },
  );
});
