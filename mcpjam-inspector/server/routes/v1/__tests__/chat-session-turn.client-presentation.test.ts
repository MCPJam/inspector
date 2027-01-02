/**
 * A v1 API turn presents its session's client to servers (HARN-266, PR 18)
 * only where `client-presentation-api` is on. Each turn goes through the real
 * connection (`createManualHostedConnection` → `createAuthorizedManager`) and
 * records what the MCP client was handed for each server: the capabilities it
 * advertises in `initialize`, and the manager's defaults, which carry the
 * skills extension. The flag-off values below were captured from the route
 * before it read the flag, so a difference there is a behavior change.
 *
 * V12 runs one client through the Playground's turn, an API turn and an event
 * run, each through the same real connection, and compares what they hand
 * the MCP client and the model.
 */
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";

const m = vi.hoisted(() => ({
  query: vi.fn(),
  mutation: vi.fn(),
  prepareChatV2: vi.fn(),
  runUnifiedAssistantTurn: vi.fn(),
  handleModel: vi.fn(),
  presentClient: vi.fn(),
  /** The saved client the session's environment resolves to. */
  client: {} as Record<string, unknown>,
}));

vi.mock("convex/browser", () => ({
  ConvexHttpClient: class {
    setAuth() {}
    query(...args: unknown[]) {
      return m.query(...args);
    }
    mutation(...args: unknown[]) {
      return m.mutation(...args);
    }
  },
}));
vi.mock("../../../utils/v1-convex-token.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../utils/v1-convex-token.js")
  >()),
  getConvexBearerForRequest: async () => "convex-jwt",
}));
vi.mock("../../../utils/shared-client-rollout.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../utils/shared-client-rollout.js")
  >()),
  clientPresentationApiEnabled: m.presentClient,
}));
vi.mock("../../../utils/host-runtime-config.js", () => ({
  fetchHostRuntimeConfig: async () => ({ ok: true, config: m.client }),
}));
vi.mock(
  "../../../services/environments/runtime.js",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../services/environments/runtime.js")
    >()),
    resolveEnvironmentForRuntime: async () => ({
      specVersion: 1,
      environmentOrigin: "adhoc",
      environmentRef: { environmentId: "env_1", name: "prod", revision: 1 },
      host: { hostId: "host_1", runtimeConfig: m.client },
      servers: { effectiveServerIds: ["srv_1"] },
      skills: [],
      pluginVersions: [],
      selectedSecretIds: [],
      serverConfigHashes: {},
    }),
    runtimeServerIds: (spec: { servers: { effectiveServerIds: string[] } }) =>
      spec.servers.effectiveServerIds,
    runtimeServerNames: () => [],
    runtimeSkills: () => [],
  }),
);
vi.mock("../../../services/environments/plugin-attribution.js", () => ({
  fetchPluginRuntimeAttribution: async () => null,
}));
vi.mock("@mcpjam/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mcpjam/sdk")>()),
  MCPClientManager: vi.fn().mockImplementation(function () {
    return {
      setElicitationCallback: vi.fn(),
      setMrtrInputCollector: vi.fn(),
      disconnectAllServers: vi.fn(async () => {}),
      getTools: vi.fn(async () => [
        { name: "lookup", annotations: { readOnlyHint: true } },
      ]),
      listTools: vi.fn(async () => ({ tools: [] })),
    };
  }),
}));
vi.mock("../../../utils/org-model-config.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../utils/org-model-config.js")
  >()),
  resolveHostModelDefinition: async () => ({
    id: MODEL,
    provider: "anthropic",
  }),
}));
vi.mock("../../../utils/chat-v2-orchestration.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../utils/chat-v2-orchestration.js")
  >()),
  prepareChatV2: m.prepareChatV2,
}));
vi.mock("../../../utils/resolve-turn-runtime.js", () => ({
  resolveTurnRuntime: async () => ({
    runtime: { kind: "hosted", endpointPath: "/stream" },
    modelSource: "mcpjam",
    finalizeUsage: async () => {},
    classifyFailure: () => "failed",
  }),
}));
vi.mock("../../../utils/turn-execution.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../utils/turn-execution.js")
  >()),
  runUnifiedAssistantTurn: m.runUnifiedAssistantTurn,
}));
vi.mock("../../../utils/chat-ingestion.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../utils/chat-ingestion.js")
  >()),
  persistChatSessionToConvex: async () => ({
    outcome: "saved",
    sessionDocId: "cs_1",
    version: 1,
  }),
}));
vi.mock("../../../utils/analytics.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../utils/analytics.js")>()),
  captureServerEvent: () => {},
}));
// The Playground's own turn, as its presentation test drives it.
vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("ai")>()),
  convertToModelMessages: vi.fn((messages) => messages),
}));
vi.mock("../../../utils/mcpjam-stream-handler.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../utils/mcpjam-stream-handler.js")
  >()),
  handleMCPJamFreeChatModel: m.handleModel,
  warnIfChatAbortSignalMissing: () => {},
}));
vi.mock("../../web/apps.js", () => ({ default: new Hono() }));
vi.mock("@/shared/types", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/types")>()),
  isMCPJamProvidedModel: vi.fn().mockReturnValue(true),
}));

