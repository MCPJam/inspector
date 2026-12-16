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
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InsufficientScopeError } from "@modelcontextprotocol/client";
import { MCPClientManager } from "@mcpjam/sdk";
import type { ModelMessage } from "@ai-sdk/provider-utils";
import { z } from "zod/v4";
import type { RunAssistantTurnOptions } from "../../assistant-turn.js";
import {
  ApiFormCommitUnconfirmedError,
  claimHarnessSessionState,
  releaseHarnessSessionState,
} from "../harness-session-state.js";

vi.mock("../../../config.js", async (original) => ({
  ...(await original<typeof import("../../../config.js")>()),
  get HOSTED_MODE() { return process.env.VITE_MCPJAM_HOSTED_MODE === "true"; },
}));

const harnessState = vi.hoisted(() => ({
  streamParts: [] as Array<Record<string, unknown> & { type?: string }>,
  afterPart: undefined as (() => void | Promise<void>) | undefined,
  beforeStream: undefined as (() => void) | undefined,
  finalText: "",
  finalError: undefined as Error | undefined,
  unfinished: false,
  claimedState: null as unknown,
  approvalContinuations: [] as unknown[],
  streamCalls: [] as unknown[],
  harnessId: "claude-code",
  expectToolResultContinuation: false,
  resolveOriginalToolResult: null as null | ((value: unknown) => void),
  replacementExecutor: vi.fn(),
  nativeAgentEnabled: false,
  nativeHarness: undefined as unknown,
  nativeSandboxProvider: undefined as unknown,
  nativeCodex: undefined as Awaited<ReturnType<typeof startHostFormSandbox>> | undefined,
  nativeStarts: [] as Array<{ sessionId: string; resumeFrom?: unknown }>,
  nativePrompts: [] as unknown[],
  detach: vi.fn(async () => ({})),
  createSession: vi.fn(async (_opts?: unknown) => ({
    sessionId: "harness-session-0",
    hasUnfinishedTurn: () => harnessState.unfinished,
    suspendTurn: vi.fn(async () => ({ type: "continue-turn", data: {} })),
    stop: vi.fn(async () => ({})),
    destroy: vi.fn(async () => {}),
    detach: harnessState.detach,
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

vi.mock("@ai-sdk/harness/agent", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ai-sdk/harness/agent")>();
  class TestHarnessAgent {
    private readonly delegate:
      | InstanceType<typeof actual.HarnessAgent>
      | undefined;

    constructor(
      settings: ConstructorParameters<typeof actual.HarnessAgent>[0],
    ) {
      this.delegate = harnessState.nativeAgentEnabled
        ? new actual.HarnessAgent(settings)
        : undefined;
    }

    createSession(
      ...options: Parameters<typeof actual.HarnessAgent.prototype.createSession>
    ) {
      return this.delegate
        ? this.delegate.createSession(...options)
        : harnessState.createSession(...options);
    }

    stream(
      options: Parameters<typeof actual.HarnessAgent.prototype.stream>[0],
    ) {
      if (this.delegate) return this.delegate.stream(options);
      return this.fakeStream(options);
    }

    private fakeStream(options: unknown) {
      harnessState.streamCalls.push(options);
      harnessState.beforeStream?.();
      return Promise.resolve({
        fullStream: (async function* () {
          for (const part of harnessState.streamParts) {
            yield part;
            await harnessState.afterPart?.();
          }
        })(),
        get text() {
          return harnessState.finalError
            ? Promise.reject(harnessState.finalError)
            : Promise.resolve(harnessState.finalText);
        },
      });
    }

    continueStream(
      options: Parameters<
        typeof actual.HarnessAgent.prototype.continueStream
      >[0],
    ) {
      if (this.delegate) return this.delegate.continueStream(options);
      if (harnessState.expectToolResultContinuation) {
        const continuation = options.toolResultContinuations?.[0];
        if (continuation) {
          harnessState.resolveOriginalToolResult?.(
            "value" in continuation.output ? continuation.output.value : continuation.output,
          );
        } else {
          harnessState.replacementExecutor();
        }
      }
      return this.fakeStream(options);
    }
  }
  return {
    ...actual,
    HarnessAgent: TestHarnessAgent,
    // WS3: the user's approval decision, when a test sends one.
    collectHarnessAgentToolApprovalContinuations: vi.fn(
      () => harnessState.approvalContinuations,
    ),
  };
});

vi.mock("../registry.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../registry.js")>();
  return {
    ...actual,
    buildBrokerDummyAuth: vi.fn((...args: Parameters<typeof actual.buildBrokerDummyAuth>) =>
      harnessState.nativeCodex ? actual.buildBrokerDummyAuth(...args) : {
        anthropic: {
          apiKey: "",
          authToken: "mcpjam-broker-dummy",
          baseUrl: "https://broker.example",
        },
      }),
    getHarnessAdapter: vi.fn(() => {
      if (harnessState.nativeCodex) {
        const codex = actual.getHarnessAdapter("codex");
        if (codex.mcpDelivery !== "mcpjam") throw new Error("Expected the Codex host-tool adapter");
        return {
          ...codex,
          createHarness(...args: Parameters<typeof codex.createHarness>) {
            const harness = codex.createHarness(...args);
            return {
              ...harness,
              // The local sandbox has the pinned dependencies installed already.
              getBootstrap: async () => ({
                ...getCodexAppServerBootstrap(),
                commands: [],
              }),
            };
          },
        };
      }
      const adapter = actual.isHarnessId(harnessState.harnessId)
        ? actual.getHarnessAdapter(harnessState.harnessId)
        : undefined;
      return {
        pinnedRuntimeVersion: adapter?.pinnedRuntimeVersion,
        durableManagedToolResultVersion: adapter?.durableManagedToolResultVersion,
        id: harnessState.harnessId,
        supportsNativeToolApproval: adapter?.supportsNativeToolApproval,
        supportsHostExecutedToolApproval: adapter?.supportsHostExecutedToolApproval,
        displayName: "Claude Code",
        defaultPermissionMode: "allow-all",
        supportsSkills: false,
        skills: { writeFolder: ".claude/skills", readFolders: [".claude/skills"] },
        fileChangeToolName: "Write",
        mcpDelivery: "mcpjam",
        supportsModel: vi.fn(() => true),
        createHarness: vi.fn(() => harnessState.nativeHarness ?? { harnessId: harnessState.harnessId }),
        parseToolName: vi.fn((toolName: string) => ({ toolName })),
      };
    }),
  };
});

vi.mock("../resolve-sandbox.js", () => ({
  resolveHarnessSandbox: vi.fn(async () => ({
    computerId: "computer-1",
    sandboxId: "sandbox-1",
  })),
}));

vi.mock("../e2b-sandbox-provider.js", () => ({
  createE2BHarnessSandboxProvider: vi.fn(
    () => harnessState.nativeSandboxProvider ?? { sandboxId: "sandbox-1" },
  ),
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
    markHarnessTurnResultUnknown: vi.fn(async () => {}),
    releaseHarnessSessionState: vi.fn(async () => {}),
  };
});

vi.mock("../harness-model-broker.js", () => ({
  revokeHarnessModelBroker: vi.fn(async () => {}),
  startHarnessModelBroker: vi.fn(async () => ({
    ok: true,
    proxyBaseUrl: harnessState.nativeCodex?.modelBaseUrl ?? "https://broker.example",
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
  };
});

import * as scopeBridge from "../harness-scope-step-up.js";
import { parseHarnessToolName } from "../mcp-config.js";
import { buildBrokerDummyAuth, getHarnessAdapter } from "../registry.js";
import { handleJsonRpc } from "../../../services/mcp-http-bridge.js";
import { runHarnessTurn } from "../run-harness-turn";
import { getCodexAppServerBootstrap } from "../codex-appserver/codex-appserver-bootstrap.js";
import { startHostFormSandbox } from "../codex-appserver/__tests__/live/host-form-process.js";
import { revokeHarnessModelBroker, startHarnessModelBroker } from "../harness-model-broker.js";
import { MrtrSuspendedSignal } from "../../mrtr-hosted-collector.js";
import {
  claimHarnessSessionState,
  commitHarnessSessionState,
  markHarnessTurnResultUnknown,
  releaseHarnessSessionState,
} from "../harness-session-state.js";
import { COMPLETED_TURN_RETRY_TTL_MS, HOSTED_PERSIST_RETRY_PREFIX } from "@/shared/persist-receipt";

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

function isEvalCheckpoint(value: unknown): value is {
  ownerType: "eval-case";
  harnessSessionId: string;
  computerId: string;
  resumeState: unknown;
} {
  return (
    typeof value === "object" &&
    value !== null &&
    "ownerType" in value &&
    value.ownerType === "eval-case" &&
    "harnessSessionId" in value &&
    typeof value.harnessSessionId === "string" &&
    "computerId" in value &&
    typeof value.computerId === "string" &&
    "resumeState" in value
  );
}

function nativeSandboxProvider() {
  const createSandbox = () => ({
    id: "native-sandbox-session",
    defaultWorkingDirectory: "/workspace",
    ports: [],
    getPortEndpoint: async () => ({ url: "http://localhost:4000" }),
    getPortUrl: async () => "http://localhost:4000",
    stop: async () => {},
    destroy: async () => {},
    restricted() {
      return this;
    },
    run: async () => ({ exitCode: 0, stdout: "/workspace", stderr: "" }),
    readFile: async () => new Uint8Array(),
    writeFile: async () => {},
    listFiles: async () => [],
    exists: async () => false,
    makeDirectory: async () => {},
    deleteFile: async () => {},
  });
  return {
    providerId: "native-test-sandbox",
    createSession: vi.fn(async () => createSandbox()),
    resumeSession: vi.fn(async () => createSandbox()),
  };
}

function nativeHarnessAdapter() {
  const lifecycleStateSchema = z.object({
    claudeSessionId: z.string(),
    opaqueToolResult: z.string(),
    bridge: z.object({
      port: z.number(),
      token: z.string(),
      lastSeenEventId: z.number(),
      sandboxId: z.string(),
    }).optional(),
  });
  return {
    specificationVersion: "harness-v1",
    harnessId: "claude-code",
    builtinTools: {},
    lifecycleStateSchema,
    doStart: vi.fn(
      async (options: { sessionId: string; resumeFrom?: unknown }) => {
        harnessState.nativeStarts.push(options);
        return {
          sessionId: options.sessionId,
          isResume: options.resumeFrom !== undefined,
          doPromptTurn: async (turn: {
            prompt: unknown;
            emit: (event: unknown) => void;
          }) => {
            harnessState.nativePrompts.push(turn.prompt);
            const usage = { inputTokens: 1, outputTokens: 1, totalTokens: 2 };
            turn.emit({ type: "text-start", id: "native-text" });
            turn.emit({
              type: "text-delta",
              id: "native-text",
              delta: "native reply",
            });
            turn.emit({ type: "text-end", id: "native-text" });
            turn.emit({ type: "finish-step", finishReason: "stop", usage });
            turn.emit({
              type: "finish",
              finishReason: "stop",
              totalUsage: usage,
            });
            return {
              done: Promise.resolve(),
              submitToolResult: async () => {},
            };
          },
          doContinueTurn: async () => ({ done: Promise.resolve() }),
          doSuspendTurn: async () => ({
            type: "continue-turn",
            harnessId: "claude-code",
            specificationVersion: "harness-v1",
            data: {},
          }),
          doDetach: async () => ({
            type: "resume-session",
            harnessId: "claude-code",
            specificationVersion: "harness-v1",
            data: {
              claudeSessionId: "claude-1",
              opaqueToolResult: "prior tool receipt",
              bridge: BRIDGE,
            },
          }),
          doStop: async () => ({
            type: "resume-session",
            harnessId: "claude-code",
            specificationVersion: "harness-v1",
            data: { claudeSessionId: "claude-1", opaqueToolResult: "prior tool receipt" },
          }),
          doDestroy: async () => {},
        };
      },
    ),
  };
}

type HarnessTurnOptions = Parameters<typeof runHarnessTurn>[0];
type HarnessTurnCompletion = NonNullable<HarnessTurnOptions["onConversationComplete"]>;

function hostedTurnOptions(
  overrides: Partial<HarnessTurnOptions> = {},
): HarnessTurnOptions {
  return {
    ...options(),
    harness: "claude-code",
    mcpClientManager: new MCPClientManager(),
    tools: {},
    ...overrides,
  };
}

async function readHostedResponse(
  result: Awaited<ReturnType<typeof runHarnessTurn>>,
) {
  if (!result.response) throw new Error("Expected a hosted harness response");
  return result.response.text();
}

function firstHarnessClaim() {
  const claim = vi.mocked(claimHarnessSessionState).mock.calls[0]?.[0];
  if (!claim) throw new Error("Expected a hosted harness claim");
  return claim;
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
    vi.mocked(claimHarnessSessionState).mockClear();
    vi.mocked(commitHarnessSessionState).mockClear();
    vi.mocked(markHarnessTurnResultUnknown).mockReset().mockResolvedValue(undefined);
    vi.mocked(releaseHarnessSessionState).mockClear();
    harnessState.createSession.mockClear();
    vi.mocked(claimHarnessSessionState).mockClear();
    snapshotSave.run.mockReset();
    snapshotSave.saver.mockReset().mockImplementation(() => snapshotSave.run);
    harnessState.streamCalls = [];
    harnessState.harnessId = "claude-code";
    harnessState.expectToolResultContinuation = false;
    harnessState.resolveOriginalToolResult = null;
    harnessState.replacementExecutor.mockReset();
    harnessState.nativeAgentEnabled = false;
    harnessState.nativeHarness = undefined;
    harnessState.nativeSandboxProvider = undefined;
    harnessState.nativeCodex = undefined;
    harnessState.nativeStarts = [];
    harnessState.nativePrompts = [];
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
    harnessState.nativeAgentEnabled = false;
    harnessState.nativeHarness = undefined;
    harnessState.nativeSandboxProvider = undefined;
    harnessState.nativeCodex = undefined;
    harnessState.afterPart = undefined;
    harnessState.beforeStream = undefined;
  });

  it("refreshes after revoke and keeps hosted evidence out of the ordinary save", async () => {
    vi.stubEnv("CONVEX_HTTP_URL", "https://example.test");
    const events: string[] = [];
    const inventory = {
      source: "hosted",
      attempts: [{ id: crypto.randomUUID(), entries: [["inline", "fixture"]] }],
    };
    const start = vi.mocked(startHarnessModelBroker);
    start.mockImplementationOnce(async ({ runId }) => ({
      ok: true,
      runId: runId ?? "missing",
      expiresAt: Date.now() + 60_000,
      protocol: "anthropic",
      proxyBaseUrl: "https://broker.example",
      delivery: "e2b-network-transform",
      claudeCaptureHandle: "handle",
    }));
    vi.mocked(revokeHarnessModelBroker).mockImplementationOnce(async () => {
      events.push("revoke");
      return { ok: true };
    });
    const read = vi.fn(async (_url: URL, _init: RequestInit) => {
      events.push("read");
      return Response.json(inventory);
    });
    vi.stubGlobal("fetch", read);
    const save = vi.fn<HarnessTurnCompletion>(async () => {
      events.push("save");
      return { outcome: "saved" };
    });
    try {
      const evidence = {current:()=>true,bind:vi.fn(),read:()=>"proof",finish:vi.fn(),forSave:vi.fn()};
      const result = await runHarnessTurn(hostedTurnOptions({
        claudeEvidence: evidence,
        harnessSandboxBinding: {sandboxRowId:"box",sandboxId:"sandbox-1"},
        isGuest: false,
        onConversationComplete: save,
      }), "ui");
      expect(await readHostedResponse(result)).toContain("data-claudeInventory");
      const binding = start.mock.calls.at(-1)?.[0];
      if (!binding) throw new Error("Expected broker start");
      const { runId, claudeCapture } = binding;
      expect(claudeCapture).toEqual({ sessionId: "chat-1", turnId: expect.any(String) });
      expect(JSON.parse(String(read.mock.calls.at(-1)?.[1].body))).toEqual({
        ...claudeCapture, runId, projectId: "project-1", handle: "handle",
      });
      expect(events.slice(-3)).toEqual(["revoke", "read", "save"]);
      expect(save.mock.calls[0][1]?.turnId).toBe(claudeCapture?.turnId);
      expect(save.mock.calls[0][1]?.claudeInventory).toBeUndefined();
      expect(evidence.finish).toHaveBeenCalledWith("handle",inventory,expect.objectContaining({turnId:claudeCapture?.turnId}));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each([true, false])("binds hosted evidence to a stopped turn's saved trace (streamed=%s)", async (streamed) => {
    vi.stubEnv("CONVEX_HTTP_URL", "https://example.test");
    const inventory = {
      source: "hosted",
      attempts: [{ id: crypto.randomUUID(), entries: [["inline", "fixture"]] }],
    };
    const stop = new AbortController();
    const start = vi.mocked(startHarnessModelBroker);
    start.mockImplementationOnce(async ({ runId }) => ({
      ok: true,
      runId: runId ?? "missing",
      expiresAt: Date.now() + 60_000,
      protocol: "anthropic",
      proxyBaseUrl: "https://broker.example",
      delivery: "e2b-network-transform",
      claudeCaptureHandle: "handle",
    }));
    if (streamed) {
      harnessState.streamParts = [
        { type: "tool-call", toolCallId: "read-call", toolName: "Read", input: {} },
        { type: "tool-result", toolCallId: "read-call", toolName: "Read", result: "done" },
      ];
      let remaining = harnessState.streamParts.length;
      harnessState.afterPart = () => { if (--remaining === 0) stop.abort(); };
    } else {
      // Stop after the generation may have dispatched, before the stream driver exists.
      harnessState.unfinished = true;
      harnessState.beforeStream = () => {
        stop.abort(new DOMException("Stopped", "AbortError"));
        throw stop.signal.reason;
      };
    }
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(inventory)));
    const save = vi.fn<HarnessTurnCompletion>(async () => ({ outcome: "saved" }));
    try {
      const evidence = {current:()=>true,bind:vi.fn(),read:()=>"proof",finish:vi.fn(),forSave:vi.fn()};
      const result = await runHarnessTurn(hostedTurnOptions({
        abortSignal: stop.signal,
        claudeEvidence: evidence,
        harnessSandboxBinding: {sandboxRowId:"box",sandboxId:"sandbox-1"},
        harnessStartupRequestId: "request-stop",
        isGuest: false,
        onConversationComplete: save,
      }), "ui");
      const body = await readHostedResponse(result);
      expect(body.includes('"type":"turn_start","turnId":"request-stop"')).toBe(streamed);
      expect(start.mock.calls.at(-1)?.[0].claudeCapture).toEqual({ sessionId: "chat-1", turnId: "request-stop" });
      expect(save).toHaveBeenCalledOnce();
      const trace = save.mock.calls[0]![1];
      expect(trace).toMatchObject({ turnId: "request-stop", finishReason: "interrupted" });
      // The proof binds the exact fields of the trace the Stop saves.
      expect(evidence.finish).toHaveBeenCalledExactlyOnceWith("handle", inventory, expect.objectContaining({
        turnId: "request-stop", promptIndex: trace.promptIndex, traceBaseMs: trace.startedAt,
      }));
    } finally {
      vi.unstubAllGlobals();
    }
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

  it("fails closed when a required Eval follow-up has no checkpoint", async () => {
    harnessState.claimedState = null;
    const onEngineError = vi.fn();
    await runHarnessTurn(
      {
        ...options(),
        sourceType: "eval",
        evalIterationId: "iteration-1",
        evalExecutionAttemptId: "attempt-1",
        evalRunId: "run-1",
        evalHostConfigId: "host-config-1",
        evalRequireResume: true,
        harnessSandboxBinding: {
          sandboxRowId: "sandbox-row-1",
          sandboxId: "sandbox-1",
        },
        persistMode: "caller",
        runtimeSecrets: [],
        onEngineError,
        onConversationComplete: vi.fn(),
      } as RunAssistantTurnOptions,
      "none",
    );
    expect(onEngineError).toHaveBeenCalledWith(
      expect.objectContaining({
        message: "Eval follow-up cannot restore its harness checkpoint.",
      }),
    );
    expect(harnessState.createSession).not.toHaveBeenCalled();
  });

  it("restores the native SDK session and gives only the current prompt to the adapter", async () => {
    harnessState.nativeAgentEnabled = true;
    const nativeHarness = nativeHarnessAdapter();
    harnessState.nativeHarness = nativeHarness;
    harnessState.nativeSandboxProvider = nativeSandboxProvider();
    const capturedCommits: unknown[] = [];
    const onEngineError = vi.fn();

    const evalOptions = {
      ...options(),
      sourceType: "eval",
      evalIterationId: "iteration-1",
      evalExecutionAttemptId: "attempt-1",
      evalRunId: "run-1",
      evalHostConfigId: "host-config-1",
      evalRequireResume: false,
      harnessSandboxBinding: {
        sandboxRowId: "sandbox-row-1",
        sandboxId: "sandbox-1",
      },
      persistMode: "caller",
      runtimeSecrets: [],
      onConversationComplete: vi.fn(
        async (_history: unknown, _trace: unknown, checkpoint?: unknown) => {
          capturedCommits.push(checkpoint);
        },
      ),
      onEngineError,
    };
    await runHarnessTurn(
      {
        ...evalOptions,
        messages: [{ role: "user", content: "first prompt" }],
      } as RunAssistantTurnOptions,
      "none",
    );
    expect(onEngineError).not.toHaveBeenCalled();
    const checkpoint = capturedCommits[0];
    if (!isEvalCheckpoint(checkpoint)) {
      throw new Error(
        "Eval native session checkpoint was not returned to its caller.",
      );
    }
    expect(checkpoint.resumeState).toMatchObject({
      type: "resume-session",
      data: {
        claudeSessionId: "claude-1",
        opaqueToolResult: "prior tool receipt",
        bridge: BRIDGE,
      },
    });
    expect(releaseHarnessSessionState).not.toHaveBeenCalled();

    harnessState.claimedState = {
      harnessSessionId: checkpoint.harnessSessionId,
      computerId: checkpoint.computerId,
      resumeState: checkpoint.resumeState,
    };
    await runHarnessTurn(
      {
        ...evalOptions,
        evalRequireResume: true,
        messages: [{ role: "user", content: "second prompt" }],
      } as RunAssistantTurnOptions,
      "none",
    );

    expect(nativeHarness.doStart).toHaveBeenCalledTimes(2);
    expect(harnessState.nativeStarts[1]?.sessionId).toBe(
      checkpoint.harnessSessionId,
    );
    expect(harnessState.nativeStarts[1]?.resumeFrom).toMatchObject({
      type: "resume-session",
      harnessId: "claude-code",
      data: {
        claudeSessionId: "claude-1",
        opaqueToolResult: "prior tool receipt",
        bridge: BRIDGE,
      },
    });
    expect(JSON.stringify(harnessState.nativePrompts[1])).toContain(
      "second prompt",
    );
    expect(JSON.stringify(harnessState.nativePrompts[1])).not.toContain(
      "prior tool receipt",
    );
    expect(releaseHarnessSessionState).not.toHaveBeenCalled();

    const invalidCheckpoint = capturedCommits[1];
    if (!isEvalCheckpoint(invalidCheckpoint)) {
      throw new Error("Second Eval turn did not return its native checkpoint.");
    }
    harnessState.claimedState = {
      harnessSessionId: invalidCheckpoint.harnessSessionId,
      computerId: invalidCheckpoint.computerId,
      resumeState: {
        type: "resume-session",
        harnessId: "claude-code",
        specificationVersion: "harness-v1",
        data: { claudeSessionId: "claude-1", opaqueToolResult: 42 },
      },
    };
    const invalidResumeError = vi.fn();
    await runHarnessTurn(
      {
        ...evalOptions,
        evalRequireResume: true,
        messages: [{ role: "user", content: "invalid resume prompt" }],
        onEngineError: invalidResumeError,
      } as RunAssistantTurnOptions,
      "none",
    );
    expect(invalidResumeError).toHaveBeenCalledWith(
      expect.objectContaining({
        message: "Eval follow-up cannot restore its native harness checkpoint.",
      }),
    );
    expect(nativeHarness.doStart).toHaveBeenCalledTimes(2);
    expect(harnessState.createSession).not.toHaveBeenCalled();
    const claims = vi.mocked(claimHarnessSessionState).mock.calls;
    expect(claims.at(-1)?.[0].runtimeFingerprint).toBe(
      claims[0]?.[0].runtimeFingerprint,
    );
    expect(claims.at(-1)?.[0].skillsHash).toBe(claims[0]?.[0].skillsHash);
    expect(claims.at(-1)?.[0].owner).toMatchObject({
      evalIterationId: "iteration-1",
      evalExecutionAttemptId: "attempt-1",
      evalHostConfigId: "host-config-1",
      evalSandboxId: "sandbox-1",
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

  it("uses the direct relay and fresh model connections for hosted Codex Playground approvals", async () => {
    harnessState.harnessId = "codex";
    const result = await runHarnessTurn(hostedTurnOptions({
      harness: "codex",
      modelId: "openai/gpt-5-nano",
      provider: "openai",
      requireToolApproval: true,
    }), "ui");
    expect(await readHostedResponse(result)).not.toContain('"type":"error"');

    expect(buildBrokerDummyAuth).toHaveBeenLastCalledWith("codex", "https://broker.example", true);
    expect(vi.mocked(getHarnessAdapter).mock.results.at(-1)?.value.createHarness).toHaveBeenCalledWith(
      expect.objectContaining({ auth: expect.objectContaining({ MCPJAM_CODEX_DIRECT_HOST_TOOLS: "1" }) }),
    );
  });

  it.skipIf(!process.env.MCPJAM_CODEX_BIN).each([
    { acknowledged: true, disconnected: true },
    { acknowledged: false, disconnected: true },
    { acknowledged: false, disconnected: false },
  ])(
    "keeps the native Codex bridge after a form checkpoint ($acknowledged, $disconnected)", async ({ acknowledged, disconnected }) => {
    const codexBin = process.env.MCPJAM_CODEX_BIN;
    if (!codexBin) throw new Error("Missing pinned Codex executable");
    const dir = await mkdtemp(join(tmpdir(), "hosted-codex-api-form-"));
    const native = await startHostFormSandbox(dir, codexBin);
    try {
      harnessState.harnessId = "codex";
      harnessState.nativeAgentEnabled = true;
      harnessState.nativeCodex = native;
      harnessState.nativeSandboxProvider = native.provider;
      const pending = [{
        key: "form", mode: "form" as const, message: "Choose a value",
        requestedSchema: { type: "object", properties: { value: { type: "string" } }, required: ["value"] },
      }];
      const signal = new MrtrSuspendedSignal("continuation-1", 0, "operation-1", pending);
      const initialExecute = vi.fn(async () => { throw signal; });
      const replacementExecute = vi.fn();
      const manager = new MCPClientManager();
      vi.spyOn(manager, "getServerConfig").mockReturnValue({ url: "https://fixture.test/mcp" });
      vi.spyOn(manager, "getToolsForAiSdk").mockResolvedValue({
        echo: {
          inputSchema: z.object({ value: z.string() }),
          needsApproval: true,
          execute: initialExecute,
        },
      });
      const onEngineError = vi.fn();
      const turn = hostedTurnOptions({
        harness: "codex", modelId: "openai/gpt-5-nano", provider: "openai",
        selectedServers: ["server"], mcpClientManager: manager,
        requireToolApproval: true, onEngineError,
        harnessSandboxBinding: { sandboxRowId: "sandbox-row-1", sandboxId: "sandbox-1" },
        persistMode: "caller",
      });
      const identity = {
        turnId: "public-turn", executionOwnerToken: "lease-owner",
        hostConfigId: "frozen-host", resumeRequestJson: "{}",
      };
      const claim = vi.mocked(claimHarnessSessionState);
      claim.mockResolvedValueOnce({ ok: true, laneId: "lane", stateVersion: 0, state: null, fingerprintChanged: false });
      const commit = vi.mocked(commitHarnessSessionState);
      await runHarnessTurn({
        ...turn, harnessApiApproval: { ...identity, resuming: false },
      }, "none");
      expect(onEngineError, native.diagnostics()).not.toHaveBeenCalled();
      expect(native.spawns()).toBe(1);
      const nativePid = await native.nativePid();
      const [bridgePort] = native.resolvedPorts;
      expect(bridgePort).toBeGreaterThan(0);
      const approval = commit.mock.lastCall?.[0];
      const pendingApproval = approval?.guardedApprovalIds?.[0];
      if (!approval || !pendingApproval) throw new Error("Missing saved native approval");
      const approvalState = z.object({
        pendingToolApprovals: z.array(z.object({ approvalId: z.string(), toolCallId: z.string() })),
      }).parse(approval.resumeState);
      const approvedCall = approvalState.pendingToolApprovals.find(({ approvalId }) => approvalId === pendingApproval);
      if (!approvedCall) throw new Error("Missing the approved call binding");
      expect(initialExecute).not.toHaveBeenCalled();
      claim.mockResolvedValueOnce({
        ok: true, laneId: "lane", stateVersion: 1, fingerprintChanged: false,
        state: {
          harnessSessionId: approval.harnessSessionId, computerId: approval.computerId,
          resumeState: approval.resumeState, awaitingApproval: true,
        },
      });
      harnessState.approvalContinuations = [{ approvalId: pendingApproval, approved: true }];
      const capture = vi.fn(() => [{
        continuationId: signal.continuationId, signal,
        event: {
          kind: "input_required" as const, version: 1 as const, continuationId: signal.continuationId,
          serverId: "server", method: "tools/call" as const, round: 0,
          inputRequests: pending, expiresAt: Date.now() + 60_000,
        },
      }]);
      const revoke = vi.mocked(revokeHarnessModelBroker);
      revoke.mockClear();
      const requestAbort = new AbortController();
      commit.mockImplementationOnce(async (args) => {
        if (disconnected) requestAbort.abort();
        expect(args.signal?.aborted).toBe(false);
        if (!acknowledged) throw new ApiFormCommitUnconfirmedError();
        return true;
      });
      await runHarnessTurn({
        ...turn, harnessApiApproval: { ...identity, resuming: true },
        abortSignal: requestAbort.signal,
        messages: [
          ...turn.messages,
          { role: "assistant", content: [{ type: "tool-approval-request", ...approvedCall }] },
          { role: "tool", content: [{ type: "tool-approval-response", approvalId: pendingApproval, approved: true }] },
        ],
        harnessApiInput: {
          ...identity, hostId: "host",
          capture,
        },
      }, "none");
      if (!acknowledged) {
        expect(onEngineError, native.diagnostics()).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({
            code: ApiFormCommitUnconfirmedError.code,
            message: new ApiFormCommitUnconfirmedError().message,
          }),
        );
        onEngineError.mockClear();
      } else {
        expect(onEngineError, native.diagnostics()).not.toHaveBeenCalled();
      }
      expect(initialExecute).toHaveBeenCalledTimes(1);
      expect(capture).toHaveBeenCalledOnce();
      const saved = commit.mock.lastCall?.[0];
      if (!saved?.apiInputPause) throw new Error("No public form checkpoint was committed");
      expect(commit).toHaveBeenCalledTimes(2);
      const formCommitOrder = commit.mock.invocationCallOrder[1];
      expect(capture.mock.invocationCallOrder[0]).toBeLessThan(formCommitOrder);
      expect(revoke).toHaveBeenCalledOnce();
      expect(formCommitOrder).toBeLessThan(revoke.mock.invocationCallOrder[0]);
      expect(saved.apiInputPause).toMatchObject({
        continuationId: "continuation-1", operationId: "operation-1",
        serverId: "server", pendingInputRequests: pending,
      });
      expect(saved.resumeState).toMatchObject({
        mcpjamApiInputOperation: { continuationId: "continuation-1", operationId: "operation-1" },
        pendingToolResults: [expect.objectContaining({
          toolCallId: saved.apiInputPause.toolCallId,
          toolName: saved.apiInputPause.toolName,
          input: JSON.stringify({ value: "request" }),
        })],
      });
      expect(native.spawns()).toBe(1);
      expect(await native.nativePid()).toBe(nativePid);
      expect(native.resolvedPorts.slice(1)).toEqual([bridgePort]);
      expect(native.teardown).toEqual([]);
      claim.mockResolvedValueOnce({
        ok: true, laneId: "lane", stateVersion: 2, fingerprintChanged: false,
        state: {
          harnessSessionId: saved.harnessSessionId, computerId: saved.computerId,
          resumeState: JSON.parse(JSON.stringify(saved.resumeState)), awaitingApproval: false,
        },
      });
      harnessState.approvalContinuations = [];
      vi.mocked(manager.getToolsForAiSdk).mockResolvedValue({
        echo: { inputSchema: z.object({ value: z.string() }), execute: replacementExecute },
      });
      const result = await runHarnessTurn({
        ...turn, harnessApiInputResume: {
          turnId: identity.turnId, executionOwnerToken: identity.executionOwnerToken,
          serverId: saved.apiInputPause.serverId, toolCallId: saved.apiInputPause.toolCallId,
          toolName: saved.apiInputPause.toolName, input: { value: "request" },
          result: { content: [{ type: "text", text: "original operation complete" }] },
        },
      }, "none");
      expect(onEngineError, native.diagnostics()).not.toHaveBeenCalled();
      expect(replacementExecute).not.toHaveBeenCalled();
      expect(native.spawns()).toBe(1);
      expect(native.resolvedPorts.slice(1)).toEqual([bridgePort, bridgePort]);
      expect(JSON.stringify(result.messageHistory)).toContain("Original operation complete.");
      const matchingResults = native.model.requests.flatMap(({ body }) => body?.input ?? [])
        .filter((input) => JSON.stringify(input).includes("original operation complete"));
      expect(matchingResults).toEqual([expect.objectContaining({
        type: "function_call_output",
        call_id: "call_fake_1_0",
      })]);
    } finally {
      await native.close();
      await rm(dir, { recursive: true, force: true });
    }
  }, 20_000);

  it.skipIf(!process.env.MCPJAM_CODEX_BIN)(
    "pauses a second distinct form tool after delivering the first result to native Codex",
    async () => {
      const codexBin = process.env.MCPJAM_CODEX_BIN;
      if (!codexBin) throw new Error("Missing pinned Codex executable");
      const dir = await mkdtemp(join(tmpdir(), "hosted-codex-sequential-forms-"));
      const native = await startHostFormSandbox(dir, codexBin, [
        { functionCalls: [{
          name: "server__second", namespace: "mcp__mcpjam", arguments: { value: "next" },
        }] },
        { text: "Both operations complete." },
      ]);
      try {
        harnessState.harnessId = "codex";
        harnessState.nativeAgentEnabled = true;
        harnessState.nativeCodex = native;
        harnessState.nativeSandboxProvider = native.provider;
        const form = [{
          key: "form", mode: "form" as const, message: "Choose a value",
          requestedSchema: { type: "object", properties: { value: { type: "string" } }, required: ["value"] },
        }];
        const first = new MrtrSuspendedSignal("continuation-a", 1, "operation-a", form);
        const second = new MrtrSuspendedSignal("continuation-b", 1, "operation-b", form);
        const executeFirst = vi.fn(async () => { throw first; });
        const executeSecond = vi.fn(async () => { throw second; });
        const manager = new MCPClientManager();
        vi.spyOn(manager, "getServerConfig").mockReturnValue({ url: "https://fixture.test/mcp" });
        vi.spyOn(manager, "getToolsForAiSdk").mockResolvedValue({
          echo: { inputSchema: z.object({ value: z.string() }), execute: executeFirst },
          second: { inputSchema: z.object({ value: z.string() }), execute: executeSecond },
        });
        const onEngineError = vi.fn();
        const turn = hostedTurnOptions({
          harness: "codex", modelId: "openai/gpt-5-nano", provider: "openai",
          selectedServers: ["server"], mcpClientManager: manager, onEngineError,
          harnessSandboxBinding: { sandboxRowId: "sandbox-row-1", sandboxId: "sandbox-1" },
          persistMode: "caller",
        });
        const identity = {
          turnId: "public-turn", hostId: "host", hostConfigId: "frozen-host", resumeRequestJson: "{}",
        };
        const claim = vi.mocked(claimHarnessSessionState);
        const commit = vi.mocked(commitHarnessSessionState);
        claim.mockResolvedValueOnce({
          ok: true, laneId: "lane", stateVersion: 0, state: null, fingerprintChanged: false,
        });
        const capture = (signal: MrtrSuspendedSignal) => () => [{
          continuationId: signal.continuationId, signal,
          event: {
            kind: "input_required" as const, version: 1 as const, continuationId: signal.continuationId,
            serverId: "server", method: "tools/call" as const, round: 1,
            inputRequests: form, expiresAt: Date.now() + 60_000,
          },
        }];
        await runHarnessTurn({
          ...turn,
          harnessApiInput: { ...identity, executionOwnerToken: "lease-0", capture: capture(first) },
        }, "none");
        const resume = (owner: string, stateVersion: number, value: string) => {
          const saved = commit.mock.lastCall?.[0];
          if (!saved?.apiInputPause) throw new Error("Missing saved form");
          claim.mockResolvedValueOnce({
            ok: true, laneId: "lane", stateVersion, fingerprintChanged: false,
            state: {
              harnessSessionId: saved.harnessSessionId, computerId: saved.computerId,
              resumeState: saved.resumeState, awaitingApproval: false,
            },
          });
          const { toolCallId, toolName, serverId } = saved.apiInputPause;
          return {
            turnId: identity.turnId, executionOwnerToken: owner, serverId,
            toolCallId, toolName, input: { value },
            result: { content: [{ type: "text", text: `Saved ${value} result` }] },
          };
        };
        expect(commit.mock.lastCall?.[0].apiInputPause).toMatchObject({
          continuationId: first.continuationId, operationId: "operation-a",
        });
        const resumeA = resume("lease-1", 1, "request");
        await runHarnessTurn({
          ...turn, harnessApiInputResume: resumeA,
          harnessApiInput: { ...identity, executionOwnerToken: "lease-1", capture: capture(second) },
        }, "none");
        const pauseB = commit.mock.lastCall?.[0].apiInputPause;
        expect(pauseB).toMatchObject({
          continuationId: second.continuationId, operationId: "operation-b",
          toolName: "mcp__server__second", executionOwnerToken: "lease-1",
        });
        const resumeB = resume("lease-2", 2, "next");
        expect(resumeB.toolCallId).not.toBe(resumeA.toolCallId);
        const result = await runHarnessTurn({ ...turn, harnessApiInputResume: resumeB }, "none");
        expect(onEngineError, native.diagnostics()).not.toHaveBeenCalled();
        expect(result.messageHistory).toEqual(expect.arrayContaining([
          expect.objectContaining({ role: "assistant" }),
        ]));
        expect(JSON.stringify(result.messageHistory)).toContain("Both operations complete.");
        expect(executeFirst).toHaveBeenCalledOnce();
        expect(executeSecond).toHaveBeenCalledOnce();
        expect(native.spawns()).toBe(1);
      } finally {
        await native.close();
        await rm(dir, { recursive: true, force: true });
      }
    },
    20_000,
  );

  it.each(["codex", "opencode"] as const)("delivers a completed %s host-call result through the runner without replay", async (harness) => {
    const paused = {
      type: "continue-turn",
      harnessId: harness,
      specificationVersion: "harness-v1",
      data: { threadId: "thread-1", bridge: BRIDGE },
      mcpjamApiInputOperation: {
        continuationId: "continuation-1",
        operationId: "operation-1",
        serverId: "server",
      },
      pendingToolResults: [{
        toolCallId: "host-call-1",
        toolName: "mcp__server__echo",
        input: { value: "request" },
      }],
      pendingToolApprovals: [{ approvalId: "approval-1" }],
    };
    const completedResult = {
      content: [{ type: "text", text: "original operation complete" }],
      _meta: { private: "keep out of the model" },
    };
    const projectedResult = { content: completedResult.content };
    const toolResultContinuations = [{
      type: "tool-result" as const,
      toolCallId: "host-call-1",
      toolName: "mcp__server__echo",
      output: { type: "json" as const, value: projectedResult },
    }];
    let resolveOriginalToolResult!: (value: unknown) => void;
    const originalToolResult = new Promise<unknown>((resolve) => {
      resolveOriginalToolResult = resolve;
    });
    harnessState.harnessId = harness;
    harnessState.expectToolResultContinuation = true;
    harnessState.resolveOriginalToolResult = resolveOriginalToolResult;
    harnessState.claimedState = {
      harnessSessionId: "harness-session-0",
      computerId: "computer-1",
      awaitingApproval: false,
      resumeState: paused,
    };

    const result = await runHarnessTurn({
      ...options(),
      harness,
      selectedServers: ["server"],
      mcpClientManager: {
        getServerConfig: vi.fn(() => ({ url: "https://server.test/mcp" })),
        getAllToolAnnotations: vi.fn(() => ({})),
        getToolsForAiSdk: vi.fn(async () => ({
          echo: {
            execute: harnessState.replacementExecutor,
            toModelOutput: () => ({ type: "json", value: projectedResult }),
          },
        })),
      },
      harnessApiInputResume: {
        turnId: "api-turn",
        executionOwnerToken: "owner-token",
        serverId: "server",
        toolCallId: "host-call-1",
        toolName: "mcp__server__echo",
        input: { value: "request" },
        result: completedResult,
      },
    } as any, "ui");
    const stream = await result.response!.text();
    expect(harnessState.streamCalls[0], stream).toMatchObject({ toolResultContinuations });
    expect(await originalToolResult).toEqual(projectedResult);
    expect(harnessState.replacementExecutor).not.toHaveBeenCalled();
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
      createHarnessScopeStepUpContinuation: create, managedScopeStepUp: true,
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

  it("sends only the new prompt to the fresh vendor session after a settled OAuth operation", async () => {
    vi.mocked(claimHarnessSessionState).mockResolvedValueOnce({
      ok: true, state: null, stateVersion: 2, fingerprintChanged: false,
      supportsScopeStepUpHandoff: true, scopeStepUpHandoff: { toolCallId: "orders-1" },
    });
    const result = await runHarnessTurn(hostedTurnOptions({
      managedScopeStepUp: true,
      messages: [
        { role: "user", content: "Earlier private instruction" },
        { role: "assistant", content: "Earlier private reply" },
        { role: "user", content: "New explicit question" },
      ],
    }), "ui");
    await readHostedResponse(result);
    expect(harnessState.createSession).toHaveBeenCalledWith(undefined);
    expect(harnessState.streamCalls).toEqual([expect.objectContaining({
      messages: [{ role: "user", content: "New explicit question" }],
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
    vi.mocked(markHarnessTurnResultUnknown)
      .mockRejectedValueOnce(new Error("temporary marker failure"))
      .mockResolvedValueOnce(undefined);
    const result = await runHarnessTurn({
      ...options(),
      harnessStartupRequestId: "request-abort",
      abortSignal: abort.signal,
    } as any, "ui");
    await result.response!.text();

    const claim = vi.mocked(claimHarnessSessionState).mock.calls[0]?.[0];
    if (!claim) throw new Error("Expected a harness session claim");
    expect(markHarnessTurnResultUnknown).toHaveBeenCalledTimes(2);
    expect(markHarnessTurnResultUnknown).toHaveBeenNthCalledWith(1, expect.objectContaining({
      leaseId: claim.leaseId,
      requestId: "request-abort",
    }));
    expect(markHarnessTurnResultUnknown).toHaveBeenNthCalledWith(2, expect.objectContaining({
      leaseId: claim.leaseId,
      requestId: "request-abort",
    }));
    expect(vi.mocked(markHarnessTurnResultUnknown).mock.calls.map(([marker]) => ({
      owner: marker.owner,
      leaseId: marker.leaseId,
      requestId: marker.requestId,
    }))).toEqual([
      { owner: claim.owner, leaseId: claim.leaseId, requestId: "request-abort" },
      { owner: claim.owner, leaseId: claim.leaseId, requestId: "request-abort" },
    ]);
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

  it.each(["interrupted", "error"] as const)(
    "returns the observed inline Swarm trace when the stream ends with %s",
    async (finishReason) => {
      const abort = new AbortController();
      harnessState.streamParts = [
        { type: "tool-call", toolCallId: "read-call", toolName: "read", input: {} },
        { type: "tool-result", toolCallId: "read-call", toolName: "read", result: "observed" },
      ];
      let parts = 0;
      harnessState.afterPart = () => {
        if (++parts !== 2) return;
        if (finishReason === "error") throw new Error("Stream ended mid-turn");
        abort.abort(new DOMException("Turn deadline exceeded", "TimeoutError"));
      };
      const onConversationComplete = vi.fn();
      const result = await runHarnessTurn({
        ...options(),
        tools: {},
        mcpClientManager: new MCPClientManager(),
        sourceType: "swarm",
        harness: "claude-code",
        journeyRunId: "journey-1",
        hostId: "host-1",
        abortSignal: abort.signal,
        onConversationComplete,
      }, "none");
      expect(result.turnResult?.state).toBe(
        finishReason === "error" ? "failed" : "cancelled",
      );
      expect(result.turnTrace).toMatchObject({
        finishReason,
        spans: expect.arrayContaining([
          expect.objectContaining({
            toolCallId: "read-call",
            status: "ok",
            messageStartIndex: 2,
            messageEndIndex: 2,
          }),
        ]),
      });
      expect(result.messageHistory.at(-1)).toMatchObject({
        role: "tool",
        content: [expect.objectContaining({ toolCallId: "read-call" })],
      });
      expect(onConversationComplete).not.toHaveBeenCalled();
      expect(harnessState.streamCalls).toHaveLength(1);
    },
  );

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

  it.each([true, false])("reports a failed checkpoint even when the transcript saves (wrote=%s)", async (wrote) => {
    harnessState.detach.mockRejectedValueOnce(new Error("Could not save the native checkpoint"));
    harnessState.streamParts = [
      ...(wrote ? [
        { type: "tool-call", toolCallId: "write-1", toolName: "write", input: {} },
        { type: "tool-result", toolCallId: "write-1", toolName: "write", output: "committed" },
      ] : []),
      { type: "text-delta", delta: "Done" },
      { type: "finish", finishReason: "stop" },
    ];
    const save = vi.fn<HarnessTurnCompletion>(async () => ({ outcome: "saved", version: 1 }));
    const onEngineError = vi.fn();
    const result = await runHarnessTurn(hostedTurnOptions({ onConversationComplete: save, onEngineError }), "none");
    expect(onEngineError).toHaveBeenCalledOnce();
    expect(result.turnResult).toEqual({ state: "failed", dispatch: wrote ? "confirmed" : "not-started" });
    expect(save).toHaveBeenCalledExactlyOnceWith(
      expect.any(Array), expect.objectContaining({ finishReason: "error" }), undefined, result.turnResult,
    );
    const claim = firstHarnessClaim();
    if (wrote) {
      expect(markHarnessTurnResultUnknown).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        owner: claim.owner, leaseId: claim.leaseId, requestId: claim.requestId,
      }));
      expect(releaseHarnessSessionState).not.toHaveBeenCalled();
    } else {
      expect(markHarnessTurnResultUnknown).not.toHaveBeenCalled();
      expect(releaseHarnessSessionState).toHaveBeenCalledOnce();
    }
  });

  it("retains the lease when a settled write result cannot be checkpointed", async () => {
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
    > = async () => ({ outcome: "failed", failureKind: "timeout" });
    const onConversationComplete = vi.fn(completion);

    const result = await runHarnessTurn(hostedTurnOptions({ onConversationComplete }), "ui");
    await readHostedResponse(result);

    expect(onConversationComplete).toHaveBeenCalled();
    expect(vi.mocked(releaseHarnessSessionState)).not.toHaveBeenCalled();
  });

  it("marks a completed tool call after an unsuccessful hosted retry window", async () => {
    vi.useFakeTimers();
    harnessState.streamParts = [
      { type: "tool-call", toolCallId: "write-call", toolName: "write", input: { path: "/workspace/readme.md" } },
      {
        type: "tool-result",
        toolCallId: "write-call",
        toolName: "write",
        result: { content: [{ type: "text", text: "committed" }] },
      },
      { type: "text-delta", delta: "The write completed." },
      { type: "finish", finishReason: "stop" },
    ];
    const requestId = "request-hosted";
    let persistedTurnId: string | undefined;
    const completion: HarnessTurnCompletion = async (_messages, trace) => {
      persistedTurnId = trace.turnId;
      return {
        outcome: "failed" as const,
        failureKind: "timeout" as const,
        retryHandle: `${HOSTED_PERSIST_RETRY_PREFIX}ticket-1`,
        retryProjectId: "project-1",
      };
    };
    const onConversationComplete = vi.fn(completion);
    const onToolCall = vi.fn();
    const onToolResult = vi.fn();
    try {
      const result = await runHarnessTurn(hostedTurnOptions({
        harnessStartupRequestId: requestId,
        onConversationComplete,
        onToolCall,
        onToolResult,
      }), "ui");
      await readHostedResponse(result);
      expect(onConversationComplete).toHaveBeenCalledOnce();
      expect(onToolCall).toHaveBeenCalledWith(expect.objectContaining({ toolCallId: "write-call" }));
      expect(onToolResult).toHaveBeenCalledWith(expect.objectContaining({ toolCallId: "write-call", isError: false }));
      const turnId = persistedTurnId;
      if (!turnId) throw new Error("Expected a persisted turn ID");
      expect(turnId).not.toBe(requestId);
      const claim = firstHarnessClaim();
      expect(markHarnessTurnResultUnknown).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(COMPLETED_TURN_RETRY_TTL_MS - 1);
      expect(markHarnessTurnResultUnknown).not.toHaveBeenCalled();
      expect(releaseHarnessSessionState).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(markHarnessTurnResultUnknown).toHaveBeenCalledTimes(1);
      expect(markHarnessTurnResultUnknown).toHaveBeenCalledWith(expect.objectContaining({
        leaseId: claim.leaseId,
        requestId,
      }));
      expect(releaseHarnessSessionState).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([true, false])("binds a hosted retry lease only for a settled Stop (settled=%s)", async (settled) => {
    const abort = new AbortController();
    vi.mocked(claimHarnessSessionState).mockResolvedValueOnce({
      ok: true, leaseId: "lease-1", laneId: "stop-lane",
      stateVersion: 1, state: null, fingerprintChanged: false,
    });
    harnessState.streamParts = [
      { type: "tool-call", toolCallId: "write-call", toolName: "write", input: {} },
      ...(settled ? [{
        type: "tool-result", toolCallId: "write-call", toolName: "write",
        result: { content: [{ type: "text", text: "committed" }] },
      }] : []),
      { type: "text-delta", delta: "I saw the tool." },
    ];
    let remaining = harnessState.streamParts.length;
    harnessState.afterPart = () => { if (--remaining === 0) abort.abort(); };
    const onConversationComplete = vi.fn<HarnessTurnCompletion>(async () => ({
      outcome: "failed", failureKind: "http_error", status: 401,
      retryHandle: `${HOSTED_PERSIST_RETRY_PREFIX}ticket-1`,
    }));
    const result = await runHarnessTurn(hostedTurnOptions({
      abortSignal: abort.signal, harnessStartupRequestId: "stopped-write",
      onConversationComplete,
    }), "ui");
    await readHostedResponse(result);
    expect(onConversationComplete).toHaveBeenCalledOnce();
    const [ , trace, , , binding] = onConversationComplete.mock.calls[0]!;
    expect(trace).toMatchObject({ turnId: "stopped-write", finishReason: "interrupted" });
    expect(binding).toEqual(settled ? { laneId: "stop-lane", leaseId: firstHarnessClaim().leaseId } : undefined);
  });

});
