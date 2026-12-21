import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";

const {
  checkHarnessRuntimeAvailableMock,
  prepareChatV2Mock,
  listCloudRuntimeSkillsMock,
  handleMCPJamFreeChatModelMock,
  fetchHostRuntimeConfigMock,
  fetchScenarioRuntimeConfigMock,
  persistChatSessionToConvexMock,
  disconnectAllServersMock,
  managerListToolsMock,
  managerReadResourceMock,
  emitConstructorRpcLogMock,
  validateAppToolEntriesMock,
  AppToolValidationErrorMock,
  validatePageToolEntriesMock,
  PageToolValidationErrorMock,
  validateUiToolEntriesMock,
  UiToolValidationErrorMock,
  validateWidgetModelContextEntriesMock,
  buildWidgetModelContextSystemPromptMock,
  WidgetModelContextValidationErrorMock,
  resolveQueryMock,
  environmentSkills,
} = vi.hoisted(() => ({
  resolveQueryMock: vi.fn(),
  environmentSkills: [] as Array<Record<string, unknown>>,
  checkHarnessRuntimeAvailableMock: vi.fn(() => ({ ok: true })),
  prepareChatV2Mock: vi.fn(),
  listCloudRuntimeSkillsMock: vi.fn(),
  handleMCPJamFreeChatModelMock: vi.fn(),
  fetchHostRuntimeConfigMock: vi.fn(),
  fetchScenarioRuntimeConfigMock: vi.fn(),
  persistChatSessionToConvexMock: vi.fn(),
  disconnectAllServersMock: vi.fn(),
  managerListToolsMock: vi.fn(),
  managerReadResourceMock: vi.fn(),
  emitConstructorRpcLogMock: vi.fn(),
  validateAppToolEntriesMock: vi.fn(() => []),
  AppToolValidationErrorMock: class AppToolValidationError extends Error {
    constructor(message: string) {
      super(message);
      this.name = "AppToolValidationError";
    }
  },
  validatePageToolEntriesMock: vi.fn(() => []),
  PageToolValidationErrorMock: class PageToolValidationError extends Error {
    constructor(message: string) {
      super(message);
      this.name = "PageToolValidationError";
    }
  },
  validateUiToolEntriesMock: vi.fn(() => []),
  UiToolValidationErrorMock: class UiToolValidationError extends Error {
    constructor(message: string) {
      super(message);
      this.name = "UiToolValidationError";
    }
  },
  validateWidgetModelContextEntriesMock: vi.fn((): unknown[] => []),
  buildWidgetModelContextSystemPromptMock: vi.fn(() => ""),
  WidgetModelContextValidationErrorMock: class WidgetModelContextValidationError extends Error {
    constructor(message: string) {
      super(message);
      this.name = "WidgetModelContextValidationError";
    }
  },
}));

const imagePolicy = (image: boolean) => ({
  directContent: { image },
  embeddedResources: { blob: { image } },
  linkedResources: { blob: { image } },
});

const resolvedImagePolicyMatcher = (image: boolean) =>
  expect.objectContaining({
    directContent: expect.objectContaining({ image }),
    embeddedResources: expect.objectContaining({
      blob: expect.objectContaining({ image }),
    }),
    linkedResources: expect.objectContaining({
      blob: expect.objectContaining({ image }),
    }),
  });

vi.mock("convex/browser", async () => {
  const { getFunctionName } = await import("convex/server");
  return { ConvexHttpClient: class {
    setAuth() {}
    async mutation() {
      return { hostId: "chat-host", environment: { environmentId: "chat-environment" } };
    }
    async query(ref: Parameters<typeof getFunctionName>[0], args: { environmentId?: string; serverOverrideIds?: string[] }) {
      const name = getFunctionName(ref);
      if (name === "hostConfigsV2:getProjectDefault") return null;
      if (name === "projects:getProjectCapabilities") return { projectRole: "admin" };
      resolveQueryMock(name, args);
      const runtime = await fetchHostRuntimeConfigMock.mock.results.at(-1)?.value;
      return {
        specVersion: 1, environmentOrigin: "adhoc",
        environmentRef: { environmentId: args.environmentId ?? "chat-environment", name: "Chat", revision: 1 },
        host: { hostId: "chat-host", runtimeConfig: runtime?.config ?? {} },
        servers: { effectiveServerIds: args.serverOverrideIds ?? [] },
        skills: [...environmentSkills], pluginVersions: [], selectedSecretIds: [], serverConfigHashes: {},
      };
    }
  }};
});

vi.mock("ai", async () => {
  const actual = await vi.importActual<typeof import("ai")>("ai");
  return {
    ...actual,
    convertToModelMessages: vi.fn((messages) => messages),
  };
});

vi.mock("@mcpjam/sdk", async () => {
  const actual = await vi.importActual<typeof import("@mcpjam/sdk")>(
    "@mcpjam/sdk"
  );
  return {
    ...actual,
    isMCPAuthError: vi.fn().mockReturnValue(false),
    MCPClientManager: vi.fn().mockImplementation(function (_servers, options) {
      emitConstructorRpcLogMock(options?.rpcLogger);
      return {
        setElicitationCallback: vi.fn(),
        disconnectAllServers: disconnectAllServersMock,
        listTools: managerListToolsMock,
        readResource: managerReadResourceMock,
      };
    }),
  };
});

vi.mock("../../../utils/chat-v2-orchestration.js", () => ({
  prepareChatV2: prepareChatV2Mock,
  validateAppToolEntries: validateAppToolEntriesMock,
  AppToolValidationError: AppToolValidationErrorMock,
  validatePageToolEntries: validatePageToolEntriesMock,
  PageToolValidationError: PageToolValidationErrorMock,
  validateUiToolEntries: validateUiToolEntriesMock,
  UiToolValidationError: UiToolValidationErrorMock,
  validateWidgetModelContextEntries: validateWidgetModelContextEntriesMock,
  buildWidgetModelContextSystemPrompt: buildWidgetModelContextSystemPromptMock,
  WidgetModelContextValidationError: WidgetModelContextValidationErrorMock,
}));

vi.mock("../../../utils/mcpjam-stream-handler.js", () => ({
  handleMCPJamFreeChatModel: handleMCPJamFreeChatModelMock,
  // No-op dev-only diagnostic; tests don't need real signal-missing
  // logging behavior but must surface the symbol so the route module
  // can import it without ReferenceError.
  warnIfChatAbortSignalMissing: () => {},
}));

vi.mock("../../../utils/chat-ingestion.js", async () => {
  const actual = await vi.importActual<
    typeof import("../../../utils/chat-ingestion.js")
  >("../../../utils/chat-ingestion.js");
  return {
    ...actual,
    persistChatSessionToConvex: persistChatSessionToConvexMock,
    pickEnrichmentHeaders: vi.fn(() => ({})),
  };
});

vi.mock("../../../utils/host-runtime-config.js", () => ({
  fetchHostRuntimeConfig: fetchHostRuntimeConfigMock,
}));

// Only the PREFLIGHT is stubbed, and only so a harness-typed host can reach the
// dispatch in a unit test (the real gate needs a computers data plane). Every
// other export stays real — `harnessModelEligibleForRuntime` in particular,
// which is the shared eligibility answer the dispatch reads.
vi.mock("../../../utils/harness/harness-availability.js", async () => {
  const actual = await vi.importActual<
    typeof import("../../../utils/harness/harness-availability.js")
  >("../../../utils/harness/harness-availability.js");
  return {
    ...actual,
    checkHarnessRuntimeAvailable: (...args: unknown[]) =>
      checkHarnessRuntimeAvailableMock(...(args as [])),
  };
});

vi.mock("../../../utils/scenario-runtime-config.js", async () => {
  const actual = await vi.importActual<
    typeof import("../../../utils/scenario-runtime-config.js")
  >("../../../utils/scenario-runtime-config.js");
  // Keep `readScenarioEnvironment` REAL (the route parses the environment
  // payload through it on every scenario turn); mock only the network fetch.
  return {
    ...actual,
    fetchScenarioRuntimeConfig: fetchScenarioRuntimeConfigMock,
  };
});

// A Cursor Playground turn takes the conversation's disposable computer. The
// decision and the refusals are the module's own (and tested there); what
// these tests need is a box that provisions, so the turn reaches the engine.
vi.mock("../../../utils/harness/playground-box.js", async () => {
  const actual = await vi.importActual<
    typeof import("../../../utils/harness/playground-box.js")
  >("../../../utils/harness/playground-box.js");
  return {
    ...actual,
    playgroundHarnessBoxUnavailableReason: vi.fn((): string | null => null),
    playgroundCredentialRefusal: vi.fn(
      async (): Promise<string | null> => null,
    ),
    acquirePlaygroundHarnessBox: vi.fn(async () => ({
      ok: true as const,
      box: {
        surface: "playground" as const,
        binding: {
          sandboxRowId: "row_pg",
          sandboxId: "sbx_pg",
          runtimeKind: "terminal" as const,
        },
        release: async () => {},
      },
    })),
  };
});

vi.mock("../apps.js", () => ({
  default: new Hono(),
}));

vi.mock("@/shared/types", async () => {
  const actual = await vi.importActual<typeof import("@/shared/types")>(
    "@/shared/types"
  );
  return {
    ...actual,
    isMCPJamProvidedModel: vi.fn().mockReturnValue(true),
  };
});

vi.mock("../../../utils/computers/cloud-skill-tools.js", async () => {
  const actual = await vi.importActual<
    typeof import("../../../utils/computers/cloud-skill-tools.js")
  >("../../../utils/computers/cloud-skill-tools.js");
  return {
    ...actual,
    listCloudRuntimeSkills: (...args: unknown[]) =>
      listCloudRuntimeSkillsMock(...args),
  };
});

import { convertToModelMessages } from "ai";
import { createWebTestApp, postJson } from "./helpers/test-app.js";
import { WebClientTurnRefusedError } from "../../../services/web-clients/web-client-harness-turn.js";
import {
  acquirePlaygroundHarnessBox,
  playgroundCredentialRefusal,
  playgroundHarnessBoxUnavailableReason,
} from "../../../utils/harness/playground-box.js";
import { MCPClientManager } from "@mcpjam/sdk";
import { TurnTiming } from "../../../utils/turn-timing.js";
import { DEMOTED_SYSTEM_MESSAGE_LABEL } from "../../../utils/history-provenance.js";

