/**
 * runner.browser.test.ts — browser-rendered MCP App pipeline wiring in the
 * shared synthetic-session core (`runSyntheticHostSession`).
 *
 * Locks the per-session browser-context lifecycle (create → per-turn
 * setActivePromptIndex + dismissCarriedWidget → dispose-on-every-exit), the
 * Computer Use tool merge + hook threading into `drainAssistantTurn`, the
 * per-turn artifact drain surfaced to `onTurnPersisted`, Cloud Skills wiring,
 * and failure classification. This is the core the swarm runner executes every
 * attempt through, so these are swarm-critical guarantees.
 *
 * Drives the core directly (the scenario batch loop that used to wrap it is
 * gone). Two side-persistence paths are exercised here: the widget-snapshot
 * capture the surface injects via `onTurnPersisted`, and the browser-artifact
 * outbox the core drives itself (`browserArtifacts`) — the latter because its
 * capture-before-teardown ordering is only correct if the CORE owns it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  RunAssistantTurnOptions,
  RunAssistantTurnResult,
} from "../../../utils/assistant-turn.js";
import type { PersonaClientDriver } from "../persona-client-driver.js";
import type { runAssistantTurn } from "../../../utils/assistant-turn.js";
import type { ModelMessage } from "ai";

const runAssistantTurnMock = vi.fn();
const resolveSyntheticModelSourceMock = vi.fn();
const persistChatSessionToConvexMock = vi.fn();
const captureMcpAppWidgetSnapshotsMock = vi.fn();
const prepareChatV2Mock = vi.fn();
const convexMutationMock = vi.fn();
const createBrowserSessionContextMock = vi.fn();
const listCloudRuntimeSkillsMock = vi.fn();
const markUncommittedHarnessLaneUnknownMock = vi.fn();

vi.mock("../../../utils/harness/harness-session-state.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../utils/harness/harness-session-state.js")>()),
  markUncommittedHarnessLaneUnknown: (...args: unknown[]) => markUncommittedHarnessLaneUnknownMock(...args),
}));

// The project catalog is the one skills dependency the runner reaches out to
// itself; everything else about the skill surface is the orchestrator's, and
// `prepareChatV2` is mocked here.
vi.mock("../../../utils/computers/cloud-skill-tools.js", async () => {
  const actual = await vi.importActual<
    typeof import("../../../utils/computers/cloud-skill-tools.js")
  >("../../../utils/computers/cloud-skill-tools.js");
  return {
    ...actual,
    listCloudRuntimeSkills: (...args: unknown[]) =>
      listCloudRuntimeSkillsMock(...args),
  };
});

vi.mock("../../../utils/assistant-turn.js", async () => {
  const actual = await vi.importActual<
    typeof import("../../../utils/assistant-turn.js")
  >("../../../utils/assistant-turn.js");
  return {
    ...actual,
    runAssistantTurn: (...args: unknown[]) => runAssistantTurnMock(...args),
  };
});

vi.mock("../../../utils/org-model-config.js", async () => {
  const actual = await vi.importActual<
    typeof import("../../../utils/org-model-config.js")
  >("../../../utils/org-model-config.js");
  return {
    ...actual,
    resolveSyntheticModelSource: (...args: unknown[]) =>
      resolveSyntheticModelSourceMock(...args),
  };
});

vi.mock("../../../utils/chat-ingestion.js", async () => {
  const actual = await vi.importActual<
    typeof import("../../../utils/chat-ingestion.js")
  >("../../../utils/chat-ingestion.js");
  return {
    ...actual,
    persistChatSessionToConvex: (...args: unknown[]) =>
      persistChatSessionToConvexMock(...args),
  };
});

vi.mock("../../../utils/mcp-app-widget-capture.js", async () => {
  const actual = await vi.importActual<
    typeof import("../../../utils/mcp-app-widget-capture.js")
  >("../../../utils/mcp-app-widget-capture.js");
  return {
    ...actual,
    captureMcpAppWidgetSnapshots: (...args: unknown[]) =>
      captureMcpAppWidgetSnapshotsMock(...args),
  };
});

vi.mock("../../../utils/chat-v2-orchestration.js", async () => {
  const actual = await vi.importActual<
    typeof import("../../../utils/chat-v2-orchestration.js")
  >("../../../utils/chat-v2-orchestration.js");
  return {
    ...actual,
    prepareChatV2: (...args: unknown[]) => prepareChatV2Mock(...args),
  };
});

vi.mock("../../browser-session-context.js", async () => {
  const actual = await vi.importActual<
    typeof import("../../browser-session-context.js")
  >("../../browser-session-context.js");
  return {
    ...actual,
    createBrowserSessionContext: (...args: unknown[]) =>
      createBrowserSessionContextMock(...args),
  };
});

vi.mock("convex/browser", async () => {
  const actual = await vi.importActual<typeof import("convex/browser")>(
    "convex/browser",
  );
  return {
    ...actual,
    ConvexHttpClient: class {
      setAuth() {}
      mutation(...args: unknown[]) {
        return convexMutationMock(...args);
      }
    },
  };
});

import {
  captureAndPersistWidgetSnapshotsForSession,
  runSyntheticHostSession,
  type SyntheticHostSessionAdapter,
} from "../runner.js";
import { SPONSORED_CAPACITY_MESSAGE } from "../../../../shared/swarm-sponsorship.js";
import { preparedTargetSkills } from "../../../test/support/skill-delivery.js";

const TURN_TRACE = {
  turnId: "turn-1",
  promptIndex: 0,
  startedAt: 0,
  endedAt: 1,
  spans: [],
};

/** Ordered call log shared by the fake browser context + engine mock. */
let callOrder: string[] = [];

function buildFakeBrowserContext(opts: { computerUse: boolean }) {
  const artifacts: {
    observations: Array<Record<string, unknown>>;
    steps: Array<Record<string, unknown>>;
  } = { observations: [], steps: [] };
  const ctx = {
    computerUseSupported: opts.computerUse,
    computerUseVersion: opts.computerUse ? ("20250124" as const) : null,
    computerWidgetTools: opts.computerUse
      ? { computer: { fake: true }, finish_widget: { fake: true } }
      : {},
    widgetRenderObservations: [],
    browserInteractionSteps: [],
    prepareAdvertisedTools: opts.computerUse ? vi.fn() : undefined,
    setActivePromptIndex: vi.fn((i: number) => {
      callOrder.push(`setActivePromptIndex:${i}`);
    }),
    noteToolCallInput: vi.fn(),
    handleEngineToolResult: vi.fn(),
    handleDirectToolResultChunk: vi.fn(),
    drainNewArtifacts: vi.fn(() => {
      const out = {
        observations: artifacts.observations,
        steps: artifacts.steps,
      };
      artifacts.observations = [];
      artifacts.steps = [];
      return out;
    }),
    collectVideo: vi.fn(async (): Promise<Buffer | null> => {
      callOrder.push("collectVideo");
      return null;
    }),
    dismissCarriedWidget: vi.fn(async () => {
      callOrder.push("dismissCarriedWidget");
    }),
    dispose: vi.fn(async () => {
      callOrder.push("dispose");
    }),
    /** Test handle: queue artifacts the next drain returns. */
    _queueArtifacts(
      observations: Array<Record<string, unknown>>,
      steps: Array<Record<string, unknown>>,
    ) {
      artifacts.observations = observations;
      artifacts.steps = steps;
    },
  };
  return ctx;
}

/** Records what `onTurnPersisted` saw, mirroring the swarm surface's hook. */
let turnPersistedCalls: Array<{ promptIndex: number }> = [];

function baseAdapter(overrides?: {
  modelId?: string;
  runtime?: Record<string, unknown>;
  persist?: Record<string, unknown>;
  emit?: (payload: unknown) => void;
}) {
  return {
    runId: "run-1",
    projectId: "proj-1",
    chatSessionId: "synth_run-1_p1_0",
    maxTurns: 3,
    // The platform swarm defaults. `maxTurns` bounds how MANY turns a session
    // takes; these bound how long it and each of its turns may take.
    budgets: {
      turnTimeoutMs: 5 * 60_000,
      unitTimeoutMs: 20 * 60_000,
      runTimeoutMs: 2 * 60 * 60_000,
      turnRetries: 2,
      sources: {
        turnTimeoutMs: "default",
        unitTimeoutMs: "default",
        runTimeoutMs: "default",
        turnRetries: "default",
      } as const,
    },
    runtime: {
      modelDefinition: {
        id: overrides?.modelId ?? "anthropic/claude-haiku-4.5",
      } as never,
      systemPrompt: "system",
      requireToolApproval: false,
      ...(overrides?.runtime ?? {}),
    } as never,
    authHeader: "Bearer token",
    managerFactory: async () => ({
      manager: {
        hasServer: () => false,
        executeTool: vi.fn(),
        getAllToolsMetadata: vi.fn().mockReturnValue({}),
      } as never,
      connectedServerIds: ["server-1"],
      connectedServerNames: ["Server One"],
      dispose: async () => {},
    }),
    // One user turn, then the persona ends the session.
    nextPersonaTurn: vi
      .fn()
      .mockResolvedValueOnce({ message: "draw me a box", endSession: false })
      .mockResolvedValue({ message: "", endSession: true }),
    persist: {
      sourceType: "swarm" as const,
      origin: "swarm" as const,
      journeyRunId: "run-1",
      hostId: "host-1",
      personaId: "p1",
      personaLabel: "Persona One",
      ...(overrides?.persist ?? {}),
    },
    ...(overrides?.emit ? { emit: overrides.emit } : {}),
    onTurnPersisted: vi.fn(async (args: { promptIndex: number }) => {
      turnPersistedCalls.push({ promptIndex: args.promptIndex });
    }),
  };
}

