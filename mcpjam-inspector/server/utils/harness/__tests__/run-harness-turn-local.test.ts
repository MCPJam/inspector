import { Hono } from "hono";
import { createHash } from "node:crypto";
import { MCPClientManager } from "@mcpjam/sdk";
import { refusedCallResult } from "@/shared/tool-approval";
import { withEvalNativeModelApprovals, withModelToolApprovals } from "../../../services/evals/model-tool-approvals.js";
import { startLocalHarnessMcpPlane } from "../local/mcp-plane.js";
import * as bearerAuth from "../../../middleware/bearer-auth.js";
import { persistChatSessionToConvex, type PersistedTurnTrace } from "../../chat-ingestion.js";
import { createStoppedTurnRecovery } from "../../../../client/src/lib/stopped-turn-persistence.js";
import { buildLiveEffectiveCapabilities } from "../../../services/environments/effective-capabilities";
import type { UIMessageChunk } from "ai";
import { generateKeyPair, SignJWT } from "jose";
import { verifyAuthKitToken } from "../../../services/authkit-jwt.js";
import { TurnAuthorizationRegistry } from "../../../services/turn-authorization.js";
import { RevokedSessionCache, setRevokedSessionCacheForTests } from "../../../services/revoked-session-cache.js";
import { completedTurnPersistence } from "../../../services/completed-turn-persistence.js";
const localProjection = vi.hoisted(() => vi.fn(async () => ({ tools: {}, keyToServerId: {}, toolRegistry: new Map() })));
vi.mock("../host-executed-mcp-tools.js", () => ({ projectSelectedMcpServersAsHostTools: localProjection }));
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("../local/pack-bootstrap.js", () => ({ withLocalRuntimeBootstrap: async (adapter: unknown) => adapter }));
// The registry is real; `endIfWaiting` records what a turn asks it to end.
const parkRegistry = vi.hoisted(() => ({
  endIfWaiting: vi.fn<typeof import("../local/approval-park.js").endParkIfWaiting>(),
  park: { sessionId: "local-session" },
}));
vi.mock("../local/approval-park.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../local/approval-park.js")>();
  parkRegistry.endIfWaiting.mockImplementation(actual.endParkIfWaiting);
  return { ...actual, endParkIfWaiting: parkRegistry.endIfWaiting };
});
import type { ModelMessage } from "@ai-sdk/provider-utils";

const harnessState = vi.hoisted(() => ({
  streamParts: [] as Array<Record<string, unknown> & { type?: string }>,
  afterPart: undefined as (() => void | Promise<void>) | undefined,
  finalText: "Done",
  stateExists: true,
  invokeSandboxCallback: false,
  supportsSkills: false,
  agentOptions: {} as any,
  createRuntime: vi.fn(() => ({ harnessId: "claude-code" })),
  streamError: null as Error | null,
  exitOnAbort: null as "throw" | "finish" | "close" | null,
  streamStarted: vi.fn(),
  beforeStream: undefined as (() => void) | undefined,
  observe: undefined as ((body: Buffer) => void) | undefined,
  holdAbort: null as Promise<void> | null,
  holdStream: null as Promise<void> | null,
  create: vi.fn(),
  continuations: [] as unknown[],
  teardown: vi.fn(async () => {}),
  discardState: vi.fn(async () => {}),
  liveApprovalRuntime: false,
  adapterOverrides: {} as Record<string, unknown>,
  park: vi.fn((_args: unknown): object | null => parkRegistry.park),
  parkTurn: vi.fn(async (_args: unknown): Promise<object | null> => parkRegistry.park),
  keptRuntime: false,
  /** What the preparation tells the turn's event about a kept runtime. */
  keptOutcome: undefined as string | undefined,
  unpark: vi.fn(() => {}),
  session: {
    sessionId: "session-1",
    stop: vi.fn(async () => ({})),
    detach: vi.fn(async () => ({
      type: "resume-session",
      harnessId: "claude-code",
      specificationVersion: "harness-v1",
      data: {
        claudeSessionId: "local-session",
        bridge: { sandboxId: "local-session" },
      },
    })),
    suspendTurn: vi.fn(async () => ({ type: "continue-turn" })),
    hasUnfinishedTurn: vi.fn(() => false),
    destroy: vi.fn(async () => {}),
  },
}));

vi.mock("@ai-sdk/harness/agent", () => ({
  HarnessAgent: class {
    constructor(options: any) { harnessState.agentOptions = options; }
    createSession = async (options: any) => {
      harnessState.create(options);
      harnessState.session.sessionId = options.sessionId;
      if (harnessState.invokeSandboxCallback) {
        await harnessState.agentOptions.onSandboxSession({
          session: { writeTextFile: vi.fn() }, sessionWorkDir: "/private/local/work/project",
        });
      }
      return harnessState.session;
    };
    continueStream = async () => this.stream();
    stream = vi.fn(async (options?: { abortSignal?: AbortSignal }) => {
      harnessState.beforeStream?.();
      return {
        fullStream: (async function* () {
          harnessState.streamStarted();
          if (harnessState.holdStream) await harnessState.holdStream;
          if (harnessState.exitOnAbort && options?.abortSignal) {
            const signal = options.abortSignal;
            yield { type: "text-delta", text: "Working" };
            if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
            if (harnessState.holdAbort) await harnessState.holdAbort;
            if (harnessState.exitOnAbort === "throw") throw new DOMException("Stopped", "AbortError");
            if (harnessState.exitOnAbort === "finish") yield { type: "finish", finishReason: "stop" };
            return;
          }
          if (harnessState.streamError) throw harnessState.streamError;
          for (const part of harnessState.streamParts) {
            yield part;
            await harnessState.afterPart?.();
          }
        })(),
        text: Promise.resolve(harnessState.finalText),
      };
    });
  },
  // WS3: no trailing tool-approval-response parts in these prompts.
  collectHarnessAgentToolApprovalContinuations: vi.fn(() => harnessState.continuations),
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
    supportsNativeToolApproval: true,
    supportsHostExecutedToolApproval: true,
    supportsMcpToolApproval: true,
    approvalPermissionMode: "allow-reads",
    supportsSkills: harnessState.supportsSkills,
    skills: HARNESS_SKILLS["claude-code"],
    mcpDelivery: "harness",
    mcpNativeDelivery: "session-config",
    supportsModel: vi.fn(() => true),
    liveApprovalRuntime: harnessState.liveApprovalRuntime,
    createHarness: harnessState.createRuntime,
    parseToolName: vi.fn((toolName: string) => ({ toolName })),
    ...harnessState.adapterOverrides,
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
  fetchRuntimeSkillFiles: vi.fn(async () => ({ ok: true, files: [] })),
  skillsFingerprint: vi.fn(() => "empty-skills"),
}));

vi.mock("../reconcile-skill-dirs.js", () => ({
  reconcileSkillDirs: vi.fn(async () => {}),
  appendManagedSkills: vi.fn(async () => {}),
}));

