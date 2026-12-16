import { ConvexHttpClient } from "convex/browser";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeServerSkillWire } from "../../../test/support/server-skill-wire.js";
import { setManagerConnections } from "../../../utils/mcp-connections.js";
import {
  checkSkillConnection,
  previewSkillCapture,
  previewTrace,
} from "../experiment-skill-evidence.js";
import {
  startSuiteRunWithRecorder,
  type ExperimentLaunch,
} from "../recorder.js";
import type { ModelMessage } from "ai";

const request: ExperimentLaunch = {
  version: 1,
  liveSkillsEnabled: true,
  requestKey: "key",
  climbId: "c",
  parentRunId: "base",
  baselineRunId: "original",
  mockServerId: "mock",
  mockVersion: 4,
  summary: "Remove lookup",
  kind: "change",
  removals: [
    { kind: "skill", name: "skill://lookup/SKILL.md" },
    { kind: "tool", name: "search" },
  ],
};
const binding = { serverName: "Selected", projectServerId: "mock" };
const configSnapshot = {
  defaultPredicates: [],
  executionVenue: "hosted",
  environment: { servers: ["Selected"], serverBindings: [binding] },
};
const writer = {
  runId: "r",
  configSnapshot,
  mode: "live",
  hostConfig: {},
  testCases: [{ model: "test", query: "List" }],
  experimentOrigin: { ...request, serverId: "source" },
};

function fixture() {
  const client = new ConvexHttpClient("https://fixture.test");
  const mutation = vi.spyOn(client, "mutation").mockResolvedValue(writer);
  const action = vi.spyOn(client, "action").mockResolvedValue(undefined);
  // Keep the baseline lookup off the fetch stub that counts evidence posts.
  vi.spyOn(client, "query").mockResolvedValue({
    configSnapshot: {
      environment: {
        serverBindings: [{ serverName: "Source", projectServerId: "source" }],
      },
    },
  });
  const register = vi.fn(async () => ({ number: 1, ownsExecution: true }));
  const start = () =>
    startSuiteRunWithRecorder({
      convexClient: client,
      suiteId: "s",
      experiment: { request, register, serverId: "source" },
    });
  return { start, action, mutation, register, client };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("manual suite discovery", () => {
  const manualSkills = { serverId: "real", excludedUris: ["skill://private/file"] };
  const saved = {
    ...writer,
    experimentOrigin: undefined,
    manualSkills,
    configSnapshot: {
      ...configSnapshot,
      environment: {
        servers: ["Selected"],
        serverBindings: [{ ...binding, projectServerId: "real" }],
      },
    },
  };
  it.each([
    ["error", false, "failed"],
    ["error", true, "timed out"],
    ["partial", false, "incomplete"],
    ["complete", false, undefined],
  ] as const)("manual %s listing (timeout %s)", async (discovery, timedOut, reason) => {
    const { mutation, client } = fixture();
    mutation.mockResolvedValueOnce(saved);
    const { recorder } = await startSuiteRunWithRecorder({
      convexClient: client, suiteId: "s", idempotencyKey: "key", manualSkills,
    });
    const capture = previewSkillCapture(
      { ...recorder, executionAttemptIdFor: () => "attempt" },
      "iteration",
      () => ({ serverName:"Selected", turnIndex:0, discovery, skills:[], reads:[],
        ...(timedOut ? { timedOut: true } : {}) }),
    );
    if (!reason) {
      expect(capture?.setupFailure).toBeUndefined();
      return;
    }
    expect(capture?.setupFailure).toContain("Ungraded: listing skills on Selected");
    expect(capture?.setupFailure).toContain(reason);
    vi.stubEnv("CONVEX_HTTP_URL", "https://fixture.test");
    vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "fixture-service-token");
    const post = vi.fn(async (_url: URL, _init: RequestInit) => Response.json({status:"duplicate"}));
    vi.stubGlobal("fetch",post);
    await capture?.persist();
    expect(JSON.parse(String(post.mock.calls[0]![1].body)).evidence).toEqual({
      discovery, serverName:"Selected", turnIndex:0, skills:[], reads:[],
    });
  });

  it("starts manual discovery as the signed-in member after background renewal", async () => {
    const session = fixture();
    const background = fixture();
    session.mutation.mockResolvedValueOnce(saved);
    background.mutation.mockRejectedValue(new Error("EVAL_SERVER_SKILL_DENIED"));

    const { recorder } = await startSuiteRunWithRecorder({
      convexClient: background.client,
      manualStartClient: session.client,
      suiteId: "s",
      idempotencyKey: "key",
      manualSkills,
    });

    expect(session.mutation).toHaveBeenCalledWith(
      "testSuites:startTestSuiteRun",
      expect.objectContaining({ manualSkills, idempotencyKey: "key" }),
    );
    expect(session.action).not.toHaveBeenCalled();
    expect(background.action).toHaveBeenCalledOnce();
    expect(recorder.previewSkillTarget?.manual).toBe(true);
  });

  it("uses only the confirmed run binding and exclusions", async () => {
    const { action, mutation, client } = fixture();
    mutation.mockResolvedValueOnce(saved);
    const { recorder } = await startSuiteRunWithRecorder({
      convexClient: client, suiteId: "s", idempotencyKey: "key", manualSkills,
    });
    expect(mutation).toHaveBeenCalledWith("testSuites:startTestSuiteRun",
      expect.objectContaining({ manualSkills }));
    expect(recorder.previewSkillTarget).toEqual({
      ...manualSkills, manual: true, enabled: true, serverName: "Selected", turnIndex: 0,
    });
    expect(recorder.experiment).toBeUndefined();
    expect(action).toHaveBeenCalledOnce();
  });
  it.each([
    { manualSkills: undefined },
    { manualSkills: { ...manualSkills, excludedUris: [] } },
    { configSnapshot },
    { mode: "frozen" },
    { pinnedSkills: [{ serverSkillVersionId: "pin" }] },
  ])("refuses a different snapshot before reservation %j", async (patch) => {
    const { action, mutation, client } = fixture();
    mutation.mockResolvedValueOnce({ ...saved, ...patch });
    await expect(startSuiteRunWithRecorder({
      convexClient: client, suiteId: "s", idempotencyKey: "key", manualSkills,
    })).rejects.toThrow();
    expect(action).not.toHaveBeenCalled();
  });
});

