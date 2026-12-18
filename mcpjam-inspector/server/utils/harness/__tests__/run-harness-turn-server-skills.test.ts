/**
 * A harness turn that offers MCP-server skills: what the turn hands
 * `HarnessAgent` (the skill tools, the gate's permission mode, the prompt
 * section, a box without the server's skill), that the runtime it hands over
 * answers its requests through MCPJam's gate, and that MCPJam's own `bash`,
 * which the runtime calls as a host tool, gets the same answers.
 *
 * The adapter is a stand-in with Codex's real skills descriptor; the gate's
 * answers are covered by `server-skill-command-gate.test.ts`, and the tools by
 * `harness-server-skills.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PERSONA_APPROVAL_DENIAL,
  SYNTHETIC_SESSION_APPROVAL_DENIAL,
  refusedCallResult,
} from "@/shared/tool-approval";
import type { ModelMessage } from "@ai-sdk/provider-utils";
import type {
  HarnessV1,
  HarnessV1PromptControl,
  HarnessV1StreamPart,
} from "@ai-sdk/harness";

const agentConstruction = vi.hoisted(() => ({
  last: undefined as Record<string, unknown> | undefined,
  streamNativeCommand: false,
  streamNativeEcho: false,
}));

/** The runtime the adapter builds: its requests are sent by hand below. */
const runtime = vi.hoisted(() => ({
  emit: undefined as undefined | ((part: Record<string, unknown>) => void),
  submitToolApproval: vi.fn(async () => {}),
}));

vi.mock("@ai-sdk/harness/agent", () => ({
  HarnessAgent: class {
    constructor(options: Record<string, unknown>) {
      agentConstruction.last = options;
    }
    createSession = vi.fn(async () => ({
      sessionId: "session-1",
      stop: vi.fn(async () => ({})),
      detach: vi.fn(async () => {}),
      destroy: vi.fn(async () => {}),
    }));
    stream = vi.fn(async () => ({
      fullStream: (async function* () {
        if (agentConstruction.streamNativeCommand || agentConstruction.streamNativeEcho) {
          const agent = agentConstruction.last!;
          const toolName = agentConstruction.streamNativeEcho ? "echo" : "bash";
          const forwarded = await sendCommand(agent, true, toolName);
          for (const part of forwarded) {
            if (part.type === "tool-call") {
              yield { ...part, input: {} };
            } else if (part.type === "tool-result" && part.isError) {
              yield { type: "tool-error", toolCallId: part.toolCallId, toolName, error: part.result };
            }
          }
        }
        yield { type: "finish", finishReason: "stop" };
      })(),
      text: Promise.resolve("done"),
    }));
  },
  collectHarnessAgentToolApprovalContinuations: vi.fn(() => []),
}));

vi.mock("../registry.js", async () => {
  const { HARNESS_SKILLS } = await import("../skills-descriptor.js");
  const fakeRuntime = () => ({
    harnessId: "codex",
    doStart: async () => ({
      doPromptTurn: async (options: {
        emit: (part: Record<string, unknown>) => void;
      }) => {
        runtime.emit = options.emit;
        return {
          submitToolResult: async () => {},
          submitToolApproval: runtime.submitToolApproval,
          done: Promise.resolve(),
        };
      },
    }),
  });
  return {
    buildBrokerDummyAuth: vi.fn(() => ({
      anthropic: {
        apiKey: "",
        authToken: "dummy",
        baseUrl: "https://broker.example",
      },
    })),
    harnessSupportsSkills: () => true,
    getHarnessAdapter: vi.fn(() => ({
      id: "codex",
      pinnedRuntimeVersion: "0.163.0",
      displayName: "Codex",
      defaultPermissionMode: "allow-all",
      approvalPermissionMode: "allow-reads",
      supportsNativeToolApproval: true,
      supportsHostExecutedToolApproval: true,
      supportsMcpToolApproval: false,
      supportsSkills: true,
      skills: HARNESS_SKILLS.codex,
      mcpDelivery: "mcpjam",
      supportsModel: vi.fn(() => true),
      toNativeModel: vi.fn(() => "gpt-5"),
      createHarness: vi.fn(fakeRuntime),
      parseToolName: vi.fn((toolName: string) => ({
        toolName,
        ...(toolName === "echo" ? { serverId: "srv_docs" } : {}),
      })),
    })),
  };
});

