import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelMessage } from "@ai-sdk/provider-utils";
import type { PersistedTurnTrace } from "../../chat-ingestion.js";
import * as scopeBridge from "../harness-scope-step-up.js";

const TEARDOWN_MS = 5_000;
const STREAM_MS = 250;

const clock = vi.hoisted(() => ({ now: 100_000 }));

const harnessState = vi.hoisted(() => ({
  streamParts: [] as Array<Record<string, unknown> & { type?: string }>,
  finalText: "",
  errorAfterParts: null as Error | null,
  afterFirstPart: null as (() => void | Promise<void>) | null,
  endOnAbort: false,
  approvalContinuations: [] as unknown[],
  createSession: vi.fn(async () => ({
    sessionId: "harness-session-0",
    stop: vi.fn(async () => {
      clock.now += TEARDOWN_MS;
      return {};
    }),
    destroy: vi.fn(async () => {
      clock.now += TEARDOWN_MS;
    }),
    detach: vi.fn(async () => {
      clock.now += TEARDOWN_MS;
      return {};
    }),
    suspendTurn: vi.fn(async () => {
      clock.now += TEARDOWN_MS;
      return { type: "continue-turn" };
    }),
  })),
}));

vi.mock("@ai-sdk/harness/agent", () => ({
  HarnessAgent: class {
    createSession = harnessState.createSession;
    stream = vi.fn(async (options?: { abortSignal?: AbortSignal }) => ({
      fullStream: (async function* () {
        for (const part of harnessState.streamParts) {
          clock.now += STREAM_MS;
          yield part;
          await harnessState.afterFirstPart?.();
        }
        if (harnessState.endOnAbort) {
          const signal = options?.abortSignal;
          if (signal && !signal.aborted) {
            await new Promise<void>((resolve) => {
              signal.addEventListener("abort", () => resolve(), { once: true });
            });
          }
          return;
        }
        if (harnessState.errorAfterParts) throw harnessState.errorAfterParts;
      })(),
      text: Promise.resolve(harnessState.finalText),
    }));
    continueStream = this.stream;
  },
  collectHarnessAgentToolApprovalContinuations: vi.fn(
    () => harnessState.approvalContinuations,
  ),
}));

vi.mock("../registry.js", async () => ({
  harnessConversationState: (
    await vi.importActual<typeof import("../registry.js")>("../registry.js")
  ).harnessConversationState,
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
    supportsNativeToolApproval: true,
    mcpDelivery: "mcpjam",
    supportsModel: vi.fn(() => true),
    createHarness: vi.fn(() => ({ harnessId: "claude-code" })),
    parseToolName: vi.fn((toolName: string) => {
      const match = /^mcp__([^_]+)__(.+)$/.exec(toolName);
      return match
        ? { serverId: match[1], toolName: match[2] }
        : { toolName };
    }),
  })),
}));

vi.mock("../warm-bridge-runtime.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../warm-bridge-runtime.js")>()),
  withWarmBridgeRuntime: vi.fn(() => ({ harnessId: "claude-code" })),
}));

vi.mock("../resolve-sandbox.js", () => ({
  resolveHarnessSandbox: vi.fn(async () => ({
    computerId: "computer-1",
    sandboxId: "sandbox-1",
  })),
}));

vi.mock("../e2b-sandbox-provider.js", () => ({
  createE2BHarnessSandboxProvider: vi.fn(() => ({ sandboxId: "sandbox-1" })),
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
      fingerprintChanged: false,
      state: null,
    })),
    commitHarnessSessionState: vi.fn(async () => true),
    heartbeatHarnessSessionState: vi.fn(async () => "ok"),
    markHarnessTurnResultUnknown: vi.fn(async () => {}),
    releaseHarnessSessionState: vi.fn(async () => {}),
  };
});

vi.mock("../harness-model-broker.js", () => ({
  revokeHarnessModelBroker: vi.fn(async () => {
    clock.now += TEARDOWN_MS;
  }),
  startHarnessModelBroker: vi.fn(async () => ({
    ok: true,
    proxyBaseUrl: "https://broker.example",
  })),
}));

