/**
 * A v1 eval run connects AS the host it executes under.
 *
 * This path had no host-persona input at all: it passed `undefined` for client
 * capabilities and sent no initialize pins, so a suite pinned to a protocol
 * version, a client identity, or first-page-only pagination ran as a default
 * client that matched nothing the settings page claimed. There is no browser
 * here to send pins, so everything must come from the host — which the route
 * already loads for its harness gate.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getFunctionName } from "convex/server";
import type { RoundLaunch } from "../../../services/evals/recorder.js";
import { Hono } from "hono";

const {
  validateGuestTokenMock,
  prepareEvalRunMock,
  createAuthorizedManagerMock,
  loadSuiteHostConfigMock,
  convexQueryMock,
  convexMutationMock,
} = vi.hoisted(() => ({
  validateGuestTokenMock: vi.fn(),
  prepareEvalRunMock: vi.fn(),
  createAuthorizedManagerMock: vi.fn(),
  loadSuiteHostConfigMock: vi.fn(),
  convexQueryMock: vi.fn(),
  convexMutationMock: vi.fn(),
}));

vi.mock("../../../services/guest-token.js", () => ({
  validateGuestTokenDetailedAsync: validateGuestTokenMock,
}));

vi.mock("../../shared/evals.js", async () => {
  const actual = await vi.importActual<typeof import("../../shared/evals.js")>(
    "../../shared/evals.js",
  );
  return { ...actual, prepareEvalRun: prepareEvalRunMock };
});

vi.mock("../../web/auth.js", async () => {
  const actual =
    await vi.importActual<typeof import("../../web/auth.js")>(
      "../../web/auth.js",
    );
  return { ...actual, createAuthorizedManager: createAuthorizedManagerMock };
});

vi.mock("../../../services/evals/compat-runtime.js", () => ({
  loadSuiteHostConfig: loadSuiteHostConfigMock,
}));

vi.mock("convex/browser", () => ({
  ConvexHttpClient: vi.fn().mockImplementation(function () {
    return {
      setAuth: vi.fn(),
      query: convexQueryMock,
      mutation: convexMutationMock,
      action: vi.fn(),
    };
  }),
}));

import v1Routes from "../index.js";

const PROJECT_ID = "proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx";
const SUITE_ID = "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx";

/** A host that pins one of everything the connection can carry. */
const PINNED_HOST = {
  computer: { kind: "personal" },
  clientCapabilities: { roots: {}, sampling: {} },
  connectionDefaults: { requestTimeout: 12_000 },
  mcpProfile: {
    profileVersion: 1,
    mcpProtocolVersion: "2026-07-28",
    initialize: {
      clientInfo: { name: "Claude Code", version: "2.0.0" },
      supportedProtocolVersions: ["2026-07-28"],
    },
    paginationTraversal: "firstPageOnly",
    mrtrSupport: "none",
  },
  serverConnectionOverrides: {
    "srv-1": {
      mcpProtocolVersionOverride: "2025-11-25",
      requestTimeoutOverride: 4_000,
    },
  },
};

