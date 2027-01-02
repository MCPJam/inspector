import { getFunctionName } from "convex/server";
import { ErrorCode, WebRouteError } from "../../web/errors.js";
import { ModelResolutionRefusalError } from "../../../utils/model-resolution-local.js";
import type { InfraFailureEvidence } from "../../../utils/infra-failure-evidence.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { registerChatStopCases, registerBrowserStop } from "./chat-turn-stop-cases.js";

const stopRows = vi.hoisted(() => new Array<Record<string, unknown>>());
vi.mock("@axiomhq/js", () => ({
  Axiom: class {
    ingest(_dataset: string, events: Record<string, unknown>[]) {
      stopRows.push(...events);
    }
    async flush() {}
  },
}));

/**
 * HOST TARGETING on `POST /v1/chat-sessions/messages` — which ENGINE ran.
 *
 * Every property here is one whose violation is INVISIBLE in the response
 * body, which is exactly how the bug this file exists for reached production:
 * a turn aimed at a Cursor-harness environment answered 200, reported a plain
 * `anthropic/…` model, and had run MCPJam's emulated engine the whole time.
 *
 *   1. A HARNESS HOST DISPATCHES THE HARNESS. Reading the host's `harness`
 *      is not enough — the turn also has to reach `runHarnessTurn` with an MCP
 *      proxy strategy, which it THROWS without whenever servers are selected.
 *      Both are asserted, because either one missing is a silently emulated
 *      turn rather than an error.
 *   2. THE BODY NEVER SUPPLIES THE ENGINE. `harness` in the request is a 400,
 *      and the engine is read only off the config the server fetched.
 *   3. TWO POINTERS THAT DISAGREE ARE REFUSED. A `hostId` contradicting the
 *      environment's own host must not be resolved by precedence.
 *   4. AN UNAVAILABLE RUNTIME IS A NAMED PRE-STREAM REFUSAL. Never a fallback:
 *      the assertion is that no runtime was resolved and no turn was run, not
 *      merely that the status code was unhappy.
 *   5. EVERY TURN NAMES ITS ENGINE. Emulated turns too — a response that says
 *      nothing is indistinguishable from one that ran the harness.
 *
 * The availability gate itself is NOT mocked. It is driven through the real
 * environment (`E2B_API_KEY` and friends), so these tests exercise the same
 * `checkHarnessRuntimeAvailable` chat, swarms and eval admission call, and a
 * new rule added there shows up here.
 */

const {
  queryMock,
  mutationMock,
  fetchHostRuntimeConfigMock,
  resolveEnvironmentForRuntimeMock,
  createManualHostedConnectionMock,
  resolveHostModelDefinitionMock,
  prepareChatV2Mock,
  resolveTurnRuntimeMock,
  runUnifiedAssistantTurnMock,
  persistChatSessionToConvexMock,
  getToolsMock,
  acquirePlaygroundHarnessBoxMock,
  releaseBoxMock,
  backend,
} = vi.hoisted(() => ({
  queryMock: vi.fn(),
  mutationMock: vi.fn(),
  fetchHostRuntimeConfigMock: vi.fn(),
  resolveEnvironmentForRuntimeMock: vi.fn(),
  createManualHostedConnectionMock: vi.fn(),
  resolveHostModelDefinitionMock: vi.fn(),
  prepareChatV2Mock: vi.fn(),
  resolveTurnRuntimeMock: vi.fn(),
  runUnifiedAssistantTurnMock: vi.fn(),
  persistChatSessionToConvexMock: vi.fn(),
  getToolsMock: vi.fn(),
  acquirePlaygroundHarnessBoxMock: vi.fn(),
  releaseBoxMock: vi.fn(),
  backend: { chatEnvironments: true, visibleSkillScope: true },
}));

// The box is the conversation's throwaway machine: a harness turn here binds
// it and never resolves a persistent computer. Only the acquisition is faked.
// The org-key readiness check is the backend's answer; only its sentence is
// faked here.
const credentialRefusalMock = vi.hoisted(() => vi.fn());
vi.mock("../../../utils/harness/playground-box.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../utils/harness/playground-box.js")
  >()),
  acquirePlaygroundHarnessBox: (...args: unknown[]) =>
    acquirePlaygroundHarnessBoxMock(...args),
  playgroundCredentialRefusal: (...args: unknown[]) =>
    credentialRefusalMock(...args),
}));

vi.mock("convex/browser", () => ({
  ConvexHttpClient: class {
    setAuth() {}
    query(...args: unknown[]) {
      const name = typeof args[0] === "string" ? args[0] : getFunctionName(args[0] as Parameters<typeof getFunctionName>[0]);
      if (name === "projects:getProjectCapabilities") return Promise.resolve(backend.chatEnvironments ? { chatEnvironmentVersion: 1 } : {});
      if (name === "projectEnvironments:getCapabilities")
        return Promise.resolve(backend.visibleSkillScope ? { visibleSkillScope: true } : {});
      return queryMock(...args);
    }
    mutation(...args: unknown[]) {
      return mutationMock(...args);
    }
  },
}));

vi.mock("../../../utils/v1-convex-token.js", () => ({
  getConvexBearerForRequest: async () => "convex-jwt",
}));

vi.mock("../../../utils/host-runtime-config.js", () => ({
  fetchHostRuntimeConfig: (...args: unknown[]) =>
    fetchHostRuntimeConfigMock(...args),
}));

vi.mock(
  "../../../services/environments/runtime.js",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../services/environments/runtime.js")
    >()),
    resolveEnvironmentForRuntime: (...args: unknown[]) =>
      resolveEnvironmentForRuntimeMock(...args),
    runtimeServerIds: (spec: { servers: { effectiveServerIds: string[] } }) =>
      spec.servers.effectiveServerIds,
    runtimeServerNames: () => [],
    // Identity stands in for the real projection, which is `runtimeSkills`'s own
    // contract: what these tests are about is WIRING — whether the environment's
    // resolved set reaches the harness engine at all, or is silently replaced by
    // the live project-wide catalog.
    runtimeSkills: (spec: { skills?: unknown[] }) => spec.skills ?? [],
  }),
);

vi.mock("../../web/auth.js", () => ({
  createManualHostedConnection: (...args: unknown[]) =>
    createManualHostedConnectionMock(...args),
}));

vi.mock("../../../utils/org-model-config.js", () => ({
  resolveHostModelDefinition: (...args: unknown[]) =>
    resolveHostModelDefinitionMock(...args),
}));

vi.mock("../../../utils/chat-v2-orchestration.js", () => ({
  prepareChatV2: (...args: unknown[]) => prepareChatV2Mock(...args),
}));

vi.mock("../../../utils/resolve-turn-runtime.js", () => ({
  resolveTurnRuntime: (...args: unknown[]) => resolveTurnRuntimeMock(...args),
}));

vi.mock("../../../utils/turn-execution.js", () => ({
  runUnifiedAssistantTurn: (...args: unknown[]) =>
    runUnifiedAssistantTurnMock(...args),
}));

vi.mock("../../../utils/chat-ingestion.js", () => ({
  persistChatSessionToConvex: (...args: unknown[]) =>
    persistChatSessionToConvexMock(...args),
}));

vi.mock("../../../services/environments/plugin-attribution.js", () => ({
  fetchPluginRuntimeAttribution: async () => null,
}));

vi.mock("../../../utils/analytics.js", () => ({
  captureServerEvent: () => {},
}));

// The delivery event is a PostHog capture; these tests read what it is handed.
const reportSkillsDeliveredMock = vi.hoisted(() => vi.fn());
vi.mock("../../../services/environments/skills-delivered-event.js", () => ({
  reportSkillsDelivered: (...args: unknown[]) =>
    reportSkillsDeliveredMock(...args),
  reportBoxSkillsDelivered: () => {},
}));

import { APP_HARNESS_IDS, RUNNABLE_HARNESS_IDS } from "@mcpjam/sdk/host-config/internal";
import { MCPJAM_HOSTED_ORIGIN } from "../../../config.js";
import { harnessSurfaceRefusal } from "@/shared/harness-descriptors";
import { ORG_KEY_MISSING_MESSAGE } from "@/shared/org-key-surfaces";
import { harnessUsesExternalAccount } from "../../../utils/harness/registry.js";
import chatSessions from "../chat-sessions.js";
import type { TurnSkills } from "../../../services/environments/turn-skills.js";
import { v1OnError } from "../envelope.js";
import * as chatSendTelemetry from "../../../utils/chat-send-telemetry.js";
import { __testing } from "../chat-session-turn.js";
import {
  assertHarnessDispatchable,
  assertHostPointerAgreement,
  engineLabel,
  harnessOfRuntimeConfig,
  hostRoutingSelectionForModel,
  resolveChatSessionEngine,
  toolModeHarnessPolicy,
} from "../chat-session-host-target.js";
import {
  __resetHostedModelCatalogForTests,
  __setHostedCatalogForTests,
} from "../../../services/hosted-model-catalog.js";

const PROJECT = "proj_a";
const MODEL = "anthropic/claude-sonnet-5";
const HOST = "host_claude_code";
const ENVIRONMENT = "env_1";

function turn(body: Record<string, unknown>, apiKey = false) {
  const app = new Hono();
  app.onError(v1OnError);
  if (apiKey) app.use(async (c, next) => {
    c.set("authMethod", "workos_api_key");
    await next();
  });
  app.route("/api/v1", chatSessions);
  return app.request("/api/v1/chat-sessions/messages", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });
}

/** The base body for a FIRST turn that should reach the engine. */
function firstTurn(overrides: Record<string, unknown> = {}) {
  return {
    projectId: PROJECT,
    idempotencyKey: `k-${Math.random()}`,
    message: "hi",
    modelId: MODEL,
    // `read_only` holds on a proxied harness only through the proxy's policy
    // seal, which this fixture's short secret cannot make, so it is refused
    // here. Every harness case opts into `auto` unless it seals.
    toolMode: "auto",
    ...overrides,
  };
}

/** A resolved environment whose host carries `runtimeConfig`. */
function environmentSpec(
  runtimeConfig: Record<string, unknown>,
  hostId = HOST,
) {
  return {
    environmentRef: { environmentId: ENVIRONMENT, name: "prod", revision: 1 },
    host: { hostId, runtimeConfig },
    servers: { effectiveServerIds: ["srv_1"] },
  };
}

const ORIGINAL_ENV = { ...process.env };

beforeEach(() => {
  vi.clearAllMocks();
  backend.chatEnvironments = true;
  backend.visibleSkillScope = true;
  process.env.CONVEX_URL = "https://convex.test";
  process.env.CONVEX_HTTP_URL = "https://convex.test";
  // Everything `isComputersDataPlaneConfigured()` reads. Set here rather than
  // mocked so the REAL availability gate decides.
  process.env.INSPECTOR_SERVICE_TOKEN = "svc";
  process.env.E2B_API_KEY = "e2b";
  process.env.COMPUTERS_TERMINAL_TOKEN_SECRET = "secret";
  delete process.env.MCPJAM_HARNESS_BROKER_DELIVERY;
  __setHostedCatalogForTests([MODEL]);

  mutationMock.mockImplementation(async (ref) => {
    const name = typeof ref === "string" ? ref : getFunctionName(ref);
    if (name === "chatSessions:claimTurnLease")
      return { status: "claimed", turnId: "turn_1" };
    if (name === "projectClients:ensureProjectClient") return { hostId: HOST };
    if (name === "projectEnvironments:ensureAdhocEnvironment")
      return { environment: { environmentId: "env_hidden" } };
    return null;
  });
  fetchHostRuntimeConfigMock.mockResolvedValue({
    ok: true,
    config: { hostId: HOST, modelId: MODEL, selectedServerIds: ["srv_1"] },
  });
  resolveEnvironmentForRuntimeMock.mockImplementation(async (_client, args) => {
    const runtime = await fetchHostRuntimeConfigMock.mock.results.at(-1)?.value;
    const config = runtime?.config ?? {
      modelId: MODEL,
      selectedServerIds: ["srv_1"],
    };
    return {
      ...environmentSpec(config),
      environmentRef: {
        environmentId: args.environmentId,
        name: "",
        revision: 1,
      },
      servers: {
        effectiveServerIds:
          args.overrides?.serverIds ?? config.selectedServerIds ?? [],
      },
    };
  });
  resolveHostModelDefinitionMock.mockResolvedValue({
    id: MODEL,
    provider: "anthropic",
  });
  getToolsMock.mockResolvedValue([]);
  createManualHostedConnectionMock.mockResolvedValue({
    manager: {
      getTools: getToolsMock,
      disconnectAllServers: async () => {},
    },
  });
  prepareChatV2Mock.mockResolvedValue({
    allTools: {},
    enhancedSystemPrompt: "system",
  });
  resolveTurnRuntimeMock.mockResolvedValue({
    runtime: { kind: "hosted", endpointPath: "/stream" },
    modelSource: "mcpjam",
    finalizeUsage: async () => {},
    classifyFailure: () => "failed",
  });
  runUnifiedAssistantTurnMock.mockResolvedValue({
    messages: [],
    assistantMessages: [
      { role: "assistant", content: [{ type: "text", text: "ok" }] },
    ],
    toolCalls: [],
    toolResults: [],
    turnTrace: { turnId: "turn_1", spans: [] },
    usage: { inputTokens: 1, outputTokens: 2 },
    finishReason: "stop",
    aborted: false,
  });
  persistChatSessionToConvexMock.mockResolvedValue({
    outcome: "saved",
    sessionDocId: "cs_1",
    version: 1,
  });
  releaseBoxMock.mockResolvedValue(undefined);
  acquirePlaygroundHarnessBoxMock.mockResolvedValue({
    ok: true,
    box: {
      binding: { sandboxRowId: "row_v1", sandboxId: "sbx_v1" },
      release: releaseBoxMock,
    },
  });
});

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
  __resetHostedModelCatalogForTests();
});