import { MCPClientManager } from "@mcpjam/sdk";
import chatSessions from "../chat-sessions.js";
import { v1OnError } from "../envelope.js";
import {
  __resetHostedModelCatalogForTests,
  __setHostedCatalogForTests,
} from "../../../services/hosted-model-catalog.js";
import {
  createWebTestApp,
  postJson,
} from "../../web/__tests__/helpers/test-app.js";
import { executeClaimedEventRun } from "../../../services/events/executor.js";
import {
  admitPresentedTools,
  noScreenPresentation,
} from "../../../services/no-screen-presentation.js";

const PROJECT = "proj_a";
const MODEL = "anthropic/claude-sonnet-5";
const ORIGINAL_ENV = { ...process.env };

/** What a ChatGPT-style client saved: its form claims follow its plugin extensions. */
const SAVED_CAPABILITIES = {
  sampling: {},
  elicitation: { form: {} },
  extensions: {
    "io.modelcontextprotocol/ui": {},
    "openai/elicitation": { form: {} },
  },
  experimental: { "openai/form": {} },
};

function savedClient(overrides: Record<string, unknown> = {}) {
  return {
    hostId: "host_1",
    hostStyle: "chatgpt",
    modelId: MODEL,
    requireToolApproval: false,
    builtInToolIds: ["web_search", "list_project_servers"],
    clientCapabilities: SAVED_CAPABILITIES,
    mcpProfile: {
      profileVersion: 1,
      apps: { pluginExtensions: { enabled: false } },
    },
    ...overrides,
  };
}

/** The saved clients every case runs, by what sets them apart. */
const CLIENTS: Record<string, Record<string, unknown>> = {
  "plugin forms off": savedClient(),
  "plugin forms on": savedClient({
    mcpProfile: {
      profileVersion: 1,
      apps: {
        pluginExtensions: { enabled: true, capabilities: { forms: true } },
      },
    },
  }),
  "an empty set": savedClient({ clientCapabilities: {} }),
  "no saved set": savedClient({ clientCapabilities: undefined }),
};

function name(reference: unknown): string {
  return typeof reference === "string"
    ? reference
    : getFunctionName(reference as Parameters<typeof getFunctionName>[0]);
}

/** The per-server config and manager defaults the last connection handed the MCP client. */
function lastConnection() {
  const [servers, options] = vi.mocked(MCPClientManager).mock.calls.at(-1) as [
    Record<string, Record<string, unknown>>,
    { defaultCapabilities?: unknown },
  ];
  return {
    initialize: Object.fromEntries(
      Object.entries(servers).map(([serverId, config]) => [
        serverId,
        {
          capabilities: config.capabilities,
          clientCapabilities: config.clientCapabilities,
        },
      ]),
    ),
    defaultCapabilities: options.defaultCapabilities,
  };
}

/** One API turn for `m.client`; what it advertised and the tools it handed the model. */
async function apiTurn(
  target: Record<string, unknown> = { environmentId: "env_1" },
) {
  const app = new Hono();
  app.onError(v1OnError);
  app.route("/api/v1", chatSessions);
  const response = await app.request("/api/v1/chat-sessions/messages", {
    method: "POST",
    body: JSON.stringify({
      projectId: PROJECT,
      idempotencyKey: `k-${Math.random()}`,
      message: "hi",
      modelId: MODEL,
      toolMode: "auto",
      ...target,
    }),
    headers: { "content-type": "application/json" },
  });
  expect(response.status).toBe(200);
  const prepared = m.prepareChatV2.mock.calls.at(-1)?.[0] as {
    builtInTools?: Record<string, unknown>;
  };
  const ran = m.runUnifiedAssistantTurn.mock.calls.at(-1)?.[0] as {
    tools: Record<string, unknown>;
  };
  return {
    ...lastConnection(),
    builtInTools: Object.keys(prepared.builtInTools ?? {}).sort(),
    modelTools: Object.keys(ran.tools).sort(),
  };
}

/**
 * The Playground's turn for the same client: an environment turn, where the
 * saved client wins over the set the browser sends.
 */