describe("live skill registration", () => {
  it("takes the name from the frozen mock binding and carries only skill removals", async () => {
    const { start, action } = fixture();
    const { recorder } = await start();
    expect(recorder.previewSkillTarget).toEqual({
      enabled: true,
      serverName: "Selected",
      serverId: "mock",
      turnIndex: 0,
      excludedUris: ["skill://lookup/SKILL.md"],
    });
    expect(action).toHaveBeenCalledOnce();
  });
  it("refuses an older writer before registration and reservation", async () => {
    const { start, mutation, register, action } = fixture();
    mutation.mockResolvedValueOnce({
      ...writer,
      experimentOrigin: {
        ...writer.experimentOrigin,
        liveSkillsEnabled: undefined,
      },
    });
    await expect(start()).rejects.toThrow("pinned mock");
    expect(register).not.toHaveBeenCalled();
    expect(action).not.toHaveBeenCalled();
  });
  it.each([
    { mode: "frozen" },
    { skillsExcluded: true },
    { pinnedSkills: [{ serverSkillVersionId: "v" }] },
    { evalServerSkills: [{}] },
    { hostConfig: { harness: "claude-code" } },
    { hostConfig: { agentLoop: "other" } },
    { configSnapshot: { ...configSnapshot, executionVenue: "local" } },
    { testCases: [{ steps: [{ kind: "toolCall" }] }] },
    { testCases: [{ steps: [{ kind: "agent" }] }] },
    { testCases: [{ hostConfigOverride: { harness: "codex" } }] },
    {
      configSnapshot: {
        environment: {
          servers: ["Selected"],
          serverBindings: [binding, binding],
        },
      },
    },
    {
      configSnapshot: {
        environment: {
          servers: ["Selected"],
          serverBindings: [{ ...binding, projectServerId: "real" }],
        },
      },
    },
  ])("stops an unsupported snapshot before reserve %j", async (patch) => {
    const { start, action, mutation } = fixture();
    mutation.mockResolvedValueOnce({ ...writer, ...patch });
    await expect(start()).rejects.toMatchObject({ status: 422 });
    expect(action).not.toHaveBeenCalled();
    expect(mutation).toHaveBeenCalledWith(
      "testSuites:updateTestSuiteRun",
      expect.objectContaining({ status: "failed" }),
    );
  });

  it("checks the selected connection and closes an unsupported group", async () => {
    const wire = await makeServerSkillWire({ inactiveServers: ["mock"] });
    const manager = Object.assign(
      wire,
      {
        hasServer: () => true,
        ensureSkillsSupport: vi.fn(async (key: string) => wire.getSkillsSupport(key)),
        disconnectAllServers: vi.fn(),
      },
    );
    const account = {
      serverId: "mock",
      connectionId: "one",
      label: "First",
      key: "entry",
    };
    setManagerConnections(manager, { mock: [account] });
    await checkSkillConnection(manager, "mock");
    expect(manager.ensureSkillsSupport).toHaveBeenCalledWith("entry");
    expect(manager.disconnectAllServers).not.toHaveBeenCalled();
    setManagerConnections(manager, {
      mock: [account, { ...account, connectionId: "two", key: "other" }],
    });
    await expect(checkSkillConnection(manager, "mock")).rejects.toThrow(
      "one connected mock",
    );
    expect(manager.disconnectAllServers).toHaveBeenCalledOnce();
    expect(manager.ensureSkillsSupport).toHaveBeenCalledOnce();
  });

  it("closes a failed negotiation and preserves its refusal", async () => {
    const refusal = new Error("Connection refused");
    const manager = Object.assign(await makeServerSkillWire(), {
      hasServer: () => true,
      ensureSkillsSupport: vi.fn().mockRejectedValue(refusal),
      disconnectAllServers: vi.fn(),
    });
    await expect(checkSkillConnection(manager, "mock")).rejects.toBe(refusal);
    expect(manager.disconnectAllServers).toHaveBeenCalledOnce();
  });
});