beforeEach(() => {
  callOrder = [];
  turnPersistedCalls = [];
  vi.stubEnv("CONVEX_URL", "https://convex.cloud");
  runAssistantTurnMock.mockReset();
  resolveSyntheticModelSourceMock.mockReset();
  persistChatSessionToConvexMock
    .mockReset()
    .mockResolvedValue({ outcome: "saved", version: 1 });
  captureMcpAppWidgetSnapshotsMock.mockReset().mockResolvedValue([]);
  prepareChatV2Mock.mockReset().mockResolvedValue({
    allTools: { search: { description: "noop" } },
    enhancedSystemPrompt: "enhanced system",
    resolvedTemperature: undefined,
    progressivePlan: undefined,
    discoveryState: undefined,
  });
  convexMutationMock.mockReset().mockResolvedValue(null);
  createBrowserSessionContextMock.mockReset();
  listCloudRuntimeSkillsMock.mockReset().mockResolvedValue([
    {
      skillId: "skill-1",
      ref: "pdf-tools",
      name: "pdf-tools",
      description: "Process PDFs",
      aggregateHash: "hash-1",
      channels: [],
      content: async () => "# pdf-tools",
      files: [],
    },
  ]);
  resolveSyntheticModelSourceMock.mockResolvedValue({ source: "mcpjam" });
  runAssistantTurnMock.mockImplementation(async (opts: any) => {
    callOrder.push("runAssistantTurn");
    return {
      messages: [
        ...opts.messages,
        { role: "assistant", content: "drew a box" },
      ],
      assistantMessages: [],
      toolCalls: [],
      toolResults: [],
      turnTrace: TURN_TRACE,
    };
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("runSyntheticHostSession — browser pipeline wiring", () => {
  it("refuses a required discovery route before building a manager or model", async () => {
    const args = baseAdapter({ runtime: { requireNativeToolDiscovery: true } });
    const factory = vi.fn(args.managerFactory);
    const result = await runSyntheticHostSession({ ...args, managerFactory: factory });
    expect(result.outcome).toBe("failed");
    expect(result.errorMessage).toContain("Native tool discovery");
    expect(factory).not.toHaveBeenCalled();
    expect(runAssistantTurnMock).not.toHaveBeenCalled();
  });
  it.each(["", "I have enough information already."])(
    "fails a persona stop before the first user turn (%j)",
    async (message) => {
      createBrowserSessionContextMock.mockReturnValue(
        buildFakeBrowserContext({ computerUse: true })
      );
      const args = baseAdapter();
      args.nextPersonaTurn
        .mockReset()
        .mockResolvedValue({ message, endSession: true });
      const emit = vi.fn();
      const result = await runSyntheticHostSession({
        ...args,
        emit,
        browserArtifacts: buildFakeOutbox(),
      } as Parameters<typeof runSyntheticHostSession>[0]);
      expect(result).toMatchObject({
        outcome: "failed",
        errorReason: "persona_ended_before_start",
      });
      expect(result.errorMessage).toContain("assistant was not tested");
      expect(runAssistantTurnMock).not.toHaveBeenCalled();
      expect(emit).toHaveBeenCalledWith(
        expect.objectContaining({ type: "session_complete", status: "failed" })
      );
      expect(emit).not.toHaveBeenCalledWith(
        expect.objectContaining({
          type: "session_complete",
          status: "succeeded",
        })
      );
      expect(persistChatSessionToConvexMock).toHaveBeenCalledWith(
        expect.objectContaining({ sessionMessages: [] })
      );
    }
  );

  it("lets a persona click the previous assistant turn's app before ending", async () => {
    const context = buildFakeBrowserContext({ computerUse: true });
    const control = { toolCallId: "app-call", role: "button", name: "Save" };
    const clickPersonaAppControl = vi.fn().mockResolvedValue({ ok: true });
    createBrowserSessionContextMock.mockReturnValue({
      ...context,
      listPersonaAppControls: vi.fn().mockResolvedValue([control]),
      clickPersonaAppControl,
    });
    const args = baseAdapter();
    args.nextPersonaTurn.mockReset()
      .mockResolvedValueOnce({ message: "open the form", endSession: false })
      .mockResolvedValueOnce({ message: "", endSession: true, clickIndex: 0 });
    const result = await runSyntheticHostSession({
      ...args,
      enablePersonaAppClicks: true,
    });
    expect(result.outcome).toBe("succeeded");
    expect(args.nextPersonaTurn).toHaveBeenLastCalledWith(
      expect.any(Array), ["button: Save"],
    );
    expect(clickPersonaAppControl).toHaveBeenCalledExactlyOnceWith(control);
    expect(context.dismissCarriedWidget).toHaveBeenCalledTimes(1);
  });

  it("discovers each new view across turns without replaying a stale action", async () => {
    const listViewTools = vi.fn()
      .mockResolvedValueOnce({ viewId: "view-b", tools: [{ name: "open" }] })
      .mockResolvedValueOnce({ viewId: "view-c", tools: [{ name: "continue" }] });
    const replayViewAction = vi.fn();
    const context = {
      ...buildFakeBrowserContext({ computerUse: true }),
      viewTools: {
        widget_tools: { execute: listViewTools },
        widget_call_tool: { execute: replayViewAction },
      },
      dismissCarriedWidget: vi.fn(async () => {
        callOrder.push("dismissCarriedWidget");
      }),
    };
    createBrowserSessionContextMock.mockReturnValue(context);
    const args = baseAdapter();
    args.nextPersonaTurn.mockReset()
      .mockResolvedValueOnce({ message: "first turn", endSession: false })
      .mockResolvedValueOnce({ message: "second turn", endSession: false })
      .mockResolvedValueOnce({ message: "third turn", endSession: false });
    const discoveredViews: string[] = [];
    let assistantTurn = 0;
    runAssistantTurnMock.mockImplementation(async (
      opts: RunAssistantTurnOptions,
    ): Promise<RunAssistantTurnResult> => {
      callOrder.push("runAssistantTurn");
      assistantTurn++;
      if (assistantTurn > 1) {
        const widgetTools = opts.tools.widget_tools;
        if (!widgetTools?.execute) throw new Error("widget_tools is unavailable");
        const view = await widgetTools.execute({}, {
          toolCallId: `widget-tools-${assistantTurn}`,
          messages: opts.messages,
        });
        if (!view || typeof view !== "object" || !("viewId" in view)) {
          throw new Error("widget_tools did not return a view ID");
        }
        const viewId = view.viewId;
        if (typeof viewId !== "string") throw new Error("widget_tools returned an invalid view ID");
        discoveredViews.push(viewId);
      }
      return {
        messages: [
          ...opts.messages,
          { role: "assistant", content: "continued" } satisfies ModelMessage,
        ],
        assistantMessages: [],
        toolCalls: [],
        toolResults: [],
        turnTrace: TURN_TRACE,
      };
    });

    const result = await runSyntheticHostSession({
      ...args,
      maxTurns: 3,
    } satisfies SyntheticHostSessionAdapter);

    expect(result.errorMessage).toBeUndefined();
    expect(result.outcome).toBe("succeeded");
    expect(runAssistantTurnMock).toHaveBeenCalledTimes(3);
    expect(context.dismissCarriedWidget).toHaveBeenCalledTimes(6);
    expect(listViewTools).toHaveBeenCalledTimes(2);
    expect(discoveredViews).toEqual(["view-b", "view-c"]);
    expect(replayViewAction).not.toHaveBeenCalled();
  });

  it("still fails on unrelated carried-view cleanup errors", async () => {
    const context = buildFakeBrowserContext({ computerUse: true });
    context.dismissCarriedWidget
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("browser bridge failed"));
    createBrowserSessionContextMock.mockReturnValue(context);
    const args = baseAdapter();
    args.nextPersonaTurn.mockReset()
      .mockResolvedValueOnce({ message: "first turn", endSession: false })
      .mockResolvedValueOnce({ message: "second turn", endSession: false });

    const result = await runSyntheticHostSession({
      ...args,
      maxTurns: 3,
    } satisfies SyntheticHostSessionAdapter);

    expect(result).toMatchObject({
      outcome: "failed",
      errorMessage: "browser bridge failed",
    });
    expect(runAssistantTurnMock).toHaveBeenCalledOnce();
  });

  it("refreshes host controls after each persona click without another assistant turn", async () => {
    const context = buildFakeBrowserContext({ computerUse: true });
    const close = { toolCallId: "app-call", role: "button", name: "Back to chat", scope: "host" };
    const reopen = { ...close, name: "Show app" };
    const click = vi.fn().mockResolvedValue({ ok: true });
    createBrowserSessionContextMock.mockReturnValue({
      ...context,
      listPersonaAppControls: vi.fn().mockResolvedValueOnce([close]).mockResolvedValueOnce([reopen]),
      clickPersonaAppControl: click,
    });
    const args = baseAdapter();
    args.nextPersonaTurn.mockReset()
      .mockResolvedValueOnce({ message: "open the form", endSession: false })
      .mockResolvedValueOnce({ message: "", clickIndex: 0, continueControls: true })
      .mockResolvedValueOnce({ message: "", clickIndex: 0, endSession: true });
    expect(await runSyntheticHostSession({ ...args, enablePersonaAppClicks: true }))
      .toMatchObject({ outcome: "succeeded" });
    expect(runAssistantTurnMock).toHaveBeenCalledTimes(1);
    expect(click.mock.calls).toEqual([[close], [reopen]]);
    expect(args.nextPersonaTurn).toHaveBeenLastCalledWith(
      expect.any(Array), ["host button: Show app"], ["host button: Back to chat"],
    );
  });

  it("continues after failed clicks and asks for a text reply at the limit", async () => {
    const context = buildFakeBrowserContext({ computerUse: true });
    const click = vi.fn().mockResolvedValue({ ok: false, reason: "control disappeared" });
    createBrowserSessionContextMock.mockReturnValue({
      ...context,
      listPersonaAppControls: vi.fn().mockResolvedValue([
        { toolCallId: "app-call", role: "button", name: "Save" },
      ]),
      clickPersonaAppControl: click,
    });
    const args = baseAdapter();
    args.nextPersonaTurn.mockReset().mockResolvedValueOnce({
      message: "open the form", endSession: false,
    });
    for (let i = 0; i < 5; i++) {
      args.nextPersonaTurn.mockResolvedValueOnce({
        message: "this text assumes the click worked", clickIndex: 0, endSession: false,
      });
    }
    args.nextPersonaTurn.mockResolvedValue({
      message: "the button disappeared", endSession: false,
    });
    expect(await runSyntheticHostSession({ ...args, maxTurns: 2, enablePersonaAppClicks: true }))
      .toMatchObject({ outcome: "succeeded" });
    expect(click).toHaveBeenCalledTimes(5);
    expect(runAssistantTurnMock).toHaveBeenCalledTimes(2);
    expect(args.nextPersonaTurn).toHaveBeenLastCalledWith(expect.any(Array), [],
      Array(5).fill("Failed to click button: Save"),
    );
  });

  it("fails when the final text-only decision asks for another click", async () => {
    const context = buildFakeBrowserContext({ computerUse: true });
    const control = { toolCallId: "app-call", role: "button", name: "Save" };
    const click = vi.fn().mockResolvedValue({ ok: false });
    createBrowserSessionContextMock.mockReturnValue({
      ...context, listPersonaAppControls: vi.fn().mockResolvedValue([control]),
      clickPersonaAppControl: click,
    });
    const args = baseAdapter();
    args.nextPersonaTurn.mockReset()
      .mockResolvedValueOnce({ message: "open the form", endSession: false })
      .mockResolvedValue({ message: "", clickIndex: 0, continueControls: true, endSession: false });
    expect(await runSyntheticHostSession({ ...args, enablePersonaAppClicks: true }))
      .toMatchObject({ outcome: "failed", errorReason: "persona_empty_message" });
    expect(click).toHaveBeenCalledTimes(5);
    expect(runAssistantTurnMock).toHaveBeenCalledTimes(1);
  });

  it("keeps questions asked during the last click without starting another assistant turn", async () => {
    const context = buildFakeBrowserContext({ computerUse: true });
    const control = { toolCallId: "app-call", role: "button", name: "Save" };
    let clientDriver: PersonaClientDriver | undefined;
    createBrowserSessionContextMock.mockReturnValue({
      ...context, listPersonaAppControls: vi.fn().mockResolvedValue([control]),
      clickPersonaAppControl: () => {
        const params = createBrowserSessionContextMock.mock.calls[0]![0];
        void params.callWidgetTool("server-1", "open-form", {});
        return { ok: true };
      },
    });
    const args = baseAdapter();
    args.nextPersonaTurn.mockReset()
      .mockResolvedValueOnce({ message: "open the form", endSession: false })
      .mockResolvedValueOnce({ message: "", endSession: true, clickIndex: 0 });
    const enqueueClientActions = vi.fn();
    expect(await runSyntheticHostSession({
      ...args,
      enablePersonaAppClicks: true,
      managerFactory: async (driver) => {
        clientDriver = driver;
        const result = await args.managerFactory();
        const executeTool = vi.fn(async () => {
          await clientDriver?.elicitationCallback({
            requestId: "ask", serverId: "server-1", message: "Confirm", schema: {},
          });
          return { content: [] };
        });
        return { ...result, manager: Object.assign(result.manager, { executeTool }) };
      },
      nextPersonaClientAction: async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        return '{"action":"decline"}';
      },
      browserArtifacts: { ...buildFakeOutbox(), enqueueClientActions },
    })).toMatchObject({ outcome: "succeeded" });
    expect(runAssistantTurnMock).toHaveBeenCalledTimes(1);
    expect(enqueueClientActions).toHaveBeenCalledWith(0, [
      expect.objectContaining({ kind: "question", outcome: "declined" }),
    ]);
  });

  it("rejects an empty persona message without calling the assistant", async () => {
    createBrowserSessionContextMock.mockReturnValue(
      buildFakeBrowserContext({ computerUse: true })
    );
    const args = baseAdapter();
    args.nextPersonaTurn
      .mockReset()
      .mockResolvedValue({ message: "  ", endSession: false });
    const result = await runSyntheticHostSession(
      args as Parameters<typeof runSyntheticHostSession>[0]
    );
    expect(result).toMatchObject({
      outcome: "failed",
      errorReason: "persona_empty_message",
    });
    expect(runAssistantTurnMock).not.toHaveBeenCalled();
  });

  it("does not report a zero-turn simulation as successful", async () => {
    createBrowserSessionContextMock.mockReturnValue(
      buildFakeBrowserContext({ computerUse: true })
    );
    const args = baseAdapter();
    const result = await runSyntheticHostSession({
      ...args,
      maxTurns: 0,
    } as Parameters<typeof runSyntheticHostSession>[0]);
    expect(result).toMatchObject({
      outcome: "failed",
      errorReason: "simulation_no_conversation",
    });
    expect(args.nextPersonaTurn).not.toHaveBeenCalled();
    expect(runAssistantTurnMock).not.toHaveBeenCalled();
  });

  it("feeds each assistant reply into both the next persona turn and model history", async () => {
    createBrowserSessionContextMock.mockReturnValue(
      buildFakeBrowserContext({ computerUse: true }),
    );
    const args = baseAdapter();
    args.nextPersonaTurn
      .mockReset()
      .mockResolvedValueOnce({ message: "first request", endSession: false })
      .mockResolvedValueOnce({ message: "follow-up", endSession: false })
      .mockResolvedValue({ message: "", endSession: true });
    const seen: unknown[] = [];
    const persona = args.nextPersonaTurn;
    const result = await runSyntheticHostSession({
      ...args,
      nextPersonaTurn: async (history) => {
        seen.push(structuredClone(history));
        return persona(history);
      },
    } as Parameters<typeof runSyntheticHostSession>[0]);
    expect(result.outcome).toBe("succeeded");
    expect(seen[1]).toEqual([
      { role: "user", content: "first request" },
      { role: "assistant", content: "drew a box" },
    ]);
    expect(runAssistantTurnMock.mock.calls[1][0].messages).toEqual([
      { role: "user", content: "first request" },
      { role: "assistant", content: "drew a box" },
      { role: "user", content: "follow-up" },
    ]);
  });
  it("persists a failed hosted turn and stops before asking the persona again", async () => {
    createBrowserSessionContextMock.mockReturnValue(
      buildFakeBrowserContext({ computerUse: true }),
    );
    const failedTrace = {
      ...TURN_TRACE,
      spans: [
        {
          id: "error",
          category: "llm",
          name: "Model refused request",
          status: "error",
          startMs: 0,
          endMs: 1,
        },
      ],
    };
    const commit = {
      ownerType: "swarm-chat" as const,
      chatSessionId: "synth_run-1_p1_0",
      leaseId: "lease-1",
      expectedStateVersion: 1,
      harnessId: "claude-code" as const,
      harnessSessionId: "hs-1",
      resumeState: {},
      computerId: "computer-1",
      runtimeFingerprint: "fp-1",
    };
    runAssistantTurnMock.mockImplementation(async (opts: any) => {
      opts.onEngineError?.({
        message: "Invalid model configuration",
        rawText: "{}",
      });
      return {
        messages: opts.messages,
        turnTrace: failedTrace,
        harnessSessionCommit: commit,
        harnessRequestId: "request-1",
      };
    });
    persistChatSessionToConvexMock.mockResolvedValueOnce({
      outcome: "failed",
      failureKind: "http",
    });
    const args = baseAdapter();
    const result = await runSyntheticHostSession(args as never);
    expect(result).toMatchObject({
      outcome: "failed",
      errorMessage: "Invalid model configuration",
    });
    expect(args.nextPersonaTurn).toHaveBeenCalledTimes(1);
    expect(persistChatSessionToConvexMock).toHaveBeenCalledWith(
      expect.objectContaining({
        turnTrace: failedTrace,
        sessionMessages: [{ role: "user", content: "draw me a box" }],
      }),
    );
    expect(markUncommittedHarnessLaneUnknownMock).toHaveBeenCalledWith(
      expect.objectContaining({ commit, requestId: "request-1" }),
    );
  });

  it("creates one context per session, runs per-turn hygiene before the engine, merges computer tools, threads hooks, and disposes", async () => {
    const fake = buildFakeBrowserContext({ computerUse: true });
    createBrowserSessionContextMock.mockReturnValue(fake);
    const collidingMcpComputer = { _serverId: "mcp-server", execute: vi.fn() };
    prepareChatV2Mock.mockResolvedValueOnce({
      allTools: {
        computer: collidingMcpComputer,
        search: { description: "noop" },
      },
      enhancedSystemPrompt: "enhanced system",
      resolvedTemperature: undefined,
      progressivePlan: undefined,
      discoveryState: undefined,
    });
    runAssistantTurnMock.mockImplementationOnce(async (opts: any) => {
      callOrder.push("runAssistantTurn");
      opts.onToolCall({
        toolCallId: "tc-shot",
        toolName: "computer",
        input: { action: "screenshot" },
      });
      opts.onToolCall({
        toolCallId: "tc-click",
        toolName: "computer",
        input: { action: "left_click", coordinate: [10, 20] },
      });
      opts.onToolCall({
        toolCallId: "tc-extra-screenshot-input",
        toolName: "computer",
        input: { action: "screenshot", region: [0, 0, 10, 10] },
      });
      opts.onToolCall({
        toolCallId: "tc-prefixed-mcp",
        toolName: "computer_screenshot",
        input: { action: "screenshot" },
      });
      const span = (toolCallId: string, toolName = "computer") => ({
        id: `span-${toolCallId}`,
        name: toolName,
        category: "tool" as const,
        startMs: 0,
        endMs: 1,
        status: "ok" as const,
        toolCallId,
        toolName,
        toolOrigin: "unknown" as const,
      });
      return {
        messages: [...opts.messages, { role: "assistant", content: "done" }],
        assistantMessages: [],
        toolCalls: [],
        toolResults: [],
        turnTrace: {
          ...TURN_TRACE,
          spans: [
            span("tc-shot"),
            span("tc-click"),
            span("tc-extra-screenshot-input"),
            span("tc-prefixed-mcp", "computer_screenshot"),
          ],
        },
      };
    });

    const hostCapabilities = { serverResources: {} };
    const result = await runSyntheticHostSession(
      baseAdapter({ runtime: { hostCapabilities } }) as never,
    );
    expect(result.outcome).toBe("succeeded");

    // Context per session, surface-scoped logging, Computer Use opted in.
    expect(createBrowserSessionContextMock).toHaveBeenCalledTimes(1);
    expect(createBrowserSessionContextMock.mock.calls[0]![0]).toMatchObject({
      model: "anthropic/claude-haiku-4.5",
      logScope: "sessionSimulation",
      enableComputerUse: true,
      hostCapabilities,
    });

    // Per-turn hygiene runs BEFORE the engine; dispose runs at session end.
    expect(callOrder).toEqual([
      "setActivePromptIndex:0",
      "dismissCarriedWidget",
      "runAssistantTurn",
      "dismissCarriedWidget",
      "dispose",
    ]);

    // Computer tools merged into the advertised set + hooks threaded.
    const engineOpts = runAssistantTurnMock.mock.calls[0]![0] as any;
    expect(engineOpts.tools.computer).toBe(fake.computerWidgetTools.computer);
    expect(engineOpts.tools.computer).not.toBe(collidingMcpComputer);
    expect(Object.keys(engineOpts.tools).sort()).toEqual([
      "computer",
      "finish_widget",
      "search",
    ]);
    expect(engineOpts.prepareAdvertisedTools).toBe(fake.prepareAdvertisedTools);
    expect(typeof engineOpts.onToolCall).toBe("function");
    expect(typeof engineOpts.onToolResult).toBe("function");
    engineOpts.onToolCall({ toolCallId: "tc-1", input: { a: 1 } });
    expect(fake.noteToolCallInput).toHaveBeenCalledWith({
      toolCallId: "tc-1",
      input: { a: 1 },
    });

    // The turn persisted and the surface's per-turn side-persist hook fired
    // with the turn index (this is how the swarm captures widget snapshots).
    expect(persistChatSessionToConvexMock).toHaveBeenCalledTimes(1);
    expect(turnPersistedCalls).toEqual([{ promptIndex: 0 }]);
    const persistedSpans = persistChatSessionToConvexMock.mock.calls[0]![0]
      .turnTrace.spans;
    expect(persistedSpans).toMatchObject([
      { toolCallId: "tc-shot", toolOrigin: "builtin" },
      { toolCallId: "tc-click", toolOrigin: "unknown" },
      { toolCallId: "tc-extra-screenshot-input", toolOrigin: "unknown" },
      { toolCallId: "tc-prefixed-mcp", toolOrigin: "unknown" },
    ]);
  });

  it("gives non-Claude drivers no computer tools", async () => {
    const fake = buildFakeBrowserContext({ computerUse: false });
    createBrowserSessionContextMock.mockReturnValue(fake);

    await runSyntheticHostSession(
      baseAdapter({ modelId: "openai/gpt-5-mini" }) as never,
    );

    const engineOpts = runAssistantTurnMock.mock.calls[0]![0] as any;
    expect(Object.keys(engineOpts.tools)).toEqual(["search"]);
    expect(engineOpts.prepareAdvertisedTools).toBeUndefined();
  });

  it(
    "does not mark an MCP computer screenshot when no browser computer tool owns the name",
    async () => {
    const fake = buildFakeBrowserContext({ computerUse: false });
    const mcpComputer = { _serverId: "mcp-server", execute: vi.fn() };
    createBrowserSessionContextMock.mockReturnValue(fake);
    prepareChatV2Mock.mockResolvedValueOnce({
      allTools: { computer: mcpComputer, search: { description: "noop" } },
      enhancedSystemPrompt: "enhanced system",
      resolvedTemperature: undefined,
      progressivePlan: undefined,
      discoveryState: undefined,
    });
    runAssistantTurnMock.mockImplementationOnce(async (opts: any) => {
      callOrder.push("runAssistantTurn");
      opts.onToolCall({
        toolCallId: "mcp-computer-shot",
        toolName: "computer",
        input: { action: "screenshot" },
      });
      return {
        messages: [...opts.messages, { role: "assistant", content: "done" }],
        assistantMessages: [],
        toolCalls: [],
        toolResults: [],
        turnTrace: {
          ...TURN_TRACE,
          spans: [
            {
              id: "mcp-computer-shot-span",
              name: "computer",
              category: "tool",
              startMs: 0,
              endMs: 1,
              status: "ok",
              toolCallId: "mcp-computer-shot",
              toolName: "computer",
              toolOrigin: "mcp",
              serverId: "mcp-server",
            },
          ],
        },
      };
    });

    await runSyntheticHostSession(baseAdapter() as never);

    const engineTools = runAssistantTurnMock.mock.calls[0]![0].tools;
    expect(engineTools.computer).toBe(mcpComputer);
      expect(
        persistChatSessionToConvexMock.mock.calls[0]![0].turnTrace.spans[0],
      ).toMatchObject({ toolOrigin: "mcp", serverId: "mcp-server" });
    },
  );

  it("passes computer resources to the built-in tool resolver (non-swarm surface)", async () => {
    const fake = buildFakeBrowserContext({ computerUse: false });
    createBrowserSessionContextMock.mockReturnValue(fake);

    await runSyntheticHostSession(
      baseAdapter({
        runtime: {
          builtInToolIds: ["bash"],
          computer: { kind: "personal", workdir: "/workspace" },
          requireToolApproval: true,
        },
        // A hosted-scenario surface: bash is still resolved there. Swarm
        // sessions are the ones that fail closed — see the test below.
        persist: { sourceType: "scenario", origin: "scenario" },
      }) as never,
    );

    const prepareOpts = prepareChatV2Mock.mock.calls[0]![0] as any;
    expect(Object.keys(prepareOpts.builtInTools ?? {})).toEqual(["bash"]);
    expect(prepareOpts.builtInTools.bash).toBeDefined();
  });

  it("a swarm session gets no bash tool, and the run is told why", async () => {
    const fake = buildFakeBrowserContext({ computerUse: false });
    createBrowserSessionContextMock.mockReturnValue(fake);
    const emitted: any[] = [];

    await runSyntheticHostSession(
      baseAdapter({
        runtime: {
          builtInToolIds: ["bash"],
          computer: { kind: "personal", workdir: "/workspace" },
        },
        emit: (payload) => emitted.push(payload),
      }) as never,
    );

    // Nothing advertised at all — the whole built-in set collapses to undefined
    // because bash was the only id, so no reserve is even reachable.
    const prepareOpts = prepareChatV2Mock.mock.calls[0]![0] as any;
    expect(prepareOpts.builtInTools).toBeUndefined();

    const notice = emitted.find((p) => p.type === "session_notice");
    expect(notice).toMatchObject({ kind: "tool_suppressed", toolId: "bash" });
    expect(notice.message).toMatch(/simulated \(swarm\) sessions/);
  });

  it("wires Cloud Skills on the emulated synthetic path (member, no harness)", async () => {
    const fake = buildFakeBrowserContext({ computerUse: false });
    createBrowserSessionContextMock.mockReturnValue(fake);

    await runSyntheticHostSession(baseAdapter() as never);

    expect(listCloudRuntimeSkillsMock).toHaveBeenCalledWith({
      authHeader: "Bearer token",
      projectId: "proj-1",
    });
    const prepareOpts = prepareChatV2Mock.mock.calls[0]![0] as any;
    // The project pool arrives as a live capability set, and the source keeps
    // `composeLiveServerSkills` so a connected server's SEP-2640 skills compose
    // ON TOP of it rather than being displaced by it.
    expect(prepareOpts.skills.runtime).toEqual({ kind: "agent" });
    expect(prepareOpts.skills.agent).toEqual({ kind: "live" });
    expect(
      prepareOpts.skills.set.standaloneSkills.map(
        (skill: any) => skill.ref,
      ),
    ).toEqual(["pdf-tools"]);
  });

  it("omits Cloud Skills tools on the harness path (delivered natively)", async () => {
    const fake = buildFakeBrowserContext({ computerUse: false });
    createBrowserSessionContextMock.mockReturnValue(fake);

    // claude-code + an MCPJam-provided model ⇒ the turn runs the real harness,
    // which writes skills into the sandbox itself; the emulated prompt catalog
    // + loadSkill tools must NOT also be advertised.
    await runSyntheticHostSession(
      baseAdapter({ runtime: { harness: "claude-code" } }) as never,
    );

    const prepareOpts = prepareChatV2Mock.mock.calls[0]![0] as any;
    expect(prepareOpts.skills).toMatchObject({
      runtime: { kind: "harness", harnessId: "claude-code" },
      agent: null,
      delivered: [],
    });
    expect(listCloudRuntimeSkillsMock).not.toHaveBeenCalled();
  });

  it("keeps Cloud Skills when the scenario requires tool approval", async () => {
    const fake = buildFakeBrowserContext({ computerUse: false });
    createBrowserSessionContextMock.mockReturnValue(fake);

    // No skill tool asks, so a visitor who can't approve has nothing to
    // answer; commands still follow the switch.
    await runSyntheticHostSession(
      baseAdapter({ runtime: { requireToolApproval: true } }) as never,
    );

    const prepareOpts = prepareChatV2Mock.mock.calls[0]![0] as any;
    expect(prepareOpts.requireToolApproval).toBe(true);
    expect(prepareOpts.skills.runtime).toEqual({ kind: "agent" });
    expect(prepareOpts.skills.agent).toEqual({ kind: "live" });
    expect(
      prepareOpts.skills.set.standaloneSkills.map(
        (skill: any) => skill.ref,
      ),
    ).toEqual(["pdf-tools"]);
  });

  it("plans a pinned target's turns from its frozen skills and records them on each turn", async () => {
    createBrowserSessionContextMock.mockReturnValue(
      buildFakeBrowserContext({ computerUse: false }),
    );

    await runSyntheticHostSession(
      baseAdapter({
        runtime: { pinnedSkillSource: await preparedTargetSkills() },
      }) as never,
    );

    // Addressed by ref, as an eval run's are, and never the live catalog.
    const prepareOpts = prepareChatV2Mock.mock.calls[0]![0] as any;
    expect(prepareOpts.skills.agent).toEqual({ kind: "frozen" });
    expect(prepareOpts.skills.delivered.map((ref: any) => ref.ref)).toEqual([
      "release-notes",
      "acme/summarize",
      "docs/search",
    ]);
    expect(listCloudRuntimeSkillsMock).not.toHaveBeenCalled();
    const persisted = persistChatSessionToConvexMock.mock.calls[0]![0] as any;
    expect(
      persisted.turnTrace.skillsAtTurn.map((row: any) => row.name),
    ).toEqual(["release-notes", "summarize", "search"]);
  });

  it("hands a pinned harness target the copies its box writes, and records them", async () => {
    createBrowserSessionContextMock.mockReturnValue(
      buildFakeBrowserContext({ computerUse: false }),
    );
    const target = await preparedTargetSkills();

    await runSyntheticHostSession(
      baseAdapter({
        runtime: { harness: "claude-code", pinnedSkillSource: target },
      }) as never,
    );

    const prepareOpts = prepareChatV2Mock.mock.calls[0]![0] as any;
    expect(prepareOpts.skills).toMatchObject({
      runtime: { kind: "harness", harnessId: "claude-code" },
      agent: null,
      // The captured server skill goes through MCPJam's skill tools, as in an
      // eval run.
      serverSkillsVia: "harness-tools",
    });
    // The harness turn carries out the same plan the turn's trace is written
    // from. The server skill's copy is not written to the box, and it is served
    // through the tools from the plan's set.
    const handed = (runAssistantTurnMock.mock.calls[0]![0] as any).skillPlan;
    expect(handed).toBe(prepareOpts.skills);
    expect(handed.harness).toMatchObject({ mode: "pinned", live: false });
    expect(handed.harness.skills.map((copy: any) => copy.name)).toEqual([
      "release-notes",
      "summarize",
    ]);
    expect(handed.set.serverSkills.map((skill: any) => skill.ref)).toEqual([
      "docs/search",
    ]);
    const persisted = persistChatSessionToConvexMock.mock.calls[0]![0] as any;
    expect(
      persisted.turnTrace.skillsAtTurn.map((row: any) => row.name),
    ).toEqual(["release-notes", "summarize", "search"]);
  });

  it("keeps a pinned target's skills when the scenario requires tool approval", async () => {
    createBrowserSessionContextMock.mockReturnValue(
      buildFakeBrowserContext({ computerUse: false }),
    );

    await runSyntheticHostSession(
      baseAdapter({
        runtime: {
          requireToolApproval: true,
          pinnedSkillSource: await preparedTargetSkills(),
        },
      }) as never,
    );

    // No skill tool asks, so a visitor who can't approve keeps them, and each
    // turn records them.
    const prepareOpts = prepareChatV2Mock.mock.calls[0]![0] as any;
    expect(prepareOpts.requireToolApproval).toBe(true);
    expect(prepareOpts.skills.agent).toEqual({ kind: "frozen" });
    expect(prepareOpts.skills.delivered.map((ref: any) => ref.ref)).toEqual([
      "release-notes",
      "acme/summarize",
      "docs/search",
    ]);
    // Pinned means the target's own frozen set: the live catalog is not read.
    expect(listCloudRuntimeSkillsMock).not.toHaveBeenCalled();
    const persisted = persistChatSessionToConvexMock.mock.calls[0]![0] as any;
    expect(
      persisted.turnTrace.skillsAtTurn.map((row: any) => row.name),
    ).toEqual(["release-notes", "summarize", "search"]);
  });

  it("records no skills on a turn of an older target, which reads them live", async () => {
    createBrowserSessionContextMock.mockReturnValue(
      buildFakeBrowserContext({ computerUse: false }),
    );

    await runSyntheticHostSession(baseAdapter() as never);

    const persisted = persistChatSessionToConvexMock.mock.calls[0]![0] as any;
    expect(persisted.turnTrace).not.toHaveProperty("skillsAtTurn");
  });

  it("reports a catalog fetch failure, and still composes live server skills", async () => {
    const fake = buildFakeBrowserContext({ computerUse: false });
    createBrowserSessionContextMock.mockReturnValue(fake);
    listCloudRuntimeSkillsMock.mockRejectedValue(
      new Error("CONVEX_URL is not configured"),
    );
    const emitted: any[] = [];

    await runSyntheticHostSession(
      baseAdapter({ emit: (payload) => emitted.push(payload) }) as never,
    );

    const notice = emitted.find((p) => p.type === "session_notice");
    expect(notice).toMatchObject({
      kind: "tool_suppressed",
      toolId: "skills",
      message: "CONVEX_URL is not configured",
    });

    // The regression this pins: a failed PROJECT catalog must not collapse the
    // source to `{ kind: "none" }`. That would drop `composeLiveServerSkills`
    // and take the connected servers' skills down with it — skills that were
    // never fetched from Convex and never failed.
    const prepareOpts = prepareChatV2Mock.mock.calls[0]![0] as any;
    expect(prepareOpts.skills.runtime).toEqual({ kind: "agent" });
    expect(prepareOpts.skills.agent).toEqual({ kind: "live" });
    expect(prepareOpts.skills.set.standaloneSkills).toEqual([]);
  });

  it("disposes the context when the turn throws, and reports failed", async () => {
    const fake = buildFakeBrowserContext({ computerUse: true });
    createBrowserSessionContextMock.mockReturnValue(fake);
    runAssistantTurnMock.mockRejectedValue(new Error("provider exploded"));

    // The core never throws — it classifies and returns.
    const result = await runSyntheticHostSession(baseAdapter() as never);

    expect(fake.dispose).toHaveBeenCalledTimes(1);
    expect(result.outcome).toBe("failed");
  });

  it("routes a rate-limit turn error to the rate_limited outcome (shared classifyTurnFailure)", async () => {
    const fake = buildFakeBrowserContext({ computerUse: true });
    createBrowserSessionContextMock.mockReturnValue(fake);
    // A spend-cap / rate-limit error from the turn must fold into the amber
    // `rate_limited` outcome via the shared `classifyTurnFailure`, not `failed`.
    runAssistantTurnMock.mockRejectedValue(
      new Error("Daily spend cap reached for free models"),
    );

    const result = await runSyntheticHostSession(baseAdapter() as never);

    expect(result.outcome).toBe("rate_limited");
  });

  // The server's authorization server throttling MCPJam's sign-in is not the
  // user's AI provider throttling their key: the "(HTTP 429)" in its sentence
  // must not fold it into `rate_limited` ("switch models").
  it("keeps a throttled server sign-in (XAA, HTTP 429) a failed sign-in, not a rate limit", async () => {
    createBrowserSessionContextMock.mockReturnValue(
      buildFakeBrowserContext({ computerUse: false }),
    );
    const message =
      'The authorization server for "Asana" rejected MCPJam\'s access request (HTTP 429). Check the server\'s auth settings.';
    runAssistantTurnMock.mockRejectedValue(
      Object.assign(new Error(message), {
        details: {
          reason: "xaa_authorization_rejected",
          authorizationServerStatus: 429,
        },
      }),
    );

    const result = await runSyntheticHostSession(baseAdapter() as never);

    expect(result).toMatchObject({
      outcome: "failed",
      errorReason: "xaa_authorization_rejected",
      authorizationServerStatus: 429,
      errorMessage: message,
    });
  });

  // A started sponsored conversation keeps its unit even when it produced
  // nothing, so the platform being unable to serve it must end the target's
  // sponsored run (the swarm runner stops on `platform_capacity`) rather than
  // let the next conversation be claimed and lost the same way. The 503
  // (`platform_generation_unavailable`) and the 429 (`platform_capacity`) are
  // one stop to the runner, so the core folds both into it.
  describe("a sponsored session the platform could not serve", () => {
    const sponsoredAdapter = () =>
      baseAdapter({
        runtime: { sponsorship: { targetId: "target-1", sessionIdx: 0 } },
      }) as never;

    it.each([
      [
        "503 platform_generation_unavailable",
        "MCPJam could not generate a response (platform_generation_unavailable, HTTP 503)",
      ],
      [
        "429 platform_capacity",
        "MCPJam platform capacity is exhausted (platform_capacity, HTTP 429)",
      ],
    ])(
      "ends on a %s as a platform capacity failure",
      async (_name, message) => {
        createBrowserSessionContextMock.mockReturnValue(
          buildFakeBrowserContext({ computerUse: false }),
        );
        runAssistantTurnMock.mockRejectedValue(new Error(message));

        const result = await runSyntheticHostSession(sponsoredAdapter());

        // Never `rate_limited`: that would hand it to the whole-run spend-cap stop.
        expect(result).toMatchObject({
          outcome: "failed",
          errorReason: "platform_capacity",
          errorMessage: SPONSORED_CAPACITY_MESSAGE,
        });
      },
    );

    it("does not retry it", async () => {
      createBrowserSessionContextMock.mockReturnValue(
        buildFakeBrowserContext({ computerUse: false }),
      );
      runAssistantTurnMock.mockRejectedValue(
        new Error(
          "MCPJam could not generate a response (platform_generation_unavailable, HTTP 503)",
        ),
      );

      await runSyntheticHostSession(sponsoredAdapter());

      expect(runAssistantTurnMock).toHaveBeenCalledTimes(1);
    });

    it("leaves the same 503 on a credit-funded session as an ordinary failure", async () => {
      createBrowserSessionContextMock.mockReturnValue(
        buildFakeBrowserContext({ computerUse: false }),
      );
      runAssistantTurnMock.mockRejectedValue(
        new Error(
          "MCPJam could not generate a response (platform_generation_unavailable, HTTP 503)",
        ),
      );

      const result = await runSyntheticHostSession(baseAdapter() as never);

      expect(result.errorReason).not.toBe("platform_capacity");
      expect(result.errorMessage).not.toBe(SPONSORED_CAPACITY_MESSAGE);
    });
  });
});

/** Fake outbox that logs into the shared `callOrder`. */
function buildFakeOutbox(overrides?: { flush?: () => Promise<{ written: number; pending: number; videoAttached: boolean }> }) {
  return {
    take: vi.fn((_browser: unknown, promptIndex: number) => {
      callOrder.push(`outbox.take:${promptIndex}`);
    }),
    stageVideo: vi.fn(async () => {
      callOrder.push("outbox.stageVideo");
    }),
    flush: vi.fn(async () => {
      callOrder.push("outbox.flush");
      return (
        (await overrides?.flush?.()) ?? {
          written: 1,
          pending: 0,
          videoAttached: true,
        }
      );
    }),
    pendingBatchCount: 0,
    enqueueSteps: vi.fn(),
  };
}

describe("runSyntheticHostSession — durable browser-artifact capture", () => {
  it("captures before teardown and persists after it", async () => {
    const fake = buildFakeBrowserContext({ computerUse: true });
    fake.collectVideo.mockImplementation(async () => {
      callOrder.push("collectVideo");
      return Buffer.from("webm");
    });
    createBrowserSessionContextMock.mockReturnValue(fake);
    const outbox = buildFakeOutbox();

    const result = await runSyntheticHostSession({
      ...baseAdapter(),
      browserArtifacts: outbox,
    } as never);
    expect(result.outcome).toBe("succeeded");

    // The ordering that matters: the video is collected and the last drain
    // taken while Chromium is alive, teardown happens next, and only THEN does
    // the network work run — so a stalled upload can't pin the browser or the
    // MCP manager open behind it.
    // The last take comes BEFORE collectVideo: `collectVideo` closes the
    // Playwright context to flush the `.webm`, so a hook documented as running
    // "while the browser is alive" has to be ahead of it.
    const terminal = callOrder.slice(callOrder.lastIndexOf("outbox.take:0"));
    expect(terminal).toEqual([
      "outbox.take:0",
      "collectVideo",
      "dispose",
      "outbox.stageVideo",
      "outbox.flush",
    ]);
  });

  it("persists the session row AND its artifacts when the first turn fails", async () => {
    const fake = buildFakeBrowserContext({ computerUse: true });
    createBrowserSessionContextMock.mockReturnValue(fake);
    const outbox = buildFakeOutbox();
    // A first-turn failure is the case you most want to watch back — and it
    // used to return with no `chatSessions` row at all.
    runAssistantTurnMock
      .mockReset()
      .mockRejectedValue(new Error("engine down"));
    resolveSyntheticModelSourceMock.mockResolvedValue({ source: "mcpjam" });

    const result = await runSyntheticHostSession({
      ...baseAdapter(),
      browserArtifacts: outbox,
    } as never);

    expect(result.outcome).toBe("failed");
    // A row exists for the artifacts to attach to...
    expect(persistChatSessionToConvexMock).toHaveBeenCalledTimes(1);
    expect(persistChatSessionToConvexMock.mock.calls[0]![0]).toMatchObject({
      chatSessionId: "synth_run-1_p1_0",
      sourceType: "swarm",
    });
    // ...and the turn's artifacts were taken and flushed against it.
    expect(outbox.take).toHaveBeenCalled();
    expect(outbox.flush).toHaveBeenCalled();
    expect(callOrder).toContain("dispose");
  });

  it("takes + flushes per turn so a mid-session crash keeps earlier turns", async () => {
    const fake = buildFakeBrowserContext({ computerUse: true });
    createBrowserSessionContextMock.mockReturnValue(fake);
    const outbox = buildFakeOutbox();

    await runSyntheticHostSession({
      ...baseAdapter(),
      browserArtifacts: outbox,
    } as never);

    // Turn 0's take/flush happen inline, not only at the terminal.
    expect(outbox.take.mock.calls.map((c) => c[1])).toEqual([0, 0]);
    expect(outbox.flush).toHaveBeenCalledTimes(2);
  });

  it("a terminal-path failure never changes the session's outcome", async () => {
    const fake = buildFakeBrowserContext({ computerUse: true });
    fake.collectVideo.mockRejectedValue(new Error("chromium gone"));
    createBrowserSessionContextMock.mockReturnValue(fake);
    const outbox = buildFakeOutbox();
    outbox.flush.mockRejectedValue(new Error("convex down"));

    const result = await runSyntheticHostSession({
      ...baseAdapter(),
      browserArtifacts: outbox,
    } as never);

    // Observability must never be able to fail a session that succeeded — and
    // teardown still has to happen.
    expect(result.outcome).toBe("succeeded");
    expect(callOrder).toContain("dispose");
  });

  it("persists the row when browser construction never happened", async () => {
    // A `prepareChatV2` / context-construction failure lands here: no browser at
    // all, so nothing to capture — but the attempt still needs a `chatSessions`
    // row or it can't be opened alongside the run.
    createBrowserSessionContextMock.mockImplementation(() => {
      throw new Error("chromium unavailable");
    });
    const outbox = buildFakeOutbox();
    resolveSyntheticModelSourceMock.mockResolvedValue({ source: "mcpjam" });

    const result = await runSyntheticHostSession({
      ...baseAdapter(),
      browserArtifacts: outbox,
    } as never);

    expect(result.outcome).toBe("failed");
    expect(persistChatSessionToConvexMock).toHaveBeenCalledTimes(1);
    // Nothing to collect, so the outbox is untouched.
    expect(outbox.take).not.toHaveBeenCalled();
  });

  it("without an outbox, the terminal path is teardown only (pre-feature)", async () => {
    const fake = buildFakeBrowserContext({ computerUse: true });
    createBrowserSessionContextMock.mockReturnValue(fake);

    await runSyntheticHostSession(baseAdapter() as never);

    expect(fake.collectVideo).not.toHaveBeenCalled();
    expect(callOrder.at(-1)).toBe("dispose");
  });
});

describe("runSyntheticHostSession — execution budgets", () => {
  /**
   * A swarm session had no wall clock before this. `maxTurns` bounds how MANY
   * turns it takes; nothing bounded how long they take, so a wedged host held
   * its sandbox and its spend for as long as the provider kept the connection
   * open.
   *
   * The asymmetry with the eval runner is the part worth pinning: there, a
   * turn that runs out of clock is a failed TURN and the iteration carries on
   * to its next authored prompt. Here it ends the whole SESSION, because a
   * swarm session is one conversation — turn N+1 is the persona reacting to
   * turn N's reply, and there is no reply to react to.
   */
  // The browser context is set up per-describe in this file, and the session
  // constructs one unconditionally — without it the turn loop dies before it
  // ever reaches a clock.
  beforeEach(() => {
    createBrowserSessionContextMock.mockReturnValue(
      buildFakeBrowserContext({ computerUse: false }),
    );
  });

  const budgetsWith = (over: Record<string, number>) => ({
    turnTimeoutMs: 5 * 60_000,
    unitTimeoutMs: 20 * 60_000,
    runTimeoutMs: 2 * 60 * 60_000,
    turnRetries: 2,
    ...over,
    sources: {
      turnTimeoutMs: "default",
      unitTimeoutMs: "default",
      runTimeoutMs: "default",
      turnRetries: "default",
    } as const,
  });

  /** A turn that never returns on its own — only its signal ends it. */
  const hangUntilAborted = () =>
    runAssistantTurnMock.mockImplementation(
      (opts: any) =>
        new Promise((_resolve, reject) => {
          const signal: AbortSignal | undefined = opts.abortSignal;
          if (!signal) return;
          const fail = () =>
            reject(
              signal.reason instanceof Error
                ? signal.reason
                : new Error("aborted"),
            );
          if (signal.aborted) fail();
          else signal.addEventListener("abort", fail, { once: true });
        }),
    );

  it("exposes the remaining turn budget to model-step admission", async () => {
    const adapter = baseAdapter();
    adapter.budgets = budgetsWith({ turnTimeoutMs: 5000 });
    await runSyntheticHostSession(adapter);
    const remaining = runAssistantTurnMock.mock.calls[0][0].remainingTurnMs;
    expect(remaining).toEqual(expect.any(Function));
    expect(remaining()).toBeGreaterThan(0);
    expect(remaining()).toBeLessThanOrEqual(5000);
  });

  const partialOnAbort = (withTrace: boolean) => async (opts: {
    messages: ModelMessage[];
    abortSignal: AbortSignal;
  }) => {
    await new Promise<void>((resolve) => {
      if (opts.abortSignal.aborted) resolve();
      else opts.abortSignal.addEventListener("abort", () => resolve(), { once: true });
    });
    return {
      messages: [...opts.messages, { role: "assistant", content: "partial answer" }],
      assistantMessages: [],
      toolCalls: [],
      toolResults: [],
      turnTrace: withTrace ? {
        ...TURN_TRACE,
        spans: [{ type: "tool", name: "fixture-search", toolCallId: "call-1" }],
      } : undefined,
    };
  };

  it("persists partial timeout evidence before failing and flushing browser artifacts", async () => {
    runAssistantTurnMock.mockImplementation(partialOnAbort(true));
    const emit = vi.fn();
    const adapter = baseAdapter({ emit });
    adapter.budgets = budgetsWith({ turnTimeoutMs: 20 });
    const outbox = buildFakeOutbox();
    const result = await runSyntheticHostSession({ ...adapter, browserArtifacts: outbox });
    expect(result.errorReason).toBe("turn_timeout");
    expect(persistChatSessionToConvexMock).toHaveBeenCalledTimes(1);
    expect(persistChatSessionToConvexMock.mock.calls[0][0]).toMatchObject({
      sessionMessages: [
        { role: "user", content: "draw me a box" },
        { role: "assistant", content: "partial answer" },
      ],
      turnTrace: { spans: [{ name: "fixture-search", toolCallId: "call-1" }] },
    });
    expect(adapter.nextPersonaTurn).toHaveBeenCalledTimes(1);
    expect(emit.mock.calls.map(([event]) => event.type)).not.toContain("turn_finish");
    expect(emit).toHaveBeenLastCalledWith(expect.objectContaining({ type: "session_complete", status: "failed" }));
    expect(outbox.flush).toHaveBeenCalledTimes(1);
    expect(callOrder.indexOf("dispose")).toBeLessThan(callOrder.indexOf("outbox.flush"));
  });

  it("saves a later timed-out turn's history without a trace or browser outbox", async () => {
    runAssistantTurnMock.mockImplementationOnce(async (opts: { messages: ModelMessage[] }) => ({
      messages: [...opts.messages, { role: "assistant", content: "first answer" }],
      assistantMessages: [], toolCalls: [], toolResults: [], turnTrace: TURN_TRACE,
    })).mockImplementation(partialOnAbort(false));
    const adapter = baseAdapter();
    adapter.nextPersonaTurn.mockReset().mockResolvedValue({ message: "continue", endSession: false });
    adapter.budgets = budgetsWith({ turnTimeoutMs: 30 });
    const result = await runSyntheticHostSession(adapter);
    expect(result.errorReason).toBe("turn_timeout");
    expect(adapter.nextPersonaTurn).toHaveBeenCalledTimes(2);
    expect(persistChatSessionToConvexMock).toHaveBeenCalledTimes(2);
    const saved = persistChatSessionToConvexMock.mock.calls[1][0];
    expect(saved.sessionMessages).toHaveLength(4);
    expect(saved.sessionMessages.at(-1).content).toBe("partial answer");
    expect(saved.turnTrace).toBeUndefined();
  });

  it("saves timeout evidence without waiting on the server's tool list", async () => {
    runAssistantTurnMock.mockImplementationOnce(async (opts: { messages: ModelMessage[] }) => ({
      messages: [...opts.messages, { role: "assistant", content: "first answer" }],
      assistantMessages: [], toolCalls: [], toolResults: [], turnTrace: TURN_TRACE,
    })).mockImplementation(partialOnAbort(true));
    const listTools = vi.fn().mockResolvedValue({ tools: [] });
    const adapter = baseAdapter();
    adapter.managerFactory = async () => ({
      manager: { hasServer: () => true, listTools, executeTool: vi.fn(), getAllToolsMetadata: vi.fn().mockReturnValue({}) } as never,
      connectedServerIds: ["server-1"], connectedServerNames: ["Server One"], dispose: async () => {},
    });
    adapter.nextPersonaTurn.mockReset().mockResolvedValue({ message: "continue", endSession: false });
    adapter.budgets = budgetsWith({ turnTimeoutMs: 30 });
    const result = await runSyntheticHostSession(adapter);
    expect(result.errorReason).toBe("turn_timeout");
    expect(persistChatSessionToConvexMock).toHaveBeenCalledTimes(2);
    // Only the completed turn lists tools for its snapshot.
    expect(listTools).toHaveBeenCalledTimes(1);
    expect(persistChatSessionToConvexMock.mock.calls[0][0].toolSnapshot).toBeDefined();
    expect(persistChatSessionToConvexMock.mock.calls[1][0].toolSnapshot).toBeUndefined();
  });

  it.each(["reject", "throw"])("keeps timeout classification when evidence persistence fails: %s", async (failure) => {
    runAssistantTurnMock.mockImplementation(partialOnAbort(true));
    if (failure === "throw") persistChatSessionToConvexMock.mockRejectedValue(new Error("fixture unavailable"));
    else persistChatSessionToConvexMock.mockResolvedValue({ outcome: "failed", failureKind: "http" });
    const adapter = baseAdapter();
    adapter.budgets = budgetsWith({ turnTimeoutMs: 20 });
    const result = await runSyntheticHostSession(adapter);
    expect(result).toMatchObject({ outcome: "failed", errorReason: "turn_timeout" });
    expect(adapter.nextPersonaTurn).toHaveBeenCalledTimes(1);
  });

  it.each(["reject", "throw"])("settles a rejected harness lane and retains timeout: %s", async (failure) => {
    const commit = {
      ownerType: "swarm-chat", chatSessionId: "synth_run-1_p1_0", leaseId: "lease-1",
      expectedStateVersion: 1, harnessId: "claude-code", harnessSessionId: "hs-1",
      resumeState: {}, computerId: "computer-1", runtimeFingerprint: "fp-1",
    };
    const partial = partialOnAbort(true);
    runAssistantTurnMock.mockImplementation(async (opts: Parameters<typeof partial>[0]) => ({
      ...await partial(opts), harnessSessionCommit: commit, harnessRequestId: "request-1",
    }));
    if (failure === "throw") persistChatSessionToConvexMock.mockRejectedValue(new Error("fixture unavailable"));
    else persistChatSessionToConvexMock.mockResolvedValue({ outcome: "failed", failureKind: "http" });
    const adapter = baseAdapter();
    adapter.budgets = budgetsWith({ turnTimeoutMs: 20 });
    const result = await runSyntheticHostSession(adapter);
    expect(result.errorReason).toBe("turn_timeout");
    expect(markUncommittedHarnessLaneUnknownMock).toHaveBeenCalledTimes(1);
    expect(markUncommittedHarnessLaneUnknownMock).toHaveBeenCalledWith(expect.objectContaining({ commit, requestId: "request-1" }));
    expect(adapter.nextPersonaTurn).toHaveBeenCalledTimes(1);
  });

  it("does not classify a completed turn as timed out when persistence takes longer", async () => {
    persistChatSessionToConvexMock.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 40));
      return { outcome: "saved", version: 1 };
    });
    const adapter = baseAdapter();
    adapter.budgets = budgetsWith({ turnTimeoutMs: 20 });
    const result = await runSyntheticHostSession(adapter);
    expect(result.outcome).toBe("succeeded");
  });

  it("ends the session when a turn outlives its budget", async () => {
    hangUntilAborted();
    const adapter = baseAdapter() as any;
    adapter.budgets = budgetsWith({ turnTimeoutMs: 20 });

    const result = await runSyntheticHostSession(adapter);

    expect(result.outcome).toBe("failed");
    // Named, not just "aborted": the runtime's own AbortError message says
    // nothing about which bound tripped, and a reader of a failed swarm needs
    // to know it was the clock rather than a cancel.
    expect(result.errorReason).toBe("turn_timeout");
    expect(result.errorMessage).toMatch(/Turn exceeded its/);
  });

  it("ends the session when the session itself outlives its budget", async () => {
    hangUntilAborted();
    const adapter = baseAdapter() as any;
    // Session bound tighter than the turn bound, so the OUTER clock is the one
    // that fires — the discrimination is the point of the test.
    adapter.budgets = budgetsWith({
      unitTimeoutMs: 20,
      turnTimeoutMs: 5 * 60_000,
    });

    const result = await runSyntheticHostSession(adapter);

    expect(result.outcome).toBe("failed");
    expect(result.errorReason).toBe("session_timeout");
    expect(result.errorMessage).toMatch(/Session exceeded its/);
  });

  it("hands the engine a signal that fires on the turn budget", async () => {
    // The composition itself: the engine sees ONE signal, and it is not the
    // caller's — a turn-budget abort has to reach it without anything
    // upstream having aborted.
    hangUntilAborted();
    const adapter = baseAdapter() as any;
    adapter.budgets = budgetsWith({ turnTimeoutMs: 20 });
    const outerAbort = new AbortController();
    adapter.abortSignal = outerAbort.signal;

    await runSyntheticHostSession(adapter);

    const engineSignal = runAssistantTurnMock.mock.calls[0]![0]
      .abortSignal as AbortSignal;
    expect(engineSignal).toBeDefined();
    expect(engineSignal).not.toBe(outerAbort.signal);
    expect(engineSignal.aborted).toBe(true);
    expect(outerAbort.signal.aborted).toBe(false);
  });

  it("leaves a session that finishes inside its budget alone", async () => {
    // The negative: arming clocks must not change a run that never hits them.
    const adapter = baseAdapter() as any;
    adapter.budgets = budgetsWith({});

    const result = await runSyntheticHostSession(adapter);

    expect(result.outcome).toBe("succeeded");
  });
});