registerChatStopCases({
  rows: stopRows,
  firstTurn,
  engine: runUnifiedAssistantTurnMock,
  prepare: prepareChatV2Mock,
  tools: getToolsMock,
  runtime: resolveTurnRuntimeMock,
  connection: createManualHostedConnectionMock,
  harness: () => {
    resolveEnvironmentForRuntimeMock.mockResolvedValueOnce(
      environmentSpec({ harness: "claude-code", modelId: MODEL }),
    );
    return firstTurn({ environmentId: ENVIRONMENT });
  },
});

describe("host targeting dispatches the real harness", () => {
  it("wires a durable OpenCode API turn to capture managed MCP form input", async () => {
    process.env.MCPJAM_INSPECTOR_PUBLIC_URL = "https://inspector.example.test";
    const createShell = vi.spyOn(BrowserSessionService.prototype, "agentRequest")
      .mockResolvedValue({ sessionId: "cs_1", chatSessionId: "runtime_session" });
    mutationMock.mockImplementation(async (ref) => {
      const name = typeof ref === "string" ? ref : getFunctionName(ref);
      if (name === "chatSessions:claimTurnLease")
        return { status: "claimed", turnId: "turn_1", executionOwnerToken: "owner" };
      if (name === "projectEnvironments:ensureAdhocEnvironment")
        return { environment: { environmentId: "env_hidden" } };
      return null;
    });
    queryMock.mockImplementationOnce(async (ref) => {
      const name = typeof ref === "string" ? ref : getFunctionName(ref);
      return name === "chatSessions:getSession"
        ? { _id: "cs_1", projectId: PROJECT, chatSessionId: "runtime_session", origin: "api", version: 1 }
        : null;
    });
    const spec = environmentSpec({ harness: "opencode", modelId: MODEL });
    fetchHostRuntimeConfigMock.mockResolvedValue({
      ok: true,
      config: { ...spec.host.runtimeConfig, hostId: HOST, selectedServerIds: ["srv_1"] },
    });
    resolveEnvironmentForRuntimeMock.mockResolvedValue({
      ...spec,
      host: { ...spec.host, hostConfigId: "saved_config" },
    });

    try {
      const response = await turn(firstTurn({ hostId: HOST, interactionMode: "durable" }), true);
      expect(await response.json()).toMatchObject({ engine: "harness:opencode" });
      expect(createManualHostedConnectionMock).toHaveBeenCalledWith(
        expect.anything(), expect.anything(), expect.anything(),
        expect.objectContaining({ mrtrInputCollectorForServer: expect.any(Function) }),
      );
      expect(runUnifiedAssistantTurnMock).toHaveBeenCalledWith(expect.objectContaining({
        harnessApiInput: expect.objectContaining({
          turnId: "turn_1", hostId: HOST, hostConfigId: "saved_config", capture: expect.any(Function),
        }),
      }));
    } finally {
      createShell.mockRestore();
    }
  });

  it("refuses a new durable approval on a private relay before starting the vendor", async () => {
    process.env.MCPJAM_INSPECTOR_PUBLIC_URL = "http://localhost:6274";
    const response = await turn(firstTurn({ hostId: HOST, interactionMode: "durable" }), true);
    expect((await response.json()).details.reason).toBe("DURABLE_APPROVAL_PROXY_UNAVAILABLE");
    expect(acquirePlaygroundHarnessBoxMock).not.toHaveBeenCalled();
    expect(runUnifiedAssistantTurnMock).not.toHaveBeenCalled();
  });

  it("refuses required discovery on this unqualified API route before provisioning", async () => {
    resolveEnvironmentForRuntimeMock.mockResolvedValue(environmentSpec({ harness: "claude-code", modelId: MODEL, requireNativeToolDiscovery: true }));
    const response = await turn(firstTurn({ environmentId: ENVIRONMENT }));
    expect(response.status).toBe(409);
    expect(await response.text()).toContain("Native tool discovery");
    expect(acquirePlaygroundHarnessBoxMock).not.toHaveBeenCalled();
    expect(resolveTurnRuntimeMock).not.toHaveBeenCalled();
    expect(runUnifiedAssistantTurnMock).not.toHaveBeenCalled();
  });
  it("continues with deleted pinned servers reported as skipped", async () => {
    resolveEnvironmentForRuntimeMock.mockRejectedValueOnce(new WebRouteError(
      400, ErrorCode.VALIDATION_ERROR, "Server gone is not an available server in this project.",
    ));
    queryMock.mockImplementation(async (ref) => getFunctionName(ref) === "servers:getProjectServers" ? [] : null);
    const response = await turn(firstTurn({ serverIds: ["gone"] }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ skippedServers: [{ serverId: "gone" }] });
    expect(createManualHostedConnectionMock).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ serverIds: [] }), expect.anything(), expect.anything());
  });
  it("runs the environment's harness with its selected MCP servers", async () => {
    resolveEnvironmentForRuntimeMock.mockResolvedValue(
      environmentSpec({ harness: "claude-code", modelId: MODEL }),
    );

    const response = await turn(firstTurn({ environmentId: ENVIRONMENT }));
    const body = await response.json();

    expect(response.status).toBe(200);
    // The engine selector reached the runtime resolver…
    expect(resolveTurnRuntimeMock).toHaveBeenCalledWith(
      expect.objectContaining({ harness: "claude-code" }),
    );
    // …AND the turn carries the plane strategy `runHarnessTurn` throws without
    // whenever servers are selected. Asserting only the first would pass for a
    // turn that could never actually have run the harness.
    expect(runUnifiedAssistantTurnMock).toHaveBeenCalledWith(
      expect.objectContaining({
        harnessMcpProxy: expect.objectContaining({
          plane: "web-authorized",
        }),
        selectedServerIds: ["srv_1"],
      }),
    );
    // The response SAYS which engine ran. This is the field whose absence let
    // a silently emulated turn look identical to a harness one.
    expect(body.engine).toBe("harness:claude-code");
    expect(body.hostId).toBe(HOST);
  });

  it("builds an API turn's tools without the host's approval switch, and nobody is asked", async () => {
    resolveEnvironmentForRuntimeMock.mockResolvedValue(
      environmentSpec({ modelId: MODEL, requireToolApproval: true }),
    );

    const response = await turn(firstTurn({ environmentId: ENVIRONMENT }));

    expect(response.status).toBe(200);
    expect(prepareChatV2Mock).toHaveBeenCalledWith(
      expect.objectContaining({ requireToolApproval: false }),
    );
    expect(runUnifiedAssistantTurnMock).toHaveBeenCalledWith(
      expect.objectContaining({ approvalMode: "auto-deny" }),
    );
  });

  it("runs a harness on an approval host with the switch off, and nobody is asked", async () => {
    resolveEnvironmentForRuntimeMock.mockResolvedValue(
      environmentSpec({ harness: "claude-code", modelId: MODEL, requireToolApproval: true }),
    );

    const response = await turn(firstTurn({ environmentId: ENVIRONMENT }));

    expect(response.status).toBe(200);
    expect(runUnifiedAssistantTurnMock).toHaveBeenCalledWith(
      expect.objectContaining({
        requireToolApproval: false,
        approvalMode: "auto-deny",
      }),
    );
    expect((await response.json()).engine).toBe("harness:claude-code");
  });

  it("holds a read_only harness turn to read-only MCP tools where its calls run", async () => {
    vi.stubEnv("COMPUTERS_TERMINAL_TOKEN_SECRET", "a-sealing-secret-of-32-characters");
    resolveEnvironmentForRuntimeMock.mockResolvedValue(
      environmentSpec({ harness: "claude-code", modelId: MODEL }),
    );
    getToolsMock.mockResolvedValue([
      { name: "search", annotations: { readOnlyHint: true } },
      { name: "delete_item", annotations: { destructiveHint: true } },
    ]);

    const response = await turn(
      firstTurn({ environmentId: ENVIRONMENT, toolMode: "read_only" }),
    );

    expect(response.status).toBe(200);
    // The emulated engine's exclusion and the harness's refusal name the
    // same tool, from the same listing.
    expect(prepareChatV2Mock).toHaveBeenCalledWith(
      expect.objectContaining({ excludeMcpToolNames: ["delete_item"] }),
    );
    expect(runUnifiedAssistantTurnMock).toHaveBeenCalledWith(
      expect.objectContaining({
        harnessToolPolicy: {
          srv_1: {
            mode: "readOnly",
            known: ["search", "delete_item"],
            denied: {
              delete_item: {
                reason: "readOnlyModeUnclassified",
                classification: "destructive",
              },
            },
            unknownTool: "deny",
          },
        },
      }),
    );
  });

  it("returns a reply and skipped servers even when the entire environment is refused", async () => {
    resolveEnvironmentForRuntimeMock.mockResolvedValue(environmentSpec({ harness: "claude-code", modelId: MODEL }));
    createManualHostedConnectionMock.mockResolvedValue({
      manager: { getTools: getToolsMock, disconnectAllServers: async () => {} },
      refusedServers: { srv_1: new WebRouteError(400, ErrorCode.FEATURE_NOT_SUPPORTED, "Hosted mode requires HTTPS server URLs", { refusalReason: "hosted_requires_https" }) },
    });
    const response = await turn(firstTurn({ environmentId: ENVIRONMENT }));
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.skippedServers).toEqual([expect.objectContaining({ serverId: "srv_1", reason: "hosted_requires_https" })]);
    expect(body.skippedServers[0].message).toContain("Use an https:// URL");
    expect(getToolsMock).not.toHaveBeenCalled();
    expect(prepareChatV2Mock).toHaveBeenCalledWith(expect.objectContaining({ selectedServers: [] }));
    expect(runUnifiedAssistantTurnMock).toHaveBeenCalledWith(expect.objectContaining({ selectedServerIds: ["srv_1"], unavailableServerIds: ["srv_1"] }));
    expect(createManualHostedConnectionMock.mock.calls[0][3]).toMatchObject({ tolerateServerRefusals: true });
  });

  it("uses authorized names when an ID-only target cannot connect", async () => {
    createManualHostedConnectionMock.mockResolvedValue({
      manager: { getTools: getToolsMock, disconnectAllServers: async () => {} },
      serverNamesById: { srv_1: "Saved server" },
      refusedServers: { srv_1: new WebRouteError(400, ErrorCode.FEATURE_NOT_SUPPORTED, "Hosted mode requires HTTPS server URLs", { refusalReason: "hosted_requires_https" }) },
    });
    const response = await turn(firstTurn({ serverIds: ["srv_1"] }));
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.skippedServers[0]).toMatchObject({ serverName: "Saved server", reason: "hosted_requires_https" });
    expect(body.skippedServers[0].message).toContain('"Saved server"');
  });

  it("binds the conversation's throwaway box to a harness turn and releases it", async () => {
    resolveEnvironmentForRuntimeMock.mockResolvedValue(
      environmentSpec({ harness: "claude-code", modelId: MODEL }),
    );

    const response = await turn(firstTurn({ environmentId: ENVIRONMENT }));

    expect(response.status).toBe(200);
    expect(acquirePlaygroundHarnessBoxMock).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: PROJECT,
        harness: "claude-code",
        projectEnvironmentId: ENVIRONMENT,
      }),
    );
    // The box reaches the engine as the harness's sandbox binding, so
    // `resolveHarnessSandbox` (the persistent computer) is never asked.
    expect(runUnifiedAssistantTurnMock).toHaveBeenCalledWith(
      expect.objectContaining({
        harnessSandboxBinding: { sandboxRowId: "row_v1", sandboxId: "sbx_v1" },
      }),
    );
    expect(releaseBoxMock).toHaveBeenCalledTimes(1);
  });

  it.each([true])("preserves a plain host sandbox grant with environment runtime %s", async (supported) => {
    backend.chatEnvironments = supported;
    resolveHostModelDefinitionMock.mockResolvedValue({ id: MODEL, provider: "anthropic" });
    fetchHostRuntimeConfigMock.mockResolvedValue({
      ok: true, config: { hostId: HOST, harness: "claude-code", modelId: MODEL, selectedServerIds: ["srv_1"] },
    });
    const response = await turn(firstTurn({ hostId: HOST }));
    expect(response.status).toBe(200);
    expect(acquirePlaygroundHarnessBoxMock).toHaveBeenCalledOnce();
    expect(acquirePlaygroundHarnessBoxMock.mock.calls[0]?.[0].projectEnvironmentId).toBeUndefined();
  });

  it("refuses the turn, before any model call, when no box can be had", async () => {
    resolveEnvironmentForRuntimeMock.mockResolvedValue(
      environmentSpec({ harness: "claude-code", modelId: MODEL }),
    );
    acquirePlaygroundHarnessBoxMock.mockResolvedValue({
      ok: false,
      refusal: { status: 429, error: "limit reached", code: "user_terminal_cap" },
    });

    const response = await turn(firstTurn({ environmentId: ENVIRONMENT }));

    expect(response.status).toBe(429);
    expect(runUnifiedAssistantTurnMock).not.toHaveBeenCalled();
  });

  it("an emulated turn acquires no box", async () => {
    resolveEnvironmentForRuntimeMock.mockResolvedValue(environmentSpec({}));

    await turn(firstTurn({ environmentId: ENVIRONMENT }));

    expect(acquirePlaygroundHarnessBoxMock).not.toHaveBeenCalled();
    expect(runUnifiedAssistantTurnMock).toHaveBeenCalledWith(
      expect.not.objectContaining({ harnessSandboxBinding: expect.anything() }),
    );
  });

  it("reports the skills MCPJam's agent holds just before its engine starts", async () => {
    resolveEnvironmentForRuntimeMock.mockResolvedValue(environmentSpec({}));
    // What `prepareChatV2` holds once the connected servers' skills joined.
    const effectiveSkills = {
      runtime: { kind: "agent" },
      delivered: [
        {
          skillId: "skill://acme/refunds/SKILL.md",
          ref: "acme/refunds",
          name: "refunds",
        },
      ],
    };
    prepareChatV2Mock.mockResolvedValue({
      allTools: {},
      enhancedSystemPrompt: "system",
      effectiveSkills,
    });

    await turn(firstTurn({ environmentId: ENVIRONMENT }));

    expect(reportSkillsDeliveredMock).toHaveBeenCalledTimes(1);
    expect(reportSkillsDeliveredMock).toHaveBeenCalledWith(
      "api",
      effectiveSkills,
    );
    expect(reportSkillsDeliveredMock.mock.invocationCallOrder[0]).toBeLessThan(
      runUnifiedAssistantTurnMock.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it("reports no delivery for a turn whose runtime cannot be resolved", async () => {
    resolveEnvironmentForRuntimeMock.mockResolvedValue(environmentSpec({}));
    prepareChatV2Mock.mockResolvedValue({
      allTools: {},
      enhancedSystemPrompt: "system",
      effectiveSkills: { runtime: { kind: "agent" }, delivered: [] },
    });
    resolveTurnRuntimeMock.mockRejectedValue(new Error("no model rail"));

    await turn(firstTurn({ environmentId: ENVIRONMENT }));

    expect(runUnifiedAssistantTurnMock).not.toHaveBeenCalled();
    expect(reportSkillsDeliveredMock).not.toHaveBeenCalled();
  });

  it("returns a public configuration refusal from organization model resolution", async () => {
    resolveTurnRuntimeMock.mockRejectedValue(new ModelResolutionRefusalError([
      { code: "capability_missing", reason: "Configure the gateway's required API." },
    ]));
    const response = await turn(firstTurn({ hostId: HOST }));
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      code: "FEATURE_NOT_SUPPORTED", details: { code: "capability_missing" },
    });
    expect(runUnifiedAssistantTurnMock).not.toHaveBeenCalled();
  });

  it("returns the hosted model's tool refusal to CLI and API callers", async () => {
    const message = "This model does not support tool calling. Choose a model that supports tools.";
    runUnifiedAssistantTurnMock.mockImplementationOnce(async ({ onEngineError }) => {
      onEngineError({
        message,
        code: "capability_missing",
        httpStatus: 400,
        infra: { source: "backend_model", code: "capability_missing" },
      });
      return { messages: [], assistantMessages: [], toolCalls: [], toolResults: [], aborted: false };
    });
    const response = await turn(firstTurn({ hostId: HOST }));
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      code: "FEATURE_NOT_SUPPORTED",
      message,
      details: { code: "capability_missing" },
    });
  });

  it("returns a public configuration refusal from harness setup", async () => {
    runUnifiedAssistantTurnMock.mockImplementationOnce(async (args: {
      onEngineError: (event: { message: string; infra: InfraFailureEvidence }) => void;
    }) => {
      args.onEngineError({ message: "Configure the gateway's Responses API.",
        infra: { source: "platform_setup", code: "capability_missing", httpStatus: 400 } });
      return { messages: [], assistantMessages: [], toolCalls: [], toolResults: [], aborted: false };
    });
    const response = await turn(firstTurn({ hostId: HOST }));
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      code: "FEATURE_NOT_SUPPORTED", details: { code: "capability_missing" },
    });
    expect(mutationMock).toHaveBeenCalledWith(
      "chatSessions:releaseTurnLease",
      { turnId: "turn_1" },
    );
  });

  it("keeps the turn lease after an uncertain model failure with the same code", async () => {
    runUnifiedAssistantTurnMock.mockImplementationOnce(async (args: {
      onEngineError: (event: { message: string; infra: InfraFailureEvidence }) => void;
    }) => {
      args.onEngineError({
        message: "The provider returned an error.",
        infra: { source: "harness_runtime", code: "capability_missing", httpStatus: 400 },
      });
      return { messages: [], assistantMessages: [], toolCalls: [], toolResults: [], aborted: false };
    });

    expect((await turn(firstTurn({ hostId: HOST }))).status).toBe(500);
    expect(mutationMock).not.toHaveBeenCalledWith(
      "chatSessions:releaseTurnLease",
      expect.anything(),
    );
  });

  it.each([502, 504] as const)(
    "maps %i gateway capacity errors to RATE_LIMITED with Retry-After and LimitRefusal v2",
    async (httpStatus) => {
      const refusal = {
        version: 2,
        code: "mcpjam_rate_limit",
        category: "platform_capacity",
        title: "MCPJam's models are busy",
        summary:
          "MCPJam's models are busy right now. This isn't your credit limit. Retry in 30s.",
        facts: { retryAfterMs: 30000 },
        recovery: {
          version: 2,
          primaryAction: "retry_after_wait",
          actor: "time",
        },
      };
      runUnifiedAssistantTurnMock.mockImplementationOnce(async (args: {
        onEngineError: (event: Record<string, unknown>) => void;
      }) => {
        args.onEngineError({
          message:
            "MCPJam's models are busy right now. This isn't your credit limit. Retry in 30s.",
          code: "provider_error",
          httpStatus,
          isRetryable: true,
          retryAfterMs: 30000,
          refusal,
        });
        return { messages: [], assistantMessages: [], toolCalls: [], toolResults: [], aborted: false };
      });
      const response = await turn(firstTurn({ hostId: HOST }));
      expect(response.status).toBe(429);
      expect(response.headers.get("retry-after")).toBe("30");
      expect(await response.json()).toMatchObject({
        code: "RATE_LIMITED",
        message:
          "MCPJam's models are busy right now. This isn't your credit limit. Retry in 30s.",
        details: { refusal, retryAfterMs: 30000 },
      });
    },
  );

  it("runs the harness an explicit hostId names, using the host's own servers", async () => {
    fetchHostRuntimeConfigMock.mockResolvedValue({
      ok: true,
      config: {
        hostId: HOST,
        harness: "claude-code",
        selectedServerIds: ["srv_from_host"],
      },
    });

    const response = await turn(firstTurn({ hostId: HOST }));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.engine).toBe("harness:claude-code");
    // The server set came off the HOST config, never the request.
    expect(createManualHostedConnectionMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ serverIds: ["srv_from_host"] }),
      expect.anything(),
      expect.anything(),
    );
  });

  it("names the engine on an EMULATED turn too", async () => {
    resolveEnvironmentForRuntimeMock.mockResolvedValue(environmentSpec({}));

    const body = await (
      await turn(firstTurn({ environmentId: ENVIRONMENT }))
    ).json();

    expect(body.engine).toBe("emulated");
    // No harness selector reaches the runtime for a plain host.
    expect(resolveTurnRuntimeMock).toHaveBeenCalledWith(
      expect.not.objectContaining({ harness: expect.anything() }),
    );
  });
});

