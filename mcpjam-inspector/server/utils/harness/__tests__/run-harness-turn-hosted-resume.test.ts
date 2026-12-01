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
import type { ModelMessage } from "@ai-sdk/provider-utils";
import { z } from "zod/v4";
import type { RunAssistantTurnOptions } from "../../assistant-turn.js";
import {
  claimHarnessSessionState,
  releaseHarnessSessionState,
} from "../harness-session-state.js";

const harnessState = vi.hoisted(() => ({
  streamParts: [] as Array<Record<string, unknown> & { type?: string }>,
  afterPart: undefined as (() => void) | undefined,
  finalText: "",
  claimedState: null as unknown,
  approvalContinuations: [] as unknown[],
  streamCalls: [] as unknown[],
  nativeAgentEnabled: false,
  nativeHarness: undefined as unknown,
  nativeSandboxProvider: undefined as unknown,
  nativeStarts: [] as Array<{ sessionId: string; resumeFrom?: unknown }>,
  nativePrompts: [] as unknown[],
  createSession: vi.fn(async (_opts?: unknown) => ({
    sessionId: "harness-session-0",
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
      return Promise.resolve({
        fullStream: (async function* () {
          for (const part of harnessState.streamParts) {
            yield part;
            harnessState.afterPart?.();
          }
      })(),
      text: Promise.resolve(harnessState.finalText),
      });
    }

    continueStream(
      options: Parameters<
        typeof actual.HarnessAgent.prototype.continueStream
      >[0],
    ) {
      return this.delegate
        ? this.delegate.continueStream(options)
        : this.fakeStream(options);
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
    skills: { writeFolder: ".claude/skills", readFolders: [".claude/skills"] },
    mcpDelivery: "mcpjam",
    supportsModel: vi.fn(() => true),
    createHarness: vi.fn(
      () => harnessState.nativeHarness ?? { harnessId: "claude-code" },
    ),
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

import { runHarnessTurn } from "../run-harness-turn";
import {
  claimHarnessSessionState,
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
  const lifecycleStateSchema = z.object({ claudeSessionId: z.string(), opaqueToolResult: z.string() });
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
            data: { claudeSessionId: "claude-1", opaqueToolResult: "prior tool receipt" },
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
    vi.mocked(releaseHarnessSessionState).mockClear();
    harnessState.createSession.mockClear();
    vi.mocked(claimHarnessSessionState).mockClear();
    vi.mocked(releaseHarnessSessionState).mockClear();
    snapshotSave.run.mockReset();
    snapshotSave.saver.mockReset().mockImplementation(() => snapshotSave.run);
    harnessState.streamCalls = [];
    harnessState.nativeAgentEnabled = false;
    harnessState.nativeHarness = undefined;
    harnessState.nativeSandboxProvider = undefined;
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
    harnessState.afterPart = undefined;
    harnessState.nativeAgentEnabled = false;
    harnessState.nativeHarness = undefined;
    harnessState.nativeSandboxProvider = undefined;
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
      data: { claudeSessionId: "claude-1", opaqueToolResult: "prior tool receipt" },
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
      data: { claudeSessionId: "claude-1", opaqueToolResult: "prior tool receipt" },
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