describe("live skill recording", () => {
  it("does not produce evidence for an unrecorded run and refuses missing execution evidence", async () => {
    expect(previewSkillCapture(null, undefined, undefined)).toBeUndefined();
    const { recorder } = await fixture().start();
    expect(() => previewSkillCapture(recorder, "iter", undefined)).toThrow(
      "recorded iteration",
    );
    expect(() =>
      previewSkillCapture(recorder, "iter", () => ({
        serverName: "Selected",
        turnIndex: 0,
        discovery: "complete",
        skills: [],
        reads: [],
      })),
    ).toThrow("confirm the iteration");
  });

  it("coalesces follow-ups, preserves unknown discovery and refuses a missing receipt", async () => {
    vi.stubEnv("CONVEX_HTTP_URL", "https://fixture.test");
    vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "fixture-service-token");
    const post = vi.fn(async (_url: URL, _init: RequestInit) =>
      Response.json({ status: "duplicate" }),
    );
    vi.stubGlobal("fetch", post);
    const { recorder } = await fixture().start();
    const capture = previewSkillCapture(
      { ...recorder, executionAttemptIdFor: () => "attempt" },
      "iteration",
      () => ({
        serverName: "Selected",
        turnIndex: 0,
        discovery: "error",
        skills: [],
        reads: [],
      }),
    );
    if (!capture) throw new Error("Expected a live skill recorder");
    const handlers = capture.observe({
      onPrompt: async () => ({}),
      onFollowUp: async () => ({}),
      onToolCall: async () => ({}),
    });
    await handlers.onPrompt({
      step: { id: "p1", kind: "prompt", prompt: "Lookup" },
      stepIndex: 1,
      turnOrdinal: 1,
    });
    await handlers.onFollowUp?.({
      text: "Continue",
      stepIndex: 2,
      turnOrdinal: 1,
    });
    await capture.persist();
    expect(post).toHaveBeenCalledOnce();
    const init = post.mock.calls[0]![1];
    expect(new Headers(init.headers).has("authorization")).toBe(false);
    expect(init.redirect).toBe("error");
    expect(JSON.parse(String(init.body))).toMatchObject({
      evidence: { discovery: "error", turnIndex: 1 },
    });
    post.mockResolvedValueOnce(Response.json({ status: "unknown" }));
    await expect(capture.persist()).rejects.toThrow(
      "record live skill evidence",
    );
  });

  it("keeps private file contents out of the trace and request payloads without mutating model input", () => {
    const message: ModelMessage = {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolName: "readSkillFile",
          toolCallId: "file",
          output: { type: "text", value: "private file" },
        },
        {
          type: "tool-result",
          toolName: "lookup",
          toolCallId: "other",
          output: { type: "text", value: "public result" },
        },
      ],
    };
    const safe = previewTrace({
      status: "completed",
      passed: true,
      messages: [message],
      toolsCalled: [],
      usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      traceMessagePromptIndices: new Map([[message, 2]]),
      requestPayloads: [],
    });
    expect(safe.traceMessagePromptIndices?.get(safe.messages[0]!)).toBe(2);
    expect(safe.requestPayloads).toBeUndefined();
    expect(JSON.stringify(safe)).not.toContain("private file");
    expect(JSON.stringify(safe)).toContain("public result");
    expect(JSON.stringify(message)).toContain("private file");
  });
});