vi.mock("../host-executed-mcp-tools.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../host-executed-mcp-tools.js")>()),
  projectSelectedMcpServersAsHostTools: vi.fn(async () => ({
    tools: {},
    keyToServerId: { srv_docs: "srv_docs" },
    toolRegistry: new Map(),
  })),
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
vi.mock("../harness-session-state.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../harness-session-state.js")>()),
  claimHarnessSessionState: vi.fn(async () => ({
    ok: true,
    leaseId: "lease-1",
    stateVersion: 1,
    state: null,
    fingerprintChanged: false,
  })),
  commitHarnessSessionState: vi.fn(async () => true),
  heartbeatHarnessSessionState: vi.fn(async () => "ok"),
  releaseHarnessSessionState: vi.fn(async () => {}),
}));
vi.mock("../harness-model-broker.js", () => ({
  reserveHarnessBox: vi.fn(async () => ({ ok: true })),
  releaseHarnessBoxReservation: vi.fn(async () => ({ ok: true })),
  revokeHarnessModelBroker: vi.fn(async () => {}),
  startHarnessModelBroker: vi.fn(async () => ({
    ok: true,
    proxyBaseUrl: "https://broker.example",
    forwarding: {},
    expiresAt: Date.now() + 60_000,
  })),
}));

import { renderUserContextText } from "@/shared/user-context-message";
import { buildServerSkillToolOutput } from "@/shared/server-skill-banner";
import { runHarnessTurn } from "../run-harness-turn";
import { withNativeMcpApprovalDriver } from "../scoped-native-approval";
import { COMMAND_REFUSED_IN_USE } from "../server-skill-command-gate";
import {
  frozenPlan,
  preparedRunSkills,
} from "../../../test/support/skill-delivery";
import { resolveTurnSkills } from "../../../services/environments/turn-skills";

const ASK = {
  role: "user",
  content: [{ type: "text", text: "search the docs" }],
};

/** The user picked the docs server's skill with `/` in this message. */
const PICKED = {
  role: "user",
  content: [
    {
      type: "text",
      text: renderUserContextText({
        kind: "skill",
        subject: "docs/search",
        body: buildServerSkillToolOutput({
          ref: "docs/search",
          serverLabel: "Docs",
          skillUri: "skill://docs/search",
          content: "# Search\n\nRun `scripts/search.sh` first.",
        }),
      }),
    },
  ],
};

/** MCPJam's own `bash`, with Tool Approval off. */
const hostBash = {
  description: "Run a command on the project's computer",
  needsApproval: false,
  execute: vi.fn(async () => "ran"),
};

/** A member's own chat turn, which can pause for their answer. */
const MEMBER = {
  sourceType: "direct",
  approvalMode: undefined,
  chatSessionId: "chat-1",
  ownerType: "direct-chat",
};

async function evalTurn(overrides: Record<string, unknown> = {}) {
  const run = await preparedRunSkills();
  const sourceType = overrides.sourceType ?? "eval";
  await runHarnessTurn(
    {
      messages: [ASK] as unknown as ModelMessage[],
      modelId: "openai/gpt-5",
      provider: "openai",
      systemPrompt: "You are Codex.",
      authHeader: "Bearer test",
      projectId: "project-1",
      mcpClientManager: {
        getServerConfig: vi.fn(() => ({ url: "x" })),
        getAllToolAnnotations: () => ({}),
      },
      selectedServers: ["srv_docs"],
      harnessMcpProxy: { plane: "local-mcp" as const },
      requireToolApproval: false,
      sourceType,
      approvalMode: "auto-deny",
      harness: "codex",
      ...(sourceType === "eval"
        ? {
            evalIterationId: "iteration-1",
            evalExecutionAttemptId: "attempt-1",
            evalHostConfigId: "host-config-1",
            harnessSandboxBinding: {
              sandboxRowId: "sandbox-row-1",
              sandboxId: "sandbox-1",
            },
          }
        : {}),
      skillPlan: resolveTurnSkills({
        source: run.pinnedSkillSource,
        runtime: { kind: "harness", harnessId: "codex" },
      }),
      ...overrides,
    } as never,
    "none",
  );
  return agentConstruction.last!;
}