async function playgroundTurn() {
  const { app, token } = createWebTestApp();
  const response = await postJson(
    app,
    "/api/web/chat-v2",
    {
      projectId: PROJECT,
      selectedServerIds: ["srv_1"],
      chatSessionId: "chat-1",
      messages: [{ role: "user", parts: [{ type: "text", text: "hi" }] }],
      model: { id: MODEL, provider: "anthropic", name: "Sonnet" },
      executionTarget: { kind: "environment", environmentId: "env_1" },
      clientCapabilities: { roots: { listChanged: true } },
    },
    token,
  );
  expect(response.status).toBe(200);
  const prepared = m.prepareChatV2.mock.calls.at(-1)?.[0] as {
    builtInTools?: Record<string, unknown>;
  };
  return { ...lastConnection(), builtInTools: prepared.builtInTools ?? {} };
}

/** An event run acting as the same client, connecting the default way. */
async function eventTurn() {
  const runTurn = vi.fn(
    async (_options: { tools: Record<string, unknown> }) => ({
      messages: [],
      newMessages: [],
      toolCalls: [],
      toolResults: [],
    }),
  );
  const outcome = await executeClaimedEventRun(
    {
      run: {
        _id: "run_1",
        projectId: PROJECT,
        triggerId: "trg_1",
        subscriptionId: "sub_1",
      },
      token: "lease_1",
      input: {
        trigger: {
          id: "trg_1",
          revision: 1,
          instructions: "Reply.",
          approvalPolicy: "auto_deny",
          maxSteps: 2,
          environmentId: null,
        },
        event: { eventId: "evt_1", name: "comment.created", data: {} },
        subscription: {
          id: "sub_1",
          generation: 1,
          bindingKey: "b".repeat(64),
          serverId: "srv_1",
          environmentId: null,
        },
      },
      messages: null,
      step: 0,
      calls: [],
      ownerExternalId: "user_1",
      organizationId: "org_1",
    },
    {
      backend: {
        claimRun: vi.fn(async () => null),
        checkpointRun: vi.fn(async () => {}),
        beginCall: vi.fn(async () => ({ replay: false })),
        finishCall: vi.fn(async () => {}),
        finishRun: vi.fn(async () => {}),
      },
      transcript: false,
      getBearer: async () => "delegated-jwt",
      resolveServers: async () => ({
        serverIds: ["srv_1"],
        hostConfig: m.client,
      }),
      resolveModel: async () =>
        ({ id: MODEL, name: MODEL, provider: "anthropic" }) as never,
      resolveRuntime: async () => ({
        runtime: { kind: "hosted", endpointPath: "/stream" } as never,
      }),
      runTurn,
    },
  );
  expect(outcome.status).toBe("completed");
  return {
    ...lastConnection(),
    modelTools: Object.keys(runTurn.mock.calls[0]![0].tools).sort(),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.CONVEX_URL = "https://convex.test";
  process.env.CONVEX_HTTP_URL = "https://convex.test";
  process.env.INSPECTOR_SERVICE_TOKEN = "svc";
  __setHostedCatalogForTests([MODEL]);
  m.client = savedClient();
  m.presentClient.mockResolvedValue(false);
  m.query.mockImplementation(async (reference: unknown) => {
    const fn = name(reference);
    if (fn === "projects:getProjectCapabilities")
      return { chatEnvironmentVersion: 1, projectRole: "admin" };
    if (fn === "projectEnvironments:getCapabilities") return {};
    if (fn === "hostConfigsV2:getProjectDefault") return null;
    throw new Error(`unexpected query ${fn}`);
  });
  m.handleModel.mockImplementation(
    async (options: { onStreamComplete?: () => void }) => {
      options.onStreamComplete?.();
      return new Response("ok", { status: 200 });
    },
  );
  m.mutation.mockImplementation(async (reference: unknown) => {
    const fn = name(reference);
    if (fn === "chatSessions:claimTurnLease")
      return { status: "claimed", turnId: "turn_1" };
    if (fn === "projectClients:ensureProjectClient")
      return { hostId: "host_1" };
    if (fn === "projectEnvironments:ensureAdhocEnvironment")
      return { environment: { environmentId: "env_adhoc" } };
    return null;
  });
  m.prepareChatV2.mockImplementation(
    async (options: { builtInTools?: Record<string, unknown> }) => ({
      allTools: { lookup: {}, ...(options.builtInTools ?? {}) },
      enhancedSystemPrompt: "system",
    }),
  );
  m.runUnifiedAssistantTurn.mockResolvedValue({
    messages: [],
    assistantMessages: [
      { role: "assistant", content: [{ type: "text", text: "ok" }] },
    ],
    toolCalls: [],
    toolResults: [],
    turnTrace: { turnId: "turn_1", spans: [] },
    usage: { inputTokens: 1, outputTokens: 2 },
    finishReason: "stop",
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/agent-browser/assert_web_writable"))
        return Response.json({ writable: true });
      if (url.endsWith("/web/authorize-project"))
        return Response.json({ ok: true, chatEnvironmentVersion: 1 });
      if (!url.endsWith("/web/authorize-batch"))
        throw new Error(`unexpected fetch ${url}`);
      const { serverIds = [] } = JSON.parse(String(init?.body ?? "{}")) as {
        serverIds?: string[];
      };
      return Response.json({
        results: Object.fromEntries(
          serverIds.map((serverId) => [
            serverId,
            {
              ok: true,
              role: "member",
              accessLevel: "shared_chat",
              permissions: { chatOnly: false },
              serverConfig: {
                transportType: "http",
                url: `https://${serverId}.example.com/mcp`,
                headers: {},
                useOAuth: false,
              },
            },
          ]),
        ),
      });
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  process.env = { ...ORIGINAL_ENV };
  __resetHostedModelCatalogForTests();
});

describe("with client-presentation-api off, an API turn connects as it always has", () => {
  it("advertises the SDK's defaults and the skills extension, whatever the session's client saved", async () => {
    const turns: Record<string, unknown> = {};
    for (const [label, client] of Object.entries(CLIENTS)) {
      m.client = client;
      turns[label] = await apiTurn();
    }
    m.client = savedClient();
    turns["no client (a bare server list)"] = await apiTurn({
      serverIds: ["srv_1"],
    });
    expect(turns).toMatchInlineSnapshot(`
      {
        "an empty set": {
          "builtInTools": [],
          "defaultCapabilities": {
            "extensions": {
              "io.modelcontextprotocol/skills": {},
            },
          },
          "initialize": {
            "srv_1": {
              "capabilities": undefined,
              "clientCapabilities": undefined,
            },
          },
          "modelTools": [
            "lookup",
          ],
        },
        "no client (a bare server list)": {
          "builtInTools": [],
          "defaultCapabilities": {
            "extensions": {
              "io.modelcontextprotocol/skills": {},
            },
          },
          "initialize": {
            "srv_1": {
              "capabilities": undefined,
              "clientCapabilities": undefined,
            },
          },
          "modelTools": [
            "lookup",
          ],
        },
        "no saved set": {
          "builtInTools": [],
          "defaultCapabilities": {
            "extensions": {
              "io.modelcontextprotocol/skills": {},
            },
          },
          "initialize": {
            "srv_1": {
              "capabilities": undefined,
              "clientCapabilities": undefined,
            },
          },
          "modelTools": [
            "lookup",
          ],
        },
        "plugin forms off": {
          "builtInTools": [],
          "defaultCapabilities": {
            "extensions": {
              "io.modelcontextprotocol/skills": {},
            },
          },
          "initialize": {
            "srv_1": {
              "capabilities": undefined,
              "clientCapabilities": undefined,
            },
          },
          "modelTools": [
            "lookup",
          ],
        },
        "plugin forms on": {
          "builtInTools": [],
          "defaultCapabilities": {
            "extensions": {
              "io.modelcontextprotocol/skills": {},
            },
          },
          "initialize": {
            "srv_1": {
              "capabilities": undefined,
              "clientCapabilities": undefined,
            },
          },
          "modelTools": [
            "lookup",
          ],
        },
      }
    `);
  });
});

describe("with client-presentation-api on, an API turn presents its session's client", () => {
  beforeEach(() => {
    m.presentClient.mockResolvedValue(true);
  });

  it("advertises the client's own set, less the form claims nothing here answers", async () => {
    const turns: Record<string, Awaited<ReturnType<typeof apiTurn>>> = {};
    for (const [label, client] of Object.entries(CLIENTS)) {
      m.client = client;
      turns[label] = await apiTurn();
    }
    m.client = savedClient();
    turns["no client (a bare server list)"] = await apiTurn({
      serverIds: ["srv_1"],
    });
    // A client named by `hostId` rather than by its environment.
    turns["plugin forms off, by hostId"] = await apiTurn({ hostId: "host_1" });
    const advertised: Record<string, unknown> = {};
    for (const [label, turn] of Object.entries(turns)) {
      // Only the advertised set changes: the manager's defaults and the
      // model's tools stay as they are with the flag off.
      expect(turn.defaultCapabilities).toEqual({
        extensions: { "io.modelcontextprotocol/skills": {} },
      });
      expect(turn.builtInTools).toEqual([]);
      expect(turn.modelTools).toEqual(["lookup"]);
      expect(turn.initialize.srv_1?.capabilities).toEqual(
        turn.initialize.srv_1?.clientCapabilities,
      );
      advertised[label] = turn.initialize.srv_1?.clientCapabilities;
    }
    expect(advertised).toMatchInlineSnapshot(`
      {
        "an empty set": {},
        "no client (a bare server list)": undefined,
        "no saved set": undefined,
        "plugin forms off": {
          "elicitation": {
            "form": {},
          },
          "extensions": {
            "io.modelcontextprotocol/ui": {},
          },
          "sampling": {},
        },
        "plugin forms off, by hostId": {
          "elicitation": {
            "form": {},
          },
          "extensions": {
            "io.modelcontextprotocol/ui": {},
          },
          "sampling": {},
        },
        "plugin forms on": {
          "elicitation": {
            "form": {},
          },
          "extensions": {
            "io.modelcontextprotocol/ui": {},
          },
          "sampling": {},
        },
      }
    `);
  });

  it("turns a saved `{}` from the SDK's defaults into advertising nothing", async () => {
    m.client = savedClient({ clientCapabilities: {} });
    m.presentClient.mockResolvedValue(false);
    const before = (await apiTurn()).initialize.srv_1;
    m.presentClient.mockResolvedValue(true);
    const after = (await apiTurn()).initialize.srv_1;
    // Off: no set of its own, so the SDK's defaults and the skills extension.
    expect(before).toEqual({
      capabilities: undefined,
      clientCapabilities: undefined,
    });
    // On: the exact set `{}`, which replaces the defaults and advertises nothing.
    expect(after).toEqual({ capabilities: {}, clientCapabilities: {} });
  });

  it("reads the flag once per turn, as the caller", async () => {
    await apiTurn();
    expect(m.presentClient).toHaveBeenCalledTimes(1);
    expect(m.presentClient).toHaveBeenCalledWith("Bearer convex-jwt");
  });
});

describe("V12: one client through the Playground, the v1 API and an event run", () => {
  beforeEach(() => {
    m.presentClient.mockResolvedValue(true);
  });

  it.each(["plugin forms off", "plugin forms on", "an empty set"])(
    "a client with %s: all three hand the MCP client the same set",
    async (label) => {
      m.client = CLIENTS[label]!;
      const playground = await playgroundTurn();
      const api = await apiTurn();
      const event = await eventTurn();
      // The client's own set, not the SDK's defaults.
      expect(playground.initialize.srv_1?.clientCapabilities).toBeDefined();
      expect(api.initialize).toEqual(playground.initialize);
      expect(event.initialize).toEqual(playground.initialize);
    },
  );

  it("a client with no saved set keeps the SDK's defaults, and the API its skills extension", async () => {
    m.client = CLIENTS["no saved set"]!;
    const playground = await playgroundTurn();
    const api = await apiTurn();
    const event = await eventTurn();
    const sdkDefaults = {
      srv_1: { capabilities: undefined, clientCapabilities: undefined },
    };
    expect(playground.initialize).toEqual(sdkDefaults);
    expect(api.initialize).toEqual(sdkDefaults);
    expect(event.initialize).toEqual(sdkDefaults);
    expect(playground.defaultCapabilities).toBeUndefined();
    expect(event.defaultCapabilities).toBeUndefined();
    // Kept on purpose: the API's own agent ships the skills fulfiller, and
    // only a client's exact set replaces these defaults.
    expect(api.defaultCapabilities).toEqual({
      extensions: { "io.modelcontextprotocol/skills": {} },
    });
  });

  it("hands both models the same tools, and none of the Playground's own", async () => {
    m.client = CLIENTS["plugin forms off"]!;
    const playground = await playgroundTurn();
    const api = await apiTurn();
    const event = await eventTurn();
    expect(api.modelTools).toEqual(["lookup"]);
    expect(event.modelTools).toEqual(api.modelTools);
    // Neither surface builds the client's built-ins (the API reports them as
    // `unappliedCapabilities`, and C6 gives event runs none), so the policy is
    // checked on the Playground's own, as the registry tagged them.
    expect(Object.keys(playground.builtInTools).sort()).toEqual([
      "list_project_servers",
      "web_search",
    ]);
    for (const surface of ["api", "events"] as const) {
      const admitted = admitPresentedTools(
        noScreenPresentation(surface, m.client),
        playground.builtInTools,
      );
      expect(Object.keys(admitted)).toEqual(["web_search"]);
    }
  });
});
