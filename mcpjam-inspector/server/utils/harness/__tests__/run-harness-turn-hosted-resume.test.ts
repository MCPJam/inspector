/**
 * A resumed hosted turn respawns its bridge and resumes the conversation from
 * disk; it never hands the adapter the last turn's bridge to reattach to. A
 * reattach whose bridge is gone — reaped as idle by another chat's spawn, or
 * stopped with its computer — is retried by the adapter for its whole 120s
 * startup timeout before it falls back: the two-minute stall this pins shut.
 *
 * The one exception is an approval decision: the paused turn lives in its
 * bridge (which the reaper never stops), so the continuation reattaches.
 *
 * The module mocks are the ones `run-harness-turn-provenance.test.ts` drives
 * a turn with.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InsufficientScopeError } from "@modelcontextprotocol/client";
import { MCPClientManager } from "@mcpjam/sdk";
import type { ModelMessage } from "@ai-sdk/provider-utils";

const harnessState = vi.hoisted(() => ({
  streamParts: [] as Array<Record<string, unknown> & { type?: string }>,
  afterPart: undefined as (() => void | Promise<void>) | undefined,
  finalText: "",
  finalError: undefined as Error | undefined,
  unfinished: false,
  claimedState: null as unknown,
  approvalContinuations: [] as unknown[],
  streamCalls: [] as unknown[],
  createSession: vi.fn(async (_opts?: unknown) => ({
    sessionId: "harness-session-0",
    hasUnfinishedTurn: () => harnessState.unfinished,
    suspendTurn: vi.fn(async () => ({
      type: "continue-turn", specificationVersion: "v1", harnessId: "claude-code",
      turnSettings: {}, data: { bridge: {}, claudeSessionId: "vendor-session" },
    })),
    suspendTurn: vi.fn(async () => ({ type: "continue-turn", data: {} })),
    stop: vi.fn(async () => ({})),
    destroy: vi.fn(async () => {}),
    detach: vi.fn(async () => ({})),
  })),
}));

const snapshotSave = vi.hoisted(() => ({ run: vi.fn(), saver: vi.fn() }));
vi.mock("../session-snapshot/save-session-snapshot.js", () => ({
  sessionSnapshotSaver: snapshotSave.saver,
}));
const snapshotRestore = vi.hoisted(() => ({
  available: false,
  apply: vi.fn(async () => {}),
  start: vi.fn(),
}));
vi.mock("../session-snapshot/restore-session-snapshot.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../session-snapshot/restore-session-snapshot.js")
  >()),
  startSessionSnapshotRestore: snapshotRestore.start,
}));

vi.mock("@ai-sdk/harness/agent", () => ({
  HarnessAgent: class {
    createSession = harnessState.createSession;
    stream = vi.fn(async (opts: unknown) => (harnessState.streamCalls.push(opts), {
      fullStream: (async function* () {
        for (const part of harnessState.streamParts) {
          yield part;
          await harnessState.afterPart?.();
        }
      })(),
      get text() { return harnessState.finalError ? Promise.reject(harnessState.finalError) : Promise.resolve(harnessState.finalText); },
    }));
    continueStream = this.stream;
  },
  // WS3: the user's approval decision, when a test sends one.
  collectHarnessAgentToolApprovalContinuations: vi.fn(
    () => harnessState.approvalContinuations,
  ),
}));

vi.mock("../registry.js", () => ({
  // Broker-only credential delivery (COMP-23): the turn builds dummy auth
  // pointed at the broker proxy; there is no per-adapter resolveAuth anymore.
  buildBrokerDummyAuth: vi.fn(() => ({
    anthropic: {
      apiKey: "",
      authToken: "mcpjam-broker-dummy",
      baseUrl: "https://broker.example",
    },
  })),
  getHarnessAdapter: vi.fn(() => ({
    id: "claude-code",
    displayName: "Claude Code",
    defaultPermissionMode: "allow-all",
    supportsSkills: false,
    mcpDelivery: "mcpjam",
    supportsModel: vi.fn(() => true),
    createHarness: vi.fn(() => ({ harnessId: "claude-code" })),
    parseToolName: vi.fn((toolName: string) => ({ toolName })),
  })),
}));

vi.mock("../resolve-sandbox.js", () => ({
  resolveHarnessSandbox: vi.fn(async () => ({
    computerId: "computer-1",
    sandboxId: "sandbox-1",
  })),
}));

vi.mock("../e2b-sandbox-provider.js", () => ({
  createE2BHarnessSandboxProvider: vi.fn(() => ({
    sandboxId: "sandbox-1",
  })),
}));

vi.mock("../runtime-skills.js", () => ({
  fetchRuntimeSkills: vi.fn(async () => ({ ok: true, skills: [] })),
  skillsFingerprint: vi.fn(() => "empty-skills"),
}));

vi.mock("../reconcile-skill-dirs.js", () => ({
  reconcileSkillDirs: vi.fn(async () => {}),
}));

vi.mock("../harness-session-state.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../harness-session-state.js")>();
  return {
    ...actual,
    claimHarnessSessionState: vi.fn(async () => ({
      ok: true,
      leaseId: "lease-1",
      stateVersion: 1,
      state: harnessState.claimedState,
      fingerprintChanged: false,
    })),
    commitHarnessSessionState: vi.fn(async () => true),
    heartbeatHarnessSessionState: vi.fn(async () => "ok"),
    releaseHarnessSessionState: vi.fn(async () => {}),
  };
});

vi.mock("../harness-model-broker.js", () => ({
  revokeHarnessModelBroker: vi.fn(async () => {}),
  startHarnessModelBroker: vi.fn(async () => ({
    ok: true,
    proxyBaseUrl: "https://broker.example",
  })),
}));
vi.mock("../harness-box-reservation.js", () => ({
  reserveHarnessBox: vi.fn(async () => ({ ok: true })),
  releaseHarnessBoxReservation: vi.fn(async () => ({ ok: true })),
}));

vi.mock("../mcp-config.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../mcp-config.js")>();
  return {
    ...actual,
    buildHarnessMcpJson: vi.fn(() => ({ mcpServers: {} })),
    harnessServerInputFromConfig: vi.fn(),
    harnessServerKeyToName: vi.fn((key: string) => key),
  };
});

import * as scopeBridge from "../harness-scope-step-up.js";
import { parseHarnessToolName } from "../mcp-config.js";
import { getHarnessAdapter } from "../registry.js";
import { handleJsonRpc } from "../../../services/mcp-http-bridge.js";
import { runHarnessTurn } from "../run-harness-turn";
import {
  claimHarnessSessionState,
  commitHarnessSessionState,
  releaseHarnessSessionState,
} from "../harness-session-state.js";

const BRIDGE = {
  port: 39271,
  token: "t",
  lastSeenEventId: 4,
  sandboxId: "sandbox-1",
};

function options() {
  const messages: ModelMessage[] = [
    {
      role: "user",
      content: [{ type: "text", text: "hello?" }],
    } as unknown as ModelMessage,
  ];
  return {
    messages,
    modelId: "anthropic/claude-sonnet-4-6",
    provider: "anthropic",
    systemPrompt: "You are Claude Code.",
    authHeader: "Bearer test",
    projectId: "project-1",
    chatSessionId: "chat-1",
    mcpClientManager: { getServerConfig: vi.fn() },
    selectedServers: [],
    requireToolApproval: false,
    sourceType: "direct",
    harness: "claude-code",
  };
}

describe("runHarnessTurn hosted resume", () => {
  beforeEach(() => {
    vi.stubEnv("VITE_MCPJAM_HOSTED_MODE", "true");
    vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "service-token-with-enough-length");
    harnessState.streamParts = [
      { type: "text-delta", delta: "Hi." },
      { type: "finish", finishReason: "stop" },
    ];
    harnessState.afterPart = undefined;
    harnessState.finalText = "Hi.";
    harnessState.finalError = undefined;
    harnessState.unfinished = false;
    vi.mocked(commitHarnessSessionState).mockClear();
    vi.mocked(releaseHarnessSessionState).mockClear();
    harnessState.createSession.mockClear();
    snapshotSave.run.mockReset();
    snapshotSave.saver.mockReset().mockImplementation(() => snapshotSave.run);
    harnessState.streamCalls = [];
    snapshotRestore.available = false;
    snapshotRestore.apply.mockClear();
    snapshotRestore.start.mockReset().mockImplementation(() => ({
      ready: async () => snapshotRestore.available,
      apply: snapshotRestore.apply,
    }));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    harnessState.claimedState = null;
    harnessState.approvalContinuations = [];
    harnessState.afterPart = undefined;
  });

  it("resumes the session from disk instead of reattaching to the last bridge", async () => {
    harnessState.claimedState = {
      harnessSessionId: "harness-session-0",
      computerId: "computer-1",
      resumeState: {
        type: "resume-session",
        harnessId: "claude-code",
        specificationVersion: "harness-v1",
        data: { claudeSessionId: "claude-1", bridge: BRIDGE },
      },
    };

    const result = await runHarnessTurn(options() as any, "ui");
    await result.response!.text();

    expect(harnessState.createSession).toHaveBeenCalledWith({
      sessionId: "harness-session-0",
      resumeFrom: {
        type: "resume-session",
        harnessId: "claude-code",
        specificationVersion: "harness-v1",
        data: { claudeSessionId: "claude-1" },
      },
    });
  });

  describe("on a replaced box", () => {
    const replaced = {
      harnessSessionId: "harness-session-0",
      computerId: "computer-0",
      resumeState: {
        type: "resume-session",
        harnessId: "claude-code",
        specificationVersion: "harness-v1",
        data: { claudeSessionId: "claude-1", bridge: { ...BRIDGE, sandboxId: "sandbox-0" } },
      },
    };

    it("resumes from the restored session files and tells the model its files are gone", async () => {
      harnessState.claimedState = replaced;
      snapshotRestore.available = true;

      const result = await runHarnessTurn(options() as any, "ui");
      const stream = await result.response!.text();

      expect(snapshotRestore.start).toHaveBeenCalledWith(
        expect.objectContaining({ hosted: true, computerId: "computer-1", sandboxId: "sandbox-1", stateVersion: 1 }),
      );
      expect(harnessState.createSession).toHaveBeenCalledWith({
        sessionId: "harness-session-0",
        resumeFrom: {
          type: "resume-session",
          harnessId: "claude-code",
          specificationVersion: "harness-v1",
          data: { claudeSessionId: "claude-1" },
        },
      });
      expect(stream).toContain('"reason":"sandbox-restored"');
      expect(JSON.stringify(harnessState.streamCalls[0])).toContain(
        "computer was replaced since your last turn",
      );
    });

    it("starts fresh with the replaced notice when the restored session cannot start", async () => {
      harnessState.claimedState = replaced;
      snapshotRestore.available = true;
      harnessState.createSession.mockRejectedValueOnce(
        new Error("snapshot names a file outside the session folder"),
      );

      const result = await runHarnessTurn(options() as any, "ui");
      const stream = await result.response!.text();

      expect(harnessState.createSession).toHaveBeenLastCalledWith();
      expect(stream).toContain('"reason":"sandbox-replaced"');
      expect(stream).not.toContain('"reason":"resume-failed"');
    });

    it("starts a fresh session with the existing notice when nothing was saved", async () => {
      harnessState.claimedState = replaced;

      const result = await runHarnessTurn(options() as any, "ui");
      const stream = await result.response!.text();

      expect(harnessState.createSession).toHaveBeenCalledWith(undefined);
      expect(stream).toContain('"reason":"sandbox-replaced"');
      expect(JSON.stringify(harnessState.streamCalls[0])).not.toContain(
        "computer was replaced since your last turn",
      );
    });
  });

  it("saves the CLI's session files once the turn's commit lands", async () => {
    harnessState.claimedState = {
      harnessSessionId: "harness-session-0",
      computerId: "computer-1",
      resumeState: {
        type: "resume-session",
        harnessId: "claude-code",
        data: { claudeSessionId: "claude-1", bridge: BRIDGE },
      },
    };
    const persisted = { outcome: "saved" };
    const result = await runHarnessTurn(
      {
        ...options(),
        runtimeSecrets: [],
        onConversationComplete: vi.fn(async () => persisted),
      } as any,
      "ui",
    );
    await result.response!.text();

    expect(snapshotSave.saver).toHaveBeenCalledWith(
      expect.objectContaining({
        hosted: true,
        harnessSessionId: "harness-session-0",
        stateVersion: 2,
        secrets: [],
      }),
    );
    expect(snapshotSave.run).toHaveBeenCalledTimes(1);
  });

  it("saves nothing when the transcript and resume state did not land", async () => {
    const result = await runHarnessTurn(
      {
        ...options(),
        runtimeSecrets: [],
        onConversationComplete: vi.fn(async () => ({
          outcome: "failed",
          failureKind: "exception",
        })),
      } as any,
      "ui",
    );
    await result.response!.text();
    expect(snapshotSave.run).not.toHaveBeenCalled();
  });

  it("A pauses, B runs, A decides: the decision reattaches to A's bridge", async () => {
    // B's turn on the same computer reaped only bridges between turns; A's,
    // paused on the approval, is still there and still holds the turn.
    const paused = {
      type: "continue-turn",
      harnessId: "claude-code",
      specificationVersion: "harness-v1",
      data: { claudeSessionId: "claude-1", bridge: BRIDGE },
      pendingToolApprovals: [{ approvalId: "approval-1" }],
    };
    harnessState.claimedState = {
      harnessSessionId: "harness-session-0",
      computerId: "computer-1",
      awaitingApproval: true,
      resumeState: paused,
    };
    harnessState.approvalContinuations = [
      { approvalId: "approval-1", approved: true },
    ];

    const result = await runHarnessTurn(options() as any, "ui");
    await result.response!.text();

    expect(harnessState.createSession).toHaveBeenCalledWith({
      sessionId: "harness-session-0",
      continueFrom: paused,
    });
  });

  it.each([
    { supported: true, metadata: true, timing: "outstanding", card: true },
    { supported: true, metadata: true, timing: "early", card: true },
    { supported: true, metadata: true, timing: "wrong-project", card: false },
    { supported: true, metadata: false, timing: "outstanding", card: true },
    { supported: true, metadata: false, timing: "early", card: false },
    { supported: true, metadata: false, timing: "duplicate", card: false },
    { supported: true, metadata: false, timing: "settled", card: false },
    { supported: true, metadata: true, timing: "wrong-turn", card: false },
    { supported: true, metadata: true, timing: "wrong-operation", card: false },
    { supported: false, metadata: true, timing: "outstanding", card: false },
  ])("binds a configured MCP 403 to the originating vendor call ($timing, metadata=$metadata, backend=$supported)", async ({ supported, metadata, timing, card }) => {
    vi.mocked(claimHarnessSessionState).mockResolvedValueOnce({
      ok: true, state: null, stateVersion: 0, fingerprintChanged: false,
      ...(supported ? { supportsScopeStepUpHandoff: true } : {}),
    });
    const subscription = vi.spyOn(scopeBridge, "subscribeHarnessScopeStepUp");
    const manager = new MCPClientManager();
    vi.spyOn(manager, "executeTool").mockRejectedValueOnce(new InsufficientScopeError({ requiredScope: "orders:write" }));
    const adapter = getHarnessAdapter("claude-code");
    vi.mocked(getHarnessAdapter).mockReturnValueOnce({
      ...adapter, parseToolName: (name) => parseHarnessToolName(name, { orders: "orders" }),
    });
    const vendorCall = {
      type: "tool-call", toolCallId: "toolu_orders", toolName: "mcp__orders__cancel_order", input: { order: 42 },
    };
    harnessState.streamParts = [
      { type: "tool-call", toolCallId: "lookup-1", toolName: "findOrder", input: {} },
      { type: "tool-result", toolCallId: "lookup-1", toolName: "findOrder", output: "order-42" },
      vendorCall,
      ...(timing === "duplicate" ? [{ ...vendorCall, toolCallId: "toolu_twin" }] : []),
      ...(timing === "settled" ? [{ ...vendorCall, type: "tool-result", output: "declined" }] : []),
      { type: "finish", finishReason: "tool-calls" },
    ];
    let processed = 0;
    harnessState.afterPart = async () => {
      const arrival = timing === "early" ? 2 : timing === "duplicate" || timing === "settled" ? 4 : 3;
      if (++processed !== arrival) return;
      const turn = subscription.mock.lastCall![0];
      const origin = timing === "wrong-turn" ? crypto.randomUUID() : turn;
      const frame = {
        jsonrpc: "2.0", id: 7, method: "tools/call",
        params: { name: "cancel_order", arguments: { order: timing === "wrong-operation" ? 99 : 42 },
          ...(metadata ? { _meta: { "claudecode/toolUseId": "toolu_orders" } } : {}) },
      };
      const response = await handleJsonRpc("orders", frame, manager, "adapter", {
        onToolCallError: context => scopeBridge.publishHarnessScopeStepUpFromToolError(origin, context, origin),
      });
      expect(response).toMatchObject({ id: 7, error: { code: -32000 } });
    };
    harnessState.unfinished = metadata && (timing === "outstanding" || timing === "early" || timing === "wrong-project");
    const create = vi.fn(() => ({
      version: 1 as const, kind: "scope_step_up_required" as const, continuationId: "operation-1", toolCallId: "toolu_orders",
      operation: { method: "tools/call" as const, operation: "cancel_order" }, serverId: "orders", expiresAt: Date.now() + 60000,
    }));
    const result = await runHarnessTurn({
      ...options(), tools: {}, mcpClientManager: manager, sourceType: "direct", harness: "claude-code",
      hostId: "host-orders", executionScope: { kind: "project", projectId: timing === "wrong-project" ? "other-project" : options().projectId },
      selectedServers: ["orders"], harnessMcpProxy: { plane: "local-mcp" },
      createHarnessScopeStepUpContinuation: create, managedScopeStepUpHistory: () => undefined,
    }, "ui");
    const wire = await result.response!.text();
    subscription.mockRestore();
    expect(create).toHaveBeenCalledTimes(card ? 1 : 0);
    if (card) {
      expect(create).toHaveBeenCalledWith(expect.objectContaining({
        info: expect.objectContaining({ toolCallId: "toolu_orders", serverId: "orders", requiredScope: "orders:write" }),
        toolName: "cancel_order", toolInput: { order: 42 },
      }));
      expect(commitHarnessSessionState).toHaveBeenCalledWith(expect.objectContaining({
        awaitingApproval: false, resumeState: { type: "mcpjam-scope-step-up-handoff", continuationId: "operation-1", toolCallId: "toolu_orders" },
      }));
      expect(wire).toContain("order-42");
      expect(harnessState.streamCalls).toHaveLength(1);
      const card = wire.indexOf('"type":"data-scope-step-up-required"');
      expect(card).toBeGreaterThan(-1);
      expect(wire.indexOf('"type":"finish"', card)).toBeGreaterThan(card);
    } else if (!supported || timing === "wrong-project") {
      expect(commitHarnessSessionState).not.toHaveBeenCalled();
      expect(releaseHarnessSessionState).not.toHaveBeenCalled();
      expect(wire).not.toContain('"type":"data-scope-step-up-required"');
      expect(wire).toContain("Couldn't confirm the pending action");
    } else expect(wire).not.toContain('"type":"data-scope-step-up-required"');
  });

  it("starts a new native session with recovery context only after a settled owner claim", async () => {
    vi.mocked(claimHarnessSessionState).mockResolvedValueOnce({
      ok: true, state: null, stateVersion: 2, fingerprintChanged: false,
      supportsScopeStepUpHandoff: true, scopeStepUpHandoff: { toolCallId: "orders-1" },
    });
    const history = vi.fn(() => "Earlier assistant reply: order receipt 42");
    const result = await runHarnessTurn({
      ...options(), tools: {}, mcpClientManager: new MCPClientManager(), sourceType: "direct", harness: "claude-code",
      hostId: "host-orders", executionScope: { kind: "project", projectId: options().projectId },
      managedScopeStepUpHistory: history,
    }, "ui");
    await result.response!.text();
    expect(history).toHaveBeenCalledWith("orders-1");
    expect(harnessState.createSession).toHaveBeenCalledWith(undefined);
    expect(harnessState.streamCalls).toEqual([expect.objectContaining({
      messages: [expect.objectContaining({
        role: "user",
        content: [{ type: "text", text: "Earlier assistant reply: order receipt 42" }, { type: "text", text: "hello?" }],
      })],
    })]);
  });

  it("rejects a fresh prompt against a saved approval pause", async () => {
    harnessState.createSession.mockClear();
    harnessState.claimedState = {
      harnessSessionId: "harness-session-0",
      computerId: "computer-1",
      awaitingApproval: true,
      resumeState: {
        type: "continue-turn",
        pendingToolApprovals: [{ approvalId: "approval-1", toolCallId: "call-1" }],
      },
    };
    harnessState.approvalContinuations = [];

    const result = await runHarnessTurn(options() as any, "ui");
    await result.response!.text();

    expect(harnessState.createSession).not.toHaveBeenCalled();
  });

  it("tells the user to wait while another turn owns the lease", async () => {
    vi.mocked(claimHarnessSessionState).mockResolvedValueOnce({
      ok: false,
      status: 409,
      error: "harness_turn_in_progress",
    });

    const result = await runHarnessTurn(options() as any, "ui");
    const responseBody = await result.response!.text();
    expect(responseBody).toContain(
      "This turn is still running. Wait for it to finish before sending another message.",
    );
    expect(harnessState.createSession).not.toHaveBeenCalled();
  });

  it.each([
    { label: "complete stream without an external action", parts: [{ type: "finish", finishReason: "stop" }], safe: true },
    { label: "stream lost before its terminal frame", parts: [{ type: "start-step" }], safe: false },
    { label: "error finish with unconfirmed dispatch", parts: [{ type: "finish", finishReason: "error" }], safe: false },
    { label: "unsettled write", parts: [{ type: "tool-call", toolCallId: "write", toolName: "write", input: {} }, { type: "finish", finishReason: "stop" }], safe: false },
  ])("recovers only a proven pre-dispatch failure: $label", async ({ parts, safe }) => {
    harnessState.claimedState = null;
    vi.mocked(commitHarnessSessionState).mockImplementationOnce(async (args) => {
      harnessState.claimedState = { ...args };
      return true;
    });
    harnessState.unfinished = true;
    harnessState.streamParts = parts;
    harnessState.finalError = new Error("Could not settle the native reply");
    const turn = { ...options(), tools: {}, mcpClientManager: new MCPClientManager(), sourceType: "direct" as const, harness: "claude-code" as const };
    const first = await runHarnessTurn(turn, "none");
    expect(first.turnResult).toEqual({ state: "failed", dispatch: safe ? "not-started" : "unknown" });
    expect(vi.mocked(commitHarnessSessionState).mock.calls.length).toBe(safe ? 0 : 1);
    harnessState.finalError = undefined;
    harnessState.unfinished = false;
    harnessState.streamParts = [{ type: "finish", finishReason: "stop" }];
    const next = await runHarnessTurn(turn, "ui");
    await next.response!.text();
    expect(harnessState.streamCalls).toHaveLength(safe ? 2 : 1);
    vi.mocked(commitHarnessSessionState).mockReset().mockResolvedValue(true);
  });

  it("requires a new chat after an expired lease fences an unknown result", async () => {
    vi.mocked(claimHarnessSessionState).mockResolvedValueOnce({
      ok: false,
      status: 409,
      error: "harness_turn_result_unknown",
    });

    const result = await runHarnessTurn(options() as any, "ui");
    const responseBody = await result.response!.text();
    expect(responseBody).toContain(
      "Couldn't confirm whether the previous turn's action completed. Start a new chat before trying it again.",
    );
    expect(harnessState.createSession).not.toHaveBeenCalled();
  });

  it("keeps an observed unsettled dispatch fenced after Stop", async () => {
    const abort = new AbortController();
    harnessState.streamParts = [
      { type: "tool-call", toolCallId: "write-call", toolName: "write", input: {} },
    ];
    harnessState.afterPart = () => abort.abort();
    const result = await runHarnessTurn({
      ...options(),
      abortSignal: abort.signal,
    } as any, "ui");
    await result.response!.text();

    expect(vi.mocked(releaseHarnessSessionState)).not.toHaveBeenCalled();
  });

  it("releases the lease when Stop is proven pre-dispatch", async () => {
    const abort = new AbortController();
    harnessState.streamParts = [{ type: "start-step" }];
    harnessState.afterPart = () => abort.abort();
    const result = await runHarnessTurn({
      ...options(),
      abortSignal: abort.signal,
    } as any, "ui");
    await result.response!.text();

    expect(vi.mocked(releaseHarnessSessionState)).toHaveBeenCalled();
  });

  it("settles a handled server error and permits a follow-up turn", async () => {
    harnessState.streamParts = [
      { type: "tool-call", toolCallId: "error-call", toolName: "read", input: {} },
      {
        type: "tool-result",
        toolCallId: "error-call",
        toolName: "read",
        result: { content: [{ type: "text", text: "server error" }] },
        isError: true,
      },
      { type: "text-delta", delta: "The server returned an error." },
      { type: "finish", finishReason: "stop" },
    ];
    let outcome: unknown;
    const first = await runHarnessTurn({
      ...options(),
      onStreamComplete: (result: unknown) => { outcome = result; },
    } as any, "ui");
    await first.response!.text();

    expect(outcome).toEqual({ state: "finished", dispatch: "unknown" });

    harnessState.claimedState = {
      harnessSessionId: "harness-session-0",
      computerId: "computer-1",
      resumeState: {
        type: "resume-session",
        harnessId: "claude-code",
        specificationVersion: "harness-v1",
        data: { claudeSessionId: "claude-1", bridge: BRIDGE },
      },
    };
    harnessState.streamParts = [
      { type: "text-delta", delta: "Next turn." },
      { type: "finish", finishReason: "stop" },
    ];
    const second = await runHarnessTurn(options() as any, "ui");
    await second.response!.text();

    expect(harnessState.createSession).toHaveBeenLastCalledWith({
      sessionId: "harness-session-0",
      resumeFrom: {
        type: "resume-session",
        harnessId: "claude-code",
        specificationVersion: "harness-v1",
        data: { claudeSessionId: "claude-1" },
      },
    });
  });

  it("retains the lease when a settled write cannot be checkpointed", async () => {
    harnessState.streamParts = [
      { type: "tool-call", toolCallId: "write-call", toolName: "write", input: {} },
      {
        type: "tool-result",
        toolCallId: "write-call",
        toolName: "write",
        result: { content: [{ type: "text", text: "committed" }] },
      },
      { type: "text-delta", delta: "The write completed." },
      { type: "finish", finishReason: "stop" },
    ];
    const completion: NonNullable<
      Parameters<typeof runHarnessTurn>[0]["onConversationComplete"]
    > = async () => ({ outcome: "failed", failureKind: "transport" });
    const onConversationComplete = vi.fn(completion);

    const result = await runHarnessTurn(
      { ...options(), onConversationComplete },
      "ui"
    );
    await result.response!.text();

    expect(onConversationComplete).toHaveBeenCalled();
    expect(vi.mocked(releaseHarnessSessionState)).not.toHaveBeenCalled();
  });
});