describe("the conversation's box is released on every exit", () => {
  beforeEach(() => {
    resolveEnvironmentForRuntimeMock.mockResolvedValue(
      environmentSpec({ harness: "claude-code", modelId: MODEL }),
    );
  });

  it("answers without waiting on the release", async () => {
    // The release's `ended` touch can take up to 10s; the caller must not.
    releaseBoxMock.mockReturnValue(new Promise<void>(() => {}));

    const answered = await Promise.race([
      (async () =>
        (await turn(firstTurn({ environmentId: ENVIRONMENT }))).status)(),
      new Promise<"held">((resolve) =>
        setTimeout(() => resolve("held"), 1_000),
      ),
    ]);

    expect(answered).toBe(200);
    expect(releaseBoxMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      "throws",
      () => runUnifiedAssistantTurnMock.mockRejectedValue(new Error("boom")),
    ],
    [
      "reports a failure",
      () =>
        runUnifiedAssistantTurnMock.mockImplementation(
          async (args: { onEngineError: (e: { message: string }) => void }) => {
            args.onEngineError({ message: "engine failed" });
            return {
              messages: [],
              assistantMessages: [],
              toolCalls: [],
              toolResults: [],
              aborted: false,
            };
          },
        ),
    ],
  ])("releases it when the engine %s", async (_label, fail) => {
    fail();

    const response = await turn(firstTurn({ environmentId: ENVIRONMENT }));

    expect(response.status).toBe(500);
    expect(releaseBoxMock).toHaveBeenCalledTimes(1);
  });

  it("releases it when the caller goes away mid-turn", async () => {
    const request = new AbortController();
    runUnifiedAssistantTurnMock.mockImplementation(async () => {
      request.abort();
      return {
        messages: [],
        assistantMessages: [],
        toolCalls: [],
        toolResults: [],
        aborted: true,
      };
    });
    const app = new Hono();
    app.onError(v1OnError);
    app.route("/api/v1", chatSessions);

    await app.request("/api/v1/chat-sessions/messages", {
      method: "POST",
      body: JSON.stringify(firstTurn({ environmentId: ENVIRONMENT })),
      headers: { "content-type": "application/json" },
      signal: request.signal,
    });

    expect(acquirePlaygroundHarnessBoxMock).toHaveBeenCalledWith(
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(releaseBoxMock).toHaveBeenCalledTimes(1);
  });
});

describe("a refused box provision", () => {
  beforeEach(() => {
    resolveEnvironmentForRuntimeMock.mockResolvedValue(
      environmentSpec({ harness: "claude-code", modelId: MODEL }),
    );
  });

  it("maps a 403 to FORBIDDEN", async () => {
    acquirePlaygroundHarnessBoxMock.mockResolvedValue({
      ok: false,
      refusal: { status: 403, error: "not_member" },
    });

    const response = await turn(firstTurn({ environmentId: ENVIRONMENT }));
    const body = await response.json();

    expect(response.status).toBe(403);
    expect(body.code).toBe("FORBIDDEN");
    expect(body.details.reason).toBe("PLAYGROUND_SANDBOX_PROVISION_FAILED");
    expect(response.headers.get("retry-after")).toBeNull();
    expect(runUnifiedAssistantTurnMock).not.toHaveBeenCalled();
  });

  it("maps a 503 at capacity to RATE_LIMITED and keeps the control plane's wait", async () => {
    acquirePlaygroundHarnessBoxMock.mockResolvedValue({
      ok: false,
      refusal: {
        status: 503,
        error: "Playground computer capacity did not become available in time",
        code: "at_capacity",
        retryAfterMs: 2_500,
      },
    });

    const response = await turn(firstTurn({ environmentId: ENVIRONMENT }));
    const body = await response.json();

    // The public contract has no 503: capacity is a rate limit to the caller.
    expect(response.status).toBe(429);
    expect(body.code).toBe("RATE_LIMITED");
    expect(body.details).toMatchObject({
      reason: "PLAYGROUND_SANDBOX_PROVISION_FAILED",
      code: "sandbox_at_capacity",
    });
    expect(response.headers.get("retry-after")).toBe("3");
    expect(runUnifiedAssistantTurnMock).not.toHaveBeenCalled();
  });
});

describe("a native turn the organization's trial no longer covers", () => {
  const SENTENCE =
    "This organization has used its 20 free native harness turns. Upgrade your plan to keep using them, or switch to MCPJam Harness.";
  /** As an API key bound to `org_1` reaches the route. */
  function turnAsOrganization(body: Record<string, unknown>) {
    const app = new Hono();
    app.onError(v1OnError);
    app.use(async (c, next) => {
      c.set("mcpjamOrganizationId", "org_1");
      await next();
    });
    app.route("/api/v1", chatSessions);
    return app.request("/api/v1/chat-sessions/messages", {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
    });
  }
  const forbiddenWithBillingPage = async (response: Response) => {
    const body = await response.json();
    expect(response.status).toBe(403);
    expect(body).toEqual({
      code: "FORBIDDEN",
      message: SENTENCE,
      details: {
        reason: "native_harness_trial_exhausted",
        upgradeUrl: `${MCPJAM_HOSTED_ORIGIN}/organizations/org_1/billing`,
      },
    });
  };

  beforeEach(() => {
    resolveEnvironmentForRuntimeMock.mockResolvedValue(
      environmentSpec({ harness: "claude-code", modelId: MODEL }),
    );
  });

  it("refuses before the computer boots with FORBIDDEN and the billing page", async () => {
    acquirePlaygroundHarnessBoxMock.mockResolvedValue({
      ok: false,
      refusal: {
        status: 409,
        error: SENTENCE,
        code: "native_harness_trial_exhausted",
      },
    });

    await forbiddenWithBillingPage(
      await turnAsOrganization(firstTurn({ environmentId: ENVIRONMENT })),
    );
    expect(runUnifiedAssistantTurnMock).not.toHaveBeenCalled();
  });

  it("answers a lease the trial refused the same way", async () => {
    runUnifiedAssistantTurnMock.mockImplementation(
      async (args: {
        onEngineError: (event: {
          message: string;
          infra?: { source: string; code?: string; httpStatus?: number };
        }) => void;
      }) => {
        args.onEngineError({
          message: SENTENCE,
          infra: {
            source: "platform_setup",
            code: "native_harness_trial_exhausted",
            httpStatus: 403,
          },
        });
        return {
          messages: [],
          assistantMessages: [],
          toolCalls: [],
          toolResults: [],
          aborted: false,
        };
      },
    );

    await forbiddenWithBillingPage(
      await turnAsOrganization(firstTurn({ environmentId: ENVIRONMENT })),
    );
  });
});

describe("a client this API does not run", () => {
  // Refused before any box, runtime or model call, with the reason the caller
  // reads, and the lease is released for a retry.
  const refusedBeforeAnyWork = () => {
    expect(acquirePlaygroundHarnessBoxMock).not.toHaveBeenCalled();
    expect(resolveTurnRuntimeMock).not.toHaveBeenCalled();
    expect(runUnifiedAssistantTurnMock).not.toHaveBeenCalled();
    expect(mutationMock).toHaveBeenCalledWith(
      "chatSessions:releaseTurnLease",
      expect.objectContaining({ turnId: "turn_1" }),
    );
  };

  it.each([
    ["a host", { hostId: HOST }],
    ["an environment", { environmentId: ENVIRONMENT }],
  ])("refuses a client running a vendor's agent loop on %s target", async (_target, pointer) => {
    // Such a host names no `harness`; reading only that field ran it emulated.
    const vsCode = { agentLoop: "copilot-cli", modelId: MODEL };
    fetchHostRuntimeConfigMock.mockResolvedValue({
      ok: true,
      config: { hostId: HOST, ...vsCode, selectedServerIds: ["srv_1"] },
    });
    resolveEnvironmentForRuntimeMock.mockResolvedValue(environmentSpec(vsCode));

    const response = await turn(firstTurn(pointer));
    const body = await response.json();

    expect(response.status).toBe(422);
    expect(body).toMatchObject({
      code: "FEATURE_NOT_SUPPORTED",
      message:
        "The API can't run this client's GitHub Copilot CLI agent yet. " +
        "Use the client in the Playground, or choose a different client.",
      details: {
        reason: "HARNESS_UNAVAILABLE",
        harness: "copilot-cli",
        kind: "surface-agent-loop",
      },
    });
    refusedBeforeAnyWork();
  });

  it("runs the dedicated GitHub Copilot CLI client with servers", async () => {
    // An API turn never forwards; the client's own MCP client takes MCPJam's proxy.
    resolveHostModelDefinitionMock.mockResolvedValue({
      id: "openai/gpt-5.5",
      provider: "openai",
    });
    fetchHostRuntimeConfigMock.mockResolvedValue({
      ok: true,
      config: {
        hostId: HOST,
        harness: "copilot-cli",
        modelId: "openai/gpt-5.5",
        selectedServerIds: ["srv_1"],
      },
    });

    const response = await turn(firstTurn({ hostId: HOST }));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.engine).toBe("harness:copilot-cli");
  });
});

