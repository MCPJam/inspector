import { ConvexHttpClient } from "convex/browser";
import { afterEach, expect, it, vi } from "vitest";
import {
  getDefaultClientCapabilities,
  MCPClientManager,
  withSkillsExtensionCapability,
} from "@mcpjam/sdk";
import type { MockDefinition } from "@mcpjam/sdk/mocks";
import { serveMock } from "../../mock/route.js";
import { resolvedMock } from "../../mock/__tests__/helpers.js";
import type { RunAssistantTurnOptions } from "../../../utils/assistant-turn.js";
import { dispatchMockInProcess } from "../../../utils/mock-servers.js";
import { runEvalSuiteWithAiSdk } from "../../evals-runner.js";
import {
  getMockInProcessHandler,
  registerMockInProcessHandler,
} from "../../mock/registry.js";
import {
  observeJourneySkills,
  type BenchmarkLaunch,
} from "../benchmark-launch.js";
import type { BenchmarkSkillScope } from "../benchmark-skill-scope.js";
import { journeyScopeCheck, journeyStepFields } from "../journey-dispatch.js";
import { observeBenchmarkSkillScope } from "../preview-skill-turn.js";
import { startSuiteRunWithRecorder } from "../recorder.js";
import { ordersJourney } from "./journey-skill-cases.js";
import { ordersStream } from "./journey-orders-stream.js";

const engine = vi.hoisted(() => vi.fn());
vi.mock("../../mock/call-outcomes.js", () => ({ reportMockOutcome: vi.fn() }));
vi.mock("../../../utils/assistant-turn.js", async (orig) => ({
  ...(await orig<typeof import("../../../utils/assistant-turn.js")>()),
  runAssistantTurn: engine,
  runUnifiedAssistantTurn: engine,
}));

const {
  serverId,
  environmentId,
  runId,
  iterationId,
  pins,
  target,
  prompts,
  dispatch,
} = ordersJourney();
const routingUri = "skill://orders/order-lookup/routing.md";

function orders(marker: string): MockDefinition {
  return {
    serverInfo: { name: "Orders", version: "1.0.0" },
    tools: {
      get_order: {
        description: "Read an order by ID.",
        annotations: { readOnlyHint: true },
        inputSchema: {
          type: "object",
          properties: { id: { type: "string" } },
          required: ["id"],
          additionalProperties: false,
        },
        answer: {
          from: "saved",
          cases: [
            { result: { content: [{ type: "text", text: "O-104: Packed" }] } },
          ],
        },
      },
    },
    resources: {
      "skill://orders/order-lookup/SKILL.md": {
        text: "---\nname: order-lookup\ndescription: Look up Orders status and routing codes.\n---\nUse get_order for status. Read routing.md for routing.\n",
        mimeType: "text/markdown",
      },
      [routingUri]: { text: `Packed: ${marker}\n`, mimeType: "text/markdown" },
    },
  };
}