describe("captureAndPersistWidgetSnapshotsForSession — upload scope", () => {
  it("uploads as the session's bearer, scoped to its chat", async () => {
    await captureAndPersistWidgetSnapshotsForSession({
      messages: [],
      mcpClientManager: {} as any,
      convexAuthToken: "token",
      chatSessionId: "chat-1",
    });

    expect(captureMcpAppWidgetSnapshotsMock.mock.calls[0]![0]).toMatchObject({
      uploadTarget: { convexAuthToken: "token", chatSessionId: "chat-1" },
    });
    expect(
      captureMcpAppWidgetSnapshotsMock.mock.calls[0]![0].uploadTarget,
    ).not.toHaveProperty("scenarioId");
  });

  it("carries a hosted scenario's grant with the uploads", async () => {
    await captureAndPersistWidgetSnapshotsForSession({
      messages: [],
      mcpClientManager: {} as any,
      convexAuthToken: "token",
      chatSessionId: "chat-1",
      scenarioId: "scn_1",
      accessVersion: 3,
    });

    expect(
      captureMcpAppWidgetSnapshotsMock.mock.calls[0]![0].uploadTarget,
    ).toEqual({
      convexAuthToken: "token",
      chatSessionId: "chat-1",
      scenarioId: "scn_1",
      accessVersion: 3,
    });
  });
});


