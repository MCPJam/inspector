import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convertToModelMessages } from "ai";
import type { MCPJamHandlerOptions } from "../../mcpjam-stream-handler.js";
import {
  claimParkedLocalSession,
  describeParkedLocalSession,
  noteParkedLocalSessionEnded,
  parkLocalSession,
  releaseParkedLocalSession,
  resetApprovalParkForTests,
} from "../local/approval-park.js";
import {
  endLocalHarnessSession,
  listLocalHarnessSessions,
  registerLocalHarnessSession,
  resetLocalHarnessRegistryForTests,
} from "../local/session-registry.js";

const state = vi.hoisted(() => ({
  saved: null as Record<string, unknown> | null,
  sessionId: "",
  alive: false,
  resumed: 0,
  executions: 0,
  observe: undefined as ((body: Buffer) => void) | undefined,
  teardown: vi.fn(),
  hold: vi.fn(),
  create: vi.fn(),
}));
vi.mock("@ai-sdk/harness/agent", async (original) => ({
  ...(await original<typeof import("@ai-sdk/harness/agent")>()),
  HarnessAgent: class {
    async createSession(options: { sessionId: string }) {
      state.sessionId = options.sessionId;
      state.create(options);
      return {
        sessionId: options.sessionId,
        suspendTurn: async () => ({
          type: "continue-turn",
          harnessId: "claude-code",
          specificationVersion: "harness-v1",
          data: {
            bridge: {
              port: 4100,
              token: "claude-generation",
              lastSeenEventId: 3,
            },
          },
        }),
        detach: async () => ({ type: "resume-session", data: {} }),
        destroy: async () => {},
        stop: async () => ({}),
      };
    }
    async stream() {
      state.observe?.(Buffer.from('{"tools":[{"name":"before"}]}'));
      return {
        fullStream: (async function* () {
          yield {
            type: "tool-call",
            toolCallId: "call-1",
            toolName: "bash",
            input: JSON.stringify({ command: "touch example" }),
            providerExecuted: true,
          };
          yield {
            type: "tool-approval-request",
            approvalId: "a1",
            toolCallId: "call-1",
          };
        })(),
        text: Promise.resolve(""),
      };
    }
    async continueStream(options: {
      toolApprovalContinuations: { approved: boolean }[];
    }) {
      state.resumed++;
      state.observe?.(Buffer.from('{"tools":[{"name":"after"}]}'));
      if (options.toolApprovalContinuations[0]?.approved) state.executions++;
      return {
        fullStream: (async function* () {
          yield { type: "finish", finishReason: "stop" };
        })(),
        text: Promise.resolve("Done"),
      };
    }
  },
}));
vi.mock("../local/pack-bootstrap.js", () => ({
  withLocalRuntimeBootstrap: async (adapter: unknown) => adapter,
}));
vi.mock("../runtime-skills.js", async (original) => ({
  ...(await original<typeof import("../runtime-skills.js")>()),
  skillsFingerprint: () => "empty",
  fetchRuntimeSkills: async () => ({ ok: true, skills: [] }),
  fetchRuntimeSkillFiles: async () => ({ ok: true, files: [] }),
}));
vi.mock("../preseed-adapter-skills.js", () => ({
  clearAdapterSkills: async () => {},
  handOffLegacySkillDirs: async () => {},
  preseedAdapterSkills: async () => {},
}));
vi.mock("../reconcile-skill-dirs.js", () => ({
  reconcileSkillDirs: async () => {},
  appendManagedSkills: async () => {},
}));
vi.mock("../mcp-config.js", async (original) => ({
  ...(await original<typeof import("../mcp-config.js")>()),
  buildHarnessMcpJson: () => ({ mcpServers: {} }),
}));
vi.mock("../harness-session-state.js", async (original) => ({
  ...(await original<typeof import("../harness-session-state.js")>()),
  claimHarnessSessionState: async () => ({
    ok: true,
    leaseId: "lease-1",
    stateVersion: 1,
    state: state.saved,
    fingerprintChanged: false,
  }),
  commitHarnessSessionState: async (input: Record<string, unknown>) => {
    state.saved = input;
    return true;
  },
  heartbeatHarnessSessionState: async () => "ok",
  releaseHarnessSessionState: async () => {},
}));
vi.mock("../harness-model-broker.js", () => ({
  revokeHarnessModelBroker: async () => {},
}));
vi.mock("../harness-box-reservation.js", () => ({
  reserveHarnessBox: async () => ({ ok: true }),
  renewHarnessBoxReservation: async () => ({ ok: true }),
  releaseHarnessBoxReservation: async () => ({ ok: true }),
}));
vi.mock("../local/evidence.js", () => ({
  localHarnessEvidence: async () => ({
    decision: { captureEnabled: false, gradingSource: "narration" },
  }),
}));
vi.mock("../local/local-turn.js", () => ({
  prepareLocalHarnessTurn: async (args: {
    sessionId: string;
    approvalContinuation?: { generation: string; approvalIds: string[] };
  }) => {
    if (args.approvalContinuation) {
      const claim = claimParkedLocalSession({
        sessionId: args.sessionId,
        ...args.approvalContinuation,
        userId: "user-1",
        projectId: "project-1",
      });
      if (!claim.ok)
        return { ok: false, status: claim.reason, message: claim.message };
    } else {
      state.alive = true;
      registerLocalHarnessSession({
        sessionId: args.sessionId,
        runtimeId: "runtime-1",
        workspaceGrantId: "workspace-1",
        gateway: null,
        brokerRunId: null,
        revokeLease: null,
        releaseRuntime: null,
        startedAt: Date.now(),
        onEnded: () => noteParkedLocalSessionEnded(args.sessionId),
        stop: async () => {
          state.alive = false;
          state.teardown();
          return { stopped: true };
        },
      });
    }
    return {
      ok: true,
      prepared: {
        observeClaude: (observe: (body: Buffer) => void) => {
          state.observe = observe;
        },
        plan: { runtime: { runtimeId: "runtime-1" } },
        sandbox: {},
        auth: {},
        sandboxWorkDir: "project",
        homeDir: "/local/home",
        permissionMode: "allow-reads",
        sessionStateExists: true,
        teardown: () => endLocalHarnessSession(args.sessionId),
        discardState: async () => {},
        park: (input: { generation: string; pendingApprovalIds: string[] }) =>
          parkLocalSession({
            sessionId: args.sessionId,
            userId: "user-1",
            projectId: "project-1",
            ...input,
            resources: {},
            isAlive: () => state.alive,
            holdModelTraffic: state.hold,
            end: async () => {
              await endLocalHarnessSession(args.sessionId);
            },
          }),
        unpark: () => releaseParkedLocalSession(args.sessionId),
      },
    };
  },
}));

