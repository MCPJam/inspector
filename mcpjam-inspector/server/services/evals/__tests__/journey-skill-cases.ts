import { canonicalDigest } from "@mcpjam/sdk/contract";
import { ConvexHttpClient } from "convex/browser";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
  type Mock,
} from "vitest";
import {
  getDefaultClientCapabilities,
  MCPClientManager,
  withSkillsExtensionCapability,
} from "@mcpjam/sdk";
import { startSkillsFixture } from "../../../../../sdk/tests/support/skills-fixture.js";
import { previewCatalogHash } from "../../../routes/v1/climb-target.js";
import { registerLazyPreviewTests } from "./lazy-preview-cases.js";
import type { RunAssistantTurnOptions } from "../../../utils/assistant-turn.js";
import { prepareChatV2 } from "../../../utils/chat-v2-orchestration.js";
import { resolveTurnSkills } from "../../environments/turn-skills.js";
import { driveBenchmark, journeySkillSession } from "../benchmark-driver.js";
import {
  observeJourneySkills,
  signBenchmark,
  verifyBenchmarkPreview,
  type BenchmarkLaunch,
} from "../benchmark-launch.js";
import type { DriveHostedEvalTurnParams } from "../drive-hosted-eval-turn.js";
import { journeyScopeCheck, journeyStepFields } from "../journey-dispatch.js";
import { observeBenchmarkSkillScope } from "../preview-skill-turn.js";
import { startSuiteRunWithRecorder } from "../recorder.js";

export function ordersJourney() {
  const serverId = "orders";
  const environmentId = "env";
  const runId = "run";
  const iterationId = "iteration";
  const pins = [{ testCaseId: "case", evalScenarioRevisionId: "revision" }];
  const target = { serverId, serverName: "Orders", excludedUris: [] };
  const prompts = ["Find my order"];
  const launch = {
    runId,
    iterationId,
    pins,
    pinIndex: 0,
    requestKey: "request",
    planHash: "plan",
    inputHash: canonicalDigest({ inputHash: "input", cellIndex: 0 }),
    cellIndex: 0,
  };
  const dispatch = {
    launch,
    caps: { maxSteps: 3, maxOutputTokens: 512 },
    snapshot: {
      prefix: prompts,
      revisionId: "revision",
      revision: 1,
      system: "Check status",
      personaModel: "openai/gpt-5.6-luna",
      maxOutputTokens: 128,
      maxTurns: 2,
      turnMicros: 20,
      totalMicros: 40,
    },
  };
  return { serverId, environmentId, runId, iterationId, pins, target, prompts, launch, dispatch };
}