it("forwards frozen agent-loop tool policies through the swarm drain", async () => {
  createBrowserSessionContextMock.mockReturnValue(buildFakeBrowserContext({ computerUse: false }));
  runAssistantTurnMock.mockImplementationOnce(
    async (opts: Parameters<typeof runAssistantTurn>[0]) => {
      callOrder.push("runAssistantTurn");
      return {
        messages: [...opts.messages, { role: "assistant", content: "drew a box" }],
        assistantMessages: [],
        toolCalls: [],
        toolResults: [],
        turnTrace: TURN_TRACE,
        turnResult: { state: "finished", dispatch: "not-started" },
      };
    },
  );
  const adapter = baseAdapter();
  const tasks = { mode: "await" as const };
  const result = await runSyntheticHostSession({
    ...adapter,
    runtime: { ...adapter.runtime, agentLoop: "codex", respectToolVisibility: false,
      modelVisibleMcpToolResults: { directContent: { text: true } }, tasks },
  } as never);
  expect(result).toEqual({ outcome: "succeeded" });
  expect(runAssistantTurnMock).toHaveBeenCalledWith(expect.objectContaining({
    agentLoop: "codex", respectToolVisibility: false,
    modelVisibleMcpToolResults: { directContent: { text: true } }, tasks,
  }));
});