import { runHarnessTurn } from "../run-harness-turn.js";
import { getHarnessAdapter } from "../registry.js";

function options(
  overrides: Partial<MCPJamHandlerOptions> = {},
): MCPJamHandlerOptions {
  return {
    messages: [{ role: "user", content: "write a file" }],
    modelId: "anthropic/claude-haiku-4.5",
    provider: "anthropic",
    systemPrompt: "Use tools.",
    authHeader: "Bearer test",
    projectId: "project-1",
    mcpClientManager: { getServerConfig: vi.fn() } as never,
    selectedServers: [],
    requireToolApproval: true,
    sourceType: "direct",
    chatSessionId: "chat-1",
    harness: "claude-code",
    harnessExecutionTarget: {
      kind: "local-native",
      machineId: "machine-1",
      runtimeId: "runtime-1",
      workspaceGrantId: "workspace-1",
      permissionProfile: "workspace-edits",
      policyVersion: "v1",
      grantToken: "grant",
      actingUserId: "user-1",
    },
    onConversationComplete: async () => ({ outcome: "saved" }),
    ...overrides,
  } as MCPJamHandlerOptions;
}
async function request(input = options()) {
  const result = await runHarnessTurn(input, "ui");
  if (!result.response) throw new Error("expected an HTTP stream response");
  return result.response.text();
}

async function answer(approved: boolean, overrides: Partial<MCPJamHandlerOptions> = {}) {
  const messages = await convertToModelMessages([
    {
      id: "assistant-1",
      role: "assistant",
      parts: [
        {
          type: "dynamic-tool",
          toolName: "bash",
          toolCallId: "call-1",
          input: { command: "touch example" },
          state: "approval-responded",
          providerExecuted: true,
          approval: { id: "a1", approved },
        },
      ],
    },
  ]);
  return request(options({ messages, ...overrides }));
}