describe("a runtime on the customer's own account (Cursor CLI)", () => {
  const CURSOR_MODEL = "cursor/auto";
  const cursor = { harness: "cursor", modelId: CURSOR_MODEL };
  const pointers = [
    ["a host", { hostId: HOST }],
    ["an environment", { environmentId: ENVIRONMENT }],
  ] as const;
  // The client's own model: a caller omits modelId to run it.
  const cursorTurn = (pointer: Record<string, unknown>) =>
    turn(firstTurn({ ...pointer, modelId: undefined }));

  beforeEach(() => {
    fetchHostRuntimeConfigMock.mockResolvedValue({
      ok: true,
      config: { hostId: HOST, ...cursor, selectedServerIds: ["srv_1"] },
    });
    resolveEnvironmentForRuntimeMock.mockResolvedValue(environmentSpec(cursor));
    resolveHostModelDefinitionMock.mockResolvedValue({
      id: CURSOR_MODEL,
      provider: "cursor",
    });
    credentialRefusalMock.mockResolvedValue(null);
  });

  it("runs here: no runtime declares the API off", () => {
    const ownAccount = RUNNABLE_HARNESS_IDS.filter(harnessUsesExternalAccount);
    expect(ownAccount.length).toBeGreaterThan(0);
    for (const id of ownAccount) {
      expect(harnessSurfaceRefusal(id, "api")).toBeUndefined();
    }
  });

  it.each(pointers)(
    "refuses a turn on %s without a ready key before any box or server",
    async (_target, pointer) => {
      credentialRefusalMock.mockResolvedValue(ORG_KEY_MISSING_MESSAGE);

      const response = await cursorTurn(pointer);
      const body = await response.json();

      expect(response.status).toBe(409);
      expect(body).toMatchObject({
        code: "CONFLICT",
        message: ORG_KEY_MISSING_MESSAGE,
        details: { reason: "EXTERNAL_ACCOUNT_CREDENTIAL_UNAVAILABLE" },
      });
      expect(credentialRefusalMock).toHaveBeenCalledWith(
        expect.objectContaining({ harnessId: "cursor", projectId: PROJECT }),
      );
      expect(createManualHostedConnectionMock).not.toHaveBeenCalled();
      expect(acquirePlaygroundHarnessBoxMock).not.toHaveBeenCalled();
      expect(resolveTurnRuntimeMock).not.toHaveBeenCalled();
      expect(runUnifiedAssistantTurnMock).not.toHaveBeenCalled();
      expect(mutationMock).toHaveBeenCalledWith(
        "chatSessions:releaseTurnLease",
        expect.objectContaining({ turnId: "turn_1" }),
      );
    },
  );

  it.each(pointers)(
    "runs the client on %s on its own model once the key is ready",
    async (_target, pointer) => {
      const response = await cursorTurn(pointer);
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(body.engine).toBe("harness:cursor");
      expect(resolveTurnRuntimeMock).toHaveBeenCalledWith(
        expect.objectContaining({
          harness: "cursor",
          modelDefinition: expect.objectContaining({ id: CURSOR_MODEL }),
        }),
      );
      // The key was checked before the box was asked for.
      expect(acquirePlaygroundHarnessBoxMock).toHaveBeenCalledWith(
        expect.objectContaining({ harness: "cursor" }),
      );
      expect(credentialRefusalMock.mock.invocationCallOrder[0]).toBeLessThan(
        acquirePlaygroundHarnessBoxMock.mock.invocationCallOrder[0]!,
      );
    },
  );

  it("refuses its model named in the body before claiming a turn", async () => {
    const response = await turn(firstTurn({ hostId: HOST, modelId: CURSOR_MODEL }));
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body).toMatchObject({
      message: expect.stringContaining("Target that client without modelId"),
      details: { reason: "MODEL_NOT_RUNNABLE" },
    });
    expect(mutationMock).not.toHaveBeenCalled();
  });

  it("refuses its model on a client whose harness does not choose it", async () => {
    const claudeCode = { harness: "claude-code", modelId: CURSOR_MODEL };
    fetchHostRuntimeConfigMock.mockResolvedValue({
      ok: true,
      config: { hostId: HOST, ...claudeCode, selectedServerIds: ["srv_1"] },
    });
    resolveEnvironmentForRuntimeMock.mockResolvedValue(
      environmentSpec(claudeCode),
    );

    const response = await cursorTurn({ hostId: HOST });

    expect(response.status).toBe(400);
    expect((await response.json()).details).toMatchObject({
      reason: "MODEL_NOT_RUNNABLE",
    });
    expect(credentialRefusalMock).not.toHaveBeenCalled();
    expect(acquirePlaygroundHarnessBoxMock).not.toHaveBeenCalled();
  });
});

describe("the host's saved effort reaches the runtime", () => {
  const selection = (modelId: string) => ({
    modelId,
    source: "hosted",
    settings: { reasoningEffort: "high" },
    fallback: { provider: "none", model: "none" },
  });

  it("hands the selection and its effort to the runtime and prepare, for the same model", async () => {
    resolveEnvironmentForRuntimeMock.mockResolvedValue(
      environmentSpec({ modelSelection: selection(MODEL) }),
    );

    const response = await turn(firstTurn({ environmentId: ENVIRONMENT }));
    expect(response.status).toBe(200);
    expect(resolveTurnRuntimeMock).toHaveBeenCalledWith(
      expect.objectContaining({
        modelSelection: expect.objectContaining({ modelId: MODEL }),
        settings: { reasoningEffort: "high" },
      }),
    );
    expect(prepareChatV2Mock).toHaveBeenCalledWith(
      expect.objectContaining({ reasoningEffort: "high" }),
    );
  });

  it("drops an explicit temperature from the prepare call AND the resume config when the effort is the host's", async () => {
    resolveEnvironmentForRuntimeMock.mockResolvedValue(
      environmentSpec({ modelSelection: selection(MODEL) }),
    );

    const response = await turn(
      firstTurn({ environmentId: ENVIRONMENT, temperature: 0.3 }),
    );
    expect(response.status).toBe(200);
    expect(prepareChatV2Mock.mock.calls.at(-1)![0]).not.toHaveProperty(
      "temperature",
    );
    const [args] = persistChatSessionToConvexMock.mock.calls.at(-1) as [
      { resumeConfig: Record<string, unknown> },
    ];
    expect(args.resumeConfig).not.toHaveProperty("temperature");
    expect(args.resumeConfig.reasoningEffort).toBe("high");
  });

  it("never carries the saved effort onto a different model", async () => {
    resolveEnvironmentForRuntimeMock.mockResolvedValue(
      environmentSpec({ modelSelection: selection("openai/gpt-5") }),
    );

    await turn(firstTurn({ environmentId: ENVIRONMENT }));
    const args = resolveTurnRuntimeMock.mock.calls.at(-1)![0];
    expect("modelSelection" in args).toBe(false);
    expect("settings" in args).toBe(false);
  });

  it("a host with no saved selection is unchanged", async () => {
    resolveEnvironmentForRuntimeMock.mockResolvedValue(environmentSpec({}));

    await turn(firstTurn({ environmentId: ENVIRONMENT }));
    const args = resolveTurnRuntimeMock.mock.calls.at(-1)![0];
    expect("modelSelection" in args).toBe(false);
    expect("settings" in args).toBe(false);
  });
});

describe("the request body never supplies the engine", () => {
  it("REJECTS a body-supplied harness rather than honouring or ignoring it", async () => {
    const response = await turn(
      firstTurn({ serverIds: ["srv_1"], harness: "claude-code" }),
    );

    expect(response.status).toBe(400);
    // Refused at the boundary: no lease, so nothing could have spent.
    expect(mutationMock).not.toHaveBeenCalled();
    expect(runUnifiedAssistantTurnMock).not.toHaveBeenCalled();
  });

  it("reads the harness ONLY from the config the server fetched", async () => {
    // The pointer is the same in both cases; only the SERVER-FETCHED config
    // differs, and it alone decides the engine.
    fetchHostRuntimeConfigMock.mockResolvedValue({
      ok: true,
      config: { hostId: HOST, selectedServerIds: ["srv_1"] },
    });
    const emulated = await (await turn(firstTurn({ hostId: HOST }))).json();
    expect(emulated.engine).toBe("emulated");

    fetchHostRuntimeConfigMock.mockResolvedValue({
      ok: true,
      config: {
        hostId: HOST,
        harness: "claude-code",
        selectedServerIds: ["srv_1"],
      },
    });
    const harnessed = await (await turn(firstTurn({ hostId: HOST }))).json();
    expect(harnessed.engine).toBe("harness:claude-code");
  });

  it("FAILS CLOSED when the host config cannot be loaded", async () => {
    fetchHostRuntimeConfigMock.mockResolvedValue({
      ok: false,
      status: 500,
      error: "convex down",
    });

    const response = await turn(firstTurn({ hostId: HOST }));

    // Never "no host config, therefore emulated": a host we cannot read might
    // be a harness host, and running emulated would misreport the runtime.
    expect(response.status).toBe(502);
    expect(runUnifiedAssistantTurnMock).not.toHaveBeenCalled();
  });
});

describe("two pointers that disagree", () => {
  it("refuses a hostId that contradicts the environment's host", async () => {
    resolveEnvironmentForRuntimeMock.mockResolvedValue(
      environmentSpec({ harness: "claude-code" }, "host_the_env_pins"),
    );
    fetchHostRuntimeConfigMock.mockResolvedValue({
      ok: true,
      config: { hostId: "host_other", selectedServerIds: ["srv_1"] },
    });

    const response = await turn(
      firstTurn({ environmentId: ENVIRONMENT, hostId: "host_other" }),
    );
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.details.reason).toBe("HOST_TARGET_CONFLICT");
    // Both ids are named: the caller has to know which one to drop.
    expect(body.details.environmentHostId).toBe("host_the_env_pins");
    expect(body.details.hostId).toBe("host_other");
    expect(runUnifiedAssistantTurnMock).not.toHaveBeenCalled();
  });

  it("accepts a hostId that AGREES — it is an assertion, not a second target", async () => {
    resolveEnvironmentForRuntimeMock.mockResolvedValue(
      environmentSpec({ harness: "claude-code" }, HOST),
    );
    fetchHostRuntimeConfigMock.mockResolvedValue({
      ok: true,
      config: { hostId: HOST },
    });

    const response = await turn(
      firstTurn({ environmentId: ENVIRONMENT, hostId: HOST }),
    );

    expect(response.status).toBe(200);
    expect((await response.json()).engine).toBe("harness:claude-code");
  });
});