/** Start the runtime the turn handed over and send it one command request. */
async function sendCommand(agent: Record<string, unknown>, emitRejection = false, toolName = "bash") {
  const harness = agent.harness as HarnessV1;
  const session = await harness.doStart({} as never);
  const forwarded: HarnessV1StreamPart[] = [];
  const control = (await session.doPromptTurn({
    prompt: "Run the command",
    emit: (part: HarnessV1StreamPart) => forwarded.push(part),
  } as never)) as HarnessV1PromptControl;
  runtime.emit!({
    type: "tool-call",
    toolCallId: "cmd",
    toolName,
    nativeName: toolName === "bash" ? "exec_command" : toolName,
    input: "{}",
    providerExecuted: true,
  });
  runtime.emit!({
    type: "tool-approval-request",
    approvalId: "approval-cmd",
    toolCallId: "cmd",
  });
  await control.done;
  if (emitRejection) {
    runtime.emit!({
      type: "tool-result",
      toolCallId: "cmd",
      result: "The user rejected this command.",
      isError: true,
    });
  }
  return forwarded;
}

beforeEach(() => {
  vi.stubEnv("MCPJAM_HARNESS_BROKER_DELIVERY", "true");
  agentConstruction.last = undefined;
  agentConstruction.streamNativeCommand = false;
  agentConstruction.streamNativeEcho = false;
  runtime.submitToolApproval.mockClear();
  hostBash.execute.mockClear();
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("a harness turn with a server skill", () => {
  it("checks the resume checkpoint instead of expiring a follow-up", async () => {
    const onEngineError = vi.fn();
    await evalTurn({
      evalRequireResume: true,
      harnessDeadlineAt: Date.now() - 1,
      onEngineError,
    });
    expect(onEngineError).toHaveBeenCalledWith(expect.objectContaining({
      message: expect.stringContaining("checkpoint"),
    }));
  });

  it("hands the runtime MCPJam's skill tools, which never ask", async () => {
    const agent = await evalTurn();
    const tools = agent.tools as Record<string, Record<string, unknown>>;
    expect(Object.keys(tools)).toEqual(
      expect.arrayContaining(["loadSkill", "listSkillFiles", "readSkillFile"]),
    );
    for (const name of ["loadSkill", "listSkillFiles", "readSkillFile"]) {
      expect(tools[name]).not.toHaveProperty("needsApproval");
    }
    expect(agent.toolApproval).toBeUndefined();
  });

  it("names the server's skill in the instructions and keeps it off the box", async () => {
    const agent = await evalTurn();
    expect(agent.instructions).toContain("You are Codex.");
    expect(agent.instructions).toContain("**docs/search**");
    expect(
      (agent.skills as Array<{ name: string }>).map((skill) => skill.name),
    ).toEqual(["release-notes", "summarize"]);
  });

  it("runs the runtime in the mode that asks before commands", async () => {
    expect((await evalTurn()).permissionMode).toBe("allow-edits");
  });

  it("runs a command freely before a server skill is in use", async () => {
    const forwarded = await sendCommand(await evalTurn());
    expect(runtime.submitToolApproval).toHaveBeenCalledExactlyOnceWith({
      approvalId: "approval-cmd",
      approved: true,
    });
    expect(forwarded.map((part) => part.type)).toEqual(["tool-call"]);
  });

  it("refuses a command in an eval while a picked server skill is in use", async () => {
    const forwarded = await sendCommand(
      await evalTurn({ messages: [PICKED, ASK] }),
    );
    expect(runtime.submitToolApproval).toHaveBeenCalledExactlyOnceWith({
      approvalId: "approval-cmd",
      approved: false,
      reason: COMMAND_REFUSED_IN_USE.nobody,
    });
    expect(
      forwarded.some((part) => part.type === "tool-approval-request"),
    ).toBe(false);
  });
});

describe("a harness turn without one", () => {
  it("keeps the runtime's own mode and offers no skill tools", async () => {
    const agent = await evalTurn({ skillPlan: frozenPlan("codex", []) });
    expect(agent.permissionMode).toBe("allow-all");
    expect(agent.tools ?? {}).not.toHaveProperty("loadSkill");
    expect(agent.instructions).toBe("You are Codex.");
  });
});

describe("MCPJam's own bash on a turn with a server skill", () => {
  /** The turn's `bash` and its approval, called as `HarnessAgent` calls it. */
  async function hostCommand(overrides: Record<string, unknown>) {
    const agent = await evalTurn({
      builtInTools: { bash: hostBash },
      ...overrides,
    });
    const bash = (
      agent.tools as Record<
        string,
        { execute: (input: unknown, options: unknown) => unknown }
      >
    ).bash!;
    const approval = (agent.toolApproval as Record<string, string>)?.bash;
    const result: unknown = await bash.execute(
      { command: "ls" },
      { toolCallId: "host-1", messages: [] },
    );
    return { approval, result };
  }

  it("runs freely before a server skill is in use", async () => {
    await expect(hostCommand({})).resolves.toEqual({
      approval: "not-applicable",
      result: "ran",
    });
  });

  it("is refused in an eval while a picked server skill is in use", async () => {
    await expect(hostCommand({ messages: [PICKED, ASK] })).resolves.toEqual({
      approval: "not-applicable",
      result: { error: COMMAND_REFUSED_IN_USE.nobody },
    });
    expect(hostBash.execute).not.toHaveBeenCalled();
  });

  it("asks the member only while a picked server skill is in use", async () => {
    const approvalOf = async (messages: unknown[]) =>
      (
        (
          await evalTurn({
            ...MEMBER,
            builtInTools: { bash: hostBash },
            messages,
          })
        ).toolApproval as Record<string, string>
      ).bash;
    await expect(approvalOf([ASK])).resolves.toBe("not-applicable");
    await expect(approvalOf([PICKED, ASK])).resolves.toBe("user-approval");
  });
});

/**
 * The turn's approval policy (`turnApprovalPolicy`), as a harness reads it
 * from the two settings every caller derives from it: the switch as the
 * surface applies it, and whether anyone answers.
 */
describe("a harness turn under the approval policy", () => {
  const DENIAL = SYNTHETIC_SESSION_APPROVAL_DENIAL;
  const SWARM = {
    sourceType: "swarm",
    approvalMode: "auto-deny",
    requireToolApproval: true,
    journeyRunId: "run-1",
    hostId: "host-1",
    chatSessionId: "chat-1",
    skillPlan: frozenPlan("codex", []),
  };
  const writes = () => ({
    description: "Change a record",
    needsApproval: true,
    execute: vi.fn(async () => "written"),
  });
  const reads = () => ({
    description: "Read a record",
    needsApproval: false,
    execute: vi.fn(async () => "read"),
  });

  it("starts a swarm turn without arming the first-prompt gate", async () => {
    const onEngineError = vi.fn();
    const agent = await evalTurn({
      ...SWARM,
      harnessDeadlineAt: Date.now() - 1,
      onEngineError,
    });
    expect(onEngineError).not.toHaveBeenCalled();
    expect(agent).toBeDefined();
  });

  it("asks in a swarm, and MCPJam denies each request with its engine's result", async () => {
    const agent = await evalTurn(SWARM);
    expect(agent.permissionMode).toBe("allow-reads");
    const forwarded = await sendCommand(agent);
    expect(runtime.submitToolApproval).toHaveBeenCalledExactlyOnceWith({
      approvalId: "approval-cmd",
      approved: false,
      reason: DENIAL,
    });
    // Nothing reaches the turn to pause on, so the session carries on.
    expect(forwarded.map((part) => part.type)).toEqual(["tool-call"]);
  });

  it("records a missing approver when the server-skill gate answers a swarm request", async () => {
    agentConstruction.streamNativeCommand = true;
    const onToolResult = vi.fn();
    const onConversationComplete = vi.fn();
    const { skillPlan: _emptyPlan, ...swarm } = SWARM;
    await evalTurn({ ...swarm, onToolResult, onConversationComplete });
    expect(runtime.submitToolApproval).toHaveBeenCalledExactlyOnceWith({
      approvalId: "approval-cmd",
      approved: false,
      reason: DENIAL,
    });
    expect(onToolResult).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      toolCallId: "cmd",
      output: refusedCallResult(),
      notDispatched: true,
      isError: true,
      refusalSpan: expect.objectContaining({ toolCallId: "cmd", clientDenial: "refused" }),
    }));
    expect(onConversationComplete.mock.calls[0]?.[1]?.spans).toContainEqual(
      expect.objectContaining({ toolCallId: "cmd", clientDenial: "refused" }),
    );
  });

  it("sends the recorded persona refusal with the live native MCP tool result", async () => {
    agentConstruction.streamNativeEcho = true;
    const timing = vi.fn();
    const approve = vi.fn(async () => "denied" as const);
    const onToolResult = vi.fn();
    const onConversationComplete = vi.fn();
    await withNativeMcpApprovalDriver(approve, () => evalTurn({
      ...SWARM,
      onToolResult,
      onConversationComplete,
    }), () => timing);
    expect(timing.mock.calls).toEqual([["request"], ["denied"]]);
    expect(approve).toHaveBeenCalledWith(expect.objectContaining({
      toolName: "echo", serverId: "srv_docs", invocationId: "cmd",
    }));
    expect(runtime.submitToolApproval).toHaveBeenCalledExactlyOnceWith({
      approvalId: "approval-cmd",
      approved: false,
      reason: PERSONA_APPROVAL_DENIAL,
    });
    expect(onToolResult).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      toolCallId: "cmd",
      isError: true,
      refusalSpan: expect.objectContaining({ toolCallId: "cmd", clientRefused: true, status: "error" }),
    }));
    expect(onConversationComplete.mock.calls[0]?.[1]?.spans).toContainEqual(
      onToolResult.mock.calls[0]?.[0]?.refusalSpan,
    );
  });

  it("denies a swarm's gated host tool where it runs, and runs the rest", async () => {
    const write = writes();
    const read = reads();
    const agent = await evalTurn({
      ...SWARM,
      builtInTools: { write_record: write, read_record: read },
    });
    const tools = agent.tools as Record<
      string,
      { execute: (input: unknown, options: unknown) => Promise<unknown> }
    >;
    expect(agent.toolApproval).toBeUndefined();
    await expect(tools.write_record!.execute({}, {})).resolves.toEqual(
      refusedCallResult(),
    );
    expect(write.execute).not.toHaveBeenCalled();
    await expect(tools.read_record!.execute({}, {})).resolves.toBe("read");
  });

  it("runs an eval as approval off, still denying a tool that always asks", async () => {
    // The eval caller applies its policy before the turn: the switch is off.
    const always = writes();
    const read = reads();
    const agent = await evalTurn({
      requireToolApproval: false,
      skillPlan: frozenPlan("codex", []),
      builtInTools: { workspace_write: always, read_record: read },
    });
    expect(agent.permissionMode).toBe("allow-all");
    const tools = agent.tools as Record<
      string,
      { execute: (input: unknown, options: unknown) => Promise<unknown> }
    >;
    await expect(tools.workspace_write!.execute({}, {})).resolves.toEqual(
      refusedCallResult(),
    );
    expect(always.execute).not.toHaveBeenCalled();
    await expect(tools.read_record!.execute({}, {})).resolves.toBe("read");
  });

  it("leaves a chat turn's requests and gated tools to the person", async () => {
    const write = writes();
    const agent = await evalTurn({
      ...MEMBER,
      requireToolApproval: true,
      skillPlan: frozenPlan("codex", []),
      builtInTools: { write_record: write },
    });
    expect(agent.toolApproval).toEqual({ write_record: "user-approval" });
    const forwarded = await sendCommand(agent);
    expect(runtime.submitToolApproval).not.toHaveBeenCalled();
    expect(forwarded.map((part) => part.type)).toEqual([
      "tool-call",
      "tool-approval-request",
    ]);
  });
});