beforeEach(() => {
  vi.clearAllMocks();
  state.saved = null;
  state.alive = false;
  state.resumed = 0;
  state.executions = 0;
  state.observe = undefined;
  resetApprovalParkForTests();
  resetLocalHarnessRegistryForTests();
  vi.stubEnv("MCPJAM_HARNESS_BROKER_DELIVERY", "true");
});
afterEach(() => {
  resetApprovalParkForTests();
  resetLocalHarnessRegistryForTests();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("Claude approval through the turn runner's pause and teardown", () => {
  it("binds a new collector on approval without carrying the paused list", async () => {
    const save = vi.fn(async (_messages: unknown, _trace: unknown) => ({
      outcome: "saved" as const,
    }));
    const owner = { isGuest: false, onConversationComplete: save };
    expect(await request(options(owner))).toContain("data-claudeInventory");
    const paused = state.observe;
    expect(await answer(true, owner)).toContain("data-claudeInventory");
    expect(state.observe).not.toBe(paused);
    expect(save.mock.calls.map(([, trace]) => trace)).toMatchObject(
      ["before", "after"].map((name) => ({
        claudeInventory: {
          source: "local",
          attempts: [{ entries: [["inline", name]] }],
        },
      })),
    );
  });

  it.each([true, false])(
    "reattaches across requests for approved=%s",
    async (approved) => {
      expect(getHarnessAdapter("claude-code").liveApprovalRuntime).toBe(true);
      const responseBody = await request();
      expect(responseBody).toContain("tool-approval-request");
      expect(state.saved).toMatchObject({
        resumeState: { data: { bridge: { token: "claude-generation" } } },
      });
      expect(state.hold).toHaveBeenCalledOnce();
      expect(state.teardown).not.toHaveBeenCalled();
      await answer(approved);
      expect(state.resumed).toBe(1);
      expect(state.executions).toBe(Number(approved));
      expect(state.create).toHaveBeenLastCalledWith(
        expect.objectContaining({ continueFrom: expect.any(Object) }),
      );
      expect(state.teardown).toHaveBeenCalledOnce();
      expect(listLocalHarnessSessions()).toHaveLength(0);
      await answer(approved);
      expect(state.resumed).toBe(1);
    },
  );
  it("saves the paused turn with its route receipt and withholds the commit", async () => {
    const onConversationComplete = vi.fn(async () => ({ outcome: "saved" as const }));
    const responseBody = await request(options({ onConversationComplete }));
    expect(responseBody).toContain("tool-approval-request");
    expect(onConversationComplete).toHaveBeenCalledOnce();
    const [, trace, commit] = onConversationComplete.mock.calls[0] as unknown as [
      unknown,
      { harnessMcpAtTurn?: Record<string, unknown> },
      unknown,
    ];
    expect(trace.harnessMcpAtTurn).toMatchObject({
      version: 1,
      upstream: "mcpjam",
      delivery: "mcp-endpoint",
      reasons: expect.arrayContaining(["no servers selected"]),
    });
    // No servers were selected, so no connection can vouch for a handshake.
    expect(trace.harnessMcpAtTurn).not.toHaveProperty("profile");
    expect(commit).toBeUndefined();
  });
  it("survives reload reads then resumes the same pending approval", async () => {
    await request();
    for (let i = 0; i < 2; i++)
      expect(
        describeParkedLocalSession(state.sessionId)?.pendingApprovalIds,
      ).toEqual(["a1"]);
    await answer(true);
    expect(state.executions).toBe(1);
  });
  it("Stop while waiting empties the process registry and refuses a late answer", async () => {
    await request();
    await endLocalHarnessSession(state.sessionId);
    expect(listLocalHarnessSessions()).toHaveLength(0);
    await answer(true);
    expect(state.executions).toBe(0);
    expect(state.resumed).toBe(0);
  });
  it("park expiry stops the process and refuses a late answer", async () => {
    vi.useFakeTimers();
    await request();
    expect(describeParkedLocalSession(state.sessionId)).not.toBeNull();
    await vi.advanceTimersByTimeAsync(30 * 60 * 1000);
    await answer(true);
    await vi.waitFor(() => expect(listLocalHarnessSessions()).toHaveLength(0));
    await answer(true);
    expect(state.resumed).toBe(0);
  });
});