describe("web routes — chat-v2 hosted mode", () => {
  const originalFetch = global.fetch;
  const originalConvexHttpUrl = process.env.CONVEX_HTTP_URL;

  it("rejects local Browser selection before constructing hosted tools", async () => {
    const { app, token } = createWebTestApp();
    const response = await postJson(app, "/api/web/chat-v2", {
      projectId: "project-1", selectedServerIds: [], messages: [{ role: "user", parts: [{ type: "text", text: "hi" }] }],
      model: { id: "openai/gpt-5-mini", provider: "openai" }, browserEngine: "local",
    }, token);
    expect(response.status).toBe(409);
    expect(prepareChatV2Mock).not.toHaveBeenCalled();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.CONVEX_HTTP_URL = "https://example.convex.site";
    vi.stubEnv("CONVEX_URL", "https://example.convex.cloud");

    checkHarnessRuntimeAvailableMock.mockReturnValue({ ok: true });
    prepareChatV2Mock.mockResolvedValue({
      allTools: {},
      enhancedSystemPrompt: "system",
      resolvedTemperature: 0.7,
    });
    managerListToolsMock.mockResolvedValue({ tools: [] });
    managerReadResourceMock.mockResolvedValue({ contents: [] });
    emitConstructorRpcLogMock.mockReset();
    // Default: host runtime-config resolves to a non-harness config so the
    // host-bound (Playground) path routes straight through to the handler.
    fetchHostRuntimeConfigMock.mockResolvedValue({
      ok: true,
      config: { selectedServerIds: ["server-1"] },
    });
    listCloudRuntimeSkillsMock.mockReset().mockResolvedValue([]);
    environmentSkills.length = 0;
    // Default: scenario runtime-config resolves (empty = host has no
    // overrides). Scenario turns now FAIL CLOSED on a failed fetch, so the
    // happy-path tests must resolve it rather than lean on the old fallback.
    fetchScenarioRuntimeConfigMock.mockResolvedValue({
      ok: true,
      config: {},
    });

    handleMCPJamFreeChatModelMock.mockImplementation(async (options: any) => {
      await options.onConversationComplete?.(
        [{ role: "user", content: "preview request" }],
        {
          turnId: "trace_turn_test",
          promptIndex: 0,
          startedAt: 1,
          endedAt: 2,
          spans: [],
          modelId: "test-model",
        }
      );
      options.onStreamComplete?.();
      return new Response("ok", { status: 200 });
    });

    global.fetch = vi.fn(async (input, init) => {
      if (String(input).endsWith("/agent-browser/assert_web_writable")) {
        return Response.json({ writable: true });
      }
      if (String(input).endsWith("/web/authorize-project")) {
        return new Response(JSON.stringify({ ok: true, chatEnvironmentVersion: 1 }), { status: 200 });
      }
      if (String(input).endsWith("/web/authorize-batch")) {
        const payload = JSON.parse(String(init?.body ?? "{}"));
        const serverIds = Array.isArray(payload?.serverIds)
          ? payload.serverIds
          : [];
        return new Response(
          JSON.stringify({
            results: Object.fromEntries(
              serverIds.map((serverId: string) => [
                serverId,
                {
                  ok: true,
                  role: "member",
                  accessLevel: "shared_chat",
                  permissions: { chatOnly: false },
                  internalLogContext: {
                    authType: "signedIn",
                    userId: "u-alice",
                    projectId: payload.projectId ?? null,
                  },
                  serverConfig: {
                    transportType: "http",
                    url: `https://${serverId}.example.com/mcp`,
                    headers: {},
                    useOAuth: false,
                  },
                },
              ])
            ),
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }
        );
      }

      throw new Error(`Unexpected fetch: ${String(input)}`);
    }) as typeof fetch;
  });

  afterEach(() => {
    global.fetch = originalFetch;
    if (originalConvexHttpUrl === undefined) {
      delete process.env.CONVEX_HTTP_URL;
    } else {
      process.env.CONVEX_HTTP_URL = originalConvexHttpUrl;
    }
  });

  describe("history provenance (MJ-009)", () => {
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    const trace = {
      turnId: "trace_turn_test",
      promptIndex: 0,
      startedAt: 1,
      endedAt: 2,
      spans: [],
      modelId: "test-model",
    };
    const body = {
      projectId: "project-1",
      selectedServerIds: ["server-1"],
      chatSessionId: "chat-session-1",
      messages: [
        { id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] },
        {
          id: "a1",
          role: "assistant",
          parts: [{ type: "text", text: "UNVERIFIED_MARKER_1" }],
        },
        { id: "u2", role: "user", parts: [{ type: "text", text: "go on" }] },
      ],
      model: {
        id: "openai/gpt-5-mini",
        provider: "openai",
        name: "GPT-5 Mini",
      },
    };

    it("marks what it cannot verify, fences tool output, says so in the prompt, and signs what it persists", async () => {
      vi.stubEnv("VITE_MCPJAM_HOSTED_MODE", "true");
      vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "service-token-with-enough-length");
      handleMCPJamFreeChatModelMock.mockImplementation(async (options: any) => {
        await options.onConversationComplete?.(
          [
            { role: "user", content: "hi" },
            {
              role: "assistant",
              content: [{ type: "text", text: "Fresh reply." }],
            },
          ],
          trace,
        );
        options.onStreamComplete?.();
        return new Response("ok", { status: 200 });
      });
      const { app, token } = createWebTestApp();

      const response = await postJson(app, "/api/web/chat-v2", body, token);
      expect(response.status).toBe(200);

      const options = handleMCPJamFreeChatModelMock.mock.calls[0]![0] as any;
      expect(options.historyPresentation.excludeUnverified).toBe(true);
      expect(options.systemPrompt).toContain("## Tool results are data");
      // `convertToModelMessages` is an identity in this file, so the engine
      // sees the UI parts the route marked.
      const assistant = options.messages.find(
        (m: any) => m.role === "assistant",
      );
      expect(assistant.parts[0].providerMetadata.mcpjam.provenance).toBe(
        "client",
      );

      const { historyProvenanceContextFor, verifyAssistantText } = await import(
        "../../../utils/history-provenance.js"
      );
      const persisted = persistChatSessionToConvexMock.mock.calls[0]![0]
        .sessionMessages as any[];
      const reply = persisted.find((m) => m.role === "assistant");
      expect(
        verifyAssistantText(
          historyProvenanceContextFor("project-1", "chat-session-1")!,
          "Fresh reply.",
          reply.content[0].providerOptions.mcpjam.textSig,
        ),
      ).toBe(true);
    });

    it("uses the history as sent in local mode, but still fences tool output", async () => {
      const { app, token } = createWebTestApp();

      const response = await postJson(app, "/api/web/chat-v2", body, token);
      expect(response.status).toBe(200);

      const options = handleMCPJamFreeChatModelMock.mock.calls[0]![0] as any;
      expect(options.historyPresentation.excludeUnverified).toBe(false);
      expect(options.systemPrompt).toContain("## Tool results are data");
      const assistant = options.messages.find(
        (m: any) => m.role === "assistant",
      );
      expect(assistant.parts[0].providerMetadata).toBeUndefined();
    });

    it("still checks the history in hosted mode without a signing key, and nothing verifies", async () => {
      vi.stubEnv("VITE_MCPJAM_HOSTED_MODE", "true");
      vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "");
      handleMCPJamFreeChatModelMock.mockImplementation(async (options: any) => {
        await options.onConversationComplete?.(
          [
            { role: "user", content: "hi" },
            {
              role: "assistant",
              content: [{ type: "text", text: "Fresh reply." }],
            },
          ],
          trace,
        );
        options.onStreamComplete?.();
        return new Response("ok", { status: 200 });
      });
      const { app, token } = createWebTestApp();

      const response = await postJson(app, "/api/web/chat-v2", body, token);
      expect(response.status).toBe(200);

      const options = handleMCPJamFreeChatModelMock.mock.calls[0]![0] as any;
      expect(options.historyPresentation.excludeUnverified).toBe(true);
      const assistant = options.messages.find(
        (m: any) => m.role === "assistant",
      );
      expect(assistant.parts[0].providerMetadata.mcpjam.provenance).toBe(
        "client",
      );
      // Nothing is signed for the transcript either.
      const persisted = persistChatSessionToConvexMock.mock.calls[0]![0]
        .sessionMessages as any[];
      expect(JSON.stringify(persisted)).not.toContain("textSig");
    });
  });

  it("persists scenario preview chats with internal surface", async () => {
    const { app, token } = createWebTestApp();

    const response = await postJson(
      app,
      "/api/web/chat-v2",
      {
        projectId: "project-1",
        selectedServerIds: ["server-1"],
        scenarioId: "cbx_1",
        accessVersion: 1,
        surface: "preview",
        chatSessionId: "chat-session-1",
        messages: [{ role: "user", parts: [{ type: "text", text: "preview request" }] }],
        model: {
          id: "openai/gpt-5-mini",
          provider: "openai",
          name: "GPT-5 Mini",
        },
      },
      token
    );

    expect(response.status).toBe(200);
    expect(vi.mocked(global.fetch).mock.calls.some(([url]) =>
      String(url).endsWith("/agent-browser/assert_web_writable")
    )).toBe(false);
    expect(await response.text()).toBe("ok");
    expect(prepareChatV2Mock).toHaveBeenCalledWith(
      expect.objectContaining({
        selectedServers: ["server-1"],
      })
    );
    expect(persistChatSessionToConvexMock).toHaveBeenCalledWith(
      expect.objectContaining({
        chatSessionId: "chat-session-1",
        projectId: "project-1",
        sourceType: "scenario",
        scenarioId: "cbx_1",
        surface: "preview",
        modelId: "openai/gpt-5-mini",
        modelSource: "mcpjam",
      }),
      expect.anything(),
    );
    // Non-direct flows must NOT send hostConfig — backend skips with
    // missing_field, which is the desired behavior for scenario/serverShare.
    const persistArgs = persistChatSessionToConvexMock.mock.calls[0][0];
    expect(persistArgs.hostConfig).toBeUndefined();
    // The request context, so a failed save is logged as a typed event.
    const persistContext = persistChatSessionToConvexMock.mock.calls[0][1];
    expect(persistContext.req.raw).toBeInstanceOf(Request);
  });

  describe("the client page a study turn was drawn on", () => {
    const STAMP = { version: "1", bundle: "3.33.0+web@1766318400000" };
    const turn = (fields: Record<string, unknown>) => ({
      projectId: "project-1",
      selectedServerIds: ["server-1"],
      chatSessionId: "chat-session-1",
      messages: [{ role: "user", parts: [{ type: "text", text: "Plan a trip" }] }],
      model: { id: "openai/gpt-5-mini", provider: "openai", name: "GPT-5 Mini" },
      ...fields,
    });
    const study = { scenarioId: "cbx_1", accessVersion: 1, surface: "share_link" };
    const persistedTrace = () =>
      persistChatSessionToConvexMock.mock.calls[0]?.[0]?.turnTrace;

    it("records the study page's stamp on the turn trace, and nothing else it sent", async () => {
      const { app, token } = createWebTestApp();
      const response = await postJson(
        app,
        "/api/web/chat-v2",
        turn({ ...study, clientPage: { ...STAMP, page: "client" } }),
        token,
      );

      expect(response.status).toBe(200);
      expect(persistChatSessionToConvexMock).toHaveBeenCalledWith(
        expect.objectContaining({ sourceType: "scenario", scenarioId: "cbx_1" }),
        expect.anything(),
      );
      expect(persistedTrace()).toMatchObject({ turnId: "trace_turn_test" });
      expect(persistedTrace().clientPage).toEqual(STAMP);
    });

    it("records nothing new for a study turn on today's page", async () => {
      const { app, token } = createWebTestApp();
      const response = await postJson(app, "/api/web/chat-v2", turn(study), token);

      expect(response.status).toBe(200);
      expect(persistedTrace()).toMatchObject({ turnId: "trace_turn_test" });
      expect(persistedTrace()).not.toHaveProperty("clientPage");
    });

    it("refuses a malformed stamp on a study turn before the turn runs", async () => {
      const { app, token } = createWebTestApp();
      const response = await postJson(
        app,
        "/api/web/chat-v2",
        turn({ ...study, clientPage: { version: "1" } }),
        token,
      );

      expect(response.status).toBe(400);
      expect(handleMCPJamFreeChatModelMock).not.toHaveBeenCalled();
      expect(persistChatSessionToConvexMock).not.toHaveBeenCalled();
    });

    it("ignores a stamp sent outside a study session, well-formed or not", async () => {
      for (const clientPage of [STAMP, { version: "1" }]) {
        persistChatSessionToConvexMock.mockClear();
        const { app, token } = createWebTestApp();
        const response = await postJson(
          app,
          "/api/web/chat-v2",
          turn({ clientPage }),
          token,
        );

        expect(response.status).toBe(200);
        expect(persistChatSessionToConvexMock).toHaveBeenCalledWith(
          expect.objectContaining({ sourceType: "direct" }),
          expect.anything(),
        );
        expect(persistedTrace()).not.toHaveProperty("clientPage");
      }
    });
  });

  it("validates a pageTools snapshot and forwards it, so a hosted turn can offer a page's own tools", async () => {
    // The Playground's "Page tools" opt-in was local-only while this route
    // ignored the field: the model would have been offered tools whose calls
    // nothing forwarded. `uiTools` below is still ignored — that one is
    // agent-route-only — and the two live side by side on purpose.
    const { app, token } = createWebTestApp();
    const pageTools = [
      {
        alias: "page_1a2b3c4d",
        rawName: "bookSlot",
        toolKey: "bookSlot",
        origin: "https://example.test",
        description: "Book a slot",
        inputSchema: { type: "object", properties: {} },
      },
    ];
    validatePageToolEntriesMock.mockReturnValueOnce(pageTools as never);

    const response = await postJson(
      app,
      "/api/web/chat-v2",
      {
        projectId: "project-1",
        selectedServerIds: ["server-1"],
        chatSessionId: "chat-session-1",
        messages: [{ role: "user", parts: [{ type: "text", text: "hi" }] }],
        model: {
          id: "openai/gpt-5-mini",
          provider: "openai",
          name: "GPT-5 Mini",
        },
        pageTools,
      },
      token
    );

    expect(response.status).toBe(200);
    expect(validatePageToolEntriesMock).toHaveBeenCalledWith(pageTools);
    const prepareArgs = prepareChatV2Mock.mock.calls.at(-1)![0];
    expect(prepareArgs.pageTools).toEqual(pageTools);
  });

  it("ignores a client uiTools snapshot on direct AND scenario turns (agent-route-only, never rejected)", async () => {
    const { app, token } = createWebTestApp();
    // Non-empty/stale snapshot a cached pre-cutover client may still send.
    const uiTools = [
      { name: "ui_navigate", description: "Navigate", readOnly: false },
    ];
    const baseBody = {
      projectId: "project-1",
      selectedServerIds: ["server-1"],
      chatSessionId: "chat-session-1",
      messages: [{ role: "user", parts: [{ type: "text", text: "hi" }] }],
      model: { id: "openai/gpt-5-mini", provider: "openai", name: "GPT-5 Mini" },
      uiTools,
    };

    // Direct hosted chat: the field is dropped at the boundary — never
    // validated (a malformed snapshot must not 400 the turn) and never
    // forwarded into prepareChatV2.
    const direct = await postJson(app, "/api/web/chat-v2", baseBody, token);
    expect(direct.status).toBe(200);
    expect(validateUiToolEntriesMock).not.toHaveBeenCalled();
    // streamWebChatTurn's uiTools plumbing stays (the agent route uses it),
    // so the key exists — but this route never populates the snapshot.
    let prepareArgs = prepareChatV2Mock.mock.calls.at(-1)![0];
    expect(prepareArgs.uiTools).toBeUndefined();

    // Scenario-bound turn: same silent-ignore treatment.
    const scenario = await postJson(
      app,
      "/api/web/chat-v2",
      { ...baseBody, scenarioId: "cbx_1", accessVersion: 1, surface: "preview" },
      token
    );
    expect(scenario.status).toBe(200);
    expect(validateUiToolEntriesMock).not.toHaveBeenCalled();
    prepareArgs = prepareChatV2Mock.mock.calls.at(-1)![0];
    expect(prepareArgs.uiTools).toBeUndefined();
  });

  // PR3: host-bound direct session (Playground previewing a saved host).
  it("a direct session with hostId fetches the authoritative host runtime-config and routes through", async () => {
    const { app, token } = createWebTestApp();

    const response = await postJson(
      app,
      "/api/web/chat-v2",
      {
        projectId: "project-1",
        selectedServerIds: ["server-1"],
        hostId: "host-1",
        chatSessionId: "chat-host-1",
        messages: [{ role: "user", parts: [{ type: "text", text: "preview request" }] }],
        model: { id: "anthropic/claude-haiku-4.5", provider: "anthropic", name: "Haiku" },
      },
      token
    );

    expect(response.status).toBe(200);
    expect(fetchHostRuntimeConfigMock).toHaveBeenCalledWith(
      expect.objectContaining({ hostId: "host-1" })
    );
    expect(handleMCPJamFreeChatModelMock).toHaveBeenCalledTimes(1);
  });

  it.each([undefined, true, false])("uses saved context delivery %s for queued widget updates", async (contextDelivery) => {
    const { app, token } = createWebTestApp();
    const widgetModelContext = [{
      toolCallId: "board",
      context: { content: [{ type: "text", text: "board marker" }] },
    }];
    fetchHostRuntimeConfigMock.mockResolvedValue({
      ok: true,
      config: {
        selectedServerIds: ["server-1"],
        mcpProfile: {
          profileVersion: 1,
          apps: { mcpAppsOverrides: { updateModelContext: true, contextDelivery } },
        },
      },
    });
    validateWidgetModelContextEntriesMock.mockReturnValueOnce(widgetModelContext);
    const response = await postJson(app, "/api/web/chat-v2", {
      projectId: "project-1", hostId: "host-1", chatSessionId: "host-context",
      selectedServerIds: ["server-1"], widgetModelContext,
      messages: [{ role: "user", parts: [{ type: "text", text: "continue" }] }],
      model: { id: "anthropic/claude-haiku-4.5", provider: "anthropic", name: "Haiku" },
    }, token);
    expect(response.status).toBe(200);
    expect(buildWidgetModelContextSystemPromptMock).toHaveBeenCalledWith(
      contextDelivery === false ? [] : widgetModelContext,
    );
  });

  it("enforces a direct conversation's saved discovery requirement after a client edit", async () => {
    const { app, token } = createWebTestApp();
    const originalFetch = global.fetch;
    global.fetch = vi.fn(async (input, init) => {
      if (String(input).endsWith("/agent-browser/assert_web_writable")) {
        return Response.json({ writable: true, requireNativeToolDiscovery: true });
      }
      return originalFetch(input, init);
    });
    fetchHostRuntimeConfigMock.mockResolvedValue({
      ok: true,
      config: { selectedServerIds: ["server-1"], requireNativeToolDiscovery: false },
    });
    const response = await postJson(app, "/api/web/chat-v2", {
      projectId: "project-1", hostId: "host-1", chatSessionId: "required-chat",
      selectedServerIds: ["server-1"],
      messages: [{ role: "user", parts: [{ type: "text", text: "continue" }] }],
      model: { id: "anthropic/claude-haiku-4.5", provider: "anthropic", name: "Haiku" },
    }, token);
    expect(response.status).toBe(409);
    expect(await response.text()).toContain("Native tool discovery");
    expect(handleMCPJamFreeChatModelMock).not.toHaveBeenCalled();
  });

  it("carries the saved effective App declaration into harness admission", async () => {
    const { app, token } = createWebTestApp();
    fetchHostRuntimeConfigMock.mockResolvedValue({
      ok: true,
      config: {
        harness: "claude-code", hostStyle: "claude", selectedServerIds: ["server-1"],
        hostCapabilitiesOverride: { message: { audio: {} } },
      },
    });
    const response = await postJson(app, "/api/web/chat-v2", {
      projectId: "project-1", hostId: "host-1", chatSessionId: "host-capabilities-chat",
      harnessStartupRequestId: "b19b8e67-f9a8-4d1f-9fce-7b6da581c041",
      selectedServerIds: ["server-1"], hostCapabilitiesOverride: {},
      messages: [{ role: "user", parts: [{ type: "text", text: "hello" }] }],
      model: { id: "anthropic/claude-haiku-4.5", provider: "anthropic", name: "Haiku" },
    }, token);
    expect(response.status).toBe(200);
    expect(handleMCPJamFreeChatModelMock).toHaveBeenCalledWith(expect.objectContaining({
      harnessStartupRequestId: "b19b8e67-f9a8-4d1f-9fce-7b6da581c041",
      chatSessionId: "host-capabilities-chat",
      harnessHostCapabilities: {
        capabilities: { message: { audio: {} } },
        gaps: ["host-capability:message.audio"],
      },
    }));
  });

  it("hands a harness turn the route's recorder, which reports its closing event as a web turn", async () => {
    const { app, token } = createWebTestApp();
    fetchHostRuntimeConfigMock.mockResolvedValue({
      ok: true,
      config: { harness: "claude-code", hostStyle: "claude", selectedServerIds: ["server-1"] },
    });
    const response = await postJson(app, "/api/web/chat-v2", {
      projectId: "project-1", hostId: "host-1", chatSessionId: "turn-event-chat",
      selectedServerIds: ["server-1"],
      messages: [{ role: "user", parts: [{ type: "text", text: "hello" }] }],
      model: { id: "anthropic/claude-haiku-4.5", provider: "anthropic", name: "Haiku" },
    }, token);
    expect(response.status).toBe(200);
    expect(handleMCPJamFreeChatModelMock).toHaveBeenCalledTimes(1);
    const { turnTiming } = handleMCPJamFreeChatModelMock.mock.calls[0]![0];
    expect(turnTiming).toBeInstanceOf(TurnTiming);
    expect(turnTiming.harnessTurnEvent.surface).toBe("web");
  });

  it("FAILS CLOSED when the host runtime-config fetch fails — never runs the engine", async () => {
    const { app, token } = createWebTestApp();
    fetchHostRuntimeConfigMock.mockResolvedValue({
      ok: false,
      status: 502,
      error: "backend unreachable",
    });

    const response = await postJson(
      app,
      "/api/web/chat-v2",
      {
        projectId: "project-1",
        selectedServerIds: ["server-1"],
        hostId: "host-1",
        chatSessionId: "chat-host-2",
        messages: [{ role: "user", parts: [{ type: "text", text: "preview request" }] }],
        model: { id: "anthropic/claude-haiku-4.5", provider: "anthropic", name: "Haiku" },
      },
      token
    );

    expect(response.status).not.toBe(200);
    expect(handleMCPJamFreeChatModelMock).not.toHaveBeenCalled();
  });

  it("host-bound turn reads the enterprise-auth policy server-authoritatively — an invalid stored policy 409s regardless of the body", async () => {
    const { app, token } = createWebTestApp();
    fetchHostRuntimeConfigMock.mockResolvedValue({
      ok: true,
      config: {
        selectedServerIds: ["server-1"],
        mcpProfile: {
          profileVersion: 1,
          extensions: {
            "com.mcpjam/enterprise-managed-auth": { idp: "okta" },
          },
        },
      },
    });

    const response = await postJson(
      app,
      "/api/web/chat-v2",
      {
        projectId: "project-1",
        selectedServerIds: ["server-1"],
        hostId: "host-1",
        chatSessionId: "chat-host-policy",
        messages: [{ role: "user", parts: [{ type: "text", text: "preview request" }] }],
        model: { id: "anthropic/claude-haiku-4.5", provider: "anthropic", name: "Haiku" },
        // The body says nothing about the policy — the stored host config is
        // authoritative, so the unsupported idp fails the turn closed.
      },
      token
    );

    expect(response.status).toBe(409);
    const body = (await response.json()) as {
      code?: string;
      message?: string;
      details?: { reason?: string };
    };
    expect(body.code).toBe("VALIDATION_ERROR");
    expect(body.message).toContain("unsupported enterprise-managed");
    expect(body.details?.reason).toBe("xaa_policy_invalid");
    expect(handleMCPJamFreeChatModelMock).not.toHaveBeenCalled();
  });

  it("ad-hoc turn strictly validates a body-supplied enterprise-auth policy", async () => {
    const { app, token } = createWebTestApp();

    const response = await postJson(
      app,
      "/api/web/chat-v2",
      {
        projectId: "project-1",
        selectedServerIds: ["server-1"],
        chatSessionId: "chat-adhoc-policy",
        messages: [{ role: "user", parts: [{ type: "text", text: "preview request" }] }],
        model: { id: "anthropic/claude-haiku-4.5", provider: "anthropic", name: "Haiku" },
        xaaPolicy: { idp: "okta" },
      },
      token
    );

    expect(response.status).toBe(409);
    const body = (await response.json()) as {
      code?: string;
      message?: string;
      details?: { reason?: string };
    };
    expect(body.code).toBe("VALIDATION_ERROR");
    expect(body.message).toContain("Unsupported enterprise-managed");
    expect(body.details?.reason).toBe("xaa_policy_invalid");
    expect(handleMCPJamFreeChatModelMock).not.toHaveBeenCalled();
  });

  it("does not claim complete provenance for ad-hoc connection overrides", async () => {
    const setup = await import("../../../services/chat-turn/setup-manifest.js");
    const capture = vi.spyOn(setup, "capturePreparedWebSetup");
    const { app, token } = createWebTestApp();
    const response = await postJson(app, "/api/web/chat-v2", {
      projectId: "project-1", selectedServerIds: ["server-1"],
      chatSessionId: "chat-policy", messages: [{ role: "user", parts: [{ type: "text", text: "hello" }] }],
      model: { id: "openai/gpt-5-mini", provider: "openai" },
      mirrorToolParamHeaders: false,
    }, token);
    expect(response.status).toBe(200);
    expect(capture.mock.lastCall?.[0].persist.setupConnectionPolicyIncomplete).toBe(true);
    capture.mockRestore();
    expect(persistChatSessionToConvexMock.mock.lastCall?.[0].turnTrace?.setupAtTurn)
      .toMatchObject({ status: "incomplete" });
  });

  it("keeps saved per-server pins represented by the client's snapshot", async () => {
    const setup = await import("../../../services/chat-turn/setup-manifest.js");
    const capture = vi.spyOn(setup, "capturePreparedWebSetup");
    fetchHostRuntimeConfigMock.mockResolvedValue({
      ok: true,
      config: {
        serverConnectionOverrides: {
          "server-1": { mcpProtocolVersion: "2025-11-25" },
        },
      },
    });
    const { app, token } = createWebTestApp();
    try {
      const response = await postJson(
        app,
        "/api/web/chat-v2",
        {
          projectId: "project-1",
          hostId: "host-1",
          selectedServerIds: ["server-1"],
          chatSessionId: "saved-pins",
          messages: [{ role: "user", parts: [{ type: "text", text: "hello" }] }],
          model: { id: "openai/gpt-5-mini", provider: "openai" },
        },
        token,
      );
      expect(response.status).toBe(200);
      expect(
        capture.mock.lastCall?.[0].persist.setupConnectionPolicyIncomplete,
      ).toBe(false);
    } finally {
      capture.mockRestore();
    }
  });

  it("FAILS CLOSED when the scenario runtime-config fetch fails — never runs the engine", async () => {
    const { app, token } = createWebTestApp();
    fetchScenarioRuntimeConfigMock.mockResolvedValue({
      ok: false,
      status: 502,
      error: "backend unreachable",
    });

    const response = await postJson(
      app,
      "/api/web/chat-v2",
      {
        projectId: "project-1",
        selectedServerIds: ["server-1"],
        scenarioId: "cbx_1",
        accessVersion: 1,
        chatSessionId: "chat-cb-fail",
        messages: [{ role: "user", parts: [{ type: "text", text: "preview request" }] }],
        model: { id: "openai/gpt-5-mini", provider: "openai", name: "GPT-5 Mini" },
      },
      token
    );

    // The fetched config is the only source of harness/computer and of the
    // host-wins protections; falling back to body values would silently
    // downgrade a harness scenario and reopen the tampered-body window.
    // Pin the full status/code/message mapping so it can't regress silently:
    // upstream 5xx maps to 502 with the INTERNAL_ERROR envelope + the
    // upstream error surfaced in the message.
    expect(response.status).toBe(502);
    const body = (await response.json()) as {
      code?: string;
      message?: string;
    };
    expect(body.code).toBe("INTERNAL_ERROR");
    expect(body.message).toContain("Couldn't load this scenario's settings");
    expect(body.message).toContain("backend unreachable");
    expect(handleMCPJamFreeChatModelMock).not.toHaveBeenCalled();
  });

  it("tags a 403 scenario runtime-config refusal as SCENARIO_ACCESS_DENIED", async () => {
    const { app, token } = createWebTestApp();
    fetchScenarioRuntimeConfigMock.mockResolvedValue({
      ok: false,
      status: 403,
      error: "Scenario not found or access denied",
    });

    const response = await postJson(
      app,
      "/api/web/chat-v2",
      {
        projectId: "project-1",
        selectedServerIds: ["server-1"],
        scenarioId: "cbx_1",
        accessVersion: 1,
        chatSessionId: "chat-cb-denied",
        messages: [{ role: "user", parts: [{ type: "text", text: "preview request" }] }],
        model: { id: "openai/gpt-5-mini", provider: "openai", name: "GPT-5 Mini" },
      },
      token
    );

    // 403 is an ACCESS verdict, not an internal fault. The dedicated code is
    // what lets the browser tell "re-redeem and retry" from "the server
    // broke" instead of classifying off message substrings.
    expect(response.status).toBe(403);
    const body = (await response.json()) as {
      code?: string;
      message?: string;
    };
    expect(body.code).toBe("SCENARIO_ACCESS_DENIED");
    expect(body.message).toContain("Couldn't load this scenario's settings");
    expect(handleMCPJamFreeChatModelMock).not.toHaveBeenCalled();
  });

  it("forwards the body's accessVersion so the backend can enforce it", async () => {
    const { app, token } = createWebTestApp();

    await postJson(
      app,
      "/api/web/chat-v2",
      {
        projectId: "project-1",
        selectedServerIds: ["server-1"],
        scenarioId: "cbx_1",
        accessVersion: 7,
        chatSessionId: "chat-cb-version",
        messages: [{ role: "user", parts: [{ type: "text", text: "hi" }] }],
        model: { id: "openai/gpt-5-mini", provider: "openai", name: "GPT-5 Mini" },
      },
      token
    );

    expect(fetchScenarioRuntimeConfigMock).toHaveBeenCalledWith(
      expect.objectContaining({ scenarioId: "cbx_1", accessVersion: 7 })
    );
  });

  it("surfaces a stale-version refusal as 409 SCENARIO_ACCESS_STALE", async () => {
    const { app, token } = createWebTestApp();
    fetchScenarioRuntimeConfigMock.mockResolvedValue({
      ok: false,
      status: 409,
      code: "SCENARIO_ACCESS_STALE",
      error: "Scenario access version is stale; re-redeem.",
    });

    const response = await postJson(
      app,
      "/api/web/chat-v2",
      {
        projectId: "project-1",
        selectedServerIds: ["server-1"],
        scenarioId: "cbx_1",
        accessVersion: 1,
        chatSessionId: "chat-cb-stale",
        messages: [{ role: "user", parts: [{ type: "text", text: "hi" }] }],
        model: { id: "openai/gpt-5-mini", provider: "openai", name: "GPT-5 Mini" },
      },
      token
    );

    // Recoverable, and distinct from a denial: the client re-redeems and
    // replays the turn without the tester seeing anything.
    expect(response.status).toBe(409);
    const body = (await response.json()) as { code?: string };
    expect(body.code).toBe("SCENARIO_ACCESS_STALE");
    expect(handleMCPJamFreeChatModelMock).not.toHaveBeenCalled();
  });

  it("asks a signed-out visitor to sign in before a share link's harness turn", async () => {
    const { app, token } = createWebTestApp();
    // The backend's answer when the link's client runs a harness that a
    // signed-in guest would get.
    fetchScenarioRuntimeConfigMock.mockResolvedValue({
      ok: false,
      status: 401,
      code: "SCENARIO_SIGN_IN_REQUIRED",
      error: "Sign in to preview this scenario.",
    });

    const response = await postJson(
      app,
      "/api/web/chat-v2",
      {
        projectId: "project-1",
        selectedServerIds: ["server-1"],
        scenarioId: "cbx_1",
        accessVersion: 1,
        chatSessionId: "chat-cb-sign-in",
        messages: [{ role: "user", parts: [{ type: "text", text: "hi" }] }],
        model: { id: "openai/gpt-5-mini", provider: "openai", name: "GPT-5 Mini" },
      },
      token
    );

    // `details.code` is what the share-link page reads to replace the chat
    // with its sign-in prompt (`classifyScenarioAccessError`).
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({
      details: { code: "SCENARIO_SIGN_IN_REQUIRED" },
    });
    expect(handleMCPJamFreeChatModelMock).not.toHaveBeenCalled();
  });

  it("a scenario session ignores a stray hostId (scenario path wins)", async () => {
    const { app, token } = createWebTestApp();

    await postJson(
      app,
      "/api/web/chat-v2",
      {
        projectId: "project-1",
        selectedServerIds: ["server-1"],
        scenarioId: "cbx_1",
        accessVersion: 1,
        hostId: "host-1",
        chatSessionId: "chat-cb-1",
        messages: [{ role: "user", parts: [{ type: "text", text: "preview request" }] }],
        model: { id: "openai/gpt-5-mini", provider: "openai", name: "GPT-5 Mini" },
      },
      token
    );

    expect(fetchHostRuntimeConfigMock).not.toHaveBeenCalled();
  });

  it("passes shared scenario link context into the hosted model handler", async () => {
    const { app, token } = createWebTestApp();

    const response = await postJson(
      app,
      "/api/web/chat-v2",
      {
        projectId: "project-1",
        selectedServerIds: ["server-1"],
        scenarioId: "cbx_shared",
        accessVersion: 2,
        modelSelection: { invalid: "visitor choice" },
        reasoningEffort: "low",
        surface: "share_link",
        chatSessionId: "chat-session-shared",
        messages: [{ role: "user", parts: [{ type: "text", text: "hello from guest" }] }],
        model: {
          id: "anthropic/claude-opus-4.6",
          provider: "anthropic",
          name: "Claude Opus 4.6",
        },
      },
      token
    );

    expect(response.status).toBe(200);
    expect(handleMCPJamFreeChatModelMock).toHaveBeenCalledWith(
      expect.objectContaining({
        scenarioId: "cbx_shared",
        accessVersion: 2,
        projectId: "project-1",
      })
    );
    expect(handleMCPJamFreeChatModelMock.mock.calls[0]![0].reasoningEffort).toBeUndefined();
  });

  it("uses one authorize-batch request for multi-server hosted chat", async () => {
    const { app, token } = createWebTestApp();

    const response = await postJson(
      app,
      "/api/web/chat-v2",
      {
        projectId: "project-1",
        selectedServerIds: ["server-1", "server-2", "server-1"],
        chatSessionId: "chat-session-batch",
        messages: [{ role: "user", parts: [{ type: "text", text: "hello" }] }],
        model: {
          id: "openai/gpt-5-mini",
          provider: "openai",
          name: "GPT-5 Mini",
        },
      },
      token
    );

    expect(response.status).toBe(200);
    expect(
      vi
        .mocked(global.fetch)
        .mock.calls.filter(([input]) =>
          String(input).endsWith("/web/authorize-batch")
        )
    ).toHaveLength(1);
    // Membership chat (no share/scenario token) sends no accessScope — the
    // backend authorizes via project ownership for both guest and authed
    // users uniformly. accessScope is only set when a token is in play.
    expect(global.fetch).toHaveBeenCalledWith(
      "https://example.convex.site/web/authorize-batch",
      expect.objectContaining({
        method: "POST",
        // `localRuntime: true` is set whenever HOSTED_MODE is false (the
        // default in tests — VITE_MCPJAM_HOSTED_MODE is not "true" here).
        // Convex uses it to skip the HTTPS-only check on MCP server URLs
        // for local Inspector callers; see normalizeAuthorizeResult in
        // mcpjam-backend/convex/http.ts.
        body: JSON.stringify({
          projectId: "project-1",
          includeConnections: true,
          serverIds: ["server-1", "server-2"],
          localRuntime: true,
        }),
      })
    );
  });

  it("forwards MCP profile protocol pins into the hosted chat manager", async () => {
    const { app, token } = createWebTestApp();

    const response = await postJson(
      app,
      "/api/web/chat-v2",
      {
        projectId: "project-1",
        selectedServerIds: ["server-1"],
        selectedServerNames: ["Stateless"],
        clientInfo: { name: "mcpjam-inspector", version: "1.0.0" },
        supportedProtocolVersions: ["2026-07-28", "2025-11-25"],
        mcpProtocolVersionsByServerId: {
          "server-1": "2026-07-28",
        },
        chatSessionId: "chat-session-stateless",
        messages: [{ role: "user", parts: [{ type: "text", text: "hello" }] }],
        model: {
          id: "openai/gpt-5-mini",
          provider: "openai",
          name: "GPT-5 Mini",
        },
      },
      token
    );

    expect(response.status).toBe(200);
    expect(MCPClientManager).toHaveBeenCalledWith(
      {
        "server-1": expect.objectContaining({
          url: "https://server-1.example.com/mcp",
          clientInfo: { name: "mcpjam-inspector", version: "1.0.0" },
          supportedProtocolVersions: ["2026-07-28", "2025-11-25"],
          mcpProtocolVersion: "2026-07-28",
        }),
      },
      expect.any(Object)
    );
  });

  it("normalizes mixed stateless host defaults with stateful per-server overrides", async () => {
    const { app, token } = createWebTestApp();

    const response = await postJson(
      app,
      "/api/web/chat-v2",
      {
        projectId: "project-1",
        selectedServerIds: ["server-stateful", "server-stateless"],
        selectedServerNames: ["Excalidraw", "stateless"],
        clientInfo: { name: "mcpjam-inspector", version: "1.0.0" },
        supportedProtocolVersions: ["2026-07-28", "2025-11-25"],
        mcpProtocolVersionsByServerId: {
          "server-stateful": "2025-11-25",
          "server-stateless": "2026-07-28",
        },
        chatSessionId: "chat-session-mixed",
        messages: [{ role: "user", parts: [{ type: "text", text: "hello" }] }],
        model: {
          id: "openai/gpt-5-mini",
          provider: "openai",
          name: "GPT-5 Mini",
        },
      },
      token
    );

    expect(response.status).toBe(200);
    expect(MCPClientManager).toHaveBeenCalledWith(
      {
        "server-stateful": expect.objectContaining({
          url: "https://server-stateful.example.com/mcp",
          supportedProtocolVersions: ["2025-11-25"],
          mcpProtocolVersion: "2025-11-25",
        }),
        "server-stateless": expect.objectContaining({
          url: "https://server-stateless.example.com/mcp",
          supportedProtocolVersions: ["2026-07-28", "2025-11-25"],
          mcpProtocolVersion: "2026-07-28",
        }),
      },
      expect.any(Object)
    );
  });

  it("forwards a multi-model column for hosted direct chats", async () => {
    const { app, token } = createWebTestApp();
    const multiModel = {
      groupId: "group-1",
      position: 1,
      columnKind: "model",
      compareId: "openai/gpt-5-mini",
    };

    const response = await postJson(
      app,
      "/api/web/chat-v2",
      {
        projectId: "project-1",
        selectedServerIds: ["server-1"],
        selectedServerNames: ["Asana"],
        chatSessionId: "chat-session-column",
        multiModel,
        messages: [{ role: "user", parts: [{ type: "text", text: "hello" }] }],
        model: {
          id: "openai/gpt-5-mini",
          provider: "openai",
          name: "GPT-5 Mini",
        },
      },
      token
    );

    expect(response.status).toBe(200);
    expect(persistChatSessionToConvexMock).toHaveBeenCalledWith(
      expect.objectContaining({
        chatSessionId: "chat-session-column",
        multiModel,
      }),
      expect.anything(),
    );
  });

  it("forwards directVisibility for hosted direct chats", async () => {
    const { app, token } = createWebTestApp();

    const response = await postJson(
      app,
      "/api/web/chat-v2",
      {
        projectId: "project-1",
        selectedServerIds: ["server-1"],
        selectedServerNames: ["Asana"],
        chatSessionId: "chat-session-direct",
        directVisibility: "project",
        messages: [{ role: "user", parts: [{ type: "text", text: "hello" }] }],
        model: {
          id: "openai/gpt-5-mini",
          provider: "openai",
          name: "GPT-5 Mini",
        },
      },
      token
    );

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("ok");
    expect(prepareChatV2Mock).toHaveBeenCalledWith(
      expect.objectContaining({
        modelVisibleMcpToolResults: resolvedImagePolicyMatcher(true),
      })
    );
    expect(persistChatSessionToConvexMock).toHaveBeenCalledWith(
      expect.objectContaining({
        chatSessionId: "chat-session-direct",
        projectId: "project-1",
        sourceType: "direct",
        directVisibility: "project",
        resumeConfig: expect.objectContaining({
          selectedServers: ["server-1"],
          executionTarget: { kind: "adhoc" },
        }),
        hostConfig: expect.objectContaining({
          // Phase 3: hostStyle defaults to 'claude' when omitted —
          // no more legacy 'direct' on the wire.
          hostStyle: "claude",
          modelId: "openai/gpt-5-mini",
          selectedServerIds: ["server-1"],
          // resolvedTemperature from prepareChatV2Mock default (0.7)
          temperature: 0.7,
        }),
      }),
      expect.anything(),
    );
    const persistArgs = persistChatSessionToConvexMock.mock.calls[0][0];
    expect(
      "modelVisibleMcpToolResults" in persistArgs.hostConfig
    ).toBe(false);
  });

  it("honors direct chat image visibility opt-out from the request body", async () => {
    const { app, token } = createWebTestApp();

    const response = await postJson(
      app,
      "/api/web/chat-v2",
      {
        projectId: "project-1",
        selectedServerIds: ["server-1"],
        selectedServerNames: ["Asana"],
        chatSessionId: "chat-session-direct-images-off",
        directVisibility: "project",
        modelVisibleMcpToolResults: imagePolicy(false),
        messages: [{ role: "user", parts: [{ type: "text", text: "hello" }] }],
        model: {
          id: "openai/gpt-5-mini",
          provider: "openai",
          name: "GPT-5 Mini",
        },
      },
      token
    );

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("ok");
    expect(prepareChatV2Mock).toHaveBeenCalledWith(
      expect.objectContaining({
        modelVisibleMcpToolResults: resolvedImagePolicyMatcher(false),
      })
    );
    expect(persistChatSessionToConvexMock).toHaveBeenCalledWith(
      expect.objectContaining({
        hostConfig: expect.objectContaining({
          modelVisibleMcpToolResults: resolvedImagePolicyMatcher(false),
        }),
        resumeConfig: expect.objectContaining({
          modelVisibleMcpToolResults: resolvedImagePolicyMatcher(false),
        }),
      }),
      expect.anything(),
    );
  });

  it("does not resolve linked image resources from browser-replayed history", async () => {
    // The replayed history has to reach the image mapping as real model
    // messages, so this test converts it instead of using the file's identity.
    const actual = await vi.importActual<typeof import("ai")>("ai");
    vi.mocked(convertToModelMessages).mockImplementationOnce(
      actual.convertToModelMessages as never,
    );
    const { app, token } = createWebTestApp();
    managerListToolsMock.mockResolvedValue({
      tools: [{ name: "qa_return_linked_image_resource" }],
    });
    managerReadResourceMock.mockResolvedValue({
      contents: [
        {
          uri: "example://linked-image.png",
          blob: "aGVsbG8=",
          mimeType: "image/png",
        },
      ],
    });

    const response = await postJson(
      app,
      "/api/web/chat-v2",
      {
        projectId: "project-1",
        selectedServerIds: ["server-1"],
        selectedServerNames: ["Asana"],
        modelVisibleMcpToolResults: imagePolicy(true),
        messages: [
          {
            role: "assistant",
            parts: [
              {
                type: "dynamic-tool",
                toolCallId: "call-linked-image",
                toolName: "qa_return_linked_image_resource",
                state: "output-available",
                input: {},
                output: {
                  content: [
                    {
                      type: "resource_link",
                      uri: "example://linked-image.png",
                      name: "Linked PNG resource",
                      mimeType: "image/png",
                    },
                  ],
                },
              },
            ],
          },
          { role: "user", parts: [{ type: "text", text: "what can you tell me about the image" }] },
        ],
        model: {
          id: "openai/gpt-5-mini",
          provider: "openai",
          name: "GPT-5 Mini",
        },
      },
      token
    );

    expect(response.status).toBe(200);
    expect(managerListToolsMock).not.toHaveBeenCalled();
    expect(managerReadResourceMock).not.toHaveBeenCalled();
    expect(prepareChatV2Mock).toHaveBeenCalledWith(
      expect.objectContaining({
        priorMessages: expect.arrayContaining([
          expect.objectContaining({
            role: "tool",
            content: [
              expect.objectContaining({
                type: "tool-result",
                output: {
                  type: "json",
                  value: {
                    content: [
                      {
                        type: "resource_link",
                        uri: "example://linked-image.png",
                        name: "Linked PNG resource",
                        mimeType: "image/png",
                      },
                    ],
                  },
                },
              }),
            ],
          }),
        ]),
      })
    );
  });

  it("attaches a numeric hostConfig.temperature when resolvedTemperature is undefined (GPT-5 path)", async () => {
    prepareChatV2Mock.mockResolvedValueOnce({
      allTools: {},
      enhancedSystemPrompt: "system",
      // GPT-5 paths leave resolvedTemperature undefined; the helper must coerce
      // to a numeric fallback so the backend's HostConfigPayload guard accepts it.
      resolvedTemperature: undefined,
    });
    const { app, token } = createWebTestApp();

    const response = await postJson(
      app,
      "/api/web/chat-v2",
      {
        projectId: "project-1",
        selectedServerIds: ["server-1"],
        chatSessionId: "chat-session-gpt5",
        temperature: 0.3,
        messages: [{ role: "user", parts: [{ type: "text", text: "hello" }] }],
        model: {
          id: "openai/gpt-5-mini",
          provider: "openai",
          name: "GPT-5 Mini",
        },
      },
      token
    );

    expect(response.status).toBe(200);
    const persistArgs = persistChatSessionToConvexMock.mock.calls[0][0];
    expect(typeof persistArgs.hostConfig.temperature).toBe("number");
    expect(persistArgs.hostConfig.temperature).toBe(0.3);
  });

  it("carries outgoing sender metadata into persisted direct session messages", async () => {
    const { app, token } = createWebTestApp();

    const response = await postJson(
      app,
      "/api/web/chat-v2",
      {
        projectId: "project-1",
        selectedServerIds: ["server-1"],
        chatSessionId: "chat-session-senders",
        directVisibility: "project",
        messages: [
          {
            role: "user",
            parts: [{ type: "text", text: "hello from alice" }],
            metadata: { senderUserId: "u-alice" },
          },
        ],
        model: {
          id: "openai/gpt-5-mini",
          provider: "openai",
          name: "GPT-5 Mini",
        },
      },
      token
    );

    expect(response.status).toBe(200);
    const persistArgs = persistChatSessionToConvexMock.mock.calls[0][0];
    expect(persistArgs.sessionMessages).toEqual([
      {
        role: "user",
        content: "preview request",
        senderUserId: "u-alice",
      },
    ]);
  });

  it("keeps sender metadata on the right message when the history opens with an old instruction message", async () => {
    const { app, token } = createWebTestApp();

    const response = await postJson(
      app,
      "/api/web/chat-v2",
      {
        projectId: "project-1",
        selectedServerIds: ["server-1"],
        chatSessionId: "chat-session-senders-legacy",
        directVisibility: "project",
        messages: [
          // How a saved chat's `Server docs instructions:` system message
          // reaches this route: a user message under the demotion label. The
          // model never sees it, and neither may the sender pairing count it.
          {
            role: "user",
            parts: [
              { type: "text", text: DEMOTED_SYSTEM_MESSAGE_LABEL },
              {
                type: "text",
                text: "Server docs instructions: Search first.",
              },
            ],
          },
          {
            role: "user",
            parts: [{ type: "text", text: "hello from alice" }],
            metadata: { senderUserId: "u-alice" },
          },
        ],
        model: {
          id: "openai/gpt-5-mini",
          provider: "openai",
          name: "GPT-5 Mini",
        },
      },
      token
    );

    expect(response.status).toBe(200);
    const persistArgs = persistChatSessionToConvexMock.mock.calls[0][0];
    expect(persistArgs.sessionMessages).toEqual([
      {
        role: "user",
        content: "preview request",
        senderUserId: "u-alice",
      },
    ]);
  });

  it("does not persist spoofed sender metadata from the client", async () => {
    const { app, token } = createWebTestApp();

    const response = await postJson(
      app,
      "/api/web/chat-v2",
      {
        projectId: "project-1",
        selectedServerIds: ["server-1"],
        chatSessionId: "chat-session-spoofed-sender",
        directVisibility: "project",
        messages: [
          {
            role: "user",
            parts: [{ type: "text", text: "hello from alice" }],
            metadata: { senderUserId: "u-bob" },
          },
        ],
        model: {
          id: "openai/gpt-5-mini",
          provider: "openai",
          name: "GPT-5 Mini",
        },
      },
      token
    );

    expect(response.status).toBe(200);
    const persistArgs = persistChatSessionToConvexMock.mock.calls[0][0];
    expect(persistArgs.sessionMessages).toEqual([
      {
        role: "user",
        content: "preview request",
      },
    ]);
  });

  it("continues hosted chat when a named server needs sign-in", async () => {
    const { app, token } = createWebTestApp();

    global.fetch = vi.fn(async (input, init) => {
      if (String(input).endsWith("/agent-browser/assert_web_writable")) {
        return Response.json({ writable: true });
      }
      if (String(input).endsWith("/web/authorize-project")) {
        return new Response(JSON.stringify({ ok: true, chatEnvironmentVersion: 1 }), { status: 200 });
      }
      if (String(input).endsWith("/web/authorize-batch")) {
        const payload = JSON.parse(String(init?.body ?? "{}"));
        const serverIds = Array.isArray(payload?.serverIds)
          ? payload.serverIds
          : [];
        return new Response(
          JSON.stringify({
            results: Object.fromEntries(
              serverIds.map((serverId: string) => [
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
                    useOAuth: true,
                  },
                },
              ])
            ),
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }
        );
      }

      throw new Error(`Unexpected fetch: ${String(input)}`);
    }) as typeof fetch;

    const response = await postJson(
      app,
      "/api/web/chat-v2",
      {
        projectId: "project-1",
        selectedServerIds: ["server-1"],
        selectedServerNames: ["Asana"],
        messages: [{ role: "user", parts: [{ type: "text", text: "hello" }] }],
        model: {
          id: "openai/gpt-5-mini",
          provider: "openai",
          name: "GPT-5 Mini",
        },
      },
      token
    );

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("ok");
    expect(prepareChatV2Mock).toHaveBeenCalledWith(
      expect.objectContaining({ isolatedServers: ["server-1"] }),
    );
    expect(handleMCPJamFreeChatModelMock).toHaveBeenCalledWith(
      expect.objectContaining({ unavailableServerIds: ["server-1"] }),
    );
  });

  it("includes pre-stream rpc logs in hosted chat JSON errors", async () => {
    const { app, token } = createWebTestApp();

    emitConstructorRpcLogMock.mockImplementation((rpcLogger) => {
      rpcLogger?.({
        direction: "send",
        serverId: "server-1",
        message: {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/list",
        },
      });
    });
    prepareChatV2Mock.mockRejectedValueOnce(new Error("chat setup failed"));

    const response = await postJson(
      app,
      "/api/web/chat-v2",
      {
        projectId: "project-1",
        selectedServerIds: ["server-1"],
        selectedServerNames: ["Notion"],
        messages: [{ role: "user", parts: [{ type: "text", text: "hello" }] }],
        model: {
          id: "openai/gpt-5-mini",
          provider: "openai",
          name: "GPT-5 Mini",
        },
      },
      token
    );

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual(
      expect.objectContaining({
        code: "INTERNAL_ERROR",
        message: "chat setup failed",
        _rpcLogs: [
          expect.objectContaining({
            serverId: "server-1",
            serverName: "Notion",
            direction: "send",
          }),
        ],
      })
    );
  });

  /**
   * A client's turn (host / adhoc target) runs in its hidden environment,
   * which the backend resolves in the client's skill selection: the turn asks
   * for that scope and plans from what comes back. It never reads the
   * project's pool itself.
   */
  describe("hosted chat-v2 — a client's skills", () => {
    const bodyWithSkills = {
      projectId: "project-1",
      selectedServerIds: ["server-1"],
      chatSessionId: "chat-session-1",
      messages: [{ role: "user", parts: [{ type: "text", text: "hi" }] }],
      model: { id: "openai/gpt-5-mini", provider: "openai", name: "GPT-5 Mini" },
    };

    it("plans the skills the backend's scope added, as a live turn", async () => {
      environmentSkills.push({
        skillId: "sk_1",
        name: "release-notes",
        description: "Write release notes",
        content: "# release-notes",
        aggregateHash: "agg_1",
        channels: ["host"],
        provenance: { skillId: "sk_1", name: "release-notes" },
        files: [],
      });
      const { app, token } = createWebTestApp();

      const response = await postJson(
        app,
        "/api/web/chat-v2",
        bodyWithSkills,
        token
      );
      expect(response.status).toBe(200);

      expect(resolveQueryMock).toHaveBeenCalledWith(
        "projectEnvironments:resolveEnvironmentForRuntime",
        expect.objectContaining({ skillScope: "visible" }),
      );
      const args = prepareChatV2Mock.mock.calls.at(-1)![0];
      expect(args.skills.runtime).toEqual({ kind: "agent" });
      // Live, so a connected server's SEP-2640 skills compose on top rather
      // than being displaced by the environment's.
      expect(args.skills.agent).toEqual({ kind: "live" });
      expect(
        args.skills.delivered.map((ref: { ref: string }) => ref.ref),
      ).toEqual(["release-notes"]);
      expect(listCloudRuntimeSkillsMock).not.toHaveBeenCalled();
      // The turn records the skill it handed the engine.
      const persisted = persistChatSessionToConvexMock.mock.calls.at(-1)![0];
      expect(persisted.turnTrace.skillsAtTurn).toEqual([
        { skillId: "sk_1", name: "release-notes" },
      ]);
    });

    it("keeps a client with no skills on a live plan with none", async () => {
      const { app, token } = createWebTestApp();

      const response = await postJson(
        app,
        "/api/web/chat-v2",
        bodyWithSkills,
        token
      );
      expect(response.status).toBe(200);

      const args = prepareChatV2Mock.mock.calls.at(-1)![0];
      expect(args.skills).toMatchObject({
        runtime: { kind: "agent" },
        agent: { kind: "live" },
        delivered: [],
        set: { standaloneSkills: [], effectiveServerIds: ["server-1"] },
      });
    });
  });

  /**
   * The Cursor CLI host seeds `modelId: "cursor/auto"` — a neutral sentinel.
   * The adapter passes NO model (`toNativeModel: () => undefined`) and Cursor
   * Auto picks one on the customer's own account, so the sentinel is the only
   * honest thing a Cursor turn can record.
   *
   * It could not survive the round trip. The Playground picker cannot hold the
   * sentinel (it is not in `availableModels`), so the browser sent whatever
   * model was last selected, and the non-scenario host-model override refused
   * to correct it — leaving the session row naming a model the turn never
   * touched, or nothing at all.
   */
  describe("an external-account harness preserves a selected account model", () => {
    const cursorHost = {
      ok: true,
      config: {
        selectedServerIds: ["server-1"],
        modelId: "cursor/auto",
        harness: "cursor",
      },
    };

    it("persists the explicit Cursor account model instead of replacing it with Auto", async () => {
      fetchHostRuntimeConfigMock.mockResolvedValue(cursorHost);
      const { app, token } = createWebTestApp();

      const response = await postJson(
        app,
        "/api/web/chat-v2",
        {
          projectId: "project-1",
          selectedServerIds: ["server-1"],
          hostId: "host-cursor",
          chatSessionId: "chat-cursor-1",
          messages: [{ role: "user", parts: [{ type: "text", text: "preview request" }] }],
          // What the picker actually holds on a Cursor host: an unrelated
          // model, because the sentinel is not a selectable entry.
          model: {
            id: "cursor/mini",
            provider: "cursor",
            name: "Cursor Mini",
          },
        },
        token
      );

      expect(response.status).toBe(200);
      expect(persistChatSessionToConvexMock).toHaveBeenCalledTimes(1);
      const persisted = persistChatSessionToConvexMock.mock.calls.at(-1)![0];
      // The sentinel — never blank, and never the Haiku id that nothing ran.
      expect(persisted.modelId).toBe("cursor/mini");
      // And not billed to MCPJam: the turn ran on the customer's Cursor account.
      expect(persisted.modelSource).toBe("external-account");
      expect(persisted.hostConfig?.modelId).toBe("cursor/mini");
    });

    it("routes the turn to the harness instead of demanding an org `cursor` provider key", async () => {
      fetchHostRuntimeConfigMock.mockResolvedValue(cursorHost);
      const { app, token } = createWebTestApp();

      const response = await postJson(
        app,
        "/api/web/chat-v2",
        {
          projectId: "project-1",
          selectedServerIds: ["server-1"],
          hostId: "host-cursor",
          chatSessionId: "chat-cursor-2",
          messages: [{ role: "user", parts: [{ type: "text", text: "preview request" }] }],
          model: {
            id: "cursor/mini",
            provider: "cursor",
            name: "Cursor Mini",
          },
        },
        token
      );

      // `cursor/auto` is not an MCPJam-hosted model, so without the
      // external-account exemption this turn takes the org-BYOK branch and
      // asks Convex for a `cursor` provider key — which answers
      // `provider_not_configured: cursor`.
      expect(response.status).toBe(200);
      expect(handleMCPJamFreeChatModelMock).toHaveBeenCalledTimes(1);
      const engineArgs = handleMCPJamFreeChatModelMock.mock.calls.at(-1)![0];
      expect(engineArgs.harness).toBe("cursor");
      expect(engineArgs.modelId).toBe("cursor/mini");
    });

    it("leaves a NON-harness host's model to the body, as before", async () => {
      // The exemption is scoped to external-account harnesses. A Playground
      // preview of an ordinary host must keep letting the owner's in-session
      // model choice win — that is the whole point of `override-wins`.
      fetchHostRuntimeConfigMock.mockResolvedValue({
        ok: true,
        config: {
          selectedServerIds: ["server-1"],
          modelId: "openai/gpt-5-mini",
        },
      });
      const { app, token } = createWebTestApp();

      const response = await postJson(
        app,
        "/api/web/chat-v2",
        {
          projectId: "project-1",
          selectedServerIds: ["server-1"],
          hostId: "host-plain",
          chatSessionId: "chat-plain-1",
          messages: [{ role: "user", parts: [{ type: "text", text: "preview request" }] }],
          model: {
            id: "anthropic/claude-haiku-4.5",
            provider: "anthropic",
            name: "Haiku",
          },
        },
        token
      );

      expect(response.status).toBe(200);
      const persisted = persistChatSessionToConvexMock.mock.calls.at(-1)![0];
      expect(persisted.modelId).toBe("anthropic/claude-haiku-4.5");
    });

    // Every shape a browser can actually put in `model.id`. `model` arrives
    // through an unvalidated body cast (`hostedChatSchema` does not describe
    // it), so `ModelDefinition.id` being REQUIRED in TypeScript says nothing
    // about what was posted — and the harness rail is the one live path with no
    // downstream model-id check (it skips both `deriveOrgProviderKey` and the
    // harness model gates), so an unusable id used to run a whole turn and
    // write `String(undefined)` / `""` into the session row.
    //
    // The assertion that matters is not the 400 but WHEN: before the engine and
    // before any persist, so a rejected turn leaves no trace of a session that
    // ran on nothing.
    it.each([
      ["missing", { provider: "anthropic", name: "Haiku" }],
      ["null", { id: null, provider: "anthropic", name: "Haiku" }],
      ["empty", { id: "", provider: "anthropic", name: "Haiku" }],
      ["whitespace-only", { id: "   ", provider: "anthropic", name: "Haiku" }],
    ])(
      "refuses a body whose model id is %s, before running or persisting anything",
      async (label, model) => {
        fetchHostRuntimeConfigMock.mockResolvedValue(cursorHost);
        const { app, token } = createWebTestApp();

        const response = await postJson(
          app,
          "/api/web/chat-v2",
          {
            projectId: "project-1",
            selectedServerIds: ["server-1"],
            hostId: "host-cursor",
            chatSessionId: `chat-cursor-invalid-${label}`,
            messages: [{ role: "user", parts: [{ type: "text", text: "preview request" }] }],
            model,
          },
          token
        );

        expect(response.status).toBe(400);
        expect(handleMCPJamFreeChatModelMock).not.toHaveBeenCalled();
        expect(persistChatSessionToConvexMock).not.toHaveBeenCalled();
      }
    );

    /**
     * The mis-configured host — an external-account harness whose model is an
     * ordinary id. It is refused, and refused EARLY: before the host model is
     * resolved (a Convex org-model-config call carrying a 15 s timeout) and
     * before the shared pre-flight it would fail anyway.
     *
     * The refusal itself is asserted against the real gate in
     * `harness/__tests__/harness-availability.test.ts`; the pre-flight is
     * stubbed `{ ok: true }` here, which is what makes these two tests sharp —
     * a 503 can only be the route's own early check, and a call to the stub is
     * proof the early check did NOT fire.
     */
    const misconfiguredCursorHost = {
      ok: true,
      config: {
        selectedServerIds: ["server-1"],
        modelId: "anthropic/claude-sonnet-4.5",
        harness: "cursor",
      },
    };

    it("refuses a mis-configured host before resolving its model", async () => {
      fetchHostRuntimeConfigMock.mockResolvedValue(misconfiguredCursorHost);
      const { app, token } = createWebTestApp();

      const response = await postJson(
        app,
        "/api/web/chat-v2",
        {
          projectId: "project-1",
          selectedServerIds: ["server-1"],
          hostId: "host-cursor-misconfigured",
          chatSessionId: "chat-cursor-4",
          messages: [{ role: "user", parts: [{ type: "text", text: "preview request" }] }],
          model: {
            id: "cursor/mini",
            provider: "cursor",
            name: "Cursor Mini",
          },
        },
        token
      );

      expect(response.status).toBe(422);
      const body = (await response.json()) as {
        error?: { message?: string; code?: string };
        details?: Record<string, unknown>;
      };
      expect(JSON.stringify(body)).toContain("FEATURE_NOT_SUPPORTED");
      expect(JSON.stringify(body)).toContain('"reason":"HARNESS_UNAVAILABLE"');
      expect(JSON.stringify(body)).toContain("Cursor account");
      // The id its owner has to fix, named in the refusal.
      expect(JSON.stringify(body)).toContain("anthropic/claude-sonnet-4.5");
      // EARLY: the pre-flight sits after the model resolution, so reaching it
      // would mean the 15 s org-config call had already been paid for.
      expect(checkHarnessRuntimeAvailableMock).not.toHaveBeenCalled();
      expect(handleMCPJamFreeChatModelMock).not.toHaveBeenCalled();
      expect(persistChatSessionToConvexMock).not.toHaveBeenCalled();
    });

    it("a body-supplied sentinel cannot stand in for the host's own model", async () => {
      // The bypass this closes: POST `cursor/auto` at a host that pins an
      // ordinary id. Every check on this rail has to read the HOST's id —
      // nothing consumes the turn's model on an external-account harness, so a
      // rule held to the body's model is a rule a caller can satisfy.
      fetchHostRuntimeConfigMock.mockResolvedValue(misconfiguredCursorHost);
      const { app, token } = createWebTestApp();

      const response = await postJson(
        app,
        "/api/web/chat-v2",
        {
          projectId: "project-1",
          selectedServerIds: ["server-1"],
          hostId: "host-cursor-misconfigured",
          chatSessionId: "chat-cursor-5",
          messages: [{ role: "user", parts: [{ type: "text", text: "preview request" }] }],
          model: { id: "cursor/auto", provider: "cursor", name: "Cursor Auto" },
        },
        token
      );

      expect(response.status).toBe(422);
      expect(JSON.stringify(await response.json())).toContain(
        "anthropic/claude-sonnet-4.5"
      );
      expect(handleMCPJamFreeChatModelMock).not.toHaveBeenCalled();
      expect(persistChatSessionToConvexMock).not.toHaveBeenCalled();
    });

    it("hands the pre-flight the sentinel host's id under `hostModelId`", async () => {
      // The correctly configured host runs, and the gate is told which id is
      // the HOST's — the input the external-account rule reads, and the one a
      // request body must never be able to supply.
      fetchHostRuntimeConfigMock.mockResolvedValue(cursorHost);
      const { app, token } = createWebTestApp();

      const response = await postJson(
        app,
        "/api/web/chat-v2",
        {
          projectId: "project-1",
          selectedServerIds: ["server-1"],
          hostId: "host-cursor",
          chatSessionId: "chat-cursor-6",
          messages: [{ role: "user", parts: [{ type: "text", text: "preview request" }] }],
          model: {
            id: "cursor/mini",
            provider: "cursor",
            name: "Cursor Mini",
          },
        },
        token
      );

      expect(response.status).toBe(200);
      expect(checkHarnessRuntimeAvailableMock).toHaveBeenLastCalledWith(
        expect.objectContaining({
          // Promoted: the host's model, not the body's.
          model: expect.objectContaining({ id: "cursor/mini" }),
          hostModelId: "cursor/auto",
        })
      );
    });
  });

  describe("hosted ChatGPT web", () => {
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it("returns local app guidance and preserves protocol logs when the runtime refuses the turn", async () => {
      vi.stubEnv("VITE_MCPJAM_HOSTED_MODE", "true");
      fetchHostRuntimeConfigMock.mockResolvedValue({
        ok: true,
        config: {
          harness: "chatgpt-web",
          modelId: "chatgpt-web/default",
          selectedServerIds: ["server-1"],
        },
      });
      emitConstructorRpcLogMock.mockImplementation((rpcLogger) => {
        rpcLogger?.({
          direction: "send",
          serverId: "server-1",
          message: { jsonrpc: "2.0", id: 1, method: "tools/list" },
        });
      });
      const message =
        "ChatGPT web is unavailable in hosted MCPJam. To use it, run npx @mcpjam/inspector@latest on your computer.";
      handleMCPJamFreeChatModelMock.mockRejectedValueOnce(
        new WebClientTurnRefusedError("surface-unsupported", message),
      );
      const { app, token } = createWebTestApp();

      const response = await postJson(
        app,
        "/api/web/chat-v2",
        {
          projectId: "project-1",
          selectedServerIds: ["server-1"],
          hostId: "host-chatgpt",
          chatSessionId: "chat-chatgpt-1",
          messages: [{ role: "user", parts: [{ type: "text", text: "hello" }] }],
          model: { id: "chatgpt-web/default", provider: "chatgpt-web" },
        },
        token,
      );

      expect(handleMCPJamFreeChatModelMock).toHaveBeenCalledWith(
        expect.objectContaining({ harness: "chatgpt-web" }),
      );
      expect(response.status).toBe(422);
      expect(await response.json()).toEqual({
        code: "FEATURE_NOT_SUPPORTED",
        message,
        details: { reason: "HARNESS_UNAVAILABLE", kind: "surface-unsupported" },
        _rpcLogs: [
          expect.objectContaining({
            serverId: "server-1",
            direction: "send",
            message: { jsonrpc: "2.0", id: 1, method: "tools/list" },
          }),
        ],
      });
    });
  });

  /**
   * The Playground's disposable-computer fallback. A harness that signs in with
   * the member's own account (Cursor) and every compare column run on the
   * CONVERSATION's box — never the personal computer, which holds no
   * credentials and is one machine however many columns ask.
   */
  describe("Playground disposable-computer fallback", () => {
    const post = (
      body: Record<string, unknown>,
      host: Record<string, unknown>
    ) => {
      fetchHostRuntimeConfigMock.mockResolvedValue({
        ok: true,
        config: { selectedServerIds: ["server-1"], ...host },
      });
      const { app, token } = createWebTestApp();
      return postJson(
        app,
        "/api/web/chat-v2",
        {
          projectId: "project-1",
          selectedServerIds: ["server-1"],
          hostId: "host-1",
          chatSessionId: "chat-pg-1",
          messages: [{ role: "user", parts: [{ type: "text", text: "go" }] }],
          model: host.harness === "cursor"
            ? { id: "cursor/auto", provider: "cursor", name: "Cursor Auto" }
            : { id: "anthropic/claude-haiku-4.5", provider: "anthropic", name: "Haiku" },
          ...body,
        },
        token
      );
    };
    const cursor = { modelId: "cursor/auto", harness: "cursor" };
    const claudeCode = {
      modelId: "anthropic/claude-haiku-4.5",
      harness: "claude-code",
    };

    it("refuses an ordinary provider model on the Cursor account path", async () => {
      const response = await post({ model: { id: "anthropic/claude-haiku-4.5", provider: "anthropic", name: "Haiku" } }, cursor);
      expect(response.status).toBe(422);
      expect(acquirePlaygroundHarnessBox).not.toHaveBeenCalled();
      expect(handleMCPJamFreeChatModelMock).not.toHaveBeenCalled();
    });

    it("a Cursor turn runs on the conversation's box, and the engine gets the binding", async () => {
      const response = await post({}, cursor);
      expect(response.status).toBe(200);
      expect(acquirePlaygroundHarnessBox).toHaveBeenCalledTimes(1);
      expect(acquirePlaygroundHarnessBox).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: "project-1",
          chatSessionId: "chat-pg-1",
        })
      );
      const engineArgs = handleMCPJamFreeChatModelMock.mock.calls.at(-1)![0];
      expect(engineArgs.harness).toBe("cursor");
      expect(engineArgs.harnessSandboxBinding).toEqual({
        sandboxRowId: "row_pg",
        sandboxId: "sbx_pg",
        runtimeKind: "terminal",
      });
    });

    it("a plain Claude Code turn gets the conversation's box, with its harness id", async () => {
      const response = await post({}, claudeCode);
      expect(response.status).toBe(200);
      expect(acquirePlaygroundHarnessBox).toHaveBeenCalledTimes(1);
      expect(acquirePlaygroundHarnessBox).toHaveBeenCalledWith(
        expect.objectContaining({ harness: "claude-code" })
      );
      expect(
        handleMCPJamFreeChatModelMock.mock.calls.at(-1)![0]
          .harnessSandboxBinding?.sandboxId
      ).toBe("sbx_pg");
    });

    it("a compare column gets a box of its own even for Claude Code", async () => {
      const response = await post({ comparePane: true }, claudeCode);
      expect(response.status).toBe(200);
      expect(acquirePlaygroundHarnessBox).toHaveBeenCalledTimes(1);
      expect(
        handleMCPJamFreeChatModelMock.mock.calls.at(-1)![0]
          .harnessSandboxBinding?.sandboxId
      ).toBe("sbx_pg");
    });

    it("a compare column on a non-harness host boots nothing", async () => {
      const response = await post({ comparePane: true }, {
        modelId: "openai/gpt-5-mini",
      });
      expect(response.status).toBe(200);
      expect(acquirePlaygroundHarnessBox).not.toHaveBeenCalled();
    });

    it("REFUSES rather than falling back to the personal computer when no box can be had", async () => {
      vi.mocked(acquirePlaygroundHarnessBox).mockResolvedValueOnce({
        ok: false,
        refusal: {
          status: 429,
          error: "Live Playground computer limit (4) reached.",
          code: "user_terminal_cap",
        },
      });
      const response = await post({}, cursor);
      expect(response.status).toBe(429);
      expect(await response.text()).toMatch(/limit \(4\)/);
      expect(handleMCPJamFreeChatModelMock).not.toHaveBeenCalled();
    });

    it("answers 503 on a server that is not a data plane, booting nothing", async () => {
      vi.mocked(playgroundHarnessBoxUnavailableReason).mockReturnValueOnce(
        "The cursor harness signs in with your own account, which this server can't run."
      );
      const response = await post({}, cursor);
      expect(response.status).toBe(503);
      expect(acquirePlaygroundHarnessBox).not.toHaveBeenCalled();
      expect(handleMCPJamFreeChatModelMock).not.toHaveBeenCalled();
    });

    it.each([
      [503, "at_capacity", 503],
      [400, undefined, 502],
      [503, undefined, 502],
      [409, "provider_internal", 502],
    ])(
      "sanitizes a Playground sandbox refusal (%s, %s)",
      async (status, code, expectedStatus) => {
        vi.mocked(acquirePlaygroundHarnessBox).mockResolvedValueOnce({
          ok: false,
          refusal: {
            status,
            ...(code ? { code } : {}),
            error: "Uncaught ProviderProvisionError: see https://e2b.dev/docs/billing at provision (../../convex/lib/computerProviders/e2b.ts:510:8)",
          },
        });
        const response = await post({}, claudeCode);
        const body = await response.json();
        expect(JSON.stringify(body)).not.toMatch(
          /ProviderProvisionError|e2b\.dev|convex\/lib|provider_internal|"at_capacity"/,
        );
        expect(response.status).toBe(expectedStatus);
        expect(body.message).toBe(
          expectedStatus === 503
            ? "Sandboxes are busy right now. Please try again in a moment."
            : "Couldn't start a sandbox. Please try again.",
        );
        expect(body.details.code).toBe(
          expectedStatus === 503 ? "sandbox_at_capacity" : undefined,
        );
        expect(handleMCPJamFreeChatModelMock).not.toHaveBeenCalled();
      },
    );

    it("an operator state (broker delivery off) stays 503; a turn setting is 422 FEATURE_NOT_SUPPORTED", async () => {
      checkHarnessRuntimeAvailableMock.mockReturnValueOnce({
        ok: false,
        kind: "broker-disabled",
        reason: "broker delivery is disabled on this server",
      } as never);
      const operator = await post({}, claudeCode);
      expect(operator.status).toBe(503);
      const operatorBody = JSON.stringify(await operator.json());
      expect(operatorBody).toContain('"kind":"broker-disabled"');
      expect(operatorBody).not.toContain("FEATURE_NOT_SUPPORTED");

      checkHarnessRuntimeAvailableMock.mockReturnValueOnce({
        ok: false,
        kind: "setting-unsupported",
        reason: "the harness can't apply a reasoning effort yet",
      } as never);
      const setting = await post({}, claudeCode);
      expect(setting.status).toBe(422);
      const settingBody = JSON.stringify(await setting.json());
      expect(settingBody).toContain("FEATURE_NOT_SUPPORTED");
      expect(settingBody).toContain('"reason":"HARNESS_UNAVAILABLE"');
      expect(settingBody).toContain('"kind":"setting-unsupported"');
      expect(settingBody).toContain('"harness":"claude-code"');
    });

    it("needs a conversation id: the box is per conversation", async () => {
      const response = await post({ chatSessionId: undefined }, cursor);
      expect(response.status).toBe(400);
      expect(acquirePlaygroundHarnessBox).not.toHaveBeenCalled();
    });

    it("a Cursor turn whose key is refused provisions NOTHING: the check runs before the box", async () => {
      vi.mocked(playgroundCredentialRefusal).mockResolvedValueOnce(
        "Ask an org admin to add a Cursor key in Organization → AI providers."
      );
      const response = await post({}, cursor);
      expect(response.status).toBe(409);
      expect(await response.text()).toMatch(/Organization → AI providers/);
      expect(playgroundCredentialRefusal).toHaveBeenCalledWith(
        expect.objectContaining({
          harnessId: "cursor",
          projectId: "project-1",
        })
      );
      expect(acquirePlaygroundHarnessBox).not.toHaveBeenCalled();
      expect(handleMCPJamFreeChatModelMock).not.toHaveBeenCalled();
    });

    it("a compare column on Claude Code needs no credential check", async () => {
      await post({ comparePane: true }, claudeCode);
      expect(playgroundCredentialRefusal).not.toHaveBeenCalled();
    });

    it("a Cursor turn on a client (no environment chosen) needs no key of the member's: the org key's readiness decides", async () => {
      const response = await post({}, cursor);
      expect(response.status).toBe(200);
      expect(playgroundCredentialRefusal).toHaveBeenCalledWith(
        expect.objectContaining({ harnessId: "cursor", projectId: "project-1" })
      );
      expect(acquirePlaygroundHarnessBox).toHaveBeenCalledWith(
        expect.objectContaining({ harness: "cursor" })
      );
    });
  });
});
