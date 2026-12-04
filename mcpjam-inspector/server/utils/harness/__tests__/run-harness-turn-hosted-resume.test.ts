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

const harnessState = vi.hoisted(() => ({
  streamParts: [] as Array<Record<string, unknown> & { type?: string }>,
  finalText: "",
  claimedState: null as unknown,
  approvalContinuations: [] as unknown[],
  streamCalls: [] as unknown[],
  harnessId: "claude-code",
  expectToolResultContinuation: false,
  resolveOriginalToolResult: null as null | ((value: unknown) => void),
  replacementExecutor: vi.fn(),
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

vi.mock("@ai-sdk/harness/agent", () => ({
  HarnessAgent: class {
    createSession = harnessState.createSession;
    stream = vi.fn(async (opts: unknown) => (harnessState.streamCalls.push(opts), {
      fullStream: (async function* () {
        for (const part of harnessState.streamParts) {
          yield part;
        }
      })(),
      text: Promise.resolve(harnessState.finalText),
    }));
    continueStream = vi.fn(async (opts: unknown) => {
      harnessState.streamCalls.push(opts);
      if (harnessState.expectToolResultContinuation) {
        const continuation = (
          opts as { toolResultContinuations?: Array<{ output: { value: unknown } }> }
        ).toolResultContinuations?.[0];
        if (continuation) harnessState.resolveOriginalToolResult?.(continuation.output.value);
        else harnessState.replacementExecutor();
      }
      return {
        fullStream: (async function* () {
          for (const part of harnessState.streamParts) yield part;
        })(),
        text: Promise.resolve(harnessState.finalText),
      };
    });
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
    id: harnessState.harnessId,
    displayName: "Claude Code",
    defaultPermissionMode: "allow-all",
    supportsSkills: false,
    mcpDelivery: "mcpjam",
    supportsModel: vi.fn(() => true),
    createHarness: vi.fn(() => ({ harnessId: harnessState.harnessId })),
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
  };
});

import { runHarnessTurn } from "../run-harness-turn";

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
    harnessState.finalText = "Hi.";
    harnessState.createSession.mockClear();
    snapshotSave.run.mockReset();
    snapshotSave.saver.mockReset().mockImplementation(() => snapshotSave.run);
    harnessState.streamCalls = [];
    harnessState.harnessId = "claude-code";
    harnessState.expectToolResultContinuation = false;
    harnessState.resolveOriginalToolResult = null;
    harnessState.replacementExecutor.mockReset();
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

  it("delivers a completed Codex host-call result through the runner without replay", async () => {
    const paused = {
      type: "continue-turn",
      harnessId: "codex",
      specificationVersion: "harness-v1",
      data: { threadId: "thread-1", bridge: BRIDGE },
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
      input: { value: "request" },
      output: { type: "json" as const, value: projectedResult },
    }];
    let resolveOriginalToolResult!: (value: unknown) => void;
    const originalToolResult = new Promise<unknown>((resolve) => {
      resolveOriginalToolResult = resolve;
    });
    harnessState.harnessId = "codex";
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
      harness: "codex",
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
});
