import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseChallengeHeader } from "@mcpjam/sdk";
import { jsonSchema } from "ai";
import { prepareChatV2 } from "../chat-v2-orchestration.js";
import { executeToolCallsFromMessages } from "@/shared/http-tool-calls";
import {
  AUTH_CHALLENGE_NOTICE_DATA_PART_TYPE,
  authChallengeCancelledText,
  authChallengeRepeatText,
} from "@/shared/auth-challenge";

const store = vi.hoisted(() => ({
  create: vi.fn(),
  claim: vi.fn(),
  markWire: vi.fn(),
  finalize: vi.fn(),
  cancel: vi.fn(),
  scrub: vi.fn(),
}));

vi.mock("../mrtr-continuation-state.js", () => ({
  createContinuation: store.create,
  claimContinuation: store.claim,
  markContinuationWireStarted: store.markWire,
  finalizeContinuation: store.finalize,
  cancelContinuation: store.cancel,
  scrubContinuation: store.scrub,
}));

import {
  buildHostedScopeStepUpCancellation,
  buildHostedScopeStepUpResume,
  checkRecordedCredentialBinding,
  createHostedAuthChallengeContinuation,
  createHostedScopeStepUpContinuation,
  hostedAuthChallengeContinuationId,
  HOSTED_AUTH_CHALLENGE_CONTINUATION_PREFIX,
  HOSTED_AUTH_CHALLENGE_REPEATED_REASON,
  isHostedAuthChallengeContinuationId,
  settleHostedAuthChallengeHistoryCall,
} from "../hosted-scope-step-up-continuation.js";
import { cancelHostedContinuationForNewMessage } from "../hosted-auth-challenge-continuation.js";

const CHALLENGE =
  'Bearer error="invalid_token", error_description="Sign in to read orders", scope="orders:read"';

function manager() {
  return {
    getInitializationInfo: () => ({
      protocolVersion: "2026-07-28",
      serverCapabilities: { tools: {} },
      serverVersion: { name: "orders", version: "1" },
    }),
    getServerConfig: () => ({ url: "https://orders.example/mcp" }),
  } as any;
}

function http401(): Error {
  return Object.assign(new Error("Error POSTing to endpoint (HTTP 401)"), {
    status: 401,
    data: { authChallenge: parseChallengeHeader(CHALLENGE) },
  });
}

const BASE = {
  bearer: "bearer",
  authPrincipal: "user-1",
  projectId: "project-1",
  chatSessionId: "chat-1",
  serverId: "server-1",
  serverName: "Orders",
  toolCallId: "call-1",
  toolName: "get_my_orders",
  toolInput: { since: "2026-01-01" },
};

const MESSAGES = [
  {
    role: "assistant",
    content: [
      {
        type: "tool-call",
        toolCallId: "call-1",
        toolName: "get_my_orders",
        input: { since: "2026-01-01" },
      },
    ],
  },
] as any;

/** The tool as the rebuilt manager attributes it to a credential. */
function tool(execute: () => unknown, connectionId?: string) {
  return {
    get_my_orders: {
      _serverId: "server-1",
      ...(connectionId
        ? {
            _connectionForInput: () => ({
              serverId: "server-1",
              connectionId,
              label: "Account",
            }),
          }
        : {}),
      execute: vi.fn(async () => execute()),
    },
  } as any;
}

async function saveAndClaim(
  input: Partial<Parameters<typeof createHostedAuthChallengeContinuation>[0]>,
) {
  const saved = await createHostedAuthChallengeContinuation({
    ...BASE,
    manager: manager(),
    ...input,
  } as any);
  const body = store.create.mock.calls.at(-1)![1];
  store.claim.mockResolvedValue({
    ok: true,
    status: "resuming",
    stateVersion: 0,
    state: {
      continuationId: saved.continuationId,
      serverId: "server-1",
      operationId: "call-1",
      operationMethod: "tools/call",
      sideEffecting: true,
      negotiatedEra: "2026-07-28",
      projectId: "project-1",
      chatSessionId: "chat-1",
      resumeState: body.resumeState,
      round: 0,
      maxRounds: 1,
      attempt: 0,
    },
  });
  return saved;
}