function request(body: Record<string, unknown>, path = "eval-runs"): Promise<Response> {
  const app = new Hono();
  app.route("/api/v1", v1Routes);
  return Promise.resolve(
    app.request(`/api/v1/projects/${PROJECT_ID}/${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer tok",
      },
      body: JSON.stringify(body),
    }),
  );
}

function managerOptions() {
  return createAuthorizedManagerMock.mock.calls[0] ?? [];
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.CONVEX_URL = "https://convex.example.com";
  process.env.CONVEX_HTTP_URL = "https://convex-http.example.com";
  validateGuestTokenMock.mockResolvedValue({ valid: false });
  convexQueryMock.mockImplementation(async (fn: string) => {
    if (fn === "testSuites:getTestSuite") {
      return { _id: SUITE_ID, projectId: PROJECT_ID, name: "Smoke" };
    }
    return null;
  });
  loadSuiteHostConfigMock.mockResolvedValue(PINNED_HOST);
  createAuthorizedManagerMock.mockResolvedValue({
    manager: { disconnectAllServers: vi.fn().mockResolvedValue(undefined) },
    oauthServerUrls: {},
    authenticatedUserId: null,
  });
  prepareEvalRunMock.mockResolvedValue({
    suiteId: SUITE_ID,
    runId: "run1xxxxxxxxxxxxxxxxxxxxxxxxxxxx",
    caseUpsert: { committed: [], failed: [] },
    recorder: { finalize: vi.fn() },
    execute: vi.fn().mockResolvedValue(undefined),
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  delete process.env.CONVEX_URL;
  delete process.env.CONVEX_HTTP_URL;
});

describe("v1 eval run — connects as the run's host", () => {
  it.each([true, false])(
    "projects only the durable client fields when present: %s",
    async (hasClient) => {
      const client = {
        namedHostId: "host-1",
        name: "Frozen client",
        hostStyle: "claude",
        modelId: "haiku",
        source: "attached_host",
        backfilled: true,
        hostConfigId: "private-config",
      };
      convexQueryMock.mockImplementation(async (fn: string) =>
        fn === "testSuites:getTestSuiteRun"
          ? {
              _id: "run1xxxxxxxxxxxxxxxxxxxxxxxxxxxx",
              suiteId: SUITE_ID,
              projectId: PROJECT_ID,
              status: "completed",
              modelSource: "case",
              ...(hasClient ? { client } : {}),
            }
          : null,
      );
      const app = new Hono();
      app.route("/api/v1", v1Routes);
      const response = await app.request(
        `/api/v1/projects/${PROJECT_ID}/eval-runs/run1xxxxxxxxxxxxxxxxxxxxxxxxxxxx`,
        { headers: { Authorization: "Bearer tok" } },
      );
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.modelSource).toBe("case");
      if (hasClient)
        expect(body.client).toEqual({
          id: "host-1",
          name: "Frozen client",
          hostStyle: "claude",
          modelId: "haiku",
          source: "attached_host",
        });
      else expect(body).not.toHaveProperty("client");
    },
  );
  it("resolves inline hosts before authoring and launches with their config", async () => {
    convexQueryMock.mockResolvedValue([{ hostId: "host-1", name: "Claude" }]);
    const response = await request({
      suiteName: "Inline",
      serverIds: ["srv-1"],
      serverNames: ["alpha"],
      hosts: [{ host: "Claude", servers: ["alpha"] }],
      tests: [
        {
          title: "Smoke",
          steps: [{ id: "s1", kind: "prompt", prompt: "Hello" }],
          model: "openai/gpt-4o",
          provider: "openai",
          runs: 1,
        },
      ],
    });
    expect(response.status, await response.clone().text()).toBe(202);
    expect(prepareEvalRunMock.mock.calls[0][1]).toMatchObject({
      namedHostId: "host-1",
      hostAttachments: [
        { namedHostId: "host-1", selectedServerIds: ["srv-1"] },
      ],
    });
    expect(loadSuiteHostConfigMock).toHaveBeenCalledWith(
      expect.anything(),
      undefined,
      "host-1",
    );
  });

  it("rejects inline attachments on existing suites before authoring", async () => {
    const response = await request({
      suiteId: SUITE_ID,
      hosts: [{ host: "Claude" }],
    });
    expect(response.status).toBe(400);
    expect(prepareEvalRunMock).not.toHaveBeenCalled();
  });

  it("rejects unknown inline hosts before authoring or connecting", async () => {
    convexQueryMock.mockResolvedValue([]);
    const response = await request({
      suiteName: "Inline",
      serverIds: ["srv-1"],
      hosts: [{ host: "Missing" }],
      tests: [
        {
          title: "Smoke",
          steps: [{ id: "s1", kind: "prompt", prompt: "Hello" }],
          model: "openai/gpt-4o",
          provider: "openai",
          runs: 1,
        },
      ],
    });
    expect(response.status, await response.clone().text()).toBe(404);
    expect(prepareEvalRunMock).not.toHaveBeenCalled();
    expect(createAuthorizedManagerMock).not.toHaveBeenCalled();
  });
  it("keeps Computer-off execution denied", async () => {
    loadSuiteHostConfigMock.mockResolvedValue({
      ...PINNED_HOST,
      computer: null,
    });
    const response = await request({ suiteId: SUITE_ID, serverIds: ["srv-1"] });
    expect(response.status).toBeLessThan(400);
    expect(managerOptions()[7].pluginComputerRuntime).toBe(false);
  });

  it("sends the host's initialize pins, capabilities and timeouts", async () => {
    const response = await request({ suiteId: SUITE_ID, serverIds: ["srv-1"] });
    expect(response.status).toBeLessThan(400);

    const [, , , , timeoutMs, , clientCapabilities, options] = managerOptions();
    expect(options.pluginComputerRuntime).toBe(false);

    // The host's own request timeout, not the route's 30s default.
    expect(timeoutMs).toBe(12_000);
    // Previously `undefined` — the run advertised whatever the SDK defaults to.
    expect(clientCapabilities).toEqual({ roots: {}, sampling: {} });
    expect(options.initializePins).toEqual(
      expect.objectContaining({
        clientInfo: { name: "Claude Code", version: "2.0.0" },
        supportedProtocolVersions: ["2026-07-28"],
        mcpProtocolVersion: "2026-07-28",
      }),
    );
    // A per-server pin beats the host's batch-level one, per server.
    expect(options.mcpProtocolVersionsByServerId).toEqual({
      "srv-1": "2025-11-25",
    });
    expect(options.requestTimeoutByServerId).toEqual({ "srv-1": 4_000 });
  });

  it("applies the host's conformance knobs", async () => {
    await request({ suiteId: SUITE_ID, serverIds: ["srv-1"] });
    const [, , , , , , , options] = managerOptions();
    // Suppression switches: only the non-default value travels.
    expect(options.initializePins.firstPageOnly).toBe(true);
    expect(options.initializePins.supportsMrtr).toBe(false);
    expect(options.initializePins.suppressListenChannel).toBeUndefined();
  });

  it("reads the enterprise policy from the run's host", async () => {
    loadSuiteHostConfigMock.mockResolvedValue({
      ...PINNED_HOST,
      mcpProfile: {
        ...PINNED_HOST.mcpProfile,
        xaa: { enterpriseManagedAuthorization: "on" },
      },
    });
    await request({ suiteId: SUITE_ID, serverIds: ["srv-1"] });
    const [, , , , , , , options] = managerOptions();
    expect(options).toHaveProperty("xaaPolicy");
  });

  it("stays on the plain defaults for a host that pins nothing", async () => {
    // A suite with no attachment resolves to the default MCPJam host, which
    // pins nothing — the run must look exactly as it did before this change
    // rather than gaining an empty pin object.
    loadSuiteHostConfigMock.mockResolvedValue({});
    await request({ suiteId: SUITE_ID, serverIds: ["srv-1"] });
    const [, , , , timeoutMs, , clientCapabilities, options] = managerOptions();
    expect(timeoutMs).toBe(30_000);
    expect(clientCapabilities).toBeUndefined();
    expect(options.initializePins).toBeUndefined();
    expect(options.mcpProtocolVersionsByServerId).toBeUndefined();
    expect(options.requestTimeoutByServerId).toBeUndefined();
  });
});


describe("isolated round registration", () => {
  it.each(["registered", "cancelled"])("reconciles a lost registration: %s", async (status) => {
    convexQueryMock.mockResolvedValueOnce({
      climb: { projectId: PROJECT_ID, suiteId: SUITE_ID, baselineRunId: "real", serverId: "source" },
      experimentLaunchVersion: 1, rounds: [],
    });
    convexMutationMock.mockRejectedValueOnce(new Error("lost response"))
      .mockResolvedValueOnce({ status })
      .mockResolvedValueOnce({ number: 2, ownsExecution: true });
    const execute = vi.fn().mockResolvedValue(undefined);
    prepareEvalRunMock.mockImplementationOnce(async (_manager, _body, round: RoundLaunch) => {
      const registered = await round.register("run-2");
      return {
        runId: "run-2", suiteId: SUITE_ID, execute,
        recorder: { experiment: registered },
      };
    });
    const response = await request({
      launch: { suiteId: SUITE_ID, serverIds: ["srv-1"], serverNames: ["Docs"] },
      experiment: {
        version: 1, requestKey: "same", baselineRunId: "real", parentRunId: "base",
        kind: "change", aimKey: "pass_rate", mockServerId: "srv-1", mockVersion: 3,
        summary: "Remove lookup", removals: [{kind: "tool", name: "lookup"}],
      },
    }, "climbs/climb-1/launch");
    expect(managerOptions()[7]?.mockPin).toMatchObject({mockServerId: "srv-1", mockVersion: 3});
    expect(convexMutationMock.mock.calls.map(([fn]) => getFunctionName(fn))).toEqual([
      "climbRounds:submit", "climbRounds:cancelUnregistered",
      ...(status === "registered" ? ["climbRounds:submit"] : []),
    ]);
    const claim = convexMutationMock.mock.calls[0][1].executorId;
    expect(claim).toMatch(/^[a-f0-9-]{36}$/);
    expect(claim).not.toBe("same");
    if (status === "registered") {
      expect(convexMutationMock.mock.calls[2][1].executorId).toBe(claim);
      expect(response.status).toBe(202);
      expect(await response.json()).toMatchObject({ runId: "run-2", number: 2 });
      expect(execute).toHaveBeenCalledOnce();
    } else {
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(execute).not.toHaveBeenCalled();
    }
  });
});

describe("live skill launches", () => {
  const route = "climbs/climb-1/launch";
  const launch = {suiteId: SUITE_ID, serverIds: ["srv-1"], serverNames: ["Docs"]};
  const experiment = {
    version: 1, requestKey: "same", baselineRunId: "real", parentRunId: "base",
    kind: "change", aimKey: "pass_rate", mockServerId: "srv-1", mockVersion: 3,
    summary: "Remove lookup", removals: [{kind: "skill", name: "skill://lookup/SKILL.md"}],
  };

  it.each([undefined, false])("refuses a skill removal with liveSkillsEnabled=%s before connecting", async (liveSkillsEnabled) => {
    const response = await request({launch, experiment: {...experiment, liveSkillsEnabled}}, route);
    expect(response.status).toBe(400);
    expect(createAuthorizedManagerMock).not.toHaveBeenCalled();
    expect(prepareEvalRunMock).not.toHaveBeenCalled();
  });

  it("refuses an incompatible client before the mock handshake", async () => {
    vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "fixture-service-token");
    loadSuiteHostConfigMock.mockResolvedValue({harness: "claude-code"});
    convexQueryMock.mockResolvedValueOnce({
      climb: {projectId: PROJECT_ID, suiteId: SUITE_ID, baselineRunId: "real", serverId: "source"},
      experimentLaunchVersion: 1, rounds: [],
    });
    const response = await request({launch, experiment: {...experiment, liveSkillsEnabled: true}}, route);
    expect(response.status).toBe(422);
    expect(createAuthorizedManagerMock).not.toHaveBeenCalled();
    expect(prepareEvalRunMock).not.toHaveBeenCalled();
  });

  it.each([true, false])("checks the pinned mock's negotiation before reservation (active=%s)", async active => {
    vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "fixture-service-token");
    loadSuiteHostConfigMock.mockResolvedValue({});
    convexQueryMock.mockResolvedValueOnce({
      climb: {projectId: PROJECT_ID, suiteId: SUITE_ID, baselineRunId: "real", serverId: "source"},
      experimentLaunchVersion: 1, rounds: [],
    });
    const handshake = Promise.withResolvers<{active: boolean}>();
    const manager = {
      hasServer: () => true, ensureSkillsSupport: vi.fn(() => handshake.promise),
      disconnectAllServers: vi.fn(),
    };
    createAuthorizedManagerMock.mockResolvedValueOnce({manager});
    const pending = request({launch, experiment: {...experiment, liveSkillsEnabled: true}}, route);
    await vi.waitFor(() => expect(manager.ensureSkillsSupport).toHaveBeenCalledWith("srv-1"));
    expect(prepareEvalRunMock).not.toHaveBeenCalled();
    expect(manager.disconnectAllServers).not.toHaveBeenCalled();
    handshake.resolve({active});
    const response = await pending;
    expect(managerOptions()[7]).toMatchObject({advertiseSkillsExtension: true, mockPin: {mockServerId: "srv-1", mockVersion: 3}});
    if (active) {
      expect(response.status).toBe(202);
      expect(prepareEvalRunMock.mock.calls[0]?.[2]).toMatchObject({request: {...experiment, liveSkillsEnabled: true}});
    } else {
      expect(response.status).toBe(422);
      expect(prepareEvalRunMock).not.toHaveBeenCalled();
      expect(manager.disconnectAllServers).toHaveBeenCalledOnce();
    }
  });
});

vi.mock("../../../config.js", async (original) => ({
  ...(await original<typeof import("../../../config.js")>()),
  HOSTED_MODE: true,
}));

describe("attached Benchmark environments", () => {
  const tools = [{ name: "echo", annotations: { readOnlyHint: true } }];
  let modelId: string | undefined;
  let prompts: number;
  beforeEach(() => {
    modelId = "gpt-5-nano";
    prompts = 1;
    convexQueryMock.mockImplementation(async (fn) => {
      switch (typeof fn === "string" ? fn : getFunctionName(fn)) {
        case "testSuites:getTestSuite":
          return {
            _id: SUITE_ID,
            projectId: PROJECT_ID,
            environmentIds: ["attached"],
          };
        case "testSuites:listTestCases":
          return [
            {
              _id: "saved",
              title: "Adopted",
              models: [],
              steps: Array.from({ length: prompts }, (_, i) => ({
                id: String(i),
                kind: "prompt",
                prompt: "Echo",
              })),
            },
          ];
        case "climbs:get":
          return {
            climb: {
              projectId: PROJECT_ID,
              suiteId: SUITE_ID,
              baselineRunId: "real",
              serverId: "source",
            },
            experimentLaunchVersion: 1,
            rounds: [],
          };
        case "climbRounds:reviewedTarget":
          return {
            name: "Echo",
            hostConfig: { ...PINNED_HOST, modelId },
            caseIds: ["saved"],
            repetitions: 2,
          };
        default:
          return null;
      }
    });
  });
  it("still refuses ordinary overrides", async () => {
    const response = await request({ suiteId: SUITE_ID, serverIds: ["mock"] });
    expect(await response.text()).toContain(
      "ENVIRONMENT_SERVERS_NOT_OVERRIDABLE",
    );
    expect(createAuthorizedManagerMock).not.toHaveBeenCalled();
  });
  it.each([
    ["mock", "baseline"],
    ["mock", "change"],
    ["preview", "baseline"],
    ["preview", "change"],
    ["mock", "baseline", "missing model"],
    ["preview", "baseline", "over cap"],
  ])(
    "prepares the reviewed %s %s with the frozen host %#",
    async (kind, arm, refusal) => {
      if (refusal === "missing model") modelId = undefined;
      if (refusal === "over cap") prompts = 151;
      const { previewCatalogHash } = await import("../climb-target.js");
      const pin = (version: number) =>
        kind === "mock"
          ? { kind, serverId: "mock", mockVersion: version }
          : {
              kind,
              serverId: version === 1 ? "source" : "candidate",
              buildId: "v" + version,
              catalogHash: previewCatalogHash(tools),
            };
      const shared = await vi.importActual<
        typeof import("../../shared/evals.js")
      >("../../shared/evals.js");
      prepareEvalRunMock.mockImplementationOnce(shared.prepareEvalRun);
      convexMutationMock.mockReset().mockImplementation(async (fn, args) => {
        switch (typeof fn === "string" ? fn : getFunctionName(fn)) {
          case "testSuites:startExperimentRun":
            return {
              runId: "round",
              experimentOrigin: { ...args.experiment, serverId: "source" },
              testCases: [
                {
                  _id: "saved",
                  models: [{ model: "gpt-5-nano", provider: "openai" }],
                  runs: 2,
                  title: "Adopted",
                  steps: [{ id: "q", kind: "prompt", prompt: "Echo" }],
                },
              ],
            };
          case "climbRounds:submit":
            return { number: 1, ownsExecution: false };
          default:
            return null;
        }
      });
      const change = arm === "change";
      const version = change ? 2 : 1;
      const active = pin(version);
      createAuthorizedManagerMock.mockResolvedValueOnce({
        manager: {
          disconnectAllServers: vi.fn(),
          listServers: () => ["Echo", active.serverId],
          listTools: async () => ({ tools }),
          restrictToolCalls: vi.fn(),
          getInitializationInfo: () => ({
            serverVersion: { version: "v" + version },
          }),
        },
      });
      const response = await request(
        {
          launch: { suiteId: SUITE_ID, serverIds: [active.serverId] },
          experiment: {
            version: 1,
            requestKey: arm,
            baselineRunId: "real",
            parentRunId: change ? "control" : "real",
            kind: arm,
            aimKey: change ? "tokens" : undefined,
            mockServerId: active.serverId,
            mockVersion: kind === "mock" ? version : 0,
            summary: "Check",
            removals: [],
            pair: {
              control: pin(1),
              candidate: pin(2),
              controlRunId: change ? "control" : undefined,
              planHash: "reviewed",
            },
          },
        },
        "climbs/climb-1/launch",
      );
      if (refusal) {
        expect(response.status).toBe(400);
        expect(await response.text()).toContain(
          refusal === "over cap" ? "302 LLM calls" : "have no model",
        );
        expect(convexMutationMock).not.toHaveBeenCalled();
        return;
      }
      await prepareEvalRunMock.mock.results[0].value;
      expect(response.ok, await response.text()).toBe(true);
      expect(loadSuiteHostConfigMock).not.toHaveBeenCalled();
      expect(managerOptions()[3]).toEqual([active.serverId]);
      expect(managerOptions()[4]).toBe(12000);
      expect(convexMutationMock.mock.calls[0][1].launch).toMatchObject({
        caseIds: ["saved"],
        iterationOverride: 2,
      });
    },
  );
});
