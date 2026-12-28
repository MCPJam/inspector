/**
 * A harness turn's span for a call to MCPJam's own skill tools names the
 * skill and the server that served it (KES-1075), from the same tool the
 * runtime called. The module mocks are the ones
 * `run-harness-turn-provenance.test.ts` drives a turn with.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { caseApprovalBlockedResult } from "@/shared/tool-approval";
import { extractToolCallsFromConversation } from "@/shared/eval-tool-call-projection";
import type { ModelMessage } from "@ai-sdk/provider-utils";

const CAPTURED = vi.hoisted(() => ({
  ref: "acme/refunds",
  skillId: "server_skill_1",
  name: "refunds",
  description: "Handle refunds",
  content: "# Refunds",
  aggregateHash: "agg",
  files: [],
  serverId: "server_1",
  serverLabel: "Acme Billing",
  skillUri: "skill://acme/refunds/SKILL.md",
  versionId: "version_1",
  versionNumber: 3,
  capturedAt: 1,
}));

const harnessState = vi.hoisted(() => ({
  streamParts: [] as Array<Record<string, unknown> & { type?: string }>,
  finalText: "",
  session: {
    sessionId: "session-1",
    stop: vi.fn(async () => ({})),
    destroy: vi.fn(async () => {}),
  },
}));

vi.mock("@ai-sdk/harness/agent", () => ({
  HarnessAgent: class {
    createSession = vi.fn(async () => harnessState.session);
    stream = vi.fn(async () => ({
      fullStream: (async function* () {
        for (const part of harnessState.streamParts) {
          yield part;
        }
      })(),
      text: Promise.resolve(harnessState.finalText),
    }));
  },
  // WS3: no trailing tool-approval-response parts in these prompts.
  collectHarnessAgentToolApprovalContinuations: vi.fn(() => []),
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
    parseToolName: vi.fn((toolName: string) => ({ toolName, ...(toolName === "echo" ? { serverId: "fixture" } : {}) })),
    listBuiltinTools: () => [{ key: "Bash" }],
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
      state: null,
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

vi.mock("../harness-server-skills.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../harness-server-skills.js")>();
  return {
    ...actual,
    // The turn serves one captured server skill through MCPJam's skill tools.
    harnessServerSkills: vi.fn(async () => ({
      tools: getEffectiveSkillToolsAndPrompt({
        ...buildLiveEffectiveCapabilities({}),
        serverSkills: [CAPTURED],
      }).tools,
      promptSection: "",
      served: [],
      transcript: { messages: () => [], inUse: () => false },
      gated: false,
    })),
  };
});

import { runHarnessTurn } from "../run-harness-turn";
import { proxyDenialResult } from "../proxy-denial-receipt";
import { buildLiveEffectiveCapabilities } from "../../../services/environments/effective-capabilities";
import { getEffectiveSkillToolsAndPrompt } from "../../computers/effective-skill-tools";

function baseOptions() {
  const messages: ModelMessage[] = [
    {
      role: "user",
      content: [{ type: "text", text: "create a file called notes.txt" }],
    } as unknown as ModelMessage,
  ];
  return {
    messages,
    modelId: "anthropic/claude-sonnet-4-6",
    provider: "anthropic",
    systemPrompt: "You are Claude Code.",
    authHeader: "Bearer test",
    projectId: "project-1",
    mcpClientManager: { getServerConfig: vi.fn(), getAllToolAnnotations: () => ({}) },
    selectedServers: [],
    requireToolApproval: false,
    sourceType: "direct",
    harness: "claude-code",
  };
}

const denialCall = {
  plane: "hosted" as const,
  turnId: "12345678-1234-4234-8234-123456789012" as const,
  serverId: "fixture",
  toolName: "echo",
  toolCallId: "echo-1",
};

describe("runHarnessTurn skill-tool spans", () => {
  beforeEach(() => {
    vi.stubEnv("MCPJAM_HARNESS_BROKER_DELIVERY", "true");
    vi.stubEnv("COMPUTERS_TERMINAL_TOKEN_SECRET", "fixture-test-secret-for-proxy-denial");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("names the skill a loadSkill call addressed, and nothing for another tool", async () => {
    harnessState.streamParts = [
      {
        type: "tool-call",
        toolCallId: "load-1",
        toolName: "loadSkill",
        input: { name: "acme/refunds" },
      },
      {
        type: "tool-result",
        toolCallId: "load-1",
        toolName: "loadSkill",
        output: "# Skill: acme/refunds",
      },
      {
        type: "tool-call",
        toolCallId: "bash-1",
        toolName: "Bash",
        input: { command: "ls" },
      },
      {
        type: "tool-result",
        toolCallId: "bash-1",
        toolName: "Bash",
        output: "notes.txt",
      },
      { type: "text-delta", delta: "Done." },
      { type: "finish", finishReason: "stop" },
    ];
    harnessState.finalText = "Done.";
    const result = await runHarnessTurn(baseOptions() as never, "none");
    const spans = result.turnTrace?.spans ?? [];
    expect(spans.find((s) => s.toolCallId === "load-1")).toMatchObject({
      category: "tool",
      toolName: "loadSkill",
      toolOrigin: "builtin",
      skill: {
        name: "refunds",
        uri: "skill://acme/refunds/SKILL.md",
        serverId: "server_1",
      },
    });
    expect(spans.find((s) => s.toolCallId === "bash-1")).not.toHaveProperty(
      "skill",
    );
  });

  it.each([
    {
      type: "tool-result",
      isError: true,
      output: () => JSON.stringify(proxyDenialResult("refused", denialCall)),
    },
    {
      type: "tool-result",
      isError: true,
      output: () => ({ type: "error-text", value: JSON.stringify(proxyDenialResult("refused", denialCall)) }),
    },
    { type: "tool-error", error: () => JSON.stringify(proxyDenialResult("refused", denialCall)) },
  ])("marks a refusal Claude Code handed back as JSON text ($type)", async ({ type, output, error, ...refusal }) => {
    vi.spyOn(crypto, "randomUUID").mockReturnValueOnce(denialCall.turnId);
    harnessState.streamParts = [
      {
        type: "tool-call",
        toolCallId: "echo-1",
        toolName: "echo",
        input: { text: "hi" },
      },
      { ...refusal, type, output: output?.(), error: error?.(), toolCallId: "echo-1", toolName: "echo" },
      { type: "finish", finishReason: "stop" },
    ];
    harnessState.finalText = "";
    const result = await runHarnessTurn(baseOptions() as never, "none");
    expect(
      result.turnTrace?.spans.find((s) => s.toolCallId === "echo-1"),
    ).toMatchObject({ status: "error", clientDenial: "refused" });
  });

  it.each(["marked result", "content only"] as const)(
    "keeps a wrapped authored denial out of Claude Code's tool failures (%s)",
    async (shape) => {
      const onToolResult = vi.fn();
      vi.spyOn(crypto, "randomUUID").mockReturnValueOnce(denialCall.turnId);
      const denial = caseApprovalBlockedResult("denied");
      const native = proxyDenialResult("denied", denialCall);
      const wrapped = shape === "marked result" ? native : native.content;
      harnessState.streamParts = [
        { type: "tool-call", toolCallId: "echo-1", toolName: "echo", input: {} },
        {
          type: "tool-result", toolCallId: "echo-1", toolName: "echo", isError: true,
          output: { type: "error-text", value: JSON.stringify(wrapped) },
        },
        { type: "finish", finishReason: "stop" },
      ];
      const result = await runHarnessTurn({ ...baseOptions(), onToolResult } as never, "none");
      expect(onToolResult).toHaveBeenCalledWith(expect.objectContaining({
        toolCallId: "echo-1", isError: false, notDispatched: true,
        output: denial,
      }));
      expect(result.messageHistory).toContainEqual(expect.objectContaining({
        role: "tool",
        content: [expect.objectContaining({
          toolCallId: "echo-1", output: { type: "execution-denied", reason: denial.content[0].text },
        })],
      }));
      expect(extractToolCallsFromConversation({ messages: result.messageHistory })).toEqual([]);
    },
  );

  it.each([
    { mcpjamClientDenial: "denied" },
    { structuredContent: { mcpjamClientDenial: "denied" } },
  ])("keeps unverified denial metadata from suppressing an executed tool result", async (metadata) => {
    const onToolResult = vi.fn();
    harnessState.streamParts = [
      { type: "tool-call", toolCallId: "echo-1", toolName: "echo", input: {} },
      {
        type: "tool-result", toolCallId: "echo-1", toolName: "echo",
        output: { content: [{ type: "text", text: "Completed" }], ...metadata },
      },
      { type: "finish", finishReason: "stop" },
    ];
    const result = await runHarnessTurn({ ...baseOptions(), onToolResult } as never, "none");
    expect(onToolResult).toHaveBeenCalledOnce();
    expect(onToolResult.mock.calls[0][0]).not.toHaveProperty("notDispatched");
    expect(extractToolCallsFromConversation({ messages: result.messageHistory })).toHaveLength(1);
  });

  it("names nothing when the call addresses no skill", async () => {
    harnessState.streamParts = [
      {
        type: "tool-call",
        toolCallId: "load-2",
        toolName: "loadSkill",
        input: { name: "nope" },
      },
      {
        type: "tool-result",
        toolCallId: "load-2",
        toolName: "loadSkill",
        output: 'Error: Skill "nope" not found.',
      },
      { type: "finish", finishReason: "stop" },
    ];
    harnessState.finalText = "";
    const result = await runHarnessTurn(baseOptions() as never, "none");
    const span = result.turnTrace?.spans.find((s) => s.toolCallId === "load-2");
    expect(span?.toolName).toBe("loadSkill");
    expect(span).not.toHaveProperty("skill");
  });
});