async function respond(
  input: RunAssistantTurnOptions,
  marker: string,
  order: string[],
) {
  const slot = journeyStepFields(input.extraBodyFields, 0)?.evalAttempt;
  if (!slot) throw new Error("Missing Journey slot");
  const check = journeyScopeCheck(input.extraBodyFields);
  expect(JSON.stringify([input.messages, input.systemPrompt])).not.toContain(
    marker,
  );
  if (slot.phase === "simulation" && slot.step === 0) {
    expect(input.tools).toEqual({});
    expect(check).toBeUndefined();
    order.push("persona");
    return "Which routing code? <END_SESSION>";
  }
  if (!check) throw new Error("Missing skill authorization");
  await check();
  order.push(slot.phase);
  const run = (key: string, args: Record<string, string | string[]>) => {
    const execute = input.tools?.[key]?.execute;
    if (!execute) throw new Error("Missing tool: " + key);
    return execute(args, { toolCallId: key, messages: [], context: {} });
  };
  const name = "orders/order-lookup";
  if (slot.phase === "fixed") {
    expect(await run("loadSkill", { name })).toContain("get_order");
    const key = Object.keys(input.tools ?? {}).find((k) =>
      k.includes("get_order"),
    );
    if (!key) throw new Error("Missing get_order");
    const args = { names: [key] };
    const load = { toolName: "load_mcp_tools", toolCallId: "load" };
    const value = await run(load.toolName, args);
    expect(JSON.stringify(await run(key, { id: "O-104" }))).toContain("Packed");
    return [
      {
        role: "assistant",
        content: [{ type: "tool-call", ...load, input: args }],
      },
      {
        role: "tool",
        content: [
          { type: "tool-result", ...load, output: { type: "json", value } },
        ],
      },
      { role: "assistant", content: "O-104: Packed" },
    ];
  }
  const result = await run("readSkillFile", { name, path: "routing.md" });
  const code = String(result).match(/R-[a-f0-9]{16}/)?.[0];
  expect(code).toBe(marker);
  return code;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function replay(
  version: number,
  marker: string,
  previous?: BenchmarkSkillScope,
  stream?: Awaited<ReturnType<typeof ordersStream>>,
  wrongProject = false,
) {
  const server = orders(marker);
  const manager = new MCPClientManager();
  const original = getMockInProcessHandler();
  const binding = { run: null, bearer: () => "synthetic" };
  const order: string[] = [];
  const posted: unknown[] = [];
  vi.stubGlobal("fetch", async (url: URL, init: RequestInit) => {
    if (stream && String(url) === "https://fixture.test/stream")
      return stream.reply(JSON.parse(String(init.body)), order);
    expect(String(url)).toBe(
      "https://fixture.test/internal/v1/eval-server-skills/evidence",
    );
    posted.push(JSON.parse(String(init.body)));
    order.push("post");
    return Response.json({ status: "stored" });
  });
  registerMockInProcessHandler(async (id, req, door) => {
    expect(id).toBe(serverId);
    expect(door.pinnedVersion).toBe(version);
    return serveMock(req, id, { kind: "in-process", ...door }, {
      resolve: async ({ run }) => resolvedMock({
        mockId: serverId,
        projectId: "project",
        definition: server,
        version,
        ...(run && { run: { ...run, expiresAt: Date.now() + 300000 } }),
      }),
    });
  });
  try {
    const auth = {
      oauthAccessToken: crypto.randomUUID(),
      serverConfig: {
        mock: {
          mockId: serverId,
          version,
          contentHash: marker,
          grantExpiresAt: Date.now() + 300000,
        },
      },
    };
    await manager.connectToServer(
      serverId,
      dispatchMockInProcess(
        {
          url: "https://orders.invalid/mcp",
          mcpProtocolVersion: "2026-07-28",
          clientCapabilities: withSkillsExtensionCapability(
            getDefaultClientCapabilities(),
          ),
          timeout: 5000,
        },
        auth,
        { timeoutMs: 5000 },
        {
          caller: {},
          projectId: "project",
          bearerToken: "synthetic",
          journeyBinding: binding,
          pinnedVersion: version,
          advertiseSkillsExtension: true,
          reauthorize: async () => auth,
        },
      ),
    );
    const authorize = vi.fn(async () => {});
    const skillScope = await observeBenchmarkSkillScope({
      target,
      manager,
      access: { environmentId, authorize, target: { mockVersion: version } },
    });
    const client = new ConvexHttpClient("https://fixture.test");
    const row = {
      _id: iterationId,
      testCaseId: "case",
      iterationNumber: 1,
      status: "pending",
    };
    const query = vi
      .spyOn(client, "query")
      .mockImplementation(async (...[key]) =>
        typeof key === "string"
          ? { status: "running", iterations: [row] }
          : dispatch,
      );
    vi.spyOn(client, "action").mockResolvedValue({});
    const mutation = vi
      .spyOn(client, "mutation")
      .mockImplementation(async (...[key]) => {
        if (String(key) === "testSuites:startTestSuiteRun")
          return {
            runId,
            journeyMockRun: { runId, epoch: 1, version },
            hostConfig: {},
            testCases: [{ query: prompts[0], model: "gpt-5-mini" }],
            configSnapshot: {
              defaultPredicates: [],
              executionVenue: "hosted",
              environment: {
                servers: ["Orders"],
                serverBindings: [
                  { serverName: "Orders", projectServerId: serverId },
                ],
              },
            },
          };
        return { status: "running" };
      });
    const benchmark: BenchmarkLaunch = {
      review: {
        request: {
          projectId: "project",
          suiteId: "suite",
          repetitions: 1,
          skillScope,
        },
        planHash: "plan",
        inputHash: "input",
        pins,
        requestKey: "request",
        allowanceId: "budget",
      },
      admissionClient: client,
      mock: { mockServerId: serverId, mockVersion: version },
      subject: "member",
      binding,
      cellIndex: 0,
      authorizeDiscovery: authorize,
    };
    engine.mockReset();
    if (previous) {
      const { review } = benchmark;
      const stale = {
        ...benchmark,
        review: {
          ...review,
          request: { ...review.request, skillScope: previous },
        },
      };
      await expect(
        observeJourneySkills(stale, manager, environmentId, {}),
      ).rejects.toMatchObject({
        status: 409,
        code: "CONFLICT",
        message: expect.stringContaining("Request a new Benchmark plan"),
      });
      expect(query).not.toHaveBeenCalled();
      expect(mutation).not.toHaveBeenCalled();
      expect(engine).not.toHaveBeenCalled();
      expect(posted).toEqual([]);
    }
    const observedJourneySkills = await observeJourneySkills(
      benchmark,
      manager,
      environmentId,
      {},
    );
    const { recorder } = await startSuiteRunWithRecorder({
      convexClient: client,
      suiteId: "suite",
      environmentId,
      benchmark,
      scenarioSelection: { runner: "scripted-v1", pins: [pins[0]] },
      observedJourneySkills,
      accountsAtRun: [{ serverId, connectionIds: [] }],
    });
    if (stream) engine.mockImplementation(stream.run);
    else engine.mockImplementation(async (input: RunAssistantTurnOptions) => {
      const content = await respond(input, marker, order);
      const newMessages = Array.isArray(content)
        ? content
        : [{ role: "assistant", content }];
      return {
        messages: [...input.messages, ...newMessages],
        newMessages,
        usage: {},
        turnResult: { state: "finished", dispatch: "started" },
        turnTrace: { spans: [] },
      };
    });
    query.mockClear();
    const run = runEvalSuiteWithAiSdk({
      ...(wrongProject && { orgModelConfigTarget: { projectId: "other" } }),
      suiteId: "suite",
      runId,
      recorder,
      convexClient: client,
      convexHttpUrl: "https://fixture.test",
      convexAuthToken: "synthetic",
      mcpClientManager: manager,
      modelApiKeys: {},
      harnessRuntimeVenue: "hosted",
      config: {
        tests: [
          {
            title: "Orders",
            testCaseId: "case",
            query: prompts[0],
            runs: 1,
            model: "gpt-5-mini",
            provider: "openai",
            expectedToolCalls: [],
            promptTurns: [
              { id: "turn", prompt: prompts[0], expectedToolCalls: [] },
            ],
          },
        ],
        environment: { servers: [serverId] },
      },
    });
    if (wrongProject) {
      await expect(run).rejects.toThrow("Review the Journey project");
      expect(query.mock.calls.filter(([key]) => typeof key !== "string")).toEqual([]);
      expect(engine).not.toHaveBeenCalled();
      expect(posted).toEqual([]);
      return skillScope;
    }
    await run;
    if (stream) stream.verify(marker);
    expect(order).toEqual(["fixed", "post", "persona", "simulation", "post"]);
    const followUp: RunAssistantTurnOptions = engine.mock.calls[2][0];
    if (!stream) expect(followUp.discoveryState?.loadedToolIds.size).toBe(1);
    const attempt = mutation.mock.calls.find(
      ([key]) => String(key) === "testSuites:beginEvalRuntimeAttempt",
    )?.[1]?.attemptId;
    expect(attempt).toBeTruthy();
    expect(mutation).toHaveBeenCalledWith(
      "testSuites:updateTestSuiteRun",
      expect.objectContaining({
        status: "completed",
        summary: expect.objectContaining({ passed: 1 }),
      }),
    );
    const scope = { runId, iterationId, serverId, executionAttemptId: attempt };
    const file = skillScope.skills[0].files.find((f) => f.uri === routingUri);
    expect(file).toBeDefined();
    expect(posted).toMatchObject([
      { ...scope, evidence: { turnIndex: 0 } },
      {
        ...scope,
        evidence: {
          turnIndex: 1,
          reads: expect.arrayContaining([
            expect.objectContaining({
              uri: routingUri,
              digest: file?.digest,
              status: "verified",
            }),
          ]),
        },
      },
    ]);
    return skillScope;
  } finally {
    await manager.disconnectAllServers();
    registerMockInProcessHandler(original);
  }
}

it("rejects a different billing project before skill preparation dispatch", async () => {
  vi.stubEnv("CONVEX_HTTP_URL", "https://fixture.test");
  vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "synthetic-service");
  await replay(1, "R-a7979663c91c3321", undefined, undefined, true);
});

it("streams bounded assistant tool continuations and the private persona", async () => {
  vi.stubEnv("CONVEX_HTTP_URL", "https://fixture.test");
  vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "synthetic-service");
  await replay(1, "R-a7979663c91c3321", undefined, await ordersStream());
});

it("replays pinned Orders A/A/B, refusing stale A before dispatch and recording only assistant turns", async () => {
  vi.stubEnv("CONVEX_HTTP_URL", "https://fixture.test");
  vi.stubEnv("MCPJAM_PROGRESSIVE_TOOLS", "on");
  vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "synthetic-service");
  const a = await replay(1, "R-a7979663c91c3321");
  expect(await replay(1, "R-a7979663c91c3321")).toEqual(a);
  const b = await replay(2, "R-8cf023d8d924ab21", a);
  expect(b.skills[0].manifestDigest).not.toEqual(a.skills[0].manifestDigest);
}, 30000);