it("hands a web client session's leased account through the swarm drain", async () => {
  createBrowserSessionContextMock.mockReturnValue(buildFakeBrowserContext({ computerUse: false }));
  const adapter = baseAdapter();
  const webClientRun = {
    runId: "run-1",
    actor: { actorUserId: "owner-1" },
    webAccountIds: ["acct-2"],
    onAccountLost: vi.fn(),
  };
  const result = await runSyntheticHostSession({
    ...adapter,
    runtime: { ...adapter.runtime, harness: "chatgpt-web", webClientRun },
  } as never);
  expect(result).toEqual({ outcome: "succeeded" });
  expect(runAssistantTurnMock).toHaveBeenCalledWith(
    expect.objectContaining({ harness: "chatgpt-web", webClientRun }),
  );
});

it("leaves a web client session with no run context on the default account", async () => {
  createBrowserSessionContextMock.mockReturnValue(buildFakeBrowserContext({ computerUse: false }));
  const adapter = baseAdapter();
  const result = await runSyntheticHostSession({
    ...adapter,
    runtime: { ...adapter.runtime, harness: "chatgpt-web" },
  } as never);
  expect(result).toEqual({ outcome: "succeeded" });
  expect(runAssistantTurnMock.mock.calls[0]![0]).not.toHaveProperty("webClientRun");
});