vi.mock("../harness-session-state.js", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("../harness-session-state.js")
  >();
  return {
    ...actual,
    claimHarnessSessionState: vi.fn(async () => ({
      ok: true,
      leaseId: "lease-1",
      stateVersion: 1,
      state: null,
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

import {
  runHarnessTurn,
} from "../run-harness-turn";
import { claimHarnessSessionState, commitHarnessSessionState, heartbeatHarnessSessionState, markHarnessTurnResultUnknown, releaseHarnessSessionState } from "../harness-session-state.js";
import { markServerVerifiedApproval } from "../../tool-approval-token.js";
import { prepareLocalHarnessTurn } from "../local/local-turn.js";
import { claimLocalTurnPark, describeParkedLocalSession, parkLocalTurn, resetApprovalParkForTests } from "../local/approval-park.js";
import { startHarnessModelBroker } from "../harness-model-broker.js";
import {
  reserveHarnessBox,
  renewHarnessBoxReservation,
} from "../harness-box-reservation.js";

vi.mock("../local/local-turn.js", () => ({
  prepareLocalHarnessTurn: vi.fn(async (args: { onKeptRuntime?: (outcome: string) => void }) => {
    if (harnessState.keptOutcome) args.onKeptRuntime?.(harnessState.keptOutcome);
    return {
      ok: true,
      prepared: {
        observeClaude: (observe: (body: Buffer) => void) => {
          harnessState.observe = observe;
        },
        plan: { runtime: { runtimeId: "runtime-1" } },
        timings: { localRuntimeVerifyMs: 0, localGatewayReadyMs: 0 },
        sandbox: {}, auth: {}, sandboxWorkDir: "project",
        homeDir: "/private/local/home",
        permissionMode: "allow-reads",
        sessionStateExists: harnessState.stateExists,
        teardown: harnessState.teardown,
        discardState: harnessState.discardState,
        park: harnessState.park,
        parkTurn: harnessState.parkTurn,
        ...(harnessState.keptRuntime ? { keptRuntime: true } : {}),
        unpark: harnessState.unpark,
      },
    };
  }),
}));

vi.mock("../local/evidence.js", () => ({
  localHarnessEvidence: vi.fn(async () => ({
    decision: { captureEnabled: false, gradingSource: "narration" },
  })),
}));
import { localHarnessEvidence } from "../local/evidence.js";

vi.mock("../preseed-adapter-skills.js", () => ({
  clearAdapterSkills: vi.fn(async () => {}),
  handOffLegacySkillDirs: vi.fn(async () => {}),
  preseedAdapterSkills: vi.fn(async () => {}),
}));
vi.mock("../materialize-skill-files.js", () => ({
  materializeSkillFiles: vi.fn(async () => ({ written: 0, skipped: 0, failed: new Map() })),
}));
vi.mock("../materialize-skill-frontmatter.js", async (original) => ({
  ...await original<typeof import("../materialize-skill-frontmatter.js")>(),
  materializeSkillFrontmatter: vi.fn(async () => ({ rewritten: 0, skipped: 0, removed: new Map() })),
}));
vi.mock("../adopt-sandbox-skills.js", async (original) => ({
  ...await original<typeof import("../adopt-sandbox-skills.js")>(),
  adoptSandboxSkills: vi.fn(async () => ({ adopted: [{ skillId: "new", name: "new" }] })),
}));
import { handOffLegacySkillDirs, preseedAdapterSkills } from "../preseed-adapter-skills.js";
import { materializeSkillFiles } from "../materialize-skill-files.js";
import { materializeSkillFrontmatter } from "../materialize-skill-frontmatter.js";
import { HARNESS_SKILLS } from "../skills-descriptor.js";
import { adoptSandboxSkills } from "../adopt-sandbox-skills.js";
import { reconcileSkillDirs, appendManagedSkills } from "../reconcile-skill-dirs.js";
import { stampOrgCredentialRevision } from "../org-credential-continuity";
import { logger } from "../../logger.js";
import { TurnTiming } from "../../turn-timing.js";
import type { ModelSelection } from "@mcpjam/sdk/browser";
import type {
  MCPJamEngineErrorEvent,
  MCPJamHandlerOptions,
} from "../../mcpjam-stream-handler";

/** A turn's plan, as the runner carries it out: one skill for the box, with no
 *  supporting files known. */
function skillPlanOf(mode: "environment" | "pinned", skill: object) {
  return {
    runtime: { kind: "harness", harnessId: "claude-code" },
    set: buildLiveEffectiveCapabilities({}),
    delivered: [],
    excluded: [],
    serverSkillsVia: "none",
    agent: null,
    harness: { mode, skills: [skill], files: null, live: false },
  };
}

function baseOptions(overrides: Record<string, unknown> = {}) {
  const messages: ModelMessage[] = [
    {
      role: "user",
      content: [{ type: "text", text: "create a file called empty.txt" }],
    } as unknown as ModelMessage,
  ];

  return {
    messages,
    modelId: "anthropic/claude-sonnet-4-6",
    provider: "anthropic",
    systemPrompt: "You are Claude Code.",
    authHeader: "Bearer test",
    projectId: "project-1",
    mcpClientManager: { getServerConfig: vi.fn() },
    selectedServers: [],
    requireToolApproval: false,
    sourceType: "direct",
    chatSessionId: "chat-1",
    harnessExecutionTarget: {
      kind: "local-native", machineId: "machine-1", runtimeId: "runtime-1",
      workspaceGrantId: "workspace-1", permissionProfile: "workspace-edits",
      policyVersion: "v1", grantToken: "grant", actingUserId: "user-1",
    },
    onConversationComplete: vi.fn(async () => ({ outcome: "saved" })),
    harness: "claude-code",
    ...overrides,
  };
}

function localOptions(overrides: Partial<MCPJamHandlerOptions> = {}): MCPJamHandlerOptions {
  return { ...baseOptions(), ...overrides } as MCPJamHandlerOptions;
}

describe("runHarnessTurn local continuity", () => {
  it.each(["claude-code", "codex"] as const)("runs the local %s loop with MCPJam tool delivery", async (agentLoop) => {
    harnessState.adapterOverrides = { id: agentLoop };
    const result = await runHarnessTurn(baseOptions({ harness: agentLoop, agentLoop,
      selectedServers: ["server-1"] }) as never, "none");
    expect(result).toBeDefined();
    expect(localProjection).toHaveBeenCalledWith(expect.objectContaining({ selectedServerIds: ["server-1"] }));
    expect(prepareLocalHarnessTurn).toHaveBeenCalled();
    expect(reserveHarnessBox).not.toHaveBeenCalled();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("MCPJAM_HARNESS_BROKER_DELIVERY", "true");
    harnessState.streamParts = [{ type: "finish", finishReason: "stop" }];
    harnessState.afterPart = undefined;
    harnessState.continuations = [];
    harnessState.stateExists = true;
    harnessState.invokeSandboxCallback = false;
    harnessState.supportsSkills = false;
    harnessState.streamError = null;
    harnessState.exitOnAbort = null;
    harnessState.beforeStream = undefined;
    harnessState.observe = undefined;
    harnessState.holdAbort = null;
    harnessState.holdStream = null;
    harnessState.liveApprovalRuntime = false;
    harnessState.adapterOverrides = {};
    harnessState.park.mockReset().mockReturnValue(parkRegistry.park);
    harnessState.parkTurn.mockReset().mockResolvedValue(parkRegistry.park);
    harnessState.keptRuntime = false;
    harnessState.keptOutcome = undefined;
    harnessState.unpark.mockReset();
    harnessState.session.suspendTurn.mockImplementation(async () => ({ type: "continue-turn" }));
    harnessState.session.hasUnfinishedTurn.mockReturnValue(false);
    harnessState.discardState.mockImplementation(async () => {
      harnessState.stateExists = false;
    });
    harnessState.session.destroy.mockImplementation(async () => {
      harnessState.stateExists = false;
    });
    harnessState.session.detach.mockImplementation(async () => ({
      type: "resume-session",
      harnessId: "claude-code",
      specificationVersion: "harness-v1",
      data: {
        claudeSessionId: harnessState.session.sessionId,
        bridge: { sandboxId: harnessState.session.sessionId },
      },
    }));
    vi.mocked(claimHarnessSessionState).mockResolvedValue({
      ok: true, leaseId: "lease-1", stateVersion: 1, state: null,
      fingerprintChanged: false,
    } as any);
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });

  function resume(awaitingApproval = false) {
    vi.mocked(claimHarnessSessionState).mockResolvedValue({
      ok: true, leaseId: "lease-1", stateVersion: 1, fingerprintChanged: false,
      state: {
        harnessSessionId: "local-session", computerId: "machine-1:runtime-1",
        resumeState: {
          type: "resume-session",
          harnessId: "claude-code",
          specificationVersion: "harness-v1",
          data: { claudeSessionId: "local-session" },
        },
        awaitingApproval,
      },
    } as any);
  }

  it("wires the granted workspace and materialized secrets into local preparation", async () => {
    const delivered = vi.fn();
    await runHarnessTurn(baseOptions({
      runtimeSecrets: [{ name: "SERVICE_KEY", value: "test-value", secretId: "secret-1" }],
      onSecretEnvDelivered: delivered,
    }) as any, "none");
    expect(harnessState.agentOptions.sandboxConfig).toEqual({ workDir: "project" });
    expect(prepareLocalHarnessTurn).toHaveBeenCalledWith(expect.objectContaining({
      scopedEnv: { SERVICE_KEY: "test-value" }, onSecretEnvDelivered: delivered,
    }));
    expect(harnessState.createRuntime).toHaveBeenCalledWith(expect.objectContaining({
      mcpJson: { mcpServers: {} },
    }));
  });

  it.each(["environment", "pinned"])("writes every %s skill under the session's own home", async (mode) => {
    harnessState.invokeSandboxCallback = true;
    harnessState.supportsSkills = true;
    const skill = { skillId: "skill-1", name: "test-skill", description: "test", content: "body", contentHash: "hash", aggregateHash: "hash" };
    const onBoxSkillsWritten = vi.fn();
    await runHarnessTurn(baseOptions({ skillPlan: skillPlanOf(mode as "environment" | "pinned", skill), onBoxSkillsWritten }) as any, "none");
    expect(onBoxSkillsWritten).toHaveBeenCalledOnce();
    expect(onBoxSkillsWritten).toHaveBeenCalledWith({
      delivered: [{ skillId: "skill-1", name: "test-skill" }],
      notDelivered: [],
      failed: [],
    });
    const common = [reconcileSkillDirs, handOffLegacySkillDirs, preseedAdapterSkills, materializeSkillFrontmatter, materializeSkillFiles];
    // A pinned turn never adopts.
    const passes = mode === "pinned"
      ? common
      : [...common, adoptSandboxSkills, appendManagedSkills];
    for (const pass of passes) {
      expect(pass).toHaveBeenCalledWith(expect.objectContaining({
        skillsBase: "/private/local/home/.claude/skills",
      }));
    }
  });

  it("never asks a local runtime for a quiet start: the person's CLI settings stand", async () => {
    await runHarnessTurn(baseOptions() as any, "none");
    expect(harnessState.createRuntime).toHaveBeenCalled();
    for (const [args] of harnessState.createRuntime.mock.calls as unknown as [Record<string, unknown>][]) {
      expect(args).not.toHaveProperty("quietStartup");
    }
  });

  it.each([undefined, 2])("dedupes resent native case tool calls with an allow cap of %s", async (times) => {
    const manager = new MCPClientManager({});
    const result = { content: [{ type: "text" as const, text: "ran" }] };
    const executeTool = vi.spyOn(manager, "executeTool").mockResolvedValue(result);
    const replies: unknown[] = [];
    const onDecision = vi.fn();
    const onEngineError = vi.fn();
    const prepare = vi.mocked(prepareLocalHarnessTurn).getMockImplementation()!;
    vi.mocked(prepareLocalHarnessTurn).mockImplementationOnce(async (args) => {
      const preparation = await prepare(args);
      if (!preparation.ok) return preparation;
      return {
        ...preparation,
        prepared: {
          ...preparation.prepared,
          bindMcpPlane: async (binding) => {
            const plane = await startLocalHarnessMcpPlane(binding);
            harnessState.afterPart = async () => {
              for (const id of [7, 7, "7", null]) {
                const response = await fetch(`${plane.strategy.baseUrl}/selected`, {
                  method: "POST",
                  headers: { "content-type": "application/json", "x-mcpjam-proxy-token": plane.strategy.token },
                  body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "echo" } }),
                });
                replies.push((await response.json()).result);
              }
            };
            return plane;
          },
        },
      };
    });

    await withModelToolApprovals({
      rules: [{ tool: "echo", action: "approve", times }],
      selectedServerIds: ["selected"],
      serverName: () => "fixture",
      requireToolApproval: false,
      browser: undefined,
      onDecision,
    }, () => withEvalNativeModelApprovals(0, () => runHarnessTurn(localOptions({
      sourceType: "eval",
      evalIterationId: "iteration-1",
      evalExecutionAttemptId: "attempt-1",
      evalHostConfigId: "host-config-1",
      chatSessionId: undefined,
      selectedServers: ["selected"],
      mcpClientManager: manager,
      onEngineError,
      harnessExecutionTarget: {
        kind: "local-native",
        machineId: "machine-1",
        runtimeId: "runtime-1",
        workspaceGrantId: "workspace-1",
        permissionProfile: "read-only",
        policyVersion: "v1",
        grantToken: "grant",
        actingUserId: "user-1",
      },
    }), "none")));

    expect(onEngineError).not.toHaveBeenCalled();
    const unsignedRefusal = { content: refusedCallResult().content, isError: true };
    expect(replies).toEqual([
      result,
      unsignedRefusal,
      result,
      unsignedRefusal,
    ]);
    expect(executeTool).toHaveBeenCalledTimes(2);
    expect(onDecision).toHaveBeenCalledTimes(2);
  });

  it("runs the turn through when the box write's report throws", async () => {
    // The report runs before the session's cleanup is armed, so a throw from
    // it must not end the turn there.
    harnessState.invokeSandboxCallback = true;
    harnessState.supportsSkills = true;
    const skill = { skillId: "skill-1", name: "test-skill", description: "test", content: "body", contentHash: "hash", aggregateHash: "hash" };
    const onBoxSkillsWritten = vi.fn(() => {
      throw new Error("report failed");
    });
    const onEngineError = vi.fn();
    await runHarnessTurn(baseOptions({ skillPlan: skillPlanOf("environment", skill), onEngineError, onBoxSkillsWritten }) as any, "none");
    expect(onBoxSkillsWritten).toHaveBeenCalledOnce();
    expect(onEngineError).not.toHaveBeenCalled();
    expect(harnessState.streamStarted).toHaveBeenCalled();
  });

  it("fails the turn before the model runs when the box writer's SKILL.md step throws", async () => {
    // The step throws only when it can neither rewrite nor remove a SKILL.md
    // that may grant tools. The turn must stop, not swallow it, and the
    // finalizer must still release the lane.
    harnessState.invokeSandboxCallback = true;
    harnessState.supportsSkills = true;
    const failure = new Error('Could not update or remove the skill "test-skill" in the sandbox.');
    vi.mocked(materializeSkillFrontmatter).mockRejectedValueOnce(failure);
    const onEngineError = vi.fn();
    const onBoxSkillsWritten = vi.fn();
    const skill = { skillId: "skill-1", name: "test-skill", description: "test", content: "body", contentHash: "hash", aggregateHash: "hash" };
    await runHarnessTurn(baseOptions({ skillPlan: skillPlanOf("environment", skill), onEngineError, onBoxSkillsWritten }) as any, "none");
    expect(onEngineError).toHaveBeenCalledWith(expect.objectContaining({ message: failure.message, phase: "setup" }));
    // The skills event still hears about the turn: every skill failed.
    expect(onBoxSkillsWritten).toHaveBeenCalledOnce();
    expect(onBoxSkillsWritten).toHaveBeenCalledWith({
      delivered: [],
      notDelivered: [],
      failed: [{ skillId: "skill-1", name: "test-skill", error: failure.message }],
    });
    expect(harnessState.streamStarted).not.toHaveBeenCalled();
    expect(releaseHarnessSessionState).toHaveBeenCalled();
  });

  it("runs a scenario-scoped turn on a local target: only a CLOUD scenario harness needs a box", async () => {
    await runHarnessTurn(baseOptions({
      executionScope: {
        kind: "swarm", swarmId: "cb_1", accessVersion: 1,
        projectId: "project-1", workspaceId: "ws_1",
      },
    }) as any, "none");
    expect(prepareLocalHarnessTurn).toHaveBeenCalledOnce();
    expect(reserveHarnessBox).not.toHaveBeenCalled();
  });

  it("binds preparation and first SDK session to one id without any cloud reservation", async () => {
    await runHarnessTurn(baseOptions() as any, "none");
    expect(prepareLocalHarnessTurn).toHaveBeenCalledOnce();
    const id = vi.mocked(prepareLocalHarnessTurn).mock.calls[0]![0].sessionId;
    expect(id).toMatch(/^local-/);
    expect(harnessState.create).toHaveBeenCalledWith({ sessionId: id });
    expect(reserveHarnessBox).not.toHaveBeenCalled();
    expect(renewHarnessBoxReservation).not.toHaveBeenCalled();
    expect(startHarnessModelBroker).not.toHaveBeenCalled();
    expect(harnessState.teardown).toHaveBeenCalledOnce();
    expect(harnessState.discardState).not.toHaveBeenCalled();
  });

  it.each([
    ["a fresh session", false, "new"],
    ["a session resumed from disk", true, "disk_resume"],
  ])("reports %s on this machine under the local surface", async (_label, resumed, start) => {
    if (resumed) resume();
    const sink = { surface: "web" as const, capture: vi.fn() };
    await runHarnessTurn(baseOptions({
      turnTiming: new TurnTiming({ harnessTurnEvent: sink }),
    }) as any, "none");
    expect(sink.capture).toHaveBeenCalledTimes(1);
    const event = sink.capture.mock.calls[0]![0];
    expect(event).toMatchObject({
      surface: "local", harness_id: "claude-code", outcome: "completed",
      bootstrap: "unknown", kind: "follow_up", start, fallback_reason: "none",
      local_prepare_ms: expect.any(Number),
    });
    // No box was woken and no broker started on this machine.
    expect(event).not.toHaveProperty("box_wake_ms");
    expect(event).not.toHaveProperty("broker_start_ms");
  });

  it("resumes the state persisted by the first turn", async () => {
    let saved: any;
    const options = baseOptions({
      onConversationComplete: async (_messages: unknown, _trace: unknown, commit: unknown) => {
        saved = commit;
        return { outcome: "saved" };
      },
    });
    await runHarnessTurn(options as any, "none");
    expect(saved.computerId).toBe("machine-1:runtime-1");
    const id = saved.harnessSessionId;
    vi.mocked(claimHarnessSessionState).mockResolvedValue({
      ok: true, leaseId: "lease-2", stateVersion: 2,
      fingerprintChanged: false, state: saved,
    } as any);
    await runHarnessTurn(options as any, "none");
    expect(prepareLocalHarnessTurn).toHaveBeenLastCalledWith(
      expect.objectContaining({ sessionId: id }),
    );
    expect(harnessState.create).toHaveBeenLastCalledWith({
      sessionId: id,
      resumeFrom: expect.objectContaining({
        type: "resume-session",
        harnessId: "claude-code",
        specificationVersion: "harness-v1",
        data: { claudeSessionId: id },
      }),
    });
    expect(harnessState.discardState).not.toHaveBeenCalled();
  });

  it("drops stopped bridge coordinates when a local Eval resumes from disk", async () => {
    const bridgeState = {
      type: "resume-session",
      harnessId: "claude-code",
      specificationVersion: "harness-v1",
      data: {
        claudeSessionId: "claude-1",
        bridge: { sandboxId: "local-session" },
      },
    };
    vi.mocked(claimHarnessSessionState).mockResolvedValue({
      ok: true,
      leaseId: "lease-2",
      stateVersion: 2,
      fingerprintChanged: false,
      state: {
        harnessSessionId: "local-session",
        computerId: "machine-1:runtime-1",
        resumeState: bridgeState,
      },
    } as any);

    const onEngineError = vi.fn();
    const turnResult = await runHarnessTurn(
      baseOptions({
        sourceType: "eval",
        chatSessionId: undefined,
        evalIterationId: "iteration-1",
        evalExecutionAttemptId: "attempt-1",
        evalRunId: "run-1",
        evalHostConfigId: "host-config-1",
        evalRequireResume: true,
        persistMode: "caller",
        runtimeSecrets: [],
        onEngineError,
        harnessExecutionTarget: {
          kind: "local-native",
          machineId: "machine-1",
          runtimeId: "runtime-1",
          workspaceGrantId: "workspace-1",
          permissionProfile: "read-only",
          policyVersion: "v1",
          grantToken: "grant",
          actingUserId: "user-1",
        },
      }) as any,
      "none",
    );

    expect(turnResult).toMatchObject({
      messageHistory: expect.any(Array),
      aborted: false,
    });
    expect(onEngineError).not.toHaveBeenCalled();
    expect(harnessState.create).toHaveBeenCalled();
    const resumeFrom = vi.mocked(harnessState.create).mock.calls.at(-1)?.[0]
      ?.resumeFrom as typeof bridgeState;
    expect(claimHarnessSessionState).toHaveBeenCalledWith(
      expect.objectContaining({
        owner: expect.objectContaining({
          projectId: "project-1",
          evalIterationId: "iteration-1",
          evalExecutionAttemptId: "attempt-1",
          evalRunId: "run-1",
          evalHostConfigId: "host-config-1",
          evalLocalMachineId: "machine-1",
          evalLocalRuntimeId: "runtime-1",
          evalLocalWorkspaceGrantId: "workspace-1",
        }),
      }),
    );
    expect(resumeFrom).toMatchObject({
      type: "resume-session",
      data: { claudeSessionId: "claude-1" },
    });
    expect(resumeFrom.data.claudeSessionId).toBe("claude-1");
    expect(resumeFrom.data).not.toHaveProperty("bridge");
  });

  it("continues a paused approval with the same identity", async () => {
    resume(true);
    harnessState.continuations = [{ type: "tool-approval-response", approvalId: "approval-1", approved: true }];
    await runHarnessTurn(baseOptions() as any, "none");
    expect(prepareLocalHarnessTurn).toHaveBeenCalledWith(expect.objectContaining({ sessionId: "local-session" }));
    expect(harnessState.create).toHaveBeenCalledWith(expect.objectContaining({ sessionId: "local-session", continueFrom: expect.any(Object) }));
  });

  it("maps HarnessAgent's nested approval toolCall onto the UI approval", async () => {
    // HarnessAgent's fullStream shape; the flat `toolCallId` is adapter-level.
    harnessState.streamParts = [{
      type: "tool-approval-request", approvalId: "approval-1",
      toolCall: { toolCallId: "call-1", toolName: "bash", input: { command: "ls" } },
    }];
    const result = await runHarnessTurn(baseOptions() as any, "ui");
    const stream = await result.response!.text();
    expect(stream).toContain('"type":"tool-approval-request","approvalId":"approval-1","toolCallId":"call-1"');
  });

  it("tells the user when the chat's runtime changed under its saved session", async () => {
    vi.mocked(claimHarnessSessionState).mockResolvedValue({
      ok: true, leaseId: "lease-1", stateVersion: 3, state: null,
      fingerprintChanged: true,
    } as any);
    const stream = await (await runHarnessTurn(baseOptions() as any, "ui")).response!.text();
    expect(stream).toContain('"type":"data-harness-reset","data":{"reason":"runtime-changed"}');
  });

  it("stays quiet when the changed lane never committed a session", async () => {
    vi.mocked(claimHarnessSessionState).mockResolvedValue({
      ok: true, leaseId: "lease-1", stateVersion: 0, state: null,
      fingerprintChanged: true,
    } as any);
    const stream = await (await runHarnessTurn(baseOptions() as any, "ui")).response!.text();
    expect(stream).not.toContain("data-harness-reset");
  });

  it("runs an approval host on a turn nobody can answer, in the mode that asks", async () => {
    // MCPJam answers each request with a denial (`turnApprovalPolicy`), so the
    // turn runs rather than being refused for having nobody to ask.
    const onEngineError = vi.fn();
    await runHarnessTurn(baseOptions({
      requireToolApproval: true,
      approvalMode: "auto-deny",
      onEngineError,
    }) as any, "none");
    expect(onEngineError).not.toHaveBeenCalled();
    expect(prepareLocalHarnessTurn).toHaveBeenCalled();
    expect(harnessState.agentOptions.permissionMode).toBe("allow-reads");
  });

  it("drains buffered results after an approval without duplicating tool calls", async () => {
    const call = { type: "tool-call", toolCallId: "parallel-1", toolName: "bash", input: { command: "printf OK" } };
    harnessState.streamParts = [
      call,
      call,
      { type: "tool-call", toolCallId: "parallel-2", toolName: "bash", input: { command: "printf NEXT" } },
      { type: "tool-approval-request", approvalId: "approval-2", toolCallId: "parallel-2" },
      // HarnessAgent publishes buffered outcomes while settling its approval pause.
      { type: "tool-result", toolCallId: "parallel-1", toolName: "bash", output: "OK" },
    ];
    const result = await runHarnessTurn(baseOptions() as any, "ui");
    const stream = await result.response!.text();
    expect(stream.match(/"type":"tool-input-available","toolCallId":"parallel-1"/g)).toHaveLength(1);
    expect(stream).toContain('"type":"tool-output-available","toolCallId":"parallel-1"');
    const parts = result.messageHistory.flatMap(message => Array.isArray(message.content) ? message.content : []);
    expect(parts.filter(part => part.type === "tool-call" && part.toolCallId === "parallel-1")).toHaveLength(1);
    expect(parts).toContainEqual(expect.objectContaining({ type: "tool-result", toolCallId: "parallel-1" }));
    expect(harnessState.session.suspendTurn).toHaveBeenCalledOnce();
  });

  it("closes a denied call in the UI so the decision is not re-sent", async () => {
    resume(true);
    harnessState.continuations = [
      { type: "tool-approval-response", approvalId: "approval-1", approved: false },
    ];
    // The bare response names only the approval; the call id comes from the
    // assistant's earlier approval request.
    const options = baseOptions();
    options.messages.push(
      {
        role: "assistant",
        content: [
          { type: "tool-call", toolCallId: "call-1", toolName: "bash", input: { command: "rm x" } },
          { type: "tool-approval-request", approvalId: "approval-1", toolCallId: "call-1" },
        ],
      } as unknown as ModelMessage,
      {
        role: "tool",
        content: [{ type: "tool-approval-response", approvalId: "approval-1", approved: false }],
      } as unknown as ModelMessage,
    );
    const stream = await (await runHarnessTurn(options as any, "ui")).response!.text();
    expect(stream).toContain('"type":"tool-output-denied","toolCallId":"call-1"');
  });

  it("leaves an approved call for its tool result to close", async () => {
    resume(true);
    harnessState.continuations = [
      { type: "tool-approval-response", approvalId: "approval-1", approved: true },
    ];
    const stream = await (await runHarnessTurn(baseOptions() as any, "ui")).response!.text();
    expect(stream).not.toContain("tool-output-denied");
  });

  it("refuses a new message while the last committed turn awaits approval", async () => {
    // A new message is not a decision for the committed continuation.
    vi.mocked(claimHarnessSessionState).mockResolvedValue({
      ok: true, leaseId: "lease-1", stateVersion: 1, fingerprintChanged: false,
      state: {
        harnessSessionId: "local-session", computerId: "machine-1:runtime-1",
        resumeState: {
          type: "continue-turn", harnessId: "claude-code", specificationVersion: "harness-v1",
          data: {
            claudeSessionId: "local-session",
            bridge: { sandboxId: "local-session" },
          },
          pendingToolApprovals: [{
            approvalId: "approval-1",
            toolCallId: "tool-call-1",
            toolName: "Bash",
            input: "{}",
            kind: "builtin",
          }],
        },
        awaitingApproval: true,
      },
    } as any);
    harnessState.stateExists = true;
    harnessState.continuations = [];
    const onEngineError = vi.fn();
    await runHarnessTurn(baseOptions({ onEngineError }) as any, "none");
    expect(harnessState.create).not.toHaveBeenCalled();
    expect(onEngineError).toHaveBeenCalledOnce();
    expect(onEngineError).toHaveBeenCalledWith(expect.objectContaining({
      message: "This turn is paused for approval. Answer its matching approval before sending another message, or start a new chat.",
      phase: "setup",
    }));
  });

  it("retains state after committing a paused approval", async () => {
    harnessState.streamParts = [{ type: "tool-approval-request", approvalId: "approval-1", toolCallId: "call-1" }];
    await runHarnessTurn(baseOptions() as any, "none");
    expect(commitHarnessSessionState).toHaveBeenCalledWith(expect.objectContaining({ awaitingApproval: true }));
    expect(harnessState.teardown).toHaveBeenCalledOnce();
    expect(harnessState.discardState).not.toHaveBeenCalled();
  });

  it("saves a turn paused on approval, without the continuation's commit", async () => {
    // As the emulated engine does: otherwise a new chat that paused does not
    // exist in history, and the client reports the reply unsaved.
    harnessState.streamParts = [
      { type: "tool-call", toolCallId: "call-1", toolName: "bash", input: { command: "rm x" } },
      { type: "tool-approval-request", approvalId: "approval-1", toolCallId: "call-1" },
    ];
    const onConversationComplete = vi.fn(async (..._args: unknown[]) => ({ outcome: "saved", version: 2 }));
    const stream = await (
      await runHarnessTurn(baseOptions({ onConversationComplete }) as any, "ui")
    ).response!.text();
    expect(onConversationComplete).toHaveBeenCalledOnce();
    const [history, , commit] = onConversationComplete.mock.calls[0]!;
    // The continuation went through the standalone endpoint, which already
    // advanced the state version; an ingest carrying it would be refused.
    expect(commit).toBeUndefined();
    expect(JSON.stringify(history)).toContain("call-1");
    expect(vi.mocked(commitHarnessSessionState).mock.invocationCallOrder[0]).toBeLessThan(
      onConversationComplete.mock.invocationCallOrder[0]!,
    );
    expect(stream).toContain('"type":"data-persist-receipt"');
  });

  it("holds the original completed harness lease through persistence recovery without rerunning", async () => {
    let retryHandle = "";
    let turnId = "";
    const onConversationComplete = vi.fn(async (_history: unknown, trace: { turnId: string }) => {
      turnId = trace.turnId;
      retryHandle = completedTurnPersistence.register({ subject: "actor", projectId: "project-1" }, "exact-completed-body", "chat-1", turnId)!;
      return { outcome: "failed" as const, failureKind: "http_error" as const, retryHandle, retryProjectId: "project-1" };
    });
    const result = await runHarnessTurn(baseOptions({ onConversationComplete }) as never, "ui");
    const reader = result.response!.body!.getReader();
    const decoder = new TextDecoder();
    let text = "";
    while (!text.includes('"retryHandle"')) {
      const next = await reader.read();
      if (next.done) throw new Error("Expected pending save receipt");
      text += decoder.decode(next.value);
    }
    expect(harnessState.create).toHaveBeenCalledOnce();
    expect(onConversationComplete).toHaveBeenCalledOnce();
    expect(harnessState.discardState).not.toHaveBeenCalled();
    expect(releaseHarnessSessionState).not.toHaveBeenCalled();
    await completedTurnPersistence.retry(retryHandle, { subject: "actor", projectId: "project-1", chatSessionId: "chat-1", turnId }, async (body) => {
      expect(body).toBe("exact-completed-body");
      return { outcome: "saved", version: 2 };
    });
    for (;;) { const next = await reader.read(); if (next.done) break; text += decoder.decode(next.value); }
    expect(text).toContain('"outcome":"saved"');
    expect(harnessState.create).toHaveBeenCalledOnce();
    expect(onConversationComplete).toHaveBeenCalledOnce();
    expect(harnessState.discardState).not.toHaveBeenCalled();
  });

  it("retains one running harness turn across signed JWT expiry and uses the fresh token on each lease beat", async () => {
    vi.useFakeTimers();
    const keys = await generateKeyPair("RS256");
    const issuer = "https://login.mcpjam.com";
    const clientId = "client_01K4C1TVPBE7JTBFQJF9SDW9P9";
    const verify = (value: string) => verifyAuthKitToken(value, { clientId,
      resolveKey: (candidate) => candidate === issuer ? keys.publicKey : null });
    const sign = () => new SignJWT({ sid: "session", org_id: "org" })
      .setProtectedHeader({ alg: "RS256" }).setIssuer(issuer).setAudience(clientId)
      .setSubject("actor").setIssuedAt().setExpirationTime("5m").sign(keys.privateKey);
    const cache = new RevokedSessionCache({ fetchPage: async () => ({ sessions: [], cursor: null, isDone: true, watermark: Date.now() }) });
    await cache.scan(); setRevokedSessionCacheForTests(cache);
    const original = await sign();
    const store = new TurnAuthorizationRegistry((value) => verify(value));
    const authorizationReads: Promise<string>[] = [];
    const advanceMinute = async (settleReads = false) => {
      await vi.advanceTimersByTimeAsync(60_000);
      await cache.scan();
      // WebCrypto runs outside fake timers; settle reads before moving time again.
      if (settleReads) await Promise.all(authorizationReads);
    };
    let lease: ReturnType<typeof store.create> | undefined;
    let release!: () => void;
    harnessState.holdStream = new Promise<void>((resolve) => { release = resolve; });
    const onConversationComplete = vi.fn(async () => ({ outcome: "saved" as const }));
    const onEngineError = vi.fn();
    const result = await runHarnessTurn(baseOptions({ authHeader: `Bearer ${original}`,
      onConversationComplete, onEngineError,
      turnAuthorization: {
        start: (turnId: string, writer: { write(chunk: UIMessageChunk): void }) => { lease = store.create({ subject: "actor", sessionId: "session", organizationId: "org" }, {
          projectId: "project-1", chatSessionId: "chat-1", turnId, requestId: "f56e90a1-dc58-443e-85b0-14677744b9b3",
        }, original); writer.write({ type: "data-turn-authorization", transient: true, data: lease.data }); },
        getAuthorization: () => {
          const reading = lease!.getAuthorization();
          authorizationReads.push(reading);
          return reading;
        },
        getCleanupAuthorization: () => lease!.getCleanupAuthorization(),
        dispose: () => lease?.dispose(),
      },
    }) as never, "ui");
    const body = result.response!.text();
    try {
      await vi.waitFor(() => expect(harnessState.streamStarted).toHaveBeenCalledOnce());
      for (let minute = 0; minute < 4; minute++) await advanceMinute();
      const fresh = await sign();
      await store.renew(lease!.data, { subject: "actor", sessionId: "session", organizationId: "org" }, fresh);
      await Promise.all(authorizationReads);
      for (let minute = 0; minute < 2; minute++) await advanceMinute(true);
      await expect(verify(original)).rejects.toThrow();
      expect(vi.mocked(heartbeatHarnessSessionState).mock.lastCall?.[0].bearer).toBe(`Bearer ${fresh}`);
      release(); const text = await body;
      expect(text).not.toContain('"type":"error"');
      expect(onEngineError).not.toHaveBeenCalled();
      expect(onConversationComplete).toHaveBeenCalledOnce();
      const cleanup = vi.mocked(prepareLocalHarnessTurn).mock.calls[0]?.[0].getCleanupAuthorization;
      expect(cleanup).toBeDefined();
      expect(await cleanup?.()).toBe(`Bearer ${fresh}`);
      expect(JSON.stringify(onConversationComplete.mock.calls)).not.toContain("data-turn-authorization");
      expect(text).not.toContain(original);
      expect(text).not.toContain(fresh);
      expect(harnessState.create).toHaveBeenCalledOnce();
      expect(harnessState.streamStarted).toHaveBeenCalledOnce();
    } finally { release(); lease?.dispose(); setRevokedSessionCacheForTests(null); }
  });

  it("continues all local cleanup when terminal authorization is revoked", async () => {
    const onStreamComplete = vi.fn();
    const refused = async () => { throw new Error("Session revoked"); };
    const result = await runHarnessTurn(baseOptions({
      onStreamComplete,
      turnAuthorization: { start() {}, getAuthorization: async () => "Bearer current", getCleanupAuthorization: refused, dispose() {} },
    }) as never, "ui");
    await result.response!.text();
    expect(harnessState.teardown).toHaveBeenCalledOnce();
    expect(onStreamComplete).toHaveBeenCalledOnce();
    expect(harnessState.create).toHaveBeenCalledOnce();
  });

  it.each(["throw", "finish", "close"] as const)("reports an internal lease loss when the runtime ends with %s", async (exit) => {
    vi.useFakeTimers();
    harnessState.exitOnAbort = exit;
    vi.mocked(heartbeatHarnessSessionState).mockResolvedValueOnce("lost");
    const onEngineError = vi.fn();
    const result = await runHarnessTurn(baseOptions({ onEngineError }) as never, "ui");
    const body = result.response!.text();
    await vi.waitFor(() => expect(harnessState.streamStarted).toHaveBeenCalledOnce());
    await vi.advanceTimersByTimeAsync(90_000);
    const text = await body;
    expect(text).toContain("This turn lost access to its runtime. Check any tool results before trying again.");
    expect(text).toContain('"type":"turn_finish"');
    expect(text).not.toContain('"finishReason":"stop"');
    expect(onEngineError).toHaveBeenCalledOnce();
    expect(onEngineError).toHaveBeenCalledWith(expect.objectContaining({ phase: "stream" }));
    expect(harnessState.streamStarted).toHaveBeenCalledOnce();
  });

  it("keeps an explicit user Stop quiet", async () => {
    harnessState.exitOnAbort = "throw";
    vi.mocked(claimHarnessSessionState).mockImplementation(async ({ leaseId }) => ({
      ok: true,
      leaseId,
      stateVersion: 1,
      state: null,
      fingerprintChanged: false,
    }));
    const stop = new AbortController();
    const onEngineError = vi.fn();
    const onConversationComplete = vi.fn(async () => ({ outcome: "saved" as const }));
    const onInterruptedSaveSkipped = vi.fn();
    const result = await runHarnessTurn(
      localOptions({ abortSignal: stop.signal, onEngineError, onConversationComplete, onInterruptedSaveSkipped }),
      "ui",
    );
    const body = result.response!.text();
    await vi.waitFor(() => expect(harnessState.streamStarted).toHaveBeenCalledOnce());
    stop.abort(new DOMException("Stopped", "AbortError"));
    const text = await body;
    expect(text).not.toContain('"type":"error"');
    expect(onEngineError).not.toHaveBeenCalled();
    expect(harnessState.streamStarted).toHaveBeenCalledOnce();
    expect(onConversationComplete).not.toHaveBeenCalled();
    expect(commitHarnessSessionState).not.toHaveBeenCalled();

    const claim = vi.mocked(claimHarnessSessionState).mock.calls[0]![0];
    const claimResult = await vi.mocked(claimHarnessSessionState).mock.results[0]!.value;
    expect(result.harnessRequestId).toBeTypeOf("string");
    expect(onInterruptedSaveSkipped).toHaveBeenCalledExactlyOnceWith(result.harnessRequestId);
    expect(claim.requestId).toBe(result.harnessRequestId);
    expect(claimResult).toMatchObject({ ok: true, leaseId: claim.leaseId });
    expect(releaseHarnessSessionState).toHaveBeenCalledOnce();
    const release = vi.mocked(releaseHarnessSessionState).mock.calls[0]![0];
    expect(release.owner).toEqual(claim.owner);
    expect(release.leaseId).toBe(claimResult.ok ? claimResult.leaseId : undefined);
    expect(harnessState.discardState).toHaveBeenCalledOnce();
    expect(harnessState.discardState.mock.invocationCallOrder[0]!).toBeLessThan(
      vi.mocked(releaseHarnessSessionState).mock.invocationCallOrder[0]!,
    );
  });

  it.each([false, true])("recovers a stopped local request and releases only a settled lease (tool settled: %s)", async (settled) => {
    const stop = new AbortController();
    const messages: ModelMessage[] = [
      { role: "user", content: "First request" },
      { role: "assistant", content: "First answer" },
      { role: "user", content: "Write a note" },
    ];
    harnessState.streamParts = [
      { type: "tool-call", toolCallId: "write-note", toolName: "Write", input: { name: "notes" } },
      { type: "tool-result", toolCallId: "write-note", toolName: "Write", output: "later" },
    ];
    const owner = { subject: "actor", projectId: "project-1", chatSessionId: "chat-1", turnId: `local-request-${settled}` };
    vi.stubEnv("CONVEX_HTTP_URL", "https://test.convex.site");
    const savedBodies: string[] = [];
    const releases: { body: unknown; bearer: string | null }[] = [];
    let recoveryBearer = "fresh-actor";
    vi.spyOn(bearerAuth, "bearerAuthMiddleware").mockImplementation(async (c, next) => {
      if (c.req.header("authorization") !== `Bearer ${recoveryBearer}`) return c.json({ error: "expired" }, 401);
      c.set("authMethod", "authkit_jwt");
      c.set("workosUserId", owner.subject);
      c.set("workosSessionId", "session");
      return next();
    });
    const { default: routes } = await import("../../../routes/web/chat-persistence.js");
    const app = new Hono().route("/api/web/chat-persistence", routes);
    const transport = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      if (String(url).endsWith("/web/authorize-project")) return Response.json({ chatEnvironments: true });
      if (String(url).endsWith("/web/harness/session-state/settle-stopped")) {
        releases.push({ body: JSON.parse(String(init?.body)), bearer: new Headers(init?.headers).get("authorization") });
        if (releases.length === 1) {
          recoveryBearer = "refreshed-actor";
          return Response.json({ ok: false, error: "Service unavailable" }, { status: 503 });
        }
        return Response.json({ ok: true, settled: true });
      }
      expect(String(url)).toBe("https://test.convex.site/ingest-chat");
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer fresh-actor");
      savedBodies.push(String(init?.body));
      return Response.json({ version: 2, sessionId: "saved-chat-row" });
    });
    const onConversationComplete = vi.fn(async (history: ModelMessage[], trace: PersistedTurnTrace) =>
      persistChatSessionToConvex({
        ...owner, startedAt: 1, modelId: "model", modelSource: "mcpjam", origin: "playground",
        retryOwner: owner, authorizationFailure: { status: 401 }, turnTrace: trace, sessionMessages: history,
      }));
    const onToolCall = vi.fn();
    let partCount = 0;
    harnessState.afterPart = () => {
      if (++partCount === (settled ? 2 : 1)) stop.abort();
    };
    const cleanup = Promise.withResolvers<void>();
    const onStreamComplete = vi.fn(() => settled ? cleanup.promise : undefined);
    const getCleanupAuthorization = vi.fn(async () => {
      if (settled) throw new Error("Original credential expired");
      return "Bearer original-actor";
    });
    const result = await runHarnessTurn(localOptions({
      messages, abortSignal: stop.signal, harnessStartupRequestId: owner.turnId,
      onToolCall, onConversationComplete, onStreamComplete,
      turnAuthorization: {
        start() {}, dispose() {}, getAuthorization: async () => "Bearer original-actor",
        getCleanupAuthorization,
      },
    }), "ui");
    const response = result.response!.text();
    await vi.waitFor(() => expect(onStreamComplete).toHaveBeenCalledOnce());
    expect(onConversationComplete).toHaveBeenCalledOnce();
    expect(harnessState.teardown).toHaveBeenCalledOnce();
    expect(harnessState.discardState).toHaveBeenCalledOnce();
    expect(releaseHarnessSessionState).not.toHaveBeenCalled();
    expect(savedBodies).toHaveLength(0);
    const responses: number[] = [];
    const { recover } = createStoppedTurnRecovery(async (url, init) => {
      const result = await app.request(String(url), {
        ...init, headers: { "content-type": "application/json", authorization: `Bearer ${recoveryBearer}` },
      });
      responses.push(result.status);
      return result;
    }, { open: () => undefined, failed: vi.fn() });
    const recovering = recover(owner, owner.turnId);
    try {
      if (settled) {
        await vi.waitFor(() => expect(responses).toEqual([202]));
        expect(releases).toHaveLength(0);
      }
    } finally {
      cleanup.resolve();
    }
    const [receipt] = await recovering;
    await response;
    transport.mockRestore();
    expect(receipt).toMatchObject({ outcome: "saved", version: 2, turnId: owner.turnId });
    expect(savedBodies).toHaveLength(1);
    expect(savedBodies[0]).toContain("write-note");
    expect(savedBodies[0]).toContain("interrupted");
    expect(onToolCall).toHaveBeenCalledOnce();
    expect(onConversationComplete).toHaveBeenCalledOnce();
    expect(onConversationComplete).toHaveBeenCalledWith(
      expect.arrayContaining([...messages, { role: "assistant", content: expect.arrayContaining([
        expect.objectContaining({ type: "tool-call", toolCallId: "write-note" }),
      ]) }]),
      expect.objectContaining({ turnId: owner.turnId, finishReason: "interrupted" }),
      undefined,
      { state: "cancelled", dispatch: settled ? "confirmed" : "unknown" },
    );
    const claim = vi.mocked(claimHarnessSessionState).mock.lastCall![0];
    if (settled) {
      const { proof } = releases[0].body as { proof: string };
      expect(proof).toMatch(/^[a-f0-9]{64}$/);
      expect(claim.localStoppedProofHash).toBe(createHash("sha256").update(proof).digest("hex"));
      expect(JSON.stringify(receipt)).not.toContain(proof);
      const binding = {
        ...claim.owner, leaseId: claim.leaseId, requestId: claim.requestId,
        proof, sessionDocId: "saved-chat-row",
      };
      expect(releases).toEqual([
        { body: binding, bearer: "Bearer fresh-actor" },
        { body: binding, bearer: "Bearer refreshed-actor" },
      ]);
      expect(responses).toEqual([202, 202, 200]);
      expect(releaseHarnessSessionState).not.toHaveBeenCalled();
      expect(markHarnessTurnResultUnknown).not.toHaveBeenCalled();
    } else {
      expect(markHarnessTurnResultUnknown).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ owner: claim.owner, leaseId: claim.leaseId, requestId: owner.turnId }),
      );
      expect(releaseHarnessSessionState).not.toHaveBeenCalled();
      expect(releases).toHaveLength(0);
    }
    expect(harnessState.teardown).toHaveBeenCalledOnce();
    expect(commitHarnessSessionState).not.toHaveBeenCalled();
  });

  afterAll(() => vi.restoreAllMocks());

  it("saves the current request's inventory when stopped before the driver starts", async () => {
    const stop = new AbortController();
    harnessState.session.hasUnfinishedTurn.mockReturnValue(true);
    harnessState.beforeStream = () => {
      harnessState.observe?.(Buffer.from('{"tools":[]}'));
      stop.abort(new DOMException("Stopped", "AbortError"));
      throw stop.signal.reason;
    };
    const save = vi.fn(async () => ({ outcome: "saved" as const, version: 2 }));
    const result = await runHarnessTurn(localOptions({
      isGuest: false,
      abortSignal: stop.signal,
      harnessStartupRequestId: "request-stop-before-driver",
      onConversationComplete: save,
    }), "ui");
    await result.response?.text();
    expect(harnessState.streamStarted).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledWith(
      expect.any(Array), expect.objectContaining({
        turnId: "request-stop-before-driver",
        finishReason: "interrupted",
        claudeInventory: { source: "local", attempts: [expect.objectContaining({ empty: true })] },
      }),
      undefined, expect.objectContaining({ state: "cancelled" }),
    );
  });

  it("streams and saves a stopped Claude turn under its request ID", async () => {
    const stop = new AbortController();
    harnessState.streamParts = [
      { type: "tool-call", toolCallId: "read-1", toolName: "Read", input: {} },
      { type: "tool-result", toolCallId: "read-1", toolName: "Read", output: "done" },
    ];
    let partCount = 0;
    harnessState.afterPart = () => {
      if (++partCount === 1) harnessState.observe?.(Buffer.from('{"tools":[]}'));
      if (partCount === 2) stop.abort(new DOMException("Stopped", "AbortError"));
    };
    const save = vi.fn(async (_messages: unknown, _trace: PersistedTurnTrace) => ({ outcome: "saved" as const, version: 2 }));
    const result = await runHarnessTurn(localOptions({
      isGuest: false,
      abortSignal: stop.signal,
      harnessStartupRequestId: "request-stop-raw",
      onConversationComplete: save,
    }), "ui");
    // Live Raw looks up saved names by the streamed turn ID.
    expect(await result.response!.text()).toMatch(/"type":"turn_start","turnId":"request-stop-raw"/);
    expect(save).toHaveBeenCalledOnce();
    expect(save.mock.calls[0]![1]).toMatchObject({
      turnId: "request-stop-raw",
      finishReason: "interrupted",
      claudeInventory: { source: "local", attempts: [expect.objectContaining({ empty: true })] },
    });
  });

  it("fences a stopped unfinished turn after model handover without an observed tool event", async () => {
    harnessState.exitOnAbort = "throw";
    harnessState.session.hasUnfinishedTurn.mockReturnValue(true);
    const stop = new AbortController();
    const onConversationComplete = vi.fn(async () => ({ outcome: "saved" as const, version: 2 }));
    const result = await runHarnessTurn(localOptions({
      abortSignal: stop.signal,
      harnessStartupRequestId: "request-unobserved-stop",
      onConversationComplete,
    }), "ui");
    const body = result.response!.text();
    await vi.waitFor(() => expect(harnessState.streamStarted).toHaveBeenCalledOnce());
    stop.abort(new DOMException("Stopped", "AbortError"));
    await body;
    expect(onConversationComplete).toHaveBeenCalledWith(
      expect.any(Array), expect.objectContaining({ finishReason: "interrupted" }),
      undefined, { state: "cancelled", dispatch: "unknown" },
    );
    expect(markHarnessTurnResultUnknown).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ requestId: "request-unobserved-stop" }),
    );
    expect(releaseHarnessSessionState).not.toHaveBeenCalled();
  });

  it("does not relabel a user Stop when lease loss arrives during teardown", async () => {
    vi.useFakeTimers();
    harnessState.exitOnAbort = "throw";
    let release!: () => void;
    harnessState.holdAbort = new Promise<void>(resolve => { release = resolve; });
    vi.mocked(heartbeatHarnessSessionState).mockResolvedValueOnce("lost");
    const stop = new AbortController();
    const onEngineError = vi.fn();
    const result = await runHarnessTurn(baseOptions({ abortSignal: stop.signal, onEngineError }) as never, "ui");
    const body = result.response!.text();
    await vi.waitFor(() => expect(harnessState.streamStarted).toHaveBeenCalledOnce());
    stop.abort(new DOMException("Stopped", "AbortError"));
    await vi.advanceTimersByTimeAsync(90_000);
    expect(heartbeatHarnessSessionState).toHaveBeenCalledOnce();
    release();
    expect(await body).not.toContain('"type":"error"');
    expect(onEngineError).not.toHaveBeenCalled();
  });

  it("discards state when the completed turn could not be persisted", async () => {
    await runHarnessTurn(baseOptions({ onConversationComplete: async () => ({ outcome: "failed" }) }) as any, "none");
    expect(harnessState.discardState).toHaveBeenCalledOnce();
    expect(harnessState.discardState.mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(releaseHarnessSessionState).mock.invocationCallOrder[0]!,
    );
  });

  it("fences a completed tool action when the final transcript save fails", async () => {
    harnessState.streamParts = [
      { type: "tool-call", toolCallId: "write-1", toolName: "Write", input: {} },
      { type: "tool-result", toolCallId: "write-1", toolName: "Write", output: "saved externally" },
      { type: "text-delta", text: "Done." },
      { type: "finish", finishReason: "stop" },
    ];
    let persistedTurnId = "";
    const onConversationComplete = vi.fn(async (_messages: unknown, trace: unknown) => {
      persistedTurnId = (trace as { turnId: string }).turnId;
      return { outcome: "failed" as const, failureKind: "exception" as const };
    });
    vi.mocked(markHarnessTurnResultUnknown).mockRejectedValue(
      new Error("marker service unavailable"),
    );
    const result = await runHarnessTurn(localOptions({
      onConversationComplete,
    }), "ui");

    await result.response!.text();

    const claim = vi.mocked(claimHarnessSessionState).mock.calls[0]?.[0];
    if (!claim?.requestId) throw new Error("Expected a claimed harness request ID");
    expect(persistedTurnId).not.toBe(claim.requestId);
    expect(markHarnessTurnResultUnknown).toHaveBeenCalledTimes(3);
    expect(markHarnessTurnResultUnknown).toHaveBeenCalledWith(expect.objectContaining({
      leaseId: claim.leaseId,
      requestId: claim.requestId,
    }));
    expect(vi.mocked(markHarnessTurnResultUnknown).mock.calls.map(([marker]) => ({
      owner: marker.owner,
      leaseId: marker.leaseId,
      requestId: marker.requestId,
    }))).toEqual(Array.from({ length: 3 }, () => ({
      owner: claim.owner,
      leaseId: claim.leaseId,
      requestId: claim.requestId,
    })));
    expect(releaseHarnessSessionState).not.toHaveBeenCalled();
  });

  it("does not fence a completed tool action when a stopped transcript saves", async () => {
    const stop = new AbortController();
    harnessState.streamParts = [
      { type: "tool-call", toolCallId: "write-1", toolName: "Write", input: {} },
      { type: "tool-result", toolCallId: "write-1", toolName: "Write", output: "saved externally" },
    ];
    let partCount = 0;
    harnessState.afterPart = () => {
      if (++partCount === 2) stop.abort(new DOMException("Stopped", "AbortError"));
    };
    const onConversationComplete = vi.fn(async () => ({ outcome: "saved" as const, version: 2 }));
    const result = await runHarnessTurn(localOptions({
      abortSignal: stop.signal,
      harnessStartupRequestId: "request-stop-save",
      onConversationComplete,
    }), "ui");

    await result.response!.text();

    expect(onConversationComplete).toHaveBeenCalledOnce();
    expect(markHarnessTurnResultUnknown).not.toHaveBeenCalled();
    expect(releaseHarnessSessionState).toHaveBeenCalledOnce();
  });


  it("starts a new identity when the runtime changes", async () => {
    resume();
    const options = baseOptions();
    options.harnessExecutionTarget.runtimeId = "runtime-2";
    await runHarnessTurn(options as any, "none");
    const id = vi.mocked(prepareLocalHarnessTurn).mock.calls[0]![0].sessionId;
    expect(id).not.toBe("local-session");
    expect(harnessState.create).toHaveBeenCalledWith({ sessionId: id });
  });

  it("refuses approval continuation after the runtime changes", async () => {
    resume(true);
    harnessState.continuations = [{ type: "tool-approval-response", approvalId: "approval-1", approved: true }];
    const options = baseOptions();
    options.harnessExecutionTarget.runtimeId = "runtime-2";
    await runHarnessTurn(options as any, "none");
    expect(prepareLocalHarnessTurn).not.toHaveBeenCalled();
    expect(harnessState.create).not.toHaveBeenCalled();
  });

  it("refuses unrestricted direct turns before preparing a local runtime", async () => {
    const options = baseOptions();
    options.harnessExecutionTarget.permissionProfile = "unrestricted";
    await runHarnessTurn(options as any, "none");
    expect(prepareLocalHarnessTurn).not.toHaveBeenCalled();
    expect(harnessState.create).not.toHaveBeenCalled();
  });

  it("discards state after a one-shot run without a continuity lane", async () => {
    await runHarnessTurn(baseOptions({ chatSessionId: undefined }) as any, "none");
    expect(claimHarnessSessionState).not.toHaveBeenCalled();
    expect(harnessState.session.destroy).toHaveBeenCalledOnce();
    expect(harnessState.teardown).toHaveBeenCalledOnce();
    expect(harnessState.discardState).toHaveBeenCalledOnce();
  });

  it("discards an approval suspension whose commit failed", async () => {
    vi.mocked(commitHarnessSessionState).mockResolvedValueOnce(false);
    harnessState.streamParts = [{ type: "tool-approval-request", approvalId: "approval-1", toolCallId: "call-1" }];
    await runHarnessTurn(baseOptions() as any, "none");
    expect(harnessState.discardState).toHaveBeenCalledOnce();
  });

  it.each(["stop", "error", "persist-failure"])(
    "preserves the saved conversation on turn 3 after turn 2 ends with %s",
    async (failure) => {
      let saved: any;
      let persistFails = false;
      const options = baseOptions({
        onConversationComplete: async (_messages: unknown, _trace: unknown, commit: unknown) => {
          if (persistFails) return { outcome: "failed" };
          saved = commit;
          return { outcome: "saved" };
        },
      });
      await runHarnessTurn(options as any, "none");
      const firstState = saved;
      vi.mocked(claimHarnessSessionState).mockResolvedValue({
        ok: true, leaseId: "lease-2", stateVersion: 2,
        fingerprintChanged: false, state: firstState,
      } as any);
      if (failure === "persist-failure") {
        persistFails = true;
      } else {
        harnessState.streamError = failure === "stop"
          ? new DOMException("Stopped", "AbortError")
          : new Error("Turn failed");
      }
      await runHarnessTurn(options as any, "none");
      expect(harnessState.stateExists).toBe(true);
      expect(harnessState.discardState).not.toHaveBeenCalled();
      expect(releaseHarnessSessionState).toHaveBeenCalled();
      expect(saved).toBe(firstState);
      harnessState.streamError = null;
      persistFails = false;

      const result = await runHarnessTurn(options as any, "ui");
      const stream = await result.response!.text();
      expect(stream).not.toContain('"type":"data-harness-reset"');
      expect(harnessState.create).toHaveBeenLastCalledWith({
        sessionId: firstState.harnessSessionId,
        resumeFrom: expect.objectContaining({
          type: "resume-session",
          harnessId: "claude-code",
          specificationVersion: "harness-v1",
          data: { claudeSessionId: firstState.harnessSessionId },
        }),
      });
      expect(saved.harnessSessionId).toBe(firstState.harnessSessionId);
      expect(saved).not.toBe(firstState);
      expect(stream).toContain("Done");
    },
  );

  it("rejects an approval whose local state was removed", async () => {
    resume(true);
    harnessState.stateExists = false;
    harnessState.continuations = [{ type: "tool-approval-response", approvalId: "approval-1", approved: true }];
    await runHarnessTurn(baseOptions() as any, "none");
    expect(harnessState.create).not.toHaveBeenCalled();
    expect(harnessState.teardown).toHaveBeenCalledOnce();
  });

  it("does not create an unrelated fresh session on a local resume failure", async () => {
    resume();
    harnessState.create.mockImplementationOnce(() => { throw new Error("bad resume"); });
    await runHarnessTurn(baseOptions() as any, "none");
    expect(harnessState.create).toHaveBeenCalledOnce();
    expect(harnessState.teardown).toHaveBeenCalledOnce();
    expect(harnessState.discardState).not.toHaveBeenCalled();
    expect(releaseHarnessSessionState).toHaveBeenCalled();
  });

  describe("a runtime whose pending approval lives in its process (local Codex)", () => {
    beforeEach(() => {
      harnessState.liveApprovalRuntime = true;
      harnessState.session.suspendTurn.mockImplementation(async () => ({
        type: "continue-turn",
        data: { bridge: { port: 4100, token: "gen-1", lastSeenEventId: 7 } },
      }));
    });

    function pausedLane() {
      vi.mocked(claimHarnessSessionState).mockResolvedValue({
        ok: true, leaseId: "lease-1", stateVersion: 1, fingerprintChanged: false,
        state: {
          harnessSessionId: "local-session", computerId: "machine-1:runtime-1",
          resumeState: {
            type: "continue-turn",
            data: { bridge: { port: 4100, token: "gen-1", lastSeenEventId: 7 } },
          },
          awaitingApproval: true,
        },
      } as any);
    }

    it("parks the live runtime at an approval pause instead of tearing it down", async () => {
      harnessState.streamParts = [{ type: "tool-approval-request", approvalId: "approval-1", toolCallId: "call-1" }];
      harnessState.session.suspendTurn.mockImplementationOnce(async () => ({
        type: "continue-turn",
        data: { bridge: { port: 4100, token: "gen-1", lastSeenEventId: 7 } },
        pendingToolApprovals: [{ approvalId: "approval-1", toolCallId: "call-1" }],
      }));
      const onStreamComplete = vi.fn();
      const result = await runHarnessTurn(baseOptions({ harness: "codex", onStreamComplete }) as any, "ui");
      await result.response!.text();
      expect(result.messageHistory).toContainEqual(expect.objectContaining({
        role: "assistant",
        content: expect.arrayContaining([{ type: "tool-approval-request", approvalId: "approval-1", toolCallId: "call-1" }]),
      }));
      expect(commitHarnessSessionState).toHaveBeenCalledWith(expect.objectContaining({ awaitingApproval: true }));
      expect(harnessState.park).toHaveBeenCalledWith({ generation: "gen-1", pendingApprovalIds: ["approval-1"] });
      expect(onStreamComplete).toHaveBeenCalledWith({
        state: "awaiting",
        reason: "approval",
        resumable: true,
        dispatch: "not-started",
      });
      // The parked record owns cleanup now: no teardown, no discard, and the
      // process is not handed back to ordinary teardown either.
      expect(harnessState.teardown).not.toHaveBeenCalled();
      expect(harnessState.discardState).not.toHaveBeenCalled();
      expect(harnessState.unpark).not.toHaveBeenCalled();
    });

    it("returns the same approval pause from headless execution", async () => {
      harnessState.streamParts = [{ type: "tool-approval-request", approvalId: "approval-1", toolCallId: "call-1" }];
      harnessState.session.suspendTurn.mockImplementationOnce(async () => ({
        type: "continue-turn",
        data: { bridge: { port: 4100, token: "gen-1", lastSeenEventId: 7 } },
        pendingToolApprovals: [{ approvalId: "approval-1", toolCallId: "call-1" }],
      }));

      const result = await runHarnessTurn(baseOptions({ harness: "codex" }) as any, "none");

      expect(result.turnResult).toEqual({
        state: "awaiting",
        reason: "approval",
        resumable: true,
        dispatch: "not-started",
      });
    });

    it("ends the parked session when a Stop lands while the paused response is still open", async () => {
      // The pause won the race: the runtime parked, then the Stop arrived
      // before the response closed. Ignored, the parked process (and its
      // still-running command) lived on until the idle TTL.
      const stop = new AbortController();
      harnessState.park.mockImplementation(() => {
        stop.abort();
        return parkRegistry.park;
      });
      harnessState.streamParts = [{ type: "tool-approval-request", approvalId: "approval-1", toolCallId: "call-1" }];
      await runHarnessTurn(baseOptions({ harness: "codex", abortSignal: stop.signal }) as any, "none");
      expect(harnessState.park).toHaveBeenCalled();
      // Its own park: one a newer turn has since adopted is not its to end.
      expect(parkRegistry.endIfWaiting).toHaveBeenCalledWith(parkRegistry.park, "stopped");
    });

    it("leaves a parked session alone once its response has closed", async () => {
      const socket = new AbortController();
      harnessState.streamParts = [{ type: "tool-approval-request", approvalId: "approval-1", toolCallId: "call-1" }];
      await runHarnessTurn(baseOptions({ harness: "codex", abortSignal: socket.signal }) as any, "none");
      expect(harnessState.park).toHaveBeenCalled();
      // A later disconnect is not a Stop of this turn: the session is waiting
      // for a decision and must stay parked.
      socket.abort();
      expect(parkRegistry.endIfWaiting).not.toHaveBeenCalled();
    });

    it("tears down as usual when the session was ended before it could park", async () => {
      harnessState.park.mockReturnValue(null);
      harnessState.streamParts = [{ type: "tool-approval-request", approvalId: "approval-1", toolCallId: "call-1" }];
      await runHarnessTurn(baseOptions({ harness: "codex" }) as any, "none");
      expect(harnessState.teardown).toHaveBeenCalledOnce();
    });

    it("never parks a pause whose continuation could not be committed", async () => {
      vi.mocked(commitHarnessSessionState).mockResolvedValueOnce(false);
      harnessState.streamParts = [{ type: "tool-approval-request", approvalId: "approval-1", toolCallId: "call-1" }];
      await runHarnessTurn(baseOptions({ harness: "codex" }) as any, "none");
      expect(harnessState.park).not.toHaveBeenCalled();
      expect(harnessState.teardown).toHaveBeenCalledOnce();
    });

    it("delivers the decision to the parked process generation and hands it back after", async () => {
      pausedLane();
      harnessState.continuations = [{ type: "tool-approval-response", approvalId: "approval-1", approved: true }];
      await runHarnessTurn(baseOptions({ harness: "codex" }) as any, "none");
      expect(prepareLocalHarnessTurn).toHaveBeenCalledWith(expect.objectContaining({
        sessionId: "local-session",
        approvalContinuation: { generation: "gen-1", approvalIds: ["approval-1"] },
      }));
      expect(harnessState.create).toHaveBeenCalledWith(expect.objectContaining({
        sessionId: "local-session", continueFrom: expect.any(Object),
      }));
      // Finished without pausing again: back to ordinary teardown, in order.
      expect(harnessState.unpark).toHaveBeenCalledOnce();
      expect(harnessState.unpark.mock.invocationCallOrder[0]).toBeLessThan(
        harnessState.teardown.mock.invocationCallOrder[0]!,
      );
    });

    it("refuses a decision when the parked runtime refuses it, running nothing", async () => {
      pausedLane();
      harnessState.continuations = [{ type: "tool-approval-response", approvalId: "approval-1", approved: true }];
      vi.mocked(prepareLocalHarnessTurn).mockResolvedValueOnce({
        ok: false, status: "approval-duplicate-approval",
        message: "This approval was already answered; the action will not run twice.",
      } as any);
      await runHarnessTurn(baseOptions({ harness: "codex" }) as any, "none");
      expect(harnessState.create).not.toHaveBeenCalled();
    });

    it("refuses a decision with no recorded process generation instead of replaying it", async () => {
      vi.mocked(claimHarnessSessionState).mockResolvedValue({
        ok: true, leaseId: "lease-1", stateVersion: 1, fingerprintChanged: false,
        state: {
          harnessSessionId: "local-session", computerId: "machine-1:runtime-1",
          resumeState: { type: "continue-turn", data: {} },
          awaitingApproval: true,
        },
      } as any);
      harnessState.continuations = [{ type: "tool-approval-response", approvalId: "approval-1", approved: true }];
      await runHarnessTurn(baseOptions({ harness: "codex" }) as any, "none");
      expect(prepareLocalHarnessTurn).not.toHaveBeenCalled();
      expect(harnessState.create).not.toHaveBeenCalled();
    });
  });
  describe("an unattended local Codex eval (D2/D6)", () => {
    const defaultPrepare = vi.mocked(prepareLocalHarnessTurn).getMockImplementation();
    afterEach(() => {
      if (defaultPrepare) vi.mocked(prepareLocalHarnessTurn).mockImplementation(defaultPrepare);
    });
    const codexEval = (overrides: Record<string, unknown> = {}) =>
      baseOptions({
        harness: "codex",
        modelId: "openai/gpt-5.5",
        sourceType: "eval",
        ...(overrides.sourceType === "direct" ? {} : {
          evalIterationId: "iteration-1",
          evalExecutionAttemptId: "attempt-1",
          evalHostConfigId: "host-config-1",
        }),
        chatSessionId: undefined,
        harnessExecutionTarget: {
          kind: "local-native", machineId: "machine-1", runtimeId: "runtime-1",
          workspaceGrantId: "scratch-1", permissionProfile: "unrestricted",
          policyVersion: "v1", grantToken: "grant", actingUserId: "user-1",
        },
        ...overrides,
      });

    beforeEach(() => {
      harnessState.liveApprovalRuntime = true;
      // Preparation resolves the same manifest mapping: unrestricted → allow-all.
      vi.mocked(prepareLocalHarnessTurn).mockImplementation(async (args: any) => ({
        ok: true,
        prepared: {
          plan: { runtime: { runtimeId: "runtime-1" } },
          sandbox: {}, auth: {}, sandboxWorkDir: "project",
          homeDir: "/private/local/home",
          permissionMode:
            args?.scope !== "unattended" || args?.requireToolApproval ? "allow-reads" : args?.target?.permissionProfile === "unrestricted" ? "allow-all" : "allow-edits",
          sessionStateExists: harnessState.stateExists,
          teardown: harnessState.teardown,
          discardState: harnessState.discardState,
          park: harnessState.park,
          unpark: harnessState.unpark,
        },
      }) as any);
      harnessState.adapterOverrides = {
        id: "codex",
        displayName: "Codex",
        mcpDelivery: "mcpjam",
        mcpNativeDelivery: undefined,
        acceptsSandboxPolicy: true,
      };
    });

    it("builds the runtime allow-all inside the explicit workspace-write sandbox", async () => {
      await runHarnessTurn(codexEval() as any, "none");
      expect(harnessState.createRuntime).toHaveBeenCalledWith(
        expect.objectContaining({
          sandboxPolicy: {
            type: "workspaceWrite",
            writableRoots: [],
            networkAccess: false,
            excludeSlashTmp: true,
            excludeTmpdirEnvVar: false,
          },
        }),
      );
      expect(harnessState.agentOptions.permissionMode).toBe("allow-all");
    });

    it("never hands the sandbox policy to an attended Playground turn", async () => {
      await runHarnessTurn(
        baseOptions({ harness: "codex", modelId: "openai/gpt-5.5" }) as any,
        "none",
      );
      expect(harnessState.createRuntime).toHaveBeenCalled();
      expect(
        (harnessState.createRuntime.mock.calls[0] as unknown[])[0],
      ).not.toHaveProperty("sandboxPolicy");
    });

    it("refuses an unrestricted target outside an eval or swarm, before preparing anything", async () => {
      await runHarnessTurn(
        codexEval({ sourceType: "direct", evalIterationId: undefined, chatSessionId: "chat-1" }) as any,
        "none",
      );
      expect(prepareLocalHarnessTurn).not.toHaveBeenCalled();
      expect(harnessState.createRuntime).not.toHaveBeenCalled();
    });

    it("refuses to run unattended on a transport that cannot apply the sandbox", async () => {
      harnessState.adapterOverrides = {
        ...harnessState.adapterOverrides,
        acceptsSandboxPolicy: false,
      };
      await runHarnessTurn(codexEval() as any, "none");
      expect(harnessState.createRuntime).not.toHaveBeenCalled();
    });

    it("skips member evidence for the host-executed engine and reports narration grading", async () => {
      const onHarnessEvidenceDecision = vi.fn();
      await runHarnessTurn(
        codexEval({ onHarnessEvidenceDecision }) as any,
        "none",
      );
      expect(localHarnessEvidence).not.toHaveBeenCalled();
      expect(onHarnessEvidenceDecision).toHaveBeenCalledWith(
        expect.objectContaining({ captureEnabled: false, gradingSource: "narration" }),
      );
    });
  });
  it("keeps the local runtime fingerprint and session when Tool Approval flips", async () => {
    let saved: any;
    const options = baseOptions({ requireToolApproval: true, onConversationComplete: async (_messages: unknown, _trace: unknown, commit: unknown) => { saved = commit; return { outcome: "saved" }; } });
    await runHarnessTurn(options as any, "none");
    const fingerprint = vi.mocked(claimHarnessSessionState).mock.calls[0]![0].runtimeFingerprint;
    vi.mocked(claimHarnessSessionState).mockResolvedValue({ ok: true, leaseId: "lease-2", stateVersion: 2, fingerprintChanged: false, state: saved } as any);
    await runHarnessTurn({ ...options, requireToolApproval: false } as any, "none");
    expect(vi.mocked(claimHarnessSessionState).mock.calls[1]![0].runtimeFingerprint).toBe(fingerprint);
    expect(harnessState.create).toHaveBeenLastCalledWith({
      sessionId: saved.harnessSessionId,
      resumeFrom: expect.objectContaining({
        type: "resume-session",
        harnessId: "claude-code",
        specificationVersion: "harness-v1",
        data: { claudeSessionId: saved.harnessSessionId },
      }),
    });
    expect(harnessState.agentOptions.permissionMode).toBe("allow-reads");
  });

  it("keeps always-floor host tools gated with local Off", async () => {
    harnessState.streamParts = [{ type: "tool-approval-request", approvalId: "host-approval", toolCallId: "host-call" }];
    await runHarnessTurn(baseOptions({ requireToolApproval: false, builtInTools: { workspace_write: markServerVerifiedApproval({ needsApproval: true, execute: vi.fn() }) } }) as any, "none");
    expect(harnessState.agentOptions.toolApproval).toEqual({ workspace_write: "user-approval" });
    expect(commitHarnessSessionState).toHaveBeenCalledWith(expect.objectContaining({ awaitingApproval: true }));
  });


  describe("on the organization's own key", () => {
    const ORG_SELECTION: ModelSelection = {
      source: "org",
      modelId: "anthropic/claude-sonnet-4.6",
      connectionRef: { kind: "orgProvider", id: "conn_1" },
      fallback: { provider: "none", model: "none" },
    };
    const ADAPTER_STATE = {
      type: "resume-session",
      harnessId: "claude-code",
      specificationVersion: "harness-v1",
      data: { claudeSessionId: "local-session" },
    };
    /** Each preparation's lease names the next revision in `revisions`. */
    function leasesOn(...revisions: string[]) {
      for (const revision of revisions) leaseOn(revision);
    }
    function leaseOn(revision: string) {
      vi.mocked(prepareLocalHarnessTurn).mockImplementationOnce(
        async () =>
          ({
            ok: true,
            prepared: {
              plan: { runtime: { runtimeId: "runtime-1" } },
              sandbox: {},
              auth: {},
              sandboxWorkDir: "project",
              homeDir: "/private/local/home",
              permissionMode: "allow-reads",
              sessionStateExists: harnessState.stateExists,
              teardown: harnessState.teardown,
              discardState: harnessState.discardState,
              park: harnessState.park,
              unpark: harnessState.unpark,
              brokerRunId: "run_local",
              orgUpstream: {
                credentialSource: "org",
                profile: "anthropic-native",
                nativeModelId: "claude-sonnet-4-6",
                credentialRevision: revision,
              },
            },
          }) as never,
      );
    }
    function claimStampedWith(revision: string) {
      vi.mocked(claimHarnessSessionState).mockResolvedValue({
        ok: true,
        leaseId: "lease-1",
        stateVersion: 1,
        fingerprintChanged: false,
        state: {
          harnessSessionId: "local-session",
          computerId: "machine-1:runtime-1",
          resumeState: stampOrgCredentialRevision(ADAPTER_STATE, revision),
        },
      } as never);
    }
    /** The local org turn, typed: overrides replace any field. */
    const orgOptions = (
      overrides: Partial<MCPJamHandlerOptions> = {},
    ): MCPJamHandlerOptions =>
      localOptions({
        modelId: "claude-sonnet-4-6",
        modelSelection: ORG_SELECTION,
        ...overrides,
      });
    const runOwnedTarget = () => ({
      ...orgOptions().harnessExecutionTarget!,
      localSessionId: "local-session",
    });

    it("a renamed connection (same key) resumes the same local session", async () => {
      claimStampedWith("rev_a");
      leasesOn("rev_a");
      await runHarnessTurn(orgOptions(), "none");
      expect(prepareLocalHarnessTurn).toHaveBeenCalledOnce();
      expect(prepareLocalHarnessTurn).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionId: "local-session",
          modelSelection: ORG_SELECTION,
        }),
      );
      expect(harnessState.create).toHaveBeenLastCalledWith({
        sessionId: "local-session",
        resumeFrom: ADAPTER_STATE,
      });
    });

    it("a replaced key prepares again under a FRESH session id and starts fresh", async () => {
      claimStampedWith("rev_a");
      leasesOn("rev_b", "rev_b");
      await runHarnessTurn(orgOptions(), "none");
      expect(prepareLocalHarnessTurn).toHaveBeenCalledTimes(2);
      const calls = vi.mocked(prepareLocalHarnessTurn).mock.calls;
      expect(calls[0]![0].sessionId).toBe("local-session");
      const freshId = calls[1]![0].sessionId;
      expect(freshId).not.toBe("local-session");
      expect(freshId).toMatch(/^local-/);
      // The first preparation, on the old session, was torn down.
      expect(harnessState.teardown).toHaveBeenCalled();
      // The runtime starts a fresh session under the new id — never the old
      // account's session, never resuming its transcript.
      expect(harnessState.create).toHaveBeenLastCalledWith(
        expect.objectContaining({ sessionId: freshId }),
      );
      expect(
        (harnessState.create.mock.lastCall?.[0] as Record<string, unknown>)
          ?.resumeFrom,
      ).toBeUndefined();
    });

    it("a run that owns its session id fails the attempt on a replaced key", async () => {
      // A run's cleanup removes ITS session id's state and no other, so a
      // fresh id would outlive the run: the attempt fails instead.
      claimStampedWith("rev_a");
      leasesOn("rev_b");
      const events: MCPJamEngineErrorEvent[] = [];
      await runHarnessTurn(
        orgOptions({
          harnessExecutionTarget: runOwnedTarget(),
          onEngineError: (event) => events.push(event),
        }),
        "none",
      );
      expect(prepareLocalHarnessTurn).toHaveBeenCalledOnce();
      expect(harnessState.teardown).toHaveBeenCalled();
      expect(harnessState.create).not.toHaveBeenCalled();
      expect(events.at(-1)?.message).toMatch(/replaced during this run/);
    });

    it("a teardown that fails is logged; the turn still reports the key change", async () => {
      claimStampedWith("rev_a");
      leasesOn("rev_b");
      harnessState.teardown.mockRejectedValueOnce(new Error("stop failed"));
      const warn = vi.spyOn(logger, "warn");
      const events: MCPJamEngineErrorEvent[] = [];
      await runHarnessTurn(
        orgOptions({
          harnessExecutionTarget: runOwnedTarget(),
          onEngineError: (event) => events.push(event),
        }),
        "none",
      );
      expect(warn).toHaveBeenCalledWith(
        "[harness] local preparation teardown failed",
        { error: "stop failed" },
      );
      expect(events.at(-1)?.message).toMatch(/replaced during this run/);
    });

    it("an approval waiting across a key replacement does not run", async () => {
      vi.mocked(claimHarnessSessionState).mockResolvedValue({
        ok: true,
        leaseId: "lease-1",
        stateVersion: 1,
        fingerprintChanged: false,
        state: {
          harnessSessionId: "local-session",
          computerId: "machine-1:runtime-1",
          resumeState: stampOrgCredentialRevision(ADAPTER_STATE, "rev_a"),
          awaitingApproval: true,
        },
      } as never);
      harnessState.continuations = [
        { approvalId: "approval-1", approved: true },
      ];
      leasesOn("rev_b");
      const events: MCPJamEngineErrorEvent[] = [];
      await runHarnessTurn(
        orgOptions({ onEngineError: (event) => events.push(event) }),
        "none",
      );
      expect(prepareLocalHarnessTurn).toHaveBeenCalledOnce();
      expect(harnessState.create).not.toHaveBeenCalled();
      expect(events.at(-1)?.message).toMatch(/key was replaced/);
    });
  });

  describe("a local Codex runtime kept between turns", () => {
    const BRIDGE = { type: "resume-session", harnessId: "codex", data: { thread: "t-1", bridge: { port: 4100, token: "gen-7", sandboxId: "local-session" } } };
    const codexTurn = (overrides: Record<string, unknown> = {}) =>
      baseOptions({ harness: "codex", agentLoop: "codex", ...overrides });
    const committed = (stateVersion = 4) =>
      vi.mocked(claimHarnessSessionState).mockResolvedValue({
        ok: true, leaseId: "lease-1", stateVersion, fingerprintChanged: false,
        state: { harnessSessionId: "local-session", computerId: "machine-1:runtime-1", resumeState: BRIDGE },
      } as any);
    beforeEach(() => {
      vi.stubEnv("MCPJAM_LOCAL_KEEP_AGENT", "true");
      harnessState.adapterOverrides = { id: "codex" };
    });

    it("asks to adopt the runtime the committed state names, and keeps its own at the end", async () => {
      committed(4);
      harnessState.session.detach.mockResolvedValueOnce(BRIDGE as never);
      await runHarnessTurn(codexTurn() as never, "none");
      expect(prepareLocalHarnessTurn).toHaveBeenCalledWith(expect.objectContaining({
        sessionId: "local-session",
        keptRuntime: { fingerprint: expect.stringMatching(/^[0-9a-f]{64}$/), committed: { generation: "gen-7", stateVersion: 4 } },
      }));
      const asked = vi.mocked(prepareLocalHarnessTurn).mock.calls[0]![0].keptRuntime!;
      // Kept for the state version this turn's commit produces, judged on the
      // tool calls the turn made (none here).
      expect(harnessState.parkTurn).toHaveBeenCalledWith({ kept: asked, resumeState: BRIDGE, stateVersion: 5, toolCalls: [] });
      expect(harnessState.teardown).not.toHaveBeenCalled();
      expect(parkRegistry.endIfWaiting).not.toHaveBeenCalled();
    });

    it("hands the keep decision every tool call the turn made", async () => {
      committed(4);
      harnessState.streamParts = [
        { type: "tool-call", toolCallId: "call-1", toolName: "bash", input: { command: "sleep 600" } },
        { type: "tool-result", toolCallId: "call-1", toolName: "bash", output: "started" },
        { type: "finish", finishReason: "stop" },
      ];
      await runHarnessTurn(codexTurn() as never, "none");
      expect(harnessState.parkTurn).toHaveBeenCalledWith(expect.objectContaining({
        toolCalls: [expect.objectContaining({ toolCallId: "call-1", toolName: "bash" })],
      }));
    });

    it("asks to adopt only a runtime kept under the same Tool Approval setting", async () => {
      committed(4);
      await runHarnessTurn(codexTurn({ requireToolApproval: false }) as never, "none");
      await runHarnessTurn(codexTurn({ requireToolApproval: true }) as never, "none");
      const [off, on] = vi.mocked(prepareLocalHarnessTurn).mock.calls.map(([args]) => args.keptRuntime!.fingerprint);
      expect(off).not.toBe(on);
    });

    it("resumes an adopted runtime from its live bridge, not from disk", async () => {
      committed(4);
      harnessState.keptRuntime = true;
      await runHarnessTurn(codexTurn() as never, "none");
      expect(harnessState.create).toHaveBeenLastCalledWith({ sessionId: "local-session", resumeFrom: BRIDGE });
    });

    it("resumes from disk as before when nothing was kept", async () => {
      committed(4);
      await runHarnessTurn(codexTurn() as never, "none");
      expect(harnessState.create).toHaveBeenLastCalledWith({
        sessionId: "local-session",
        resumeFrom: { ...BRIDGE, data: { thread: "t-1" } },
      });
    });

    it("ends the kept runtime when the turn's commit did not land", async () => {
      committed(4);
      await runHarnessTurn(codexTurn({
        onConversationComplete: vi.fn(async () => ({ outcome: "failed", failureKind: "exception" })),
      }) as never, "none");
      expect(harnessState.parkTurn).toHaveBeenCalledOnce();
      expect(parkRegistry.endIfWaiting).toHaveBeenCalledWith(parkRegistry.park, "continuation-failed");
    });

    it("is not ended by its turn's late Stop once the next turn adopted it", async () => {
      // Turn N commits and keeps its runtime; turn N+1 adopts it while N's
      // response is still open; then N's request aborts. N+1 keeps running.
      committed(4);
      const end = vi.fn(async (_reason: string) => {});
      const parkedFor = { sessionId: "local-session", generation: "gen-7", userId: "user-1", projectId: "project-1" };
      harnessState.parkTurn.mockImplementationOnce(async () => parkLocalTurn({
        ...parkedFor, harnessId: "codex", runtimeDigest: "sha256:pack", stateVersion: 5,
        fingerprint: "config", resources: {}, end, isAlive: () => true, holdModelTraffic: () => {},
      }));
      const stop = new AbortController();
      try {
        await runHarnessTurn(codexTurn({
          abortSignal: stop.signal,
          onConversationComplete: vi.fn(async () => {
            expect(claimLocalTurnPark({ ...parkedFor, stateVersion: 5, fingerprint: "config" }).ok).toBe(true);
            stop.abort();
            return { outcome: "saved" };
          }),
        }) as never, "none");
        expect(parkRegistry.endIfWaiting).toHaveBeenCalledWith(expect.objectContaining(parkedFor), "stopped");
        expect(end).not.toHaveBeenCalled();
        expect(describeParkedLocalSession("local-session")?.state).toBe("continuing");
      } finally {
        resetApprovalParkForTests();
      }
    });

    it("tears down as before when the runtime was not kept", async () => {
      committed(4);
      harnessState.parkTurn.mockResolvedValueOnce(null);
      await runHarnessTurn(codexTurn() as never, "none");
      expect(harnessState.teardown).toHaveBeenCalledOnce();
      expect(parkRegistry.endIfWaiting).not.toHaveBeenCalled();
    });

    it("reports an adopted runtime to the turn's event as a warm start on this machine", async () => {
      committed(4);
      harnessState.keptRuntime = true;
      harnessState.keptOutcome = "adopted";
      const sink = { surface: "web" as const, capture: vi.fn() };
      await runHarnessTurn(codexTurn({
        turnTiming: new TurnTiming({ harnessTurnEvent: sink }),
      }) as never, "none");
      expect(sink.capture).toHaveBeenCalledOnce();
      expect(sink.capture.mock.calls[0]![0]).toMatchObject({
        surface: "local", harness_id: "codex", kind: "follow_up", outcome: "completed",
        start: "warm", fallback_reason: "none",
      });
    });

    it.each([
      "configuration_changed", "superseded", "lifetime", "process_died",
      "runtime_update", "authorization_revoked", "renewal_failed",
      "idle_expired", "evicted", "shutdown", "switched_off",
    ])("reports a runtime it did not adopt (%s) as a resume from saved files that says why", async (reason) => {
      committed(4);
      harnessState.keptOutcome = reason;
      const sink = { surface: "web" as const, capture: vi.fn() };
      await runHarnessTurn(codexTurn({
        turnTiming: new TurnTiming({ harnessTurnEvent: sink }),
      }) as never, "none");
      expect(sink.capture.mock.calls[0]![0]).toMatchObject({
        surface: "local", start: "disk_resume", fallback_reason: reason,
      });
    });

    it("asks for nothing and keeps nothing with the switch off, or for Claude Code", async () => {
      committed(4);
      vi.stubEnv("MCPJAM_LOCAL_KEEP_AGENT", "false");
      await runHarnessTurn(codexTurn() as never, "none");
      vi.stubEnv("MCPJAM_LOCAL_KEEP_AGENT", "true");
      harnessState.adapterOverrides = { id: "claude-code" };
      await runHarnessTurn(baseOptions() as never, "none");
      for (const [args] of vi.mocked(prepareLocalHarnessTurn).mock.calls) {
        expect(args).not.toHaveProperty("keptRuntime");
      }
      expect(harnessState.parkTurn).not.toHaveBeenCalled();
      expect(harnessState.teardown).toHaveBeenCalledTimes(2);
    });
  });
});