describe("an unavailable harness runtime is refused, never emulated", () => {
  it("names the failing rule and runs NOTHING", async () => {
    // The real gate's `computers-unconfigured` arm: this server is not a
    // computers data plane, so the harness has no box to run on.
    delete process.env.E2B_API_KEY;
    resolveEnvironmentForRuntimeMock.mockResolvedValue(
      environmentSpec({ harness: "claude-code" }),
    );

    const response = await turn(firstTurn({ environmentId: ENVIRONMENT }));
    const body = await response.json();

    expect(response.status).toBe(422);
    expect(body.details.reason).toBe("HARNESS_UNAVAILABLE");
    // The KIND is what a caller branches on; the sentence is free to change.
    expect(body.details.kind).toBe("computers-unconfigured");
    expect(body.details.harness).toBe("claude-code");
    // The whole point: no fallback. Nothing resolved a runtime, nothing ran.
    expect(resolveTurnRuntimeMock).not.toHaveBeenCalled();
    expect(runUnifiedAssistantTurnMock).not.toHaveBeenCalled();
  });

  it("refuses a model the harness could never have been paid for", async () => {
    // A brokered harness authenticates with MCPJam's own credential, so a
    // model MCPJam does not host cannot be paid for. Without this the turn
    // would fall through to the emulated engine (which DOES honour org BYOK)
    // and report the harness's name over it.
    const byokModel = "custom:acme:local-llm";
    resolveHostModelDefinitionMock.mockResolvedValue({
      id: byokModel,
      provider: "custom",
    });
    resolveEnvironmentForRuntimeMock.mockResolvedValue(
      environmentSpec({ harness: "claude-code" }),
    );

    const response = await turn(
      firstTurn({ environmentId: ENVIRONMENT, modelId: byokModel }),
    );
    const body = await response.json();

    // The STATUS is half of the refusal. Asserting only the body would pass for
    // a 200 that carried the refusal as commentary while skipping the engine —
    // a silent 200 is the exact shape this file exists to prevent, so the
    // failure mode must not be able to hide in the field nobody checked.
    expect(response.status).toBe(422);
    expect(body.details.reason).toBe("HARNESS_UNAVAILABLE");
    expect(body.details.kind).toBe("model-not-hosted");
    expect(runUnifiedAssistantTurnMock).not.toHaveBeenCalled();
  });

  it("refuses a hosted-catalog model the host saved to run on the user's own key", async () => {
    // The id is in MCPJam's catalog, but the host's stored legacy selection
    // means own key only. A harness authenticates with MCPJam's credential,
    // so running it would bill MCPJam for a turn the user chose to pay for.
    resolveEnvironmentForRuntimeMock.mockResolvedValue(
      environmentSpec({
        harness: "claude-code",
        modelSelection: { source: "legacy", modelId: MODEL },
      }),
    );

    const response = await turn(firstTurn({ environmentId: ENVIRONMENT }));
    const body = await response.json();

    expect(response.status).toBe(422);
    expect(body.details.reason).toBe("HARNESS_UNAVAILABLE");
    expect(body.details.kind).toBe("model-not-hosted");
    expect(runUnifiedAssistantTurnMock).not.toHaveBeenCalled();
  });

  it("refuses the host's saved effort a harness has not verified — never drops it", async () => {
    resolveEnvironmentForRuntimeMock.mockResolvedValue(
      environmentSpec({
        harness: "claude-code",
        modelSelection: {
          modelId: MODEL,
          source: "hosted",
          settings: { reasoningEffort: "high" },
          fallback: { provider: "none", model: "none" },
        },
      }),
    );

    const response = await turn(firstTurn({ environmentId: ENVIRONMENT }));
    const body = await response.json();

    expect(response.status).toBe(422);
    expect(body.details.reason).toBe("HARNESS_UNAVAILABLE");
    expect(body.details.kind).toBe("setting-unsupported");
    expect(runUnifiedAssistantTurnMock).not.toHaveBeenCalled();
  });

  it("refuses an effort sent WITH THE TURN on a harness host that saved none", async () => {
    resolveEnvironmentForRuntimeMock.mockResolvedValue(
      environmentSpec({ harness: "claude-code" }),
    );

    const response = await turn(
      firstTurn({
        environmentId: ENVIRONMENT,
        toolMode: "auto",
        reasoningEffort: "high",
      }),
    );
    const body = await response.json();

    expect(response.status).toBe(422);
    expect(body.details.reason).toBe("HARNESS_UNAVAILABLE");
    expect(body.details.kind).toBe("setting-unsupported");
    expect(runUnifiedAssistantTurnMock).not.toHaveBeenCalled();
  });

  it("ignores a saved effort that belongs to a different model than the turn's", async () => {
    resolveEnvironmentForRuntimeMock.mockResolvedValue(
      environmentSpec({
        harness: "claude-code",
        modelSelection: {
          modelId: "openai/gpt-5",
          source: "hosted",
          settings: { reasoningEffort: "high" },
          fallback: { provider: "none", model: "none" },
        },
      }),
    );

    const response = await turn(
      firstTurn({ environmentId: ENVIRONMENT, toolMode: "auto" }),
    );
    const body = await response.json();
    expect(body.details?.kind).not.toBe("setting-unsupported");
  });

  it("refuses a read_only harness turn rather than dropping the narrowing", async () => {
    resolveEnvironmentForRuntimeMock.mockResolvedValue(
      environmentSpec({ harness: "claude-code" }),
    );

    // `toolMode` defaults to read_only, which this route applies by withholding
    // tools from the engine it builds — a harness builds its own, so the policy
    // would evaporate while the response still reported it.
    const response = await turn(
      firstTurn({ environmentId: ENVIRONMENT, toolMode: undefined }),
    );
    const body = await response.json();

    expect(response.status).toBe(422);
    expect(body.details.kind).toBe("surface-tool-policy");
    expect(runUnifiedAssistantTurnMock).not.toHaveBeenCalled();
  });

  it("leaves an EMULATED read_only turn alone", async () => {
    resolveEnvironmentForRuntimeMock.mockResolvedValue(environmentSpec({}));

    const response = await turn(
      firstTurn({ environmentId: ENVIRONMENT, toolMode: undefined }),
    );

    expect(response.status).toBe(200);
    expect((await response.json()).engine).toBe("emulated");
  });
});

describe("an environment's skills reach the engine that runs", () => {
  const ENV_SKILL = {
    skillId: "sk_env",
    name: "deploy",
    description: "the environment's own",
    content: "# deploy",
    aggregateHash: "hash_1",
  };

  it("hands the HARNESS the environment's resolved set, with the set that carries its files", async () => {
    resolveEnvironmentForRuntimeMock.mockResolvedValue({
      ...environmentSpec({ harness: "claude-code" }),
      skills: [ENV_SKILL],
    });

    const response = await turn(firstTurn({ environmentId: ENVIRONMENT }));

    expect(response.status).toBe(200);
    const [args] = runUnifiedAssistantTurnMock.mock.calls.at(-1) as [
      Record<string, unknown> & {
        effectiveCapabilities?: { standaloneSkills: { skillId: string }[] };
        skillPlan?: TurnSkills;
      },
    ];
    expect(args.skillPlan?.harness?.skills?.map((s) => s.skillId)).toEqual([
      "sk_env",
    ]);
    expect(
      args.effectiveCapabilities?.standaloneSkills.map((s) => s.skillId),
    ).toEqual(["sk_env"]);
    expect(args.onBoxSkillsWritten).toBeTypeOf("function");
    // The environment captured its server skills; the turn is not live.
    expect(args.skillPlan?.harness?.live).toBe(false);
    // A harness gets its skills on its box: MCPJam's agent is handed no plan,
    // so its prompt describes no skill tools the harness lacks.
    const [prepared] = prepareChatV2Mock.mock.calls.at(-1) as [
      { skills?: TurnSkills },
    ];
    expect(prepared.skills).toBeUndefined();
  });

  it("plans an EMULATED turn's skills from the environment's set", async () => {
    resolveEnvironmentForRuntimeMock.mockResolvedValue({
      ...environmentSpec({}),
      skills: [ENV_SKILL],
    });

    const response = await turn(firstTurn({ environmentId: ENVIRONMENT }));

    expect(response.status).toBe(200);
    expect((await response.json()).engine).toBe("emulated");
    const [{ skills }] = prepareChatV2Mock.mock.calls.at(-1) as [
      { skills: TurnSkills },
    ];
    // An environment's server skills were captured with it, so its plan adds
    // no live ones.
    expect(skills.agent).toEqual({ kind: "environment" });
    expect(skills.delivered.map((ref) => ref.skillId)).toEqual(["sk_env"]);
    // A named environment keeps exactly its own skills.
    expect(
      resolveEnvironmentForRuntimeMock.mock.lastCall?.[1],
    ).not.toHaveProperty("skillScope");
  });

  it("runs a server-list turn on a backend that does not accept skillScope", async () => {
    backend.visibleSkillScope = false;
    resolveEnvironmentForRuntimeMock.mockImplementation(async (_client, args) => {
      if ("skillScope" in args) throw new Error("Server Error");
      return environmentSpec({});
    });

    const response = await turn(firstTurn({ serverIds: ["srv_1"] }));

    expect(response.status).toBe(200);
    expect(resolveEnvironmentForRuntimeMock).toHaveBeenCalledTimes(1);
    expect(runUnifiedAssistantTurnMock).toHaveBeenCalledTimes(1);
  });

  it("records the skills the turn handed its engine, with the environment", async () => {
    resolveEnvironmentForRuntimeMock.mockResolvedValue({
      ...environmentSpec({}),
      skills: [
        { ...ENV_SKILL, provenance: { skillId: "sk_env", name: "deploy" } },
      ],
    });

    await turn(firstTurn({ environmentId: ENVIRONMENT }));

    const persisted = persistChatSessionToConvexMock.mock.calls.at(-1)?.[0] as
      { turnTrace?: Record<string, unknown> } | undefined;
    expect(persisted?.turnTrace).toMatchObject({
      environmentAtTurn: {
        environmentId: ENVIRONMENT,
        name: "prod",
        revision: 1,
      },
      skillsAtTurn: [{ skillId: "sk_env", name: "deploy" }],
    });
  });

  it("delivers an environment's EMPTY set as empty rather than leaving the box alone", async () => {
    resolveEnvironmentForRuntimeMock.mockResolvedValue({
      ...environmentSpec({ harness: "claude-code" }),
      skills: [],
    });

    await turn(firstTurn({ environmentId: ENVIRONMENT }));

    // "This environment delivers no skills" is a real answer, and a different
    // one from "unknown". An omitted field would mean the latter.
    const [args] = runUnifiedAssistantTurnMock.mock.calls.at(-1) as [
      { skillPlan?: TurnSkills },
    ];
    expect(args.skillPlan?.harness).toMatchObject({ mode: "environment", skills: [] });
  });

  it("reads an environment that names no skills as one with none, on both engines", async () => {
    // `skills` is an additive field — an older backend omits it entirely. Its
    // turn plans no skills for MCPJam's agent, so a harness gets none either,
    // never some other source's.
    const spec = environmentSpec({ harness: "claude-code" });
    expect(spec).not.toHaveProperty("skills");
    resolveEnvironmentForRuntimeMock.mockResolvedValue(spec);

    await turn(firstTurn({ environmentId: ENVIRONMENT }));

    const [args] = runUnifiedAssistantTurnMock.mock.calls.at(-1) as [
      { skillPlan?: TurnSkills },
    ];
    expect(args.skillPlan?.harness).toMatchObject({ mode: "environment", skills: [] });
  });

  it("gives a host's turn its client's skill selection, live on its servers", async () => {
    fetchHostRuntimeConfigMock.mockResolvedValue({
      ok: true,
      config: {
        hostId: HOST,
        harness: "claude-code",
        selectedServerIds: ["srv_1"],
      },
    });
    resolveEnvironmentForRuntimeMock.mockImplementation(
      async (_client, args) => ({
        ...environmentSpec({
          hostId: HOST,
          harness: "claude-code",
          selectedServerIds: ["srv_1"],
        }),
        environmentRef: {
          environmentId: args.environmentId,
          name: "",
          revision: 1,
        },
        skills: [ENV_SKILL],
      }),
    );

    await turn(firstTurn({ hostId: HOST }));

    // The client's selection, all visible by default, is the backend's scope.
    expect(resolveEnvironmentForRuntimeMock.mock.lastCall?.[1]).toMatchObject({
      skillScope: "visible",
    });
    const [args] = runUnifiedAssistantTurnMock.mock.calls.at(-1) as [
      { skillPlan?: TurnSkills },
    ];
    expect(args.skillPlan?.harness?.skills?.map((s) => s.skillId)).toEqual([
      "sk_env",
    ]);
    expect(args.skillPlan?.harness?.live).toBe(true);
  });
});

describe("a pointer-reached harness must survive the NEXT turn", () => {
  it("refuses hostId alongside serverIds, where the engine could not survive", async () => {
    // The shape the continuation guard cannot recognise: `serverIds` pins, so a
    // bare turn two looks like an ordinary serverIds turn, resolves no host and
    // runs the EMULATED engine on a session established on the harness. Refused
    // where it is created, because turn two is too late to tell.
    fetchHostRuntimeConfigMock.mockResolvedValue({
      ok: true,
      config: { hostId: HOST, harness: "claude-code" },
    });

    const response = await turn(
      firstTurn({ hostId: HOST, serverIds: ["srv_1"] }),
    );
    const body = await response.json();

    expect(response.status).toBe(422);
    expect(body.details.reason).toBe("HARNESS_UNAVAILABLE");
    expect(body.details.kind).toBe("surface-unpinnable-host");
    // Both escapes are named, so the refusal is actionable rather than a wall.
    expect(body.message).toMatch(/environmentId/);
    expect(body.message).toMatch(/allowedServerIds/);
    expect(resolveTurnRuntimeMock).not.toHaveBeenCalled();
    expect(runUnifiedAssistantTurnMock).not.toHaveBeenCalled();
  });

  it("reports the SHAPE first, not a tool policy the caller could fix", async () => {
    // `toolMode` defaults to read_only, which a harness also refuses — but that
    // one is fixable in the next request and this one is not. Surfacing the
    // cheap refusal first would send the caller away to fix `toolMode`, only to
    // meet the impossibility on the round trip after. Most-fundamental first.
    fetchHostRuntimeConfigMock.mockResolvedValue({
      ok: true,
      config: { hostId: HOST, harness: "claude-code" },
    });

    const response = await turn(
      firstTurn({ hostId: HOST, serverIds: ["srv_1"], toolMode: undefined }),
    );
    const body = await response.json();

    expect(response.status).toBe(422);
    expect(body.details.kind).toBe("surface-unpinnable-host");
    expect(runUnifiedAssistantTurnMock).not.toHaveBeenCalled();
  });

  it("leaves the same combination alone on an EMULATED host", async () => {
    // Nothing to lose on turn two: both turns run the same engine either way.
    fetchHostRuntimeConfigMock.mockResolvedValue({
      ok: true,
      config: { hostId: HOST },
    });

    const response = await turn(
      firstTurn({ hostId: HOST, serverIds: ["srv_1"] }),
    );

    expect(response.status).toBe(200);
    expect((await response.json()).engine).toBe("emulated");
  });

  it("still runs a harness for hostId ALONE — the guarded shape", async () => {
    fetchHostRuntimeConfigMock.mockResolvedValue({
      ok: true,
      config: {
        hostId: HOST,
        harness: "claude-code",
        selectedServerIds: ["srv_1", "srv_2"],
      },
    });

    // …and `allowedServerIds` is the lossless replacement for the refused
    // pairing: it narrows the host's own set, per turn, without pinning it.
    const response = await turn(
      firstTurn({ hostId: HOST, allowedServerIds: ["srv_2"] }),
    );

    expect(response.status).toBe(200);
    expect((await response.json()).engine).toBe("harness:claude-code");
    expect(createManualHostedConnectionMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ serverIds: ["srv_2"] }),
      expect.anything(),
      expect.anything(),
    );
  });
});