export function registerJourneySkillTests(
  params: (
    overrides: Partial<DriveHostedEvalTurnParams>,
  ) => DriveHostedEvalTurnParams,
  engine: Mock,
) {
  const { serverId, environmentId, runId, iterationId, pins, target, prompts, launch, dispatch } = ordersJourney();
  async function fixture() {
    const tools = [{ name: "lookup", inputSchema: { type: "object" as const }, annotations: { readOnlyHint: true as const } }];
    const server = await startSkillsFixture({
      tools,
      skills: [
        {
          root: "fixture/order-lookup",
          name: "order-lookup",
          description: "Find an order.",
          body: "Read routing.md.",
          files: [{ path: "routing.md", content: "Alpha" }],
        },
      ],
    });
    const manager = new MCPClientManager();
    onTestFinished(async () => {
      await manager.disconnectAllServers();
      await server.close();
    });
    await manager.connectToServer(serverId, {
      url: server.url,
      clientCapabilities: withSkillsExtensionCapability(
        getDefaultClientCapabilities(),
      ),
    });
    const authorize = vi.fn(async () => {});
    const endpointDigest = canonicalDigest({
      url: server.url,
      authMethod: "none",
    });
    const skillScope = await observeBenchmarkSkillScope({
      target,
      manager,
      access: { environmentId, authorize, target: { endpointDigest } },
    });
    const client = new ConvexHttpClient("https://fixture.test");
    const query = vi.spyOn(client, "query").mockResolvedValue(dispatch);
    const start = vi.spyOn(client, "mutation").mockResolvedValue({
      runId,
      hostConfig: {},
      testCases: [{ query: prompts[0], model: "test" }],
      configSnapshot: {
        defaultPredicates: [],
        executionVenue: "hosted",
        environment: {
          servers: ["Orders"],
          serverBindings: [{ serverName: "Orders", projectServerId: serverId }],
        },
      },
    });
    vi.spyOn(client, "action").mockResolvedValue(undefined);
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
      skillEndpointDigest: endpointDigest,
      subject: "member",
      binding: { run: null, bearer: () => "" },
      cellIndex: 0,
      authorizeDiscovery: authorize,
      preview: {
        kind: "preview",
        serverId,
        buildId: "1.0.0",
        catalogHash: previewCatalogHash(tools),
      },
    };
    const observedJourneySkills = await observeJourneySkills(
      benchmark,
      manager,
      environmentId,
      {},
    );
    const begin = (connectionIds: string[] = []) =>
      startSuiteRunWithRecorder({
        convexClient: client,
        suiteId: "suite",
        environmentId,
        benchmark,
        scenarioSelection: { runner: "scripted-v1", pins: [pins[0]] },
        observedJourneySkills,
        accountsAtRun: [{ serverId, connectionIds }],
      });
    return { begin, manager, benchmark, query, start, skillScope, url: server.url };
  }
  describe("Journey skill execution", () => {
    registerLazyPreviewTests(fixture);
    beforeEach(() => {
      vi.stubEnv("CONVEX_HTTP_URL", "https://fixture.test");
      vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "synthetic-service");
      engine.mockReset();
    });
    afterEach(() => {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
    });
    it("signs fresh scope, refuses credential drift and never retries without the account row", async () => {
      const { begin, start, benchmark, skillScope, manager } = await fixture();
      expect(() =>
        signBenchmark(benchmark, { toolSnapshot: {}, toolSnapshotDebug: {} }),
      ).toThrow();
      await expect(begin(["account"])).rejects.toThrow();
      expect(start).not.toHaveBeenCalled();
      start.mockRejectedValueOnce(new Error("extra field accountsAtRun"));
      await expect(begin()).rejects.toThrow();
      expect(start).toHaveBeenCalledTimes(1);
      const sent = start.mock.calls[0][1];
      expect(sent).toMatchObject({
        accountsAtRun: [{ serverId, connectionIds: [] }],
        benchmarkProof: {
          discoveryHash: canonicalDigest({
            skillScope,
            toolSnapshot: sent.toolSnapshot,
            toolSnapshotDebug: sent.toolSnapshotDebug,
          }),
        },
      });
      skillScope.skills[0].metadataDigest = "0".repeat(64);
      await expect(
        observeJourneySkills(benchmark, manager, environmentId, {}),
      ).rejects.toThrow();
    });
    it.each(["moved", "credential"])(
      "refuses a %s preview before requesting tools",
      async (mode) => {
        const { manager, benchmark } = await fixture();
        const list = vi.spyOn(manager, "listTools");
        const config = manager.getServerConfig(serverId);
        if (!config?.url) throw new Error("Missing preview");
        if (mode === "moved") config.url += "/moved";
        else config.requestInit = { headers: { "X-API-Key": "synthetic" } };
        await expect(
          verifyBenchmarkPreview(benchmark, { manager }, async () => ({ manager })),
        ).rejects.toThrow();
        expect(list).not.toHaveBeenCalled();
      },
    );
    it.each([
      "follow-up",
      "stop",
      "revoked",
      "wrong project",
      "wrong billing project",
      "bad receipt",
      "moved during read",
      "revoked during read",
    ])("records assistant reads only: %s", async (mode) => {
      const { begin, manager, query } = await fixture();
      const { recorder } = await begin();
      recorder.executionAttemptIdFor = () => "attempt";
      const posted: unknown[] = [];
      const order: string[] = [];
      const originalFetch = globalThis.fetch;
      vi.stubGlobal("fetch", async (url: URL, init: RequestInit) => {
        if (url.pathname === "/mcp") return originalFetch(url, init);
        expect(url.pathname).toBe("/internal/v1/eval-server-skills/evidence");
        posted.push(JSON.parse(String(init.body)));
        order.push("post");
        return Response.json({
          status:
            mode === "bad receipt"
              ? "unknown"
              : posted.length === 1
                ? "stored"
                : "duplicate",
        });
      });
      const skills = journeySkillSession(
        recorder,
        iterationId,
        1,
        manager,
        (previewSkillTarget) =>
          prepareChatV2({
            mcpClientManager: manager,
            selectedServers: [serverId],
            modelDefinition: {
              id: "synthetic",
              name: "Synthetic",
              provider: "custom",
            },
            systemPrompt: "Test",
            skills: resolveTurnSkills({
              source: { kind: "none" },
              runtime: { kind: "agent" },
            }),
            previewSkillTarget,
          }),
      );
      const ctx = params({
        ...(mode === "wrong project" && { projectId: "other" }),
        ...(mode === "wrong billing project" && {
          extraBodyFields: { projectId: "other" },
        }),
        mcpClientManager: manager,
        selectedServers: [serverId],
        prepared: await skills.prepare(0),
      });
      if (mode.endsWith("during read")) {
        const read = manager.readResource.bind(manager);
        vi.spyOn(manager, "readResource").mockImplementationOnce(
          async (...args) => {
            const result = await read(...args);
            if (mode === "revoked during read")
              query.mockRejectedValue(new Error("revoked"));
            else {
              const config = manager.getServerConfig(serverId);
              if (!config?.url) throw new Error("Missing preview");
              config.url += "/moved";
            }
            return result;
          },
        );
        const execute = ctx.prepared.allTools.readSkillFile?.execute;
        if (!execute) throw new Error("Missing read tool");
        const value = await execute(
          { name: "orders/order-lookup", path: "routing.md" },
          { toolCallId: "call", messages: [], context: {} },
        );
        expect(String(value)).not.toContain("Alpha");
        expect(manager.readResource).toHaveBeenCalledTimes(1);
        expect(posted).toEqual([]);
        return;
      }
      engine.mockImplementation(async (input: RunAssistantTurnOptions) => {
        const slot = journeyStepFields(input.extraBodyFields, 0)?.evalAttempt;
        if (!slot) throw new Error("No slot");
        const persona = slot.phase === "simulation" && slot.step === 0;
        const check = journeyScopeCheck(input.extraBodyFields);
        if (persona) {
          expect(input.tools).toEqual({});
          expect(check).toBeUndefined();
          expect(JSON.stringify(input.messages)).not.toContain("Alpha");
          order.push("persona");
        } else {
          if (!check) throw new Error("No recheck");
          await check();
          order.push(slot.phase);
          const execute = input.tools?.readSkillFile?.execute;
          if (!execute) throw new Error("Missing read tool");
          const result = await execute(
            { name: "orders/order-lookup", path: "routing.md" },
              { toolCallId: "call", messages: [], context: {} },
          );
          expect(String(result)).toContain("Alpha");
        }
        const content = persona
          ? mode === "stop"
            ? "<END_SESSION>"
            : "Status? <END_SESSION>"
          : "reply";
        const newMessages = [{ role: "assistant", content }];
        return {
          messages: [...input.messages, ...newMessages],
          newMessages,
          usage: {},
          turnResult: { state: "finished", dispatch: "started" },
          turnTrace: { spans: [] },
        };
      });
      if (mode === "revoked")
        query.mockResolvedValue({
          ...dispatch,
          launch: { ...launch, inputHash: "changed" },
        });
      query.mockClear();
      const result = driveBenchmark(ctx, {
        benchmark: recorder.benchmarkJourney,
        recorder,
        runId,
        iterationId,
        prompts,
        skills,
      });
      if (mode.endsWith("project")) {
        await expect(result).rejects.toThrow("Review the Journey");
        expect(query).not.toHaveBeenCalled();
        expect(engine).not.toHaveBeenCalled();
        expect(order).toEqual([]);
        return;
      }
      if (mode === "revoked" || mode === "bad receipt") {
        await expect(result).rejects.toThrow();
        expect(order).toEqual(mode === "revoked" ? [] : ["fixed", "post"]);
        return;
      }
      expect(await result).toEqual({ kind: "completed" });
      expect(order).toEqual([
        "fixed",
        "post",
        "persona",
        ...(mode === "stop" ? [] : ["simulation", "post"]),
      ]);
      expect(posted).toHaveLength(mode === "stop" ? 1 : 2);
      posted.forEach((row, turnIndex) =>
        expect(row).toMatchObject({
          runId,
          iterationId,
          executionAttemptId: "attempt",
          serverId,
          accountRef: "server:orders",
          evidence: {
            turnIndex,
            serverName: "Orders",
            discovery: "complete",
            reads: [
              {
                uri: "skill://fixture/order-lookup/routing.md",
                status: "verified",
              },
            ],
          },
        }),
      );
    });
  });
}