vi.mock("../harness-box-reservation.js", () => ({
  reserveHarnessBox: vi.fn(async () => ({ ok: true })),
  renewHarnessBoxReservation: vi.fn(async () => ({ ok: true })),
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

import { runHarnessTurn } from "../run-harness-turn.js";

function baseOptions(extra: Record<string, unknown> = {}) {
  const messages: ModelMessage[] = [
    {
      role: "user",
      content: [{ type: "text", text: "hello" }],
    } as unknown as ModelMessage,
  ];
  return {
    messages,
    modelId: "anthropic/claude-haiku-5.5",
    provider: "anthropic",
    systemPrompt: "You are Claude Code.",
    authHeader: "Bearer test",
    projectId: "project-1",
    chatSessionId: "chat-1",
    journeyRunId: "run-1",
    hostId: "host-1",
    mcpClientManager: {
      getServerConfig: vi.fn(),
      getAllToolAnnotations: vi.fn(() => ({})),
    },
    selectedServers: [],
    requireToolApproval: false,
    sourceType: "swarm",
    harness: "claude-code",
    ...extra,
  };
}

describe("runHarnessTurn persisted trace endedAt excludes post-stream teardown", () => {
  beforeEach(() => {
    vi.stubEnv("VITE_MCPJAM_HOSTED_MODE", "true");
    vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "service-token-with-enough-length");
    clock.now = 100_000;
    vi.spyOn(Date, "now").mockImplementation(() => clock.now);
    harnessState.streamParts = [
      { type: "text-delta", delta: "hi" },
      { type: "finish", finishReason: "stop" },
    ];
    harnessState.finalText = "hi";
    harnessState.errorAfterParts = null;
    harnessState.afterFirstPart = null;
    harnessState.endOnAbort = false;
    harnessState.approvalContinuations = [];
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("normal completion: endedAt freezes at stream end before detach and broker revoke", async () => {
    const errors: unknown[] = [];
    const result = await runHarnessTurn(
      baseOptions({ onEngineError: (e: unknown) => errors.push(e) }) as never,
      "none",
    );
    expect(errors).toEqual([]);
    const trace = result.turnTrace as PersistedTurnTrace;
    expect(trace).toBeDefined();
    expect(trace.endedAt - trace.startedAt).toBeLessThan(TEARDOWN_MS);
    expect(clock.now - trace.endedAt).toBeGreaterThanOrEqual(TEARDOWN_MS);
  });

  it("mid-stream error: endedAt freezes when the stream throws, before teardown", async () => {
    harnessState.streamParts = [{ type: "text-delta", delta: "partial" }];
    harnessState.errorAfterParts = new Error("provider boom");
    const result = await runHarnessTurn(baseOptions() as never, "none");
    const trace = result.turnTrace as PersistedTurnTrace;
    expect(trace).toBeDefined();
    expect(trace.finishReason).toBe("error");
    expect(trace.endedAt - trace.startedAt).toBeLessThan(TEARDOWN_MS);
    expect(clock.now - trace.endedAt).toBeGreaterThanOrEqual(TEARDOWN_MS);
  });

  it("stop / user abort: endedAt freezes when aborted, before destroy and broker revoke", async () => {
    const ac = new AbortController();
    harnessState.streamParts = [{ type: "text-delta", delta: "partial" }];
    harnessState.endOnAbort = true;
    harnessState.afterFirstPart = () => ac.abort(new Error("user stopped"));
    const result = await runHarnessTurn(
      baseOptions({ abortSignal: ac.signal }) as never,
      "none",
    );
    const trace = result.turnTrace as PersistedTurnTrace;
    expect(trace).toBeDefined();
    expect(trace.finishReason).toBe("interrupted");
    expect(trace.endedAt - trace.startedAt).toBeLessThan(TEARDOWN_MS);
    expect(clock.now - trace.endedAt).toBeGreaterThanOrEqual(TEARDOWN_MS);
  });

  it("timeout: endedAt freezes when the turn deadline aborts, before teardown", async () => {
    const ac = new AbortController();
    harnessState.streamParts = [{ type: "text-delta", delta: "partial" }];
    harnessState.endOnAbort = true;
    harnessState.afterFirstPart = () => {
      const err = new Error("Turn timed out");
      err.name = "TimeoutError";
      ac.abort(err);
    };
    const result = await runHarnessTurn(
      baseOptions({ abortSignal: ac.signal }) as never,
      "none",
    );
    const trace = result.turnTrace as PersistedTurnTrace;
    expect(trace).toBeDefined();
    expect(trace.finishReason).toBe("interrupted");
    expect(trace.endedAt - trace.startedAt).toBeLessThan(TEARDOWN_MS);
    expect(clock.now - trace.endedAt).toBeGreaterThanOrEqual(TEARDOWN_MS);
  });

  it("pause for approval: endedAt freezes before suspendTurn and teardown", async () => {
    let savedTrace: PersistedTurnTrace | undefined;
    harnessState.streamParts = [
      {
        type: "tool-call",
        toolCallId: "tc-1",
        toolName: "mcp__srv__echo",
        input: JSON.stringify({ message: "hi" }),
        providerExecuted: true,
      },
      {
        type: "tool-approval-request",
        approvalId: "appr-1",
        toolCallId: "tc-1",
      },
    ];
    const result = await runHarnessTurn(
      baseOptions({
        sourceType: "direct",
        journeyRunId: undefined,
        hostId: undefined,
        requireToolApproval: true,
        onConversationComplete: async (
          _msgs: unknown,
          trace: PersistedTurnTrace,
        ) => {
          savedTrace = trace;
          return { outcome: "saved" as const };
        },
      }) as never,
      "ui",
    );
    const body = await result.response!.text();
    expect(body).toContain("tool-approval-request");
    const trace = savedTrace;
    expect(trace).toBeDefined();
    expect(trace!.finishReason).toBe("tool-calls");
    expect(trace!.endedAt - trace!.startedAt).toBeLessThan(TEARDOWN_MS);
    expect(clock.now - trace!.endedAt).toBeGreaterThanOrEqual(TEARDOWN_MS);
  });

  it("pause for scope step-up: endedAt freezes before teardown", async () => {
    let savedTrace: PersistedTurnTrace | undefined;
    const subscription = vi.spyOn(scopeBridge, "subscribeHarnessScopeStepUp");
    harnessState.streamParts = [
      {
        type: "tool-call",
        toolCallId: "tc-scope",
        toolName: "mcp__srv__echo",
        input: { message: "hi" },
        providerExecuted: true,
      },
      { type: "finish", finishReason: "tool-calls" },
    ];
    let published = false;
    harnessState.afterFirstPart = async () => {
      if (published) return;
      published = true;
      const turnId = subscription.mock.lastCall?.[0];
      expect(turnId).toBeTruthy();
      scopeBridge.publishHarnessScopeStepUp(turnId, {
        serverId: "srv",
        requiredScope: "orders:write",
        boundTurnId: turnId,
        claudeToolUseId: "tc-scope",
        toolName: "echo",
        toolInput: { message: "hi" },
      });
      await Promise.resolve();
    };
    const result = await runHarnessTurn(
      baseOptions({
        sourceType: "direct",
        journeyRunId: undefined,
        hostId: undefined,
        selectedServers: ["srv"],
        harnessMcpProxy: { plane: "local-mcp" },
        createHarnessScopeStepUpContinuation: vi.fn(() => ({
          version: 1 as const,
          kind: "scope_step_up_required" as const,
          continuationId: "cont-scope-1",
          toolCallId: "tc-scope",
          operation: { method: "tools/call" as const, operation: "echo" },
          serverId: "srv",
          expiresAt: clock.now + 60_000,
        })),
        onConversationComplete: async (
          _msgs: unknown,
          trace: PersistedTurnTrace,
        ) => {
          savedTrace = trace;
          return { outcome: "saved" as const };
        },
      }) as never,
      "ui",
    );
    const body = await result.response!.text();
    subscription.mockRestore();
    expect(body).toContain("data-scope-step-up-required");
    const trace = savedTrace;
    expect(trace).toBeDefined();
    expect(trace!.finishReason).toBe("stop");
    expect(trace!.endedAt - trace!.startedAt).toBeLessThan(TEARDOWN_MS);
    expect(clock.now - trace!.endedAt).toBeGreaterThanOrEqual(TEARDOWN_MS);
  });
});