describe("continuing a session a HOST established", () => {
  const SESSION = "cs_1";

  /**
   * A session whose first turn named only a `hostId`.
   *
   * It pins a model and a tool mode and NO target: `hostId` is per-turn and the
   * ingest boundary's allowlist cannot carry it, so there is nothing in the row
   * that says which engine ran. That absence is the whole subject of this
   * block.
   */
  function hostEstablishedSession(overrides: Record<string, unknown> = {}) {
    return {
      _id: SESSION,
      chatSessionId: "runtime-uuid",
      projectId: PROJECT,
      origin: "api",
      version: 3,
      startedAt: 1_000,
      messagesBlobUrl: "https://blob.test/messages",
      resumeConfig: { modelId: MODEL, toolMode: "auto" },
      ...overrides,
    };
  }

  function continuation(overrides: Record<string, unknown> = {}) {
    return {
      sessionId: SESSION,
      idempotencyKey: `k-${Math.random()}`,
      message: "again",
      ...overrides,
    };
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("retains the discovery requirement when the current client no longer requires it", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify([]), { status: 200 })));
    queryMock.mockResolvedValue(hostEstablishedSession({
      resumeConfig: { modelId: MODEL, toolMode: "auto", requireNativeToolDiscovery: true },
    }));
    const response = await turn(continuation({ hostId: HOST }));
    expect(response.status).toBe(409);
    expect(await response.text()).toContain("Native tool discovery");
    expect(acquirePlaygroundHarnessBoxMock).not.toHaveBeenCalled();
    expect(resolveTurnRuntimeMock).not.toHaveBeenCalled();
    expect(runUnifiedAssistantTurnMock).not.toHaveBeenCalled();
  });

  it("pins NO server set for a host-only first turn", async () => {
    // The pin would be a workaround for `hostId` not being pinnable, and it
    // would defeat both halves of the point: a bare continuation would find a
    // target and run the EMULATED engine on a session established on a
    // harness, and a continuation that did re-send `hostId` would connect the
    // set resolved once rather than the one the host selects now.
    fetchHostRuntimeConfigMock.mockResolvedValue({
      ok: true,
      config: {
        hostId: HOST,
        harness: "claude-code",
        selectedServerIds: ["srv_from_host"],
      },
    });

    await turn(firstTurn({ hostId: HOST }));

    const [args] = persistChatSessionToConvexMock.mock.calls.at(-1) as [
      { resumeConfig: Record<string, unknown> },
    ];
    expect(args.resumeConfig).not.toHaveProperty("serverIds");
    expect(args.resumeConfig).not.toHaveProperty("environmentId");
  });

  it("resumes pinned deleted servers without repinning the session", async () => {
    const session = hostEstablishedSession({ resumeConfig: { modelId: MODEL, toolMode: "auto", serverIds: ["gone"] } });
    queryMock.mockImplementation(async (ref) => getFunctionName(ref) === "servers:getProjectServers" ? [] : session);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify([]), { status: 200 })));
    resolveEnvironmentForRuntimeMock.mockRejectedValueOnce(new WebRouteError(
      400, ErrorCode.VALIDATION_ERROR, "Server gone is not an available server in this project.",
    ));
    const response = await turn(continuation());
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ skippedServers: [{ serverId: "gone" }] });
    expect(createManualHostedConnectionMock).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ serverIds: [] }), expect.anything(), expect.anything());
    expect(persistChatSessionToConvexMock.mock.calls.at(-1)?.[0].resumeConfig.serverIds).toEqual(["gone"]);
  });

  it("REFUSES a bare continuation instead of quietly emulating it", async () => {
    queryMock.mockResolvedValue(hostEstablishedSession());

    const response = await turn(continuation());
    const body = await response.json();

    // The session may have run a harness. Resolving "no host pointer,
    // therefore emulated" would splice two engines into one transcript with
    // nothing in it saying where the seam is — the silent emulation this
    // whole path exists to remove, arriving one turn later.
    expect(response.status).toBe(400);
    expect(body.details.reason).toBe("HOST_TARGET_REQUIRED");
    // Before the lease: nothing claimed, nothing spent, nothing ran.
    expect(mutationMock).not.toHaveBeenCalled();
    expect(resolveTurnRuntimeMock).not.toHaveBeenCalled();
    expect(runUnifiedAssistantTurnMock).not.toHaveBeenCalled();
  });

  it("cannot be walked from a harness first turn into an emulated second one", async () => {
    // The two halves above, end to end and against the row the FIRST TURN
    // actually wrote — the shape a workaround pin would have produced is the
    // shape that used to make this walk succeed silently.
    fetchHostRuntimeConfigMock.mockResolvedValue({
      ok: true,
      config: {
        hostId: HOST,
        harness: "claude-code",
        selectedServerIds: ["srv_from_host"],
      },
    });
    const first = await turn(firstTurn({ hostId: HOST }));
    expect((await first.json()).engine).toBe("harness:claude-code");

    const [persisted] = persistChatSessionToConvexMock.mock.calls.at(-1) as [
      { resumeConfig: Record<string, unknown> },
    ];
    queryMock.mockResolvedValue(
      hostEstablishedSession({ resumeConfig: persisted.resumeConfig }),
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify([]), { status: 200 })),
    );
    runUnifiedAssistantTurnMock.mockClear();
    resolveTurnRuntimeMock.mockClear();

    const second = await turn(continuation());

    // Not "a 200 that happens to say emulated": the turn does not run at all.
    expect(second.status).toBe(400);
    expect(runUnifiedAssistantTurnMock).not.toHaveBeenCalled();
  });

  it("re-resolves the host's CURRENT servers when the continuation re-sends hostId", async () => {
    queryMock.mockResolvedValue(hostEstablishedSession());
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify([]), { status: 200 })),
    );
    // The host has since changed what it selects. The turn must connect what
    // the host selects NOW — the host is the authority on its own server set,
    // and a session-side copy would make a host edit invisible to the session
    // it was made for.
    fetchHostRuntimeConfigMock.mockResolvedValue({
      ok: true,
      config: {
        hostId: HOST,
        harness: "claude-code",
        selectedServerIds: ["srv_after_the_edit"],
      },
    });

    const response = await turn(continuation({ hostId: HOST }));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.engine).toBe("harness:claude-code");
    expect(createManualHostedConnectionMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ serverIds: ["srv_after_the_edit"] }),
      expect.anything(),
      expect.anything(),
    );
  });

  it("leaves an ENVIRONMENT-pinned continuation alone — it needs no pointer", async () => {
    // `environmentId` IS a pin, and the environment resolves its own host on
    // every turn. Nothing to re-send, so nothing to refuse.
    queryMock.mockResolvedValue(
      hostEstablishedSession({
        resumeConfig: {
          modelId: MODEL,
          toolMode: "auto",
          environmentId: ENVIRONMENT,
        },
      }),
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify([]), { status: 200 })),
    );
    resolveEnvironmentForRuntimeMock.mockResolvedValue(
      environmentSpec({ harness: "claude-code" }),
    );

    const response = await turn(continuation());

    expect(response.status).toBe(200);
    expect((await response.json()).engine).toBe("harness:claude-code");
  });
});

// ── The decision helpers, on their own ──────────────────────────────────────