function resume(continuationId: string, tools: unknown) {
  return buildHostedScopeStepUpResume({
    request: { continuationId, toolCallId: "call-1" },
    bearer: "bearer",
    authPrincipal: "user-1",
    projectId: "project-1",
    chatSessionId: "chat-1",
    manager: manager(),
    messages: MESSAGES,
    tools: tools as any,
  });
}

function toolResultText(resolution: any): unknown {
  return resolution.toolResultMessage?.content?.[0]?.output?.value;
}

describe("hosted sign-in continuations", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("CONVEX_HTTP_URL", "https://test.convex.site");
    global.fetch = vi.fn(async () =>
      Response.json({
        shared: false,
        connections: [{ connectionId: "new-personal" }],
      }),
    );
    store.create.mockImplementation(async (_bearer: string, body: any) => ({
      ok: true,
      continuationId: body.continuationId,
      status: "awaiting_input",
      round: 0,
      stateVersion: 0,
      expiresAt: 1_900_000_000_000,
      createdAt: 1,
      idempotent: false,
    }));
    store.markWire.mockResolvedValue({ ok: true, attempt: 1 });
    store.finalize.mockResolvedValue({
      ok: true,
      stateVersion: 1,
      status: "completed",
    });
    store.cancel.mockResolvedValue({ ok: true, status: "cancelled" });
    store.scrub.mockResolvedValue({ ok: true });
  });

  afterEach(() => {
    global.fetch = originalFetch;
    vi.unstubAllEnvs();
  });

  it("stores the reason and derives an opaque, reason-marked id", async () => {
    const saved = await createHostedAuthChallengeContinuation({
      ...BASE,
      manager: manager(),
    });
    expect(saved).toEqual({
      continuationId: hostedAuthChallengeContinuationId(BASE),
      expiresAt: 1_900_000_000_000,
      credentialBinding: { kind: "none" },
    });
    expect(
      saved.continuationId.startsWith(
        HOSTED_AUTH_CHALLENGE_CONTINUATION_PREFIX,
      ),
    ).toBe(true);
    expect(saved.continuationId).not.toContain("call-1");
    const body = store.create.mock.calls[0][1];
    expect(JSON.parse(body.resumeState).state).toMatchObject({
      reason: "authorization_required",
      serverName: "Orders",
      credentialBinding: { kind: "none" },
      toolName: "get_my_orders",
    });
    expect(body).toMatchObject({
      chatSessionId: "chat-1",
      operationId: "call-1",
      maxRounds: 1,
    });
  });

  it("stores replay state in the MRTR v1 envelope accepted by the claim route", async () => {
    await createHostedAuthChallengeContinuation({ ...BASE, manager: manager() });
    const { resumeState } = store.create.mock.calls.at(-1)![1];
    expect(JSON.parse(resumeState)).toMatchObject({
      v: 1,
      state: { reason: "authorization_required", toolName: "get_my_orders" },
    });
  });

  it("refuses to offer the same call again once its continuation settled", async () => {
    store.create.mockResolvedValueOnce({
      ok: true,
      continuationId: "x",
      status: "cancelled",
      round: 0,
      stateVersion: 1,
      expiresAt: 1,
      createdAt: 1,
      idempotent: true,
    });
    await expect(
      createHostedAuthChallengeContinuation({ ...BASE, manager: manager() }),
    ).rejects.toThrow("auth_challenge_continuation_cancelled");
  });

  it("rejects a reused call ID whose stored inputs cannot be verified", async () => {
    store.create.mockResolvedValueOnce({
      ok: true,
      idempotent: true,
      status: "awaiting_input",
      expiresAt: Date.now() + 60000,
    });
    await expect(
      createHostedAuthChallengeContinuation({
        ...BASE,
        toolInput: { since: "different" },
        manager: manager(),
      }),
    ).rejects.toThrow("auth_challenge_continuation_awaiting_input");
  });

  describe("credential binding", () => {
    it("binds nothing for a tokenless call", async () => {
      const ownsCredential = vi.fn();
      const saved = await createHostedAuthChallengeContinuation({
        ...BASE,
        manager: manager(),
        ownsCredential,
      });
      expect(saved.credentialBinding).toEqual({ kind: "none" });
      expect(ownsCredential).not.toHaveBeenCalled();
    });

    it("records an owned credential", async () => {
      const saved = await createHostedAuthChallengeContinuation({
        ...BASE,
        manager: manager(),
        connectionId: "c1",
        ownsCredential: async () => true,
      });
      expect(saved.credentialBinding).toEqual({
        kind: "owned",
        credentialId: "c1",
      });
    });

    it("records a shared credential, and treats an unknown owner as shared", async () => {
      for (const ownsCredential of [
        async () => false,
        async () => {
          throw new Error("lookup failed");
        },
      ]) {
        const saved = await createHostedAuthChallengeContinuation({
          ...BASE,
          manager: manager(),
          connectionId: "c1",
          ownsCredential,
        });
        expect(saved.credentialBinding).toEqual({
          kind: "shared",
          credentialId: "c1",
        });
      }
    });

    it("reads ownership from the connection listing by default", async () => {
      vi.stubEnv("CONVEX_HTTP_URL", "https://convex.example");
      const fetchMock = vi.fn(async (_url: string, init: any) => {
        const owned = JSON.parse(init.body).serverId === "server-1";
        return new Response(
          JSON.stringify(
            owned
              ? { connections: [{ connectionId: "c1" }], shared: false }
              : { connections: [{ connectionId: "c1" }], shared: true },
          ),
          { status: 200 },
        );
      });
      global.fetch = fetchMock as any;

      const owned = await createHostedAuthChallengeContinuation({
        ...BASE,
        manager: manager(),
        connectionId: "c1",
      });
      expect(owned.credentialBinding).toEqual({
        kind: "owned",
        credentialId: "c1",
      });
      expect(fetchMock).toHaveBeenCalledWith(
        "https://convex.example/web/oauth/connections",
        expect.objectContaining({
          method: "POST",
          headers: expect.objectContaining({ Authorization: "Bearer bearer" }),
        }),
      );

      const shared = await createHostedAuthChallengeContinuation({
        ...BASE,
        serverId: "server-2",
        manager: manager(),
        connectionId: "c1",
      });
      expect(shared.credentialBinding.kind).toBe("shared");
    });

    it("checks the recorded binding on resume", () => {
      expect(checkRecordedCredentialBinding({ kind: "none" }, "new")).toEqual({
        ok: true,
        firstBinding: true,
      });
      expect(
        checkRecordedCredentialBinding(
          { kind: "owned", credentialId: "c1" },
          "c1",
        ),
      ).toEqual({ ok: true, firstBinding: false });
      expect(
        checkRecordedCredentialBinding(
          { kind: "owned", credentialId: "c1" },
          "c2",
        ),
      ).toEqual({ ok: false });
      expect(
        checkRecordedCredentialBinding(
          { kind: "shared", credentialId: "c1" },
          "c1",
        ),
      ).toEqual({ ok: false });
    });

    it("does not replay a tokenless call onto a newly appeared shared credential", async () => {
      const saved = await saveAndClaim({});
      global.fetch = vi.fn(async () =>
        Response.json({
          shared: true,
          connections: [{ connectionId: "shared" }],
        }),
      );
      const tools = tool(() => ({ content: [] }), "shared");
      const resolution = await resume(saved.continuationId, tools).resolve(
        () => undefined,
      );
      expect(resolution.kind).toBe("recover");
      expect(tools.get_my_orders.execute).not.toHaveBeenCalled();
    });
    it("replays a tokenless call on the personal connection the sign-in made", async () => {
      const saved = await saveAndClaim({});
      const tools = tool(
        () => ({ content: [{ type: "text", text: "2" }] }),
        "new-personal",
      );
      const resolution = await resume(saved.continuationId, tools).resolve(
        () => undefined,
      );
      expect(resolution.kind).toBe("complete");
      expect(tools.get_my_orders.execute).toHaveBeenCalledTimes(1);
    });

    it("halts when sign-in resume names a different server", async () => {
      const saved = await saveAndClaim({});
      const orders = tool(() => ({ content: [] }), "new-personal");
      const other = tool(() => ({ content: [] }), "other-personal");
      other.get_my_orders._serverId = "server-2";

      const resolution = await buildHostedScopeStepUpResume({
        request: {
          continuationId: saved.continuationId,
          toolCallId: BASE.toolCallId,
          serverId: "server-2",
        },
        bearer: BASE.bearer,
        authPrincipal: BASE.authPrincipal,
        projectId: BASE.projectId,
        chatSessionId: BASE.chatSessionId,
        manager: manager(),
        messages: MESSAGES,
        tools: orders,
        replayTools: other,
      }).resolve(() => undefined);

      expect(resolution.kind).toBe("halted");
      expect(orders.get_my_orders.execute).not.toHaveBeenCalled();
      expect(other.get_my_orders.execute).not.toHaveBeenCalled();
    });

    it("halts before claiming when the requested server differs from the replay tool's server", async () => {
      const saved = await saveAndClaim({});
      const orders = tool(() => ({ content: [] }), "new-personal");
      const other = tool(() => ({ content: [] }));
      other.get_my_orders._serverId = "server-2";

      const resolution = await buildHostedScopeStepUpResume({
        request: {
          continuationId: saved.continuationId,
          toolCallId: BASE.toolCallId,
          serverId: "server-2",
        },
        bearer: BASE.bearer,
        authPrincipal: BASE.authPrincipal,
        projectId: BASE.projectId,
        chatSessionId: BASE.chatSessionId,
        manager: manager(),
        messages: MESSAGES,
        tools: other,
        replayTools: orders,
      }).resolve(() => undefined);

      expect(store.claim).not.toHaveBeenCalled();
      expect(store.cancel).not.toHaveBeenCalled();
      expect(resolution.kind).toBe("halted");
      expect(orders.get_my_orders.execute).not.toHaveBeenCalled();
      expect(other.get_my_orders.execute).not.toHaveBeenCalled();
    });

    it.each([
      {
        name: "replays on the challenged server but routes a fresh same-name call to the usual winner",
        missingListing: false,
      },
      {
        name: "replays on the listed account when the challenged server's other account cannot list tools",
        missingListing: true,
      },
    ])("$name", async ({ missingListing }) => {
      const saved = await saveAndClaim({});
      const state = store.create.mock.calls.at(-1)![1];
      const orders = {
        ...tool(() => ({ content: [{ type: "text", text: "2" }] }), "new-personal").get_my_orders,
        inputSchema: jsonSchema({ type: "object" }),
      };
      const other = {
        ...tool(() => ({ content: [] }), "other-personal").get_my_orders,
        _serverId: "server-2",
        inputSchema: jsonSchema({ type: "object" }),
      };
      const byServer = {
        "server-1": { get_my_orders: orders },
        "server-2": { get_my_orders: other },
      };
      const listingError = new Error("Account tool listing failed");
      const liveManager = {
        ...manager(),
        getServerConfig: (id: string) => ({ url: id === "server-1" ? "https://orders.example/mcp" : "https://other.example/mcp" }),
        listServers: () => Object.keys(byServer),
        hasServer: (id: string) =>
          Object.hasOwn(byServer, id) || id === "missing-account",
        getToolsForAiSdkByServer: async (ids?: string[]) => {
          if (ids?.includes("missing-account")) throw listingError;
          return Object.fromEntries(
            Object.entries(byServer).filter(([id]) => !ids || ids.includes(id)),
          );
        },
        getToolsForAiSdk: async () => byServer["server-2"],
        getAllToolsMetadata: () => ({}),
        getAllToolAnnotations: () => ({}),
        setPerRequestLogLevel: vi.fn(),
        onLogMessage: vi.fn(),
      };
      const claim = store.claim.getMockImplementation()!;
      store.claim.mockImplementation((bearer, request) =>
        request.bindingFingerprint === state.bindingFingerprint
          ? claim(bearer, request)
          : Promise.resolve({ ok: false, status: 400, error: "mrtr_binding_mismatch" }),
      );
      const replay = {
        resumeTool: { serverId: "server-1", name: "get_my_orders" },
      };
      const { allTools, replayTools, unavailableServers } = await prepareChatV2({
        ...replay,
        mcpClientManager: liveManager,
        selectedServers: Object.keys(byServer),
        ...(missingListing && {
          connectionsByServerId: {
            "server-1": [
              {
                key: "server-1",
                connectionId: "new-personal",
                serverId: "server-1",
                label: "Orders",
              },
              {
                key: "missing-account",
                connectionId: "missing",
                serverId: "server-1",
                label: "Unavailable",
              },
            ],
            "server-2": [
              {
                key: "server-2",
                connectionId: "other-personal",
                serverId: "server-2",
                label: "Other",
              },
            ],
          },
          isolatedServers: ["server-1"],
        }),
        modelDefinition: { id: "gpt-5-nano", provider: "openai", name: "GPT-5 Nano" },
      });
      if (missingListing) {
        expect(unavailableServers?.get("server-1")).toBe(listingError);
      }
      const request = { continuationId: saved.continuationId, toolCallId: "call-1", serverId: "server-1" };
      const resolution = await buildHostedScopeStepUpResume({
        request,
        bearer: BASE.bearer,
        authPrincipal: BASE.authPrincipal,
        projectId: BASE.projectId,
        chatSessionId: BASE.chatSessionId,
        manager: liveManager,
        messages: MESSAGES,
        tools: allTools,
        replayTools,
      }).resolve(() => undefined);
      expect(resolution.kind).toBe("complete");
      expect(orders.execute).toHaveBeenCalledTimes(1);
      expect(other.execute).not.toHaveBeenCalled();

      await executeToolCallsFromMessages(
        [
          {
            role: "assistant",
            content: [
              {
                type: "tool-call",
                toolCallId: "fresh-call",
                toolName: "get_my_orders",
                input: {},
              },
            ],
          },
        ],
        { tools: allTools, parallelToolExecution: false },
      );
      expect(other.execute).toHaveBeenCalledTimes(1);
      expect(orders.execute).toHaveBeenCalledTimes(1);
    });

    it("replays a first sign-in on a server's only login, attributed implicitly", async () => {
      // Hosted chat groups a member's single login itself (the backend lists
      // accounts only when there are two or more); the flag must not weaken
      // the ownership check the replay relies on.
      const saved = await saveAndClaim({});
      const tools = {
        get_my_orders: {
          _serverId: "server-1",
          _connectionForInput: () => ({
            serverId: "server-1",
            connectionId: "new-personal",
            label: "Orders",
            implicit: true,
          }),
          execute: vi.fn(async () => ({ content: [{ type: "text", text: "2" }] })),
        },
      };
      const resolution = await resume(saved.continuationId, tools).resolve(
        () => undefined,
      );
      expect(resolution.kind).toBe("complete");
      expect(tools.get_my_orders.execute).toHaveBeenCalledTimes(1);
    });

    it("refuses a first sign-in whose rebuilt call names no login", async () => {
      // Without attribution nothing proves which
      // credential the replay would run on, so it is never replayed.
      const saved = await saveAndClaim({});
      const tools = tool(() => ({ content: [] }));
      const resolution = await resume(saved.continuationId, tools).resolve(
        () => undefined,
      );
      expect(resolution.kind).toBe("recover");
      expect(tools.get_my_orders.execute).not.toHaveBeenCalled();
      expect(global.fetch).not.toHaveBeenCalled();
    });

    it("replays an owned credential only on that credential", async () => {
      const saved = await saveAndClaim({
        connectionId: "c1",
        ownsCredential: async () => true,
      });
      const same = tool(() => ({ content: [] }), "c1");
      expect(
        (await resume(saved.continuationId, same).resolve(() => undefined))
          .kind,
      ).toBe("complete");

      const switched = tool(() => ({ content: [] }), "c2");
      const resolution = await resume(saved.continuationId, switched).resolve(
        () => undefined,
      );
      expect(switched.get_my_orders.execute).not.toHaveBeenCalled();
      expect(resolution.kind).toBe("recover");
      expect(toolResultText(resolution)).toContain("a different account");
      expect(store.cancel).toHaveBeenCalled();
    });

    it("never replays a shared credential's call", async () => {
      const saved = await saveAndClaim({
        connectionId: "c1",
        ownsCredential: async () => false,
      });
      const tools = tool(() => ({ content: [] }), "c1");
      const resolution = await resume(saved.continuationId, tools).resolve(
        () => undefined,
      );
      expect(tools.get_my_orders.execute).not.toHaveBeenCalled();
      expect(resolution.kind).toBe("recover");
      expect(toolResultText(resolution)).toContain("their own account");
    });
  });

  describe("repeat after sign-in", () => {
    it("answers a replay refused with a 401 with the repeat copy", async () => {
      const saved = await saveAndClaim({});
      const chunks: any[] = [];
      const resolution = await resume(
        saved.continuationId,
        tool(() => {
          throw http401();
        }, "new-personal"),
      ).resolve((chunk) => chunks.push(chunk));

      expect(resolution.kind).toBe("recover");
      expect(toolResultText(resolution)).toBe(
        authChallengeRepeatText("Orders", "get_my_orders"),
      );
      expect(store.finalize).toHaveBeenCalledWith(
        "bearer",
        expect.objectContaining({
          status: "failed",
          terminalReason: HOSTED_AUTH_CHALLENGE_REPEATED_REASON,
        }),
        undefined,
      );
      expect(chunks).toEqual([
        expect.objectContaining({
          type: AUTH_CHALLENGE_NOTICE_DATA_PART_TYPE,
          data: expect.objectContaining({ reason: "repeat-after-sign-in" }),
        }),
      ]);
    });

    it("answers a `_meta`-challenged replay the same way, never completing", async () => {
      const saved = await saveAndClaim({});
      const resolution = await resume(
        saved.continuationId,
        tool(
          () => ({
            isError: true,
            content: [{ type: "text", text: "sign in" }],
            _meta: { "mcp/www_authenticate": [CHALLENGE] },
          }),
          "new-personal",
        ),
      ).resolve(() => undefined);
      expect(toolResultText(resolution)).toBe(
        authChallengeRepeatText("Orders", "get_my_orders"),
      );
      expect(store.finalize).not.toHaveBeenCalledWith(
        "bearer",
        expect.objectContaining({ status: "completed" }),
        undefined,
      );
    });

    it("does not settle a step-up replay that returned a challenge as completed", async () => {
      await createHostedScopeStepUpContinuation({
        bearer: "bearer",
        authPrincipal: "user-1",
        projectId: "project-1",
        chatSessionId: "chat-1",
        manager: manager(),
        info: {
          serverId: "server-1",
          toolCallId: "call-1",
          requiredScope: "orders:write",
        },
        toolName: "get_my_orders",
        toolInput: { since: "2026-01-01" },
      });
      const body = store.create.mock.calls.at(-1)![1];
      store.claim.mockResolvedValue({
        ok: true,
        status: "resuming",
        stateVersion: 0,
        state: {
          continuationId: body.continuationId,
          serverId: "server-1",
          operationId: "call-1",
          operationMethod: "tools/call",
          sideEffecting: true,
          negotiatedEra: "2026-07-28",
          projectId: "project-1",
          chatSessionId: "chat-1",
          resumeState: body.resumeState,
          round: 0,
          maxRounds: 1,
          attempt: 0,
        },
      });
      const chunks: any[] = [];
      const resolution = await resume(
        body.continuationId,
        tool(() => ({
          isError: true,
          content: [],
          _meta: { "mcp/www_authenticate": CHALLENGE },
        })),
      ).resolve((chunk) => chunks.push(chunk));
      expect(resolution.kind).toBe("recover");
      expect(store.finalize).toHaveBeenCalledWith(
        "bearer",
        expect.objectContaining({ status: "failed" }),
        undefined,
      );
      expect(chunks).toHaveLength(0);
    });
  });

  describe("cancel (send without clicking)", () => {
    it("answers a sign-in continuation with the sign-in copy", async () => {
      const continuationId = hostedAuthChallengeContinuationId(BASE);
      expect(isHostedAuthChallengeContinuationId(continuationId)).toBe(true);
      const resolution = await buildHostedScopeStepUpCancellation({
        request: { continuationId, toolCallId: "call-1" },
        bearer: "bearer",
        messages: MESSAGES,
        tools: tool(() => undefined),
        serverNameFor: () => "Orders",
      }).resolve(() => undefined);
      expect(toolResultText(resolution)).toBe(
        authChallengeCancelledText("Orders", "get_my_orders"),
      );
    });

    it("keeps the step-up copy for a step-up continuation", async () => {
      const resolution = await buildHostedScopeStepUpCancellation({
        request: { continuationId: "continuation-1", toolCallId: "call-1" },
        bearer: "bearer",
        messages: MESSAGES,
        tools: tool(() => undefined),
        serverNameFor: () => "Orders",
      }).resolve(() => undefined);
      expect(toolResultText(resolution)).toBe(
        "Authorization was not completed, so the tool was not retried.",
      );
    });
  });

  describe("history settlement", () => {
    it("cancels the pending continuation the resent call belongs to", async () => {
      await expect(
        settleHostedAuthChallengeHistoryCall({
          bearer: "bearer",
          authPrincipal: "user-1",
          chatSessionId: "chat-1",
          toolCallId: "call-1",
        }),
      ).resolves.toBe(true);
      expect(store.cancel).toHaveBeenCalledWith("bearer", {
        continuationId: hostedAuthChallengeContinuationId(BASE),
        reason: "the user continued without signing in",
      });
      expect(store.scrub).toHaveBeenCalled();
    });

    it("leaves a call it never suspended alone", async () => {
      store.cancel.mockResolvedValueOnce({
        ok: false,
        status: 404,
        error: "not found",
      });
      await expect(
        settleHostedAuthChallengeHistoryCall({
          bearer: "bearer",
          authPrincipal: "user-1",
          chatSessionId: "chat-1",
          toolCallId: "other",
        }),
      ).resolves.toBe(false);
      expect(store.scrub).not.toHaveBeenCalled();
    });

    it.each(["indeterminate", "completed", "resuming"])(
      "leaves a call whose replay may have run alone (%s)",
      async (status) => {
        // The store answers ok for a row it did not cancel; only a call that
        // never ran may be told so.
        store.cancel.mockResolvedValueOnce({ ok: true, status });
        await expect(
          settleHostedAuthChallengeHistoryCall({
            bearer: "bearer",
            authPrincipal: "user-1",
            chatSessionId: "chat-1",
            toolCallId: "call-1",
          }),
        ).resolves.toBe(false);
        store.cancel.mockResolvedValueOnce({ ok: true, status });
        await expect(
          cancelHostedContinuationForNewMessage({
            bearer: "bearer",
            continuationId: hostedAuthChallengeContinuationId(BASE),
          }),
        ).resolves.toMatchObject({ cancelled: false, isSignIn: true, mayHaveRun: true });
        expect(store.scrub).not.toHaveBeenCalled();
      },
    );

    it("derives a different id per caller, conversation and call", () => {
      const id = hostedAuthChallengeContinuationId(BASE);
      expect(
        hostedAuthChallengeContinuationId({ ...BASE, authPrincipal: "user-2" }),
      ).not.toBe(id);
      expect(
        hostedAuthChallengeContinuationId({ ...BASE, chatSessionId: "chat-2" }),
      ).not.toBe(id);
      expect(
        hostedAuthChallengeContinuationId({ ...BASE, toolCallId: "call-2" }),
      ).not.toBe(id);
    });
  });
});