describe("resolveChatSessionEngine", () => {
  const hostTarget = (runtimeConfig: Record<string, unknown>) => ({
    hostId: HOST,
    runtimeConfig,
    source: "host" as const,
  });
  const base = {
    model: { id: MODEL, provider: "anthropic" },
    hasSelectedMcpServers: true,
    toolPolicy: { toolMode: "auto" as const },
    sessionPinsOwnServerIds: false,
  };

  beforeEach(() => {
    __setHostedCatalogForTests([MODEL]);
  });

  it.each(APP_HARNESS_IDS)("refuses %s before resolving an adapter", (id) => {
    for (const config of [{ harness: id }, { agentLoop: id }]) {
      expect(resolveChatSessionEngine({ ...base, hostTarget: hostTarget(config) }))
        .toMatchObject({ ok: false, kind: "surface-unsupported", harness: id });
    }
  });

  it("is emulated when no host is targeted at all", () => {
    expect(resolveChatSessionEngine(base)).toEqual({
      ok: true,
      engine: { kind: "emulated" },
    });
  });

  it("runs an approval host: an API turn leaves the switch off", () => {
    const result = resolveChatSessionEngine({
      ...base,
      hostTarget: hostTarget({
        harness: "claude-code",
        requireToolApproval: true,
      }),
    });
    expect(result).toMatchObject({
      ok: true,
      engine: { kind: "harness", harness: "claude-code" },
    });
  });

  it("runs read_only on a harness whose proxy can seal the exclusions", () => {
    vi.stubEnv("COMPUTERS_TERMINAL_TOKEN_SECRET", "a-sealing-secret-of-32-characters");
    try {
      expect(
        resolveChatSessionEngine({
          ...base,
          toolPolicy: { toolMode: "read_only" },
          hostTarget: hostTarget({ harness: "claude-code" }),
        }),
      ).toMatchObject({ ok: true, engine: { kind: "harness", harness: "claude-code" } });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("refuses read_only where the proxy cannot seal the exclusions", () => {
    // The fixture's secret is too short to seal with, so a runtime that dials
    // MCPJam's proxy could not be held to `read_only`.
    expect(
      resolveChatSessionEngine({
        ...base,
        toolPolicy: { toolMode: "read_only" },
        hostTarget: hostTarget({ harness: "claude-code" }),
      }),
    ).toMatchObject({ ok: false, kind: "surface-tool-policy" });
  });

  it("refuses per-turn tool narrowing a harness cannot honour", () => {
    for (const toolPolicy of [
      { toolMode: "read_only" as const },
      { toolMode: "auto" as const, allowedTools: ["search"] },
      { toolMode: "auto" as const, maxToolCalls: 1 },
    ]) {
      expect(
        resolveChatSessionEngine({
          ...base,
          toolPolicy,
          hostTarget: hostTarget({ harness: "claude-code" }),
        }),
      ).toMatchObject({ ok: false, kind: "surface-tool-policy" });
    }
  });

  it("refuses a POINTER-reached harness on a session that pins its own servers", () => {
    // The engine has to survive turn two. A pinned `serverIds` session can be
    // continued with no pointer, and would resolve no host at all.
    expect(
      resolveChatSessionEngine({
        ...base,
        sessionPinsOwnServerIds: true,
        hostTarget: hostTarget({ harness: "claude-code" }),
      }),
    ).toMatchObject({ ok: false, kind: "surface-unpinnable-host" });
  });

  it("outranks the tool policy, which is fixable in the next request", () => {
    expect(
      resolveChatSessionEngine({
        ...base,
        sessionPinsOwnServerIds: true,
        toolPolicy: { toolMode: "read_only" },
        hostTarget: hostTarget({ harness: "claude-code" }),
      }),
    ).toMatchObject({ ok: false, kind: "surface-unpinnable-host" });
  });

  it("refuses the unpinnable shape on an approval host too", () => {
    expect(
      resolveChatSessionEngine({
        ...base,
        sessionPinsOwnServerIds: true,
        hostTarget: hostTarget({
          harness: "claude-code",
          requireToolApproval: true,
        }),
      }),
    ).toMatchObject({ ok: false, kind: "surface-unpinnable-host" });
  });

  it("yields to AVAILABILITY, which no session shape can get past", () => {
    // The one rule more fundamental than the shape. Reversing these would send
    // a caller to restructure their target and then meet the wall anyway.
    expect(
      resolveChatSessionEngine({
        ...base,
        sessionPinsOwnServerIds: true,
        model: { id: "custom:acme:local-llm", provider: "custom" },
        hostTarget: hostTarget({ harness: "claude-code" }),
      }),
    ).toMatchObject({ ok: false, kind: "model-not-hosted" });
  });

  it("allows a pinned-servers session whose host came from an ENVIRONMENT", () => {
    // An environment re-resolves its own host on every turn, so there is no
    // pointer to forget and nothing for a continuation to lose. (The route
    // rejects `environmentId` + `serverIds` upstream, so this pairing is
    // unreachable there — asserted here so the rule keys on the SOURCE rather
    // than on that upstream refusal happening to exist.)
    expect(
      resolveChatSessionEngine({
        ...base,
        sessionPinsOwnServerIds: true,
        hostTarget: {
          hostId: HOST,
          runtimeConfig: { harness: "claude-code" },
          source: "environment" as const,
        },
      }),
    ).toEqual({
      ok: true,
      engine: { kind: "harness", harness: "claude-code", hostId: HOST },
    });
  });

  it("leaves a pinned-servers session on an EMULATED host alone", () => {
    // No engine to lose: both turns are emulated either way.
    expect(
      resolveChatSessionEngine({
        ...base,
        sessionPinsOwnServerIds: true,
        hostTarget: hostTarget({}),
      }),
    ).toEqual({ ok: true, engine: { kind: "emulated" } });
  });

  it("ignores an UNREGISTERED harness id rather than trusting it", () => {
    // Same membership test the execution-context resolver applies: an id no
    // adapter claims is not a harness, and must not reach `getHarnessAdapter`.
    expect(
      harnessOfRuntimeConfig({ harness: "totally-made-up" }),
    ).toBeUndefined();
    expect(
      resolveChatSessionEngine({
        ...base,
        hostTarget: hostTarget({ harness: "totally-made-up" }),
      }),
    ).toEqual({ ok: true, engine: { kind: "emulated" } });
  });
});

describe("assertHostPointerAgreement", () => {
  it("passes when no pointer was sent, or when it agrees", () => {
    expect(() =>
      assertHostPointerAgreement({
        environmentHostId: HOST,
        environmentId: ENVIRONMENT,
      }),
    ).not.toThrow();
    expect(() =>
      assertHostPointerAgreement({
        requestedHostId: HOST,
        environmentHostId: HOST,
        environmentId: ENVIRONMENT,
      }),
    ).not.toThrow();
  });

  it("throws on a contradiction instead of picking a winner", () => {
    expect(() =>
      assertHostPointerAgreement({
        requestedHostId: "host_a",
        environmentHostId: "host_b",
        environmentId: ENVIRONMENT,
      }),
    ).toThrow(/contradicts environment/);
  });
});

describe("assertHarnessDispatchable", () => {
  it("refuses a harness that resolved to a LOCAL runtime", () => {
    // `runAssistantTurn` would log-and-degrade to the emulated engine here, and
    // a direct runtime drops `harness` entirely — either way the turn would
    // answer 200 for a runtime that never ran.
    expect(() =>
      assertHarnessDispatchable({
        engine: { kind: "harness", harness: "claude-code", hostId: HOST },
        runtimeKind: "direct",
      }),
    ).toThrow(/Claude Code client cannot use a locally hosted model/);
  });

  it("is a no-op for a hosted harness and for an emulated turn", () => {
    expect(() =>
      assertHarnessDispatchable({
        engine: { kind: "harness", harness: "claude-code", hostId: HOST },
        runtimeKind: "hosted",
      }),
    ).not.toThrow();
    expect(() =>
      assertHarnessDispatchable({
        engine: { kind: "emulated" },
        runtimeKind: "direct",
      }),
    ).not.toThrow();
  });
});

describe("engineLabel", () => {
  it("distinguishes the engines by name", () => {
    expect(engineLabel({ kind: "emulated" })).toBe("emulated");
    expect(
      engineLabel({ kind: "harness", harness: "codex", hostId: HOST }),
    ).toBe("harness:codex");
  });
});

import * as sessionBrowser from "../chat-session-browser";
import * as browserRegistry from "../../../utils/built-in-tools/registry";
import * as browserOutbox from "../../../services/browser-artifact-outbox";
import { BrowserSessionService } from "../../../services/browserd/session-service";
import * as apiTurnMrtr from "../../../utils/api-turn-mrtr-collector.js";
import { ApiFormCommitUnconfirmedError } from "../../../utils/harness/harness-session-state.js";

describe("durable public form checkpoint recovery", () => {
  afterEach(() => vi.restoreAllMocks());

  it.each(["saved", "missing", "unreadable"] as const)(
    "checks for the form before reporting an unconfirmed checkpoint (%s)",
    async (checkpoint) => {
      process.env.MCPJAM_INSPECTOR_PUBLIC_URL = "https://inspector.example.com";
      const model = { id: "openai/gpt-5.5", provider: "openai" };
      const config = { harness: "codex", modelId: model.id, selectedServerIds: ["srv_1"] };
      const environment = environmentSpec(config);
      resolveEnvironmentForRuntimeMock.mockResolvedValue({
        ...environment,
        host: { ...environment.host, hostConfigId: "config" },
      });
      fetchHostRuntimeConfigMock.mockResolvedValue({ ok: true, config: { ...config, hostId: HOST } });
      resolveHostModelDefinitionMock.mockResolvedValue(model);
      mutationMock.mockImplementation(async (ref) => {
        const name = typeof ref === "string" ? ref : getFunctionName(ref);
        if (name === "chatSessions:claimTurnLease")
          return { status: "claimed", turnId: "turn_1", executionOwnerToken: "owner" };
        if (name === "projectEnvironments:ensureAdhocEnvironment")
          return { environment: { environmentId: ENVIRONMENT } };
        return null;
      });
      vi.spyOn(BrowserSessionService.prototype, "agentRequest")
        .mockResolvedValue({ sessionId: "cs_1", chatSessionId: "wire" });
      const pending = { status: "pending", turnId: "turn_1", forms: [{ key: "first" }] };
      queryMock.mockImplementation(async (ref) => {
        const name = typeof ref === "string" ? ref : getFunctionName(ref);
        if (name === "chatSessions:getSession")
          return { _id: "cs_1", projectId: PROJECT, chatSessionId: "wire", origin: "api", sourceType: "direct", version: 1 };
        if (name === "apiTurnInputs:get") {
          if (checkpoint === "unreadable") throw new Error("checkpoint store unavailable");
          return checkpoint === "saved" ? pending : null;
        }
        return null;
      });
      vi.spyOn(apiTurnMrtr, "createApiTurnMrtrRegistration").mockReturnValue({
        capture: () => [{ continuationId: "continuation" }],
        mrtrInputCollectorForServer: () => undefined,
        mrtrInputOptionsForServer: () => ({ extensionClaims: ["openai/elicitation"] }),
      });
      runUnifiedAssistantTurnMock.mockImplementationOnce(async ({ onEngineError }) => {
        onEngineError({
          code: ApiFormCommitUnconfirmedError.code,
          message: new ApiFormCommitUnconfirmedError().message,
        });
        return { toolCalls: [] };
      });

      const response = await turn(firstTurn({ hostId: HOST, interactionMode: "durable" }), true);
      expect(await response.json()).toMatchObject(checkpoint === "saved" ? pending : {
        code: "CONFLICT",
        message: "Couldn't confirm that the form was saved. Check whether the tool ran before starting another turn.",
        details: { reason: "FORM_CHECKPOINT_UNCONFIRMED", turnId: "turn_1" },
      });
      expect(response.status).toBe(checkpoint === "saved" ? 202 : 409);
      expect(persistChatSessionToConvexMock).not.toHaveBeenCalled();
      expect(mutationMock).not.toHaveBeenCalledWith("chatSessions:releaseTurnLease", expect.anything());
    },
  );
});

describe("browser turn integration", () => {
  afterEach(() => vi.restoreAllMocks());
  function browserFixture() {
    mutationMock.mockImplementation(async (name: string) => name === "chatSessions:claimTurnLease" ? { status: "claimed", turnId: "turn_1", executionOwnerToken: "owner" } : null);
    queryMock.mockImplementation(async (name: string) => name === "chatSessions:getSession" ? { _id: "cs_1", projectId: PROJECT, chatSessionId: "wire", origin: "api", sourceType: "direct", version: 1, apiConfigState: "unconfigured" } : name === "chatSessions:getBrowserArtifacts" ? { browserInteractionSteps: [{ turnId: "turn_1", toolCallId: "call", stepIndex: 0, screenshotUrl: "https://convex.test/web/artifact?t=shot.sig" }] } : null);
    resolveEnvironmentForRuntimeMock.mockResolvedValue(environmentSpec({ builtInToolIds: ["browser"], browserToolPolicy: { mode: "allow_all" }, modelId: MODEL }));
    vi.spyOn(BrowserSessionService.prototype, "agentRequest").mockImplementation(async op => op === "create_shell" ? { sessionId: "cs_1", chatSessionId: "wire" } : { ok: true });
    vi.spyOn(sessionBrowser, "getConversationBrowser").mockResolvedValue(null);
    vi.spyOn(sessionBrowser, "openConversationBrowser").mockResolvedValue({ sessionId: "logical", browserSessionId: "logical", policy: { mode: "allow_all" }, state: "active" });
    vi.spyOn(sessionBrowser, "provisionConversationBrowser").mockResolvedValue({ bootId: "boot", target: "sandbox", sandboxRowId: "box" } as never);
    const tools = { browser_observe: { execute: vi.fn(async () => ({ screenshot: Buffer.from([137,80,78,71,13,10,26,10]).toString("base64") })) } };
    vi.spyOn(browserRegistry, "resolveHostTools").mockReturnValue(tools as never);
    vi.spyOn(browserOutbox, "createBrowserArtifactOutbox").mockReturnValue({ enqueueSteps: vi.fn(), flush: vi.fn(async () => ({ written: 1, pending: 0, videoAttached: false })) } as never);
    prepareChatV2Mock.mockImplementation(async args => ({ allTools: args.builtInTools ?? {}, enhancedSystemPrompt: "system" }));
    return firstTurn({ environmentId: ENVIRONMENT, browser: { policy: { mode: "allow_all" } } });
  }
  registerBrowserStop(stopRows, browserFixture, runUnifiedAssistantTurnMock);
  it.each(["claude-sonnet-5", "cursor/auto"])("rejects unrunnable shell model %s before claiming or provisioning", async (modelId) => {
    const input = browserFixture();
    const response = await turn({ ...input, sessionId: "cs_1", modelId });
    expect(response.status).toBe(400);
    expect(mutationMock).not.toHaveBeenCalled();
    expect(sessionBrowser.provisionConversationBrowser).not.toHaveBeenCalled();
    expect(runUnifiedAssistantTurnMock).not.toHaveBeenCalled();
  });
  it("honors the client WebMCP switch when attaching the browser", async () => {
    const input = browserFixture();
    resolveEnvironmentForRuntimeMock.mockResolvedValue(environmentSpec({
      builtInToolIds: ["browser"],
      browserToolPolicy: { mode: "allow_all" },
      modelId: MODEL,
      mcpProfile: { profileVersion: 1, webmcp: false },
    }));
    expect((await turn(input)).status).toBe(200);
    expect(browserRegistry.resolveHostTools).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ browserWebmcp: false, browserSessionHandle: expect.anything() }),
    );
  });
  it("provisions before engine execution and strips screenshots from persistence and response", async () => {
    const input = browserFixture();
    runUnifiedAssistantTurnMock.mockImplementation(async args => {
      const output = await args.tools.browser_observe.execute({}, { toolCallId: "call", messages: [] });
      const call = { toolCallId: "call", toolName: "browser_observe", input: {} };
      return { messages: [{ role: "tool", content: [{ type: "tool-result", ...call, output }] }], assistantMessages: [], toolCalls: [call], toolResults: [{ ...call, output }], turnTrace: { turnId: "turn_1", spans: [{ ...call, output }] }, usage: { inputTokens: 1, outputTokens: 2 }, finishReason: "stop" };
    });
    const response = await turn(input);
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.browser).toMatchObject({ attached: true, browserSessionId: "logical", screenshots: [{ status: "ready", url: "https://convex.test/web/artifact?t=shot.sig" }] });
    expect(body.chatSessionId).toBe("wire");
    const pixels = Buffer.from([137,80,78,71,13,10,26,10]).toString("base64");
    expect(JSON.stringify(body)).not.toContain(pixels);
    expect(JSON.stringify(persistChatSessionToConvexMock.mock.calls)).not.toContain(pixels);
    expect(persistChatSessionToConvexMock.mock.calls[0][0].turnLeaseOwnerToken).toBe("owner");
    expect(prepareChatV2Mock.mock.calls[0][0].builtInTools).toBeDefined();
  });
  it("closes the first-turn desktop when the engine throws after provisioning", async () => {
    const input = browserFixture();
    runUnifiedAssistantTurnMock.mockRejectedValueOnce(new Error("engine failed"));
    await turn(input);
    expect(BrowserSessionService.prototype.agentRequest).toHaveBeenCalledWith("close", expect.objectContaining({ body: { sessionId: "logical", expectedBootId: "boot" } }));
    expect(mutationMock).toHaveBeenCalledWith("chatSessions:transitionTurnLease", expect.objectContaining({ op: "fail", executionOwnerToken: "owner" }));
  });
  it("records the turn's effort on begin_model so a failed turn still leaves its pin", async () => {
    const input = browserFixture();
    resolveEnvironmentForRuntimeMock.mockResolvedValue(environmentSpec({ builtInToolIds: ["browser"], browserToolPolicy: { mode: "allow_all" }, modelId: MODEL, modelSelection: { modelId: MODEL, source: "hosted", settings: { reasoningEffort: "high" }, fallback: { provider: "none", model: "none" } } }));
    runUnifiedAssistantTurnMock.mockRejectedValueOnce(new Error("engine failed"));
    await turn(input);
    expect(BrowserSessionService.prototype.agentRequest).toHaveBeenCalledWith("begin_model", expect.objectContaining({ body: expect.objectContaining({ resumeConfig: expect.objectContaining({ reasoningEffort: "high" }) }) }));
  });
  it("flushes screenshot writes again at turn settlement", async () => {
    const input = browserFixture();
    await turn(input);
    const outbox = vi.mocked(browserOutbox.createBrowserArtifactOutbox).mock.results[0].value;
    expect(outbox.flush).toHaveBeenCalledTimes(2);
    expect(persistChatSessionToConvexMock.mock.invocationCallOrder[0]).toBeLessThan(outbox.flush.mock.invocationCallOrder[0]);
  });
  it("reports narrowed permissions separately from the stored grant", async () => {
    const input = browserFixture();
    const response = await turn({ ...input, toolMode: "read_only" });
    const body = await response.json();
    expect(body.browser.policy.mode).toBe("allow_all");
    expect(body.browser.effectivePolicy.tools).toContain("browser_observe");
    expect(body.browser.effectivePolicy.tools).not.toContain("browser_navigate");
  });
  it.each([
    ["hosted_transient", "cloud_browser_unavailable", "Cloud Browser is unavailable for this turn."],
    ["hosted_not_configured", "cloud_browser_unavailable_installation", "Cloud Browser is unavailable on this installation."],
  ] as const)("returns a %s refusal to the caller and tells the model", async (code, refusal, modelText) => {
    const input = browserFixture();
    vi.mocked(browserRegistry.resolveHostTools).mockImplementation((_config, ctx) => {
      ctx?.onToolSuppressed?.({ id: "browser", reason: "browser is not available", code });
      return undefined;
    });
    const response = await turn(input);
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.browser).toMatchObject({ attached: false, refusal, reason: "browser is not available" });
    expect(sessionBrowser.openConversationBrowser).not.toHaveBeenCalled();
    expect(runUnifiedAssistantTurnMock.mock.calls[0][0].systemPrompt).toContain(`system\n\n## Browser\n\n${modelText}`);
  });
  it("retries failed evidence at terminal cleanup without failing the turn", async () => {
    const input = browserFixture();
    const flush = vi.fn().mockRejectedValueOnce(new Error("storage unavailable")).mockResolvedValue({ written: 1, pending: 0, videoAttached: false });
    vi.mocked(browserOutbox.createBrowserArtifactOutbox).mockReturnValue({ enqueueSteps: vi.fn(), flush } as never);
    expect((await turn(input)).status).toBe(200);
    expect(flush).toHaveBeenCalledTimes(2);
  });
  it("releases ownership on capacity refusal without calling the engine", async () => {
    const input = browserFixture();
    vi.mocked(sessionBrowser.provisionConversationBrowser).mockRejectedValue(new sessionBrowser.SessionBrowserError("BROWSER_CAP_EXCEEDED", 409, "Desktop cap reached", 60_000));
    const response = await turn(input);
    expect(response.status).toBe(409);
    expect(runUnifiedAssistantTurnMock).not.toHaveBeenCalled();
    expect(mutationMock).toHaveBeenCalledWith("chatSessions:releaseTurnLease", { turnId: "turn_1", executionOwnerToken: "owner" });
  });
});

describe("hostRoutingSelectionForModel — what decides a v1 session turn's rail", () => {
  const none = { provider: "none", model: "none" } as const;

  it("reads a full selection or a STORED legacy one, only for the turn's model", () => {
    const hosted = { modelId: "openai/gpt-5", source: "hosted", fallback: none };
    expect(
      hostRoutingSelectionForModel({ modelSelection: hosted }, { id: "openai/gpt-5" }),
    ).toEqual(hosted);
    expect(
      hostRoutingSelectionForModel(
        { modelSelection: { source: "legacy", modelId: "openai/gpt-5" } },
        { id: "openai/gpt-5" },
      ),
    ).toEqual({ source: "legacy", modelId: "openai/gpt-5" });
    expect(
      hostRoutingSelectionForModel(
        { modelSelection: { source: "legacy", modelId: "openai/gpt-5" } },
        { id: "anthropic/claude-haiku-4.5" },
      ),
    ).toBeUndefined();
  });

  it("an unlabelled host has none: today's path", () => {
    expect(hostRoutingSelectionForModel({}, { id: "openai/gpt-5" })).toBeUndefined();
    expect(hostRoutingSelectionForModel(undefined, { id: "openai/gpt-5" })).toBeUndefined();
  });
});

describe("the turn deadline after a harness turn delivered", () => {
  // A Claude Code turn waiting on background agents ends that wait at the
  // deadline and keeps the answer it already streamed
  // (`claude-code-background-drain.ts`). The route must not then call the
  // delivered turn a TIMEOUT.
  function turnThatHitsItsDeadline(result: Record<string, unknown>) {
    const request = new AbortController();
    runUnifiedAssistantTurnMock.mockImplementation(async () => {
      request.abort();
      return result;
    });
    const app = new Hono();
    app.onError(v1OnError);
    app.route("/api/v1", chatSessions);
    return (body: Record<string, unknown>) =>
      app.request("/api/v1/chat-sessions/messages", {
        method: "POST",
        body: JSON.stringify(body),
        headers: { "content-type": "application/json" },
        signal: request.signal,
      });
  }
  const delivered = {
    messages: [],
    assistantMessages: [
      { role: "assistant", content: [{ type: "text", text: "the plan" }] },
    ],
    toolCalls: [],
    toolResults: [],
    turnTrace: { turnId: "turn_1", spans: [] },
    usage: { inputTokens: 1, outputTokens: 2 },
    finishReason: "stop",
    aborted: false,
    backgroundDrainEnded: true,
  };

  it("answers a finished harness turn instead of a TIMEOUT", async () => {
    resolveEnvironmentForRuntimeMock.mockResolvedValue(
      environmentSpec({ harness: "claude-code", modelId: MODEL }),
    );
    const response = await turnThatHitsItsDeadline(delivered)(
      firstTurn({ environmentId: ENVIRONMENT }),
    );
    expect(response.status).toBe(200);
    expect((await response.json()).engine).toBe("harness:claude-code");
  });

  it("a harness turn that was cut short is still a TIMEOUT", async () => {
    resolveEnvironmentForRuntimeMock.mockResolvedValue(
      environmentSpec({ harness: "claude-code", modelId: MODEL }),
    );
    const {
      turnTrace: _dropped,
      backgroundDrainEnded: _ended,
      ...cutShort
    } = delivered;
    const response = await turnThatHitsItsDeadline(cutShort)(
      firstTurn({ environmentId: ENVIRONMENT }),
    );
    const failed = await response.json();
    expect(failed.code, JSON.stringify(failed)).toBe("TIMEOUT");
  });

  it("a harness turn with a trace but no drain report (paused) is still a TIMEOUT", async () => {
    resolveEnvironmentForRuntimeMock.mockResolvedValue(
      environmentSpec({ harness: "claude-code", modelId: MODEL }),
    );
    const { backgroundDrainEnded: _ended, ...paused } = delivered;
    const response = await turnThatHitsItsDeadline(paused)(
      firstTurn({ environmentId: ENVIRONMENT }),
    );
    const failed = await response.json();
    expect(failed.code, JSON.stringify(failed)).toBe("TIMEOUT");
  });

  it("an emulated turn past its deadline is still a TIMEOUT", async () => {
    const response = await turnThatHitsItsDeadline(delivered)(
      firstTurn({ serverIds: ["srv_1"] }),
    );
    const failed = await response.json();
    expect(failed.code, JSON.stringify(failed)).toBe("TIMEOUT");
  });
});

describe("environment-normalized API compatibility", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("records intent before schema rejection and marks only a persisted reply", async () => {
    const intent = vi.spyOn(chatSendTelemetry, "recordChatSendIntent");
    const completed = vi.spyOn(chatSendTelemetry, "markChatSendCompleted");
    try {
      const request = firstTurn({ serverIds: [] });
      const rejected = { ...request, message: null };
      expect((await turn(rejected)).status).toBe(400);
      expect(intent).toHaveBeenCalledWith(expect.anything(), rejected);
      expect(completed).not.toHaveBeenCalled();

      persistChatSessionToConvexMock.mockResolvedValueOnce({ outcome: "failed" });
      expect((await turn(request)).status).toBe(200);
      expect(completed).not.toHaveBeenCalled();

      expect((await turn(request)).status).toBe(200);
      expect(completed).toHaveBeenCalledWith(expect.anything(), "cs_1");
    } finally {
      intent.mockRestore();
      completed.mockRestore();
    }
  });

  it("names the rule a refused send broke", async () => {
    const rejected = vi.spyOn(chatSendTelemetry, "markChatSendRejected");
    const schema = vi.spyOn(chatSendTelemetry, "markChatSendSchemaRejected");
    const thrown = vi.spyOn(chatSendTelemetry, "markThrownChatSendRejection");
    try {
      const { projectId: _omitted, ...noTarget } = firstTurn();
      expect((await turn({ ...noTarget, projectId: PROJECT })).status).toBe(400);
      expect(rejected).toHaveBeenCalledWith(expect.anything(), "first_turn_target_required");

      expect((await turn({ ...firstTurn({ serverIds: [] }), message: "" })).status).toBe(400);
      expect(schema).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        expect.objectContaining({ message: "" }),
      );

      const { projectId: _project, ...noProject } = firstTurn({ serverIds: [] });
      expect((await turn(noProject)).status).toBe(400);
      expect(rejected).toHaveBeenCalledWith(expect.anything(), "project_required");
      expect(thrown).toHaveBeenCalled();
    } finally {
      rejected.mockRestore();
      schema.mockRestore();
      thrown.mockRestore();
    }
  });

  it("refuses an older backend before selecting a runtime", async () => {
    backend.chatEnvironments = false;
    const response = await turn(firstTurn({ serverIds: ["srv_1"] }));
    expect(response.status).toBe(422);
    expect(runUnifiedAssistantTurnMock).not.toHaveBeenCalled();
    expect(mutationMock.mock.calls.map(([ref]) => typeof ref === "string" ? ref : getFunctionName(ref)))
      .not.toContain("projectClients:ensureProjectClient");
  });

  it("resolves an omitted first model and preserves an explicit empty target on continuation", async () => {
    const first = await turn(firstTurn({ serverIds: [], modelId: undefined }));
    expect(first.status).toBe(200);
    const persisted = persistChatSessionToConvexMock.mock.calls.at(-1)?.[0];
    expect(persisted.resumeConfig).toMatchObject({
      serverIds: [],
      modelId: MODEL,
    });
    expect(persisted.resumeConfig.environmentId).toBeUndefined();
    queryMock.mockResolvedValue({
      _id: "session_empty",
      chatSessionId: "chat_empty",
      projectId: PROJECT,
      origin: "api",
      version: 2,
      startedAt: 1,
      messagesBlobUrl: "https://blob.test/messages",
      resumeConfig: persisted.resumeConfig,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("[]", { status: 200 })),
    );
    fetchHostRuntimeConfigMock.mockResolvedValue({
      ok: true,
      config: {
        hostId: HOST,
        modelId: "openai/another",
        selectedServerIds: ["new-server"],
      },
    });
    const next = await turn({
      sessionId: "session_empty",
      idempotencyKey: "next-empty",
      message: "again",
    });
    expect(next.status).toBe(200);
    expect(resolveHostModelDefinitionMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ modelId: MODEL }),
    );
    expect(createManualHostedConnectionMock).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ serverIds: [] }),
      expect.anything(),
      expect.anything(),
    );
  });

  it("rejects a named environment combined with even an empty server list", async () => {
    const response = await turn(
      firstTurn({ environmentId: ENVIRONMENT, serverIds: [] }),
    );
    expect(response.status).toBe(400);
    expect(runUnifiedAssistantTurnMock).not.toHaveBeenCalled();
  });

  it("still refuses an omitted empty host selection", async () => {
    fetchHostRuntimeConfigMock.mockResolvedValue({
      ok: true,
      config: { hostId: HOST, modelId: MODEL, selectedServerIds: [] },
    });
    const response = await turn(firstTurn({ hostId: HOST }));
    expect(response.status).toBe(422);
    expect(runUnifiedAssistantTurnMock).not.toHaveBeenCalled();
  });

  it("resolves a default model when configuring a previously created session", async () => {
    queryMock.mockResolvedValue({
      _id: "session_new",
      chatSessionId: "chat_new",
      projectId: PROJECT,
      origin: "api",
      version: 1,
      apiConfigState: "unconfigured",
    });
    const response = await turn({
      sessionId: "session_new",
      idempotencyKey: "configure-new",
      message: "hi",
      serverIds: [],
    });
    expect(response.status).toBe(200);
    expect(
      persistChatSessionToConvexMock.mock.calls.at(-1)?.[0].resumeConfig,
    ).toMatchObject({ modelId: MODEL, serverIds: [] });
  });
});

describe("toolModeHarnessPolicy", () => {
  it("refuses read_only's exclusions on each server, and anything listed later", () => {
    const policy = toolModeHarnessPolicy(
      ["srv_1", "srv_gone"],
      [
        {
          serverId: "srv_1",
          tools: [
            { name: "search", annotations: { readOnlyHint: true } },
            { name: "delete_item", annotations: { destructiveHint: true } },
            { name: "update_item" },
          ],
        },
      ],
      ["delete_item", "update_item"],
    );
    expect(policy.srv_1).toEqual({
      mode: "readOnly",
      known: ["search", "delete_item", "update_item"],
      denied: {
        delete_item: { reason: "readOnlyModeUnclassified", classification: "destructive" },
        update_item: { reason: "readOnlyModeUnclassified", classification: "unknown" },
      },
      unknownTool: "deny",
    });
    // A server the turn could not list has every call refused.
    expect(policy.srv_gone).toEqual({
      mode: "readOnly",
      known: [],
      denied: {},
      unknownTool: "deny",
    });
  });
});
