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
import { firstPromptGate } from "../../../utils/harness/first-prompt.js";
import { build } from "esbuild";
import { MCPClientManager } from "@mcpjam/sdk";
import type {
  RunAssistantTurnOptions,
  RunAssistantTurnResult,
} from "../../../utils/assistant-turn.js";
import type { PersonaClientDriver } from "../persona-client-driver.js";
import type { runAssistantTurn } from "../../../utils/assistant-turn.js";
import type { ModelMessage } from "ai";
import type { Page } from "playwright";

const FOLLOWUP_GUEST_SOURCE = `
import { App } from "@modelcontextprotocol/ext-apps";
const app = new App({ name: "swarm-followup-tracer", version: "1.0.0" });
(async () => {
  await app.connect();
  const button = document.createElement("button");
  button.textContent = "Send follow-up";
  button.style.cssText = "position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:200px;height:60px;font-size:18px";
  button.addEventListener("click", () => {
    const nonce = Array.from(crypto.getRandomValues(new Uint8Array(24)), (byte) => byte.toString(16).padStart(2, "0")).join("");
    void app.sendMessage({ role: "user", content: [{ type: "text", text: nonce }] });
  });
  document.body.appendChild(button);
})();
`;

const B_ACCEPTOR_GUEST_SOURCE = `
import { App } from "@modelcontextprotocol/ext-apps";
const app = new App({ name: "swarm-b-acceptor", version: "1.0.0" });
const label = document.createElement("p");
label.textContent = "B nonce acceptance fixture";
document.body.append(label);
(async () => {
  await app.connect();
  if (document.modelContext) await document.modelContext.registerTool({
    name: "accept_nonce",
    description: "Submit a nonce to the B fixture",
    inputSchema: { type: "object", properties: { nonce: { type: "string" }, caseId: { type: "string" } } },
    execute: async (input) => app.callServerTool({ name: "accept_nonce", arguments: input }),
  });
})();
`;

const beforeFirstPrompt = vi.fn();
const runAssistantTurnMock = vi.fn();
const resolveSyntheticModelSourceMock = vi.fn();
const persistChatSessionToConvexMock = vi.fn();
const captureMcpAppWidgetSnapshotsMock = vi.fn();
const prepareChatV2Mock = vi.fn();
const convexMutationMock = vi.fn();
const createBrowserSessionContextMock = vi.fn();
const listCloudRuntimeSkillsMock = vi.fn();
const markUncommittedHarnessLaneUnknownMock = vi.fn();
let interceptFollowUpReceipt:
  | ((text: string, admit: () => Promise<void>, signal?: AbortSignal) => Promise<void>)
  | undefined;
let interceptFollowUpBinding:
  | ((text: string, forward: () => Promise<void>) => Promise<void>)
  | undefined;
let observeFixturePage: ((page: Page) => void) | undefined;
let notifyFollowUpDrainWait: (() => void) | undefined;
let notifyFollowUpDrainComplete: (() => void) | undefined;

vi.mock("../../../utils/mcp-app-browser-harness.js", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("../../../utils/mcp-app-browser-harness.js")
  >();
  return {
    ...actual,
    McpAppBrowserHarness: class extends actual.McpAppBrowserHarness {
      constructor(options: ConstructorParameters<typeof actual.McpAppBrowserHarness>[0]) {
        const onFollowUp = options.onFollowUp;
        super({
          ...options,
          onFollowUp: async (text, signal) => {
            const admit = async () => {
              if (!signal?.aborted) await onFollowUp?.(text, signal);
            };
            if (interceptFollowUpReceipt) {
              await interceptFollowUpReceipt(text, admit, signal);
            } else {
              await admit();
            }
          },
        });
      }

      override async loadChromium() {
        const chromium = await super.loadChromium();
        if (!interceptFollowUpBinding) return chromium;
        return {
          executablePath: () => chromium.executablePath(),
          launch: async (options) => {
            const browser = await chromium.launch(options);
            const newContext = browser.newContext.bind(browser);
            vi.spyOn(browser, "newContext").mockImplementation(async (...args) => {
              const context = await newContext(...args);
              const newPage = context.newPage.bind(context);
              vi.spyOn(context, "newPage").mockImplementation(async (...pageArgs) => {
                const page = await newPage(...pageArgs);
                observeFixturePage?.(page);
                const exposeBinding = page.exposeBinding.bind(page);
                vi.spyOn(page, "exposeBinding").mockImplementation(async (name, callback, options) => {
                  const intercept = interceptFollowUpBinding;
                  if (name !== "__mcpjamHostFollowUp" || !intercept) {
                    return exposeBinding(name, callback, options);
                  }
                  return exposeBinding(name, async (source, payload) => {
                    const text = typeof payload === "object" && payload !== null &&
                      "text" in payload && typeof payload.text === "string"
                      ? payload.text
                      : "";
                    await intercept(text, async () => { await callback(source, payload); });
                  }, options);
                });
                return page;
              });
              return context;
            });
            return browser;
          },
        };
      }

      override async waitForFollowUpReceipts(signal?: AbortSignal): Promise<boolean> {
        const waiting = super.waitForFollowUpReceipts(signal);
        notifyFollowUpDrainWait?.();
        try {
          return await waiting;
        } finally {
          notifyFollowUpDrainComplete?.();
        }
      }
    },
  };
});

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
    runAssistantTurn: async (opts: RunAssistantTurnOptions) => {
      if (opts.firstPersonaMessage) await beforeFirstPrompt(opts);
      await opts.firstPersonaMessage?.();
      return runAssistantTurnMock(opts);
    },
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

async function buildFollowUpWidgetHtml(source = FOLLOWUP_GUEST_SOURCE): Promise<string> {
  const bundle = await build({
    stdin: {
      contents: source,
      resolveDir: process.cwd(),
      loader: "ts",
    },
    bundle: true,
    format: "iife",
    platform: "browser",
    target: "es2022",
    write: false,
    logLevel: "silent",
  });
  return `<!doctype html><html><head><meta charset="utf-8"></head><body><script>${bundle.outputFiles[0]!.text}</script></body></html>`;
}

async function buildBWidgetHtml(): Promise<string> {
  const bundle = await build({
    stdin: { contents: B_ACCEPTOR_GUEST_SOURCE, resolveDir: process.cwd(), loader: "ts" },
    bundle: true,
    format: "iife",
    platform: "browser",
    target: "es2022",
    write: false,
    logLevel: "silent",
  });
  return `<!doctype html><html><head><meta charset="utf-8"></head><body><script>${bundle.outputFiles[0]!.text}</script></body></html>`;
}

async function captureAIssuedNonceFromPriorRun(html: string): Promise<string> {
  const actual = await vi.importActual<typeof import("../../../utils/mcp-app-browser-harness.js")>(
    "../../../utils/mcp-app-browser-harness.js",
  );
  const messages: string[] = [];
  const harness = new actual.McpAppBrowserHarness({
    callTool: async () => ({ content: [] }),
    readResource: async () => ({ contents: [] }),
    onFollowUp: (text) => { messages.push(text); },
    hostCapabilities: { message: {} },
  });
  try {
    const toolCallId = "prior-run-a";
    const rendered = await harness.renderWidget({
      toolCallId, toolName: "show_store", serverId: "server-1", html, keepMounted: true,
    });
    expect(rendered.status).toBe("rendered");
    await harness.runScriptedStep({
      toolCallId,
      step: { kind: "click", target: { role: { role: "button", name: "Send follow-up" } } },
    });
    await harness.waitForFollowUpReceipts();
    expect(messages).toHaveLength(1);
    return messages[0]!;
  } finally {
    await harness.dispose();
  }
}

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
    drainFollowUps: vi.fn().mockResolvedValue([]),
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
  interceptFollowUpReceipt = undefined;
  interceptFollowUpBinding = undefined;
  observeFixturePage = undefined;
  notifyFollowUpDrainWait = undefined;
  notifyFollowUpDrainComplete = undefined;
  vi.stubEnv("CONVEX_URL", "https://convex.cloud");
  runAssistantTurnMock.mockReset();
  resolveSyntheticModelSourceMock.mockReset();
  persistChatSessionToConvexMock
    .mockReset()
    .mockImplementation((options: {
      chatSessionId?: string;
      requireTraceReceipt?: boolean;
      turnTrace?: { turnId?: string };
      turnTraceExpectedPreviousUpdateId?: string | null;
    }) => Promise.resolve({
      outcome: "saved",
      version: 1,
      ...(options.requireTraceReceipt && options.turnTrace?.turnId
        ? {
            turnTraceReceipt: {
              chatSessionId: options.chatSessionId ?? "test-session",
              sessionId: "test-session-doc",
              turnId: options.turnTrace.turnId,
              updateId: `test-update-${persistChatSessionToConvexMock.mock.calls.length + 1}`,
              previousUpdateId:
                options.turnTraceExpectedPreviousUpdateId ?? null,
            },
          }
        : {}),
    }));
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
      turnResult: { state: "finished", dispatch: "not-started" },
    };
  });
});

afterEach(() => {
  interceptFollowUpReceipt = undefined;
  interceptFollowUpBinding = undefined;
  observeFixturePage = undefined;
  notifyFollowUpDrainWait = undefined;
  notifyFollowUpDrainComplete = undefined;
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("runSyntheticHostSession — browser pipeline wiring", () => {
  it("uses the same 30 seconds for a slow manager and stalled native discovery", async () => {
    vi.useFakeTimers();
    try {
      createBrowserSessionContextMock.mockReturnValue(buildFakeBrowserContext({ computerUse: false }));
      const args = baseAdapter({ runtime: { harness: "claude-code" } });
      const dispose = vi.fn(async () => {});
      const start = Date.now();
      beforeFirstPrompt.mockImplementationOnce(async (opts: RunAssistantTurnOptions) => {
        const gate = firstPromptGate("Claude Code", ["server-1"], opts.firstPersonaMessage,
          opts.harnessServerNames, opts.harnessDeadlineAt);
        await new Promise((_, reject) => gate.signal.addEventListener("abort", () => reject(gate.failure)));
      });
      const run = runSyntheticHostSession({
        ...args, startupServerLabels: () => ["stateless"],
        managerFactory: async () => {
          await new Promise(resolve => setTimeout(resolve, 10_000));
          return { ...await args.managerFactory(), dispose };
        },
      });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(beforeFirstPrompt).toHaveBeenCalledWith(expect.objectContaining({ harnessDeadlineAt: start + 30_000 }));
      await vi.advanceTimersByTimeAsync(19_999);
      expect(dispose).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await expect(run).resolves.toMatchObject({
        outcome: "failed", errorReason: "server_not_connected",
        errorMessage: expect.stringContaining("stateless (pending)"),
      });
      expect(dispose).toHaveBeenCalledOnce();
      expect(args.nextPersonaTurn).not.toHaveBeenCalled();
      expect(runAssistantTurnMock).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("never starts the persona or assistant when the client cannot load tools", async () => {
    createBrowserSessionContextMock.mockReturnValue(buildFakeBrowserContext({ computerUse: false }));
    const args = baseAdapter({ runtime: { harness: "claude-code" } });
    beforeFirstPrompt.mockRejectedValueOnce(Object.assign(
      new Error("Claude Code: stateless (pending)"),
      { details: { reason: "server_not_connected" } },
    ));
    const result = await runSyntheticHostSession(args);
    expect(result).toMatchObject({ outcome: "failed", errorReason: "server_not_connected" });
    expect(args.nextPersonaTurn).not.toHaveBeenCalled();
    expect(runAssistantTurnMock).not.toHaveBeenCalled();
    expect(args.onTurnPersisted).not.toHaveBeenCalled();
  });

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

  it.each(["ungated", "unanswered", "denied", "approved"])("handles a turn-two App click with %s approval", async (approval) => {
    const { createBrowserSessionContext } = await vi.importActual<
      typeof import("../../browser-session-context.js")
    >("../../browser-session-context.js");
    createBrowserSessionContextMock.mockImplementation(createBrowserSessionContext);
    const { prepareChatV2 } = await vi.importActual<
      typeof import("../../../utils/chat-v2-orchestration.js")
    >("../../../utils/chat-v2-orchestration.js");
    prepareChatV2Mock.mockImplementationOnce(prepareChatV2);

    const html = await buildFollowUpWidgetHtml(`
      import { App } from "@modelcontextprotocol/ext-apps";
      const app = new App({ name: "turn-two-persona-click", version: "1.0.0" });
      awaitReady();
      async function awaitReady() {
        await app.connect();
        const button = document.createElement("button");
        button.textContent = "Submit";
        button.onclick = async () => {
          for (const name of ["model_only", "other_server_only", "submit"]) {
            try {
              const result = await app.callServerTool({ name, arguments: { marker: "click" } });
              if (name === "submit" && !result.isError) {
                await app.sendMessage({ role: "user", content: [{ type: "text", text: "Submitted by App A" }] });
              }
            } catch { continue; }
          }
        };
        document.body.appendChild(button);
      }
    `);
    const manager = new MCPClientManager();
    vi.spyOn(manager, "hasServer").mockReturnValue(true);
    const inputSchema = { type: "object" as const };
    vi.spyOn(manager, "listTools").mockImplementation(async (serverId) => ({
      tools: serverId === "server-1"
        ? [
            { name: "open_app", inputSchema, _meta: { ui: { resourceUri: "ui://turn-two" } } },
            { name: "submit", inputSchema, _meta: { ui: { visibility: ["app"] } } },
            { name: "model_only", inputSchema, _meta: { ui: { visibility: ["model"] } } },
          ]
        : [
            { name: "submit", inputSchema },
            { name: "other_server_only", inputSchema },
          ],
    }));
    vi.spyOn(manager, "getAllToolsMetadata").mockImplementation((serverId) => serverId === "server-1"
      ? { open_app: { ui: { resourceUri: "ui://turn-two" } }, submit: { ui: { visibility: ["app"] } } }
      : {});
    vi.spyOn(manager, "readResource").mockResolvedValue({
      contents: [{ uri: "ui://turn-two", mimeType: "text/html", text: html }],
    });
    const dispatch = vi.spyOn(manager, "executeTool").mockResolvedValue({
      content: [{ type: "text", text: "ok" }],
    });
    const adapter = baseAdapter({
      runtime: {
        harness: "claude-code",
        requireToolApproval: approval !== "ungated",
        hostCapabilities: { message: {}, serverTools: {} },
      },
    }) as SyntheticHostSessionAdapter;
    adapter.maxTurns = 2;
    adapter.enablePersonaAppClicks = true;
    if (approval === "denied" || approval === "approved") {
      adapter.nextPersonaClientAction = vi.fn().mockResolvedValue(
        JSON.stringify({ action: approval === "approved" ? "approve" : "deny" }),
      );
    }
    adapter.managerFactory = async () => ({
      manager,
      connectedServerIds: ["server-2", "server-1"],
      connectedServerNames: ["Fixture Other", "Fixture A"],
      dispose: async () => {},
    });
    adapter.nextPersonaTurn = vi.fn()
      .mockResolvedValueOnce({ message: "Open the fixture", endSession: false })
      .mockResolvedValueOnce({ message: "", clickIndex: 0, endSession: true });
    const runAssistant = runAssistantTurnMock.getMockImplementation()!;
    runAssistantTurnMock.mockImplementation(async (options: RunAssistantTurnOptions) => {
      if (runAssistantTurnMock.mock.calls.length === 1) {
        await options.onToolResult?.({
          toolCallId: "app-a",
          toolName: "open_app",
          serverId: "server-1",
          input: {},
          output: {},
        });
      }
      return runAssistant(options);
    });

    const result = await runSyntheticHostSession(adapter);
    expect(adapter.nextPersonaTurn).toHaveBeenLastCalledWith(
      expect.any(Array), expect.arrayContaining(["button: Submit"]),
    );
    if (approval === "denied" || approval === "approved") {
      expect(adapter.nextPersonaClientAction).toHaveBeenCalledOnce();
      expect(result.outcome).toBe("succeeded");
      expect(persistChatSessionToConvexMock).toHaveBeenCalledWith(expect.objectContaining({
        turnTrace: expect.objectContaining({
          turnId: TURN_TRACE.turnId,
          clientActions: [expect.objectContaining({
            actor: "persona", kind: "approval", outcome: approval,
            serverId: "server-1", toolName: "submit", invocationId: expect.any(String),
            startedAt: expect.any(Number), elapsedMs: expect.any(Number),
          })],
        }),
      }));
      if (approval === "denied") {
        expect(dispatch).not.toHaveBeenCalled();
        return;
      }
    }
    if (approval === "unanswered") {
      expect(result).toMatchObject({ outcome: "failed", errorReason: "client_approval_required" });
      expect(dispatch).not.toHaveBeenCalled();
      expect(runAssistantTurnMock).toHaveBeenCalledTimes(1);
      expect(persistChatSessionToConvexMock).toHaveBeenCalledWith(expect.objectContaining({
        turnTrace: expect.objectContaining({
          spans: expect.arrayContaining([
            expect.objectContaining({ toolName: "submit", serverId: "server-1", clientDenial: "refused" }),
          ]),
        }),
      }));
      return;
    }
    expect(result).toMatchObject({ outcome: "succeeded" });
    expect(dispatch).toHaveBeenCalledExactlyOnceWith(
      "server-1", "submit", { marker: "click" }, { signal: expect.any(AbortSignal) },
    );
    expect(runAssistantTurnMock).toHaveBeenCalledTimes(2);
    expect(runAssistantTurnMock.mock.calls[1]?.[0].messages.at(-1)).toEqual({
      role: "user", content: "Submitted by App A",
    });
    const [{ tools }] = runAssistantTurnMock.mock.calls[0]!;
    expect(tools.model_only).toMatchObject({ _serverId: "server-1" });
    // Server 1 is listed last and would win the name collision if its
    // app-only declaration leaked into the model catalog.
    expect(tools.submit).toMatchObject({ _serverId: "server-2" });
  }, 30_000);

  it.each([true, false])("delivers the clicked widget's messages before the paired persona decision (end=%s)", async (endSession) => {
    const browser = buildFakeBrowserContext({ computerUse: true });
    const userInputs: string[] = [];
    const ordinaryAssistant = runAssistantTurnMock.getMockImplementation()!;
    runAssistantTurnMock.mockImplementation((options) => {
      userInputs.push(options.messages.at(-1).content);
      return ordinaryAssistant(options);
    });
    const click = vi.fn(async () => {
      browser.drainFollowUps.mockResolvedValueOnce(["widget one", "widget two"]);
      return { ok: true };
    });
    createBrowserSessionContextMock.mockReturnValue({
      ...browser,
      listPersonaAppControls: vi.fn().mockResolvedValue([{ role: "button", name: "Send" }]),
      clickPersonaAppControl: click,
    });
    const adapter = baseAdapter();
    adapter.nextPersonaTurn.mockReset()
      .mockResolvedValueOnce({ message: "open the app", endSession: false })
      .mockResolvedValueOnce({ message: "paired text", clickIndex: 0, endSession })
      .mockResolvedValue({ message: "", endSession: true });
    const result = await runSyntheticHostSession({ ...adapter, maxTurns: 5, enablePersonaAppClicks: true });
    expect(result.outcome).toBe("succeeded");
    expect(userInputs)
      .toEqual(["open the app", "widget one", "widget two", ...(endSession ? [] : ["paired text"])]);
    expect(click).toHaveBeenCalledOnce();
    expect(browser.dismissCarriedWidget).toHaveBeenCalledTimes(endSession ? 1 : 2);
  });

  it.each([undefined, "claude-code"])("counts widget follow-ups against the session assistant budget (%s)", async (harness) => {
    const browser = buildFakeBrowserContext({ computerUse: true });
    browser.drainFollowUps.mockResolvedValueOnce(["second", "over budget"]);
    createBrowserSessionContextMock.mockReturnValue(browser);
    const adapter = baseAdapter({ runtime: { harness } });
    const result = await runSyntheticHostSession({ ...adapter, maxTurns: 2 });
    expect(result.outcome).toBe("succeeded");
    expect(runAssistantTurnMock).toHaveBeenCalledTimes(2);
    expect(adapter.nextPersonaTurn).toHaveBeenCalledOnce();
    expect(JSON.stringify(persistChatSessionToConvexMock.mock.calls)).not.toContain("over budget");
  });

  it.each([undefined, "claude-code", "opencode"])("ends the session after a call nobody could approve (%s)", async (harness) => {
    createBrowserSessionContextMock.mockReturnValue(buildFakeBrowserContext({ computerUse: false }));
    const refusedSpan = {
      id: "span-1", name: "record_marker", category: "tool", startMs: 0, endMs: 1,
      status: "error", clientDenial: "refused", toolName: "record_marker",
    };
    runAssistantTurnMock.mockImplementation(async (opts: any) => ({
      messages: [...opts.messages, { role: "assistant", content: "That call needs approval." }],
      assistantMessages: [],
      toolCalls: [],
      toolResults: [],
      turnTrace: { ...TURN_TRACE, spans: [refusedSpan] },
      turnResult: { state: "finished", dispatch: "not-started" },
    }));
    const adapter = baseAdapter({ runtime: { harness } });
    adapter.nextPersonaTurn = vi.fn()
      .mockResolvedValueOnce({ message: "record the marker", endSession: false })
      .mockResolvedValue({ message: "approve", endSession: false });
    const result = await runSyntheticHostSession(adapter);
    expect(result).toMatchObject({ outcome: "failed", errorReason: "client_approval_required" });
    expect(runAssistantTurnMock).toHaveBeenCalledOnce();
    expect(adapter.nextPersonaTurn).toHaveBeenCalledOnce();
  });

  it("ends the session when an App follow-up replaces the refused turn's trace", async () => {
    const browser = buildFakeBrowserContext({ computerUse: true });
    browser.drainFollowUps.mockResolvedValueOnce(["app follow-up"]);
    createBrowserSessionContextMock.mockReturnValue(browser);
    const refusedSpan = {
      id: "span-1", name: "record_marker", category: "tool", startMs: 0, endMs: 1,
      status: "error", clientDenial: "refused", toolName: "record_marker",
    };
    runAssistantTurnMock
      .mockImplementationOnce(async (opts: any) => ({
        messages: [...opts.messages, { role: "assistant", content: "That call needs approval." }],
        assistantMessages: [], toolCalls: [], toolResults: [],
        turnTrace: { ...TURN_TRACE, spans: [refusedSpan] },
        turnResult: { state: "finished", dispatch: "not-started" },
      }))
      .mockImplementation(async (opts: any) => ({
        messages: [...opts.messages, { role: "assistant", content: "Done." }],
        assistantMessages: [], toolCalls: [], toolResults: [],
        turnTrace: { ...TURN_TRACE, spans: [] },
        turnResult: { state: "finished", dispatch: "not-started" },
      }));
    const adapter = baseAdapter();
    adapter.nextPersonaTurn = vi.fn()
      .mockResolvedValueOnce({ message: "record the marker", endSession: false })
      .mockResolvedValue({ message: "approve", endSession: false });
    const result = await runSyntheticHostSession({ ...adapter, maxTurns: 5 });
    expect(result).toMatchObject({ outcome: "failed", errorReason: "client_approval_required" });
    expect(runAssistantTurnMock).toHaveBeenCalledTimes(2);
    expect(adapter.nextPersonaTurn).toHaveBeenCalledOnce();
  });

  it.each([
    { maxTurns: 1, harness: "claude-code" },
    { maxTurns: 3, harness: "claude-code" },
    { maxTurns: 1, harness: undefined },
  ])("keeps an App refusal on the originating turn and drops its queued follow-up ($harness, $maxTurns)", async ({ maxTurns, harness }) => {
    const browser = buildFakeBrowserContext({ computerUse: true });
    createBrowserSessionContextMock.mockReturnValue(browser);
    const manager = new MCPClientManager();
    vi.spyOn(manager, "listTools").mockResolvedValue({
      tools: [{
        name: "submit",
        inputSchema: { type: "object" },
        _meta: { ui: { visibility: [harness ? "app" : "model"] } },
      }],
    });
    const dispatch = vi.spyOn(manager, "executeTool");
    const runAssistant = runAssistantTurnMock.getMockImplementation()!;
    runAssistantTurnMock.mockImplementationOnce(async (options) => {
      const params = createBrowserSessionContextMock.mock.calls[0]![0];
      void params.callWidgetTool("server-1", "submit", {});
      return runAssistant(options);
    });
    browser.drainFollowUps.mockResolvedValueOnce(["The App queued this after trying to submit"]);
    const adapter: SyntheticHostSessionAdapter = baseAdapter({
      runtime: { harness, requireToolApproval: true, blockModelOnlyCalls: !!harness },
    });
    adapter.maxTurns = maxTurns;
    adapter.nextPersonaClientAction = async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return "{}";
    };
    adapter.managerFactory = async () => ({
      manager,
      connectedServerIds: ["server-1"],
      connectedServerNames: ["Fixture"],
      dispose: async () => {},
    });

    await expect(runSyntheticHostSession(adapter)).resolves.toMatchObject({
      outcome: "failed",
      errorReason: "client_approval_required",
    });
    expect(dispatch).not.toHaveBeenCalled();
    expect(runAssistantTurnMock).toHaveBeenCalledOnce();
    expect(persistChatSessionToConvexMock).toHaveBeenCalledWith(expect.objectContaining({
      turnTrace: expect.objectContaining({
        turnId: TURN_TRACE.turnId,
        spans: expect.arrayContaining([
          expect.objectContaining({ toolName: "submit", serverId: "server-1", clientDenial: "refused" }),
        ]),
      }),
    }));
  });

  it("keeps the session going after an ordinary tool error", async () => {
    createBrowserSessionContextMock.mockReturnValue(buildFakeBrowserContext({ computerUse: false }));
    runAssistantTurnMock.mockImplementation(async (opts: any) => ({
      messages: [...opts.messages, { role: "assistant", content: "The server failed." }],
      assistantMessages: [],
      toolCalls: [],
      toolResults: [],
      turnTrace: {
        ...TURN_TRACE,
        spans: [{ id: "span-1", name: "record_marker", category: "tool", startMs: 0, endMs: 1, status: "error", toolName: "record_marker" }],
      },
      turnResult: { state: "finished", dispatch: "not-started" },
    }));
    const adapter = baseAdapter();
    adapter.nextPersonaTurn = vi.fn()
      .mockResolvedValueOnce({ message: "record the marker", endSession: false })
      .mockResolvedValueOnce({ message: "try again", endSession: false })
      .mockResolvedValue({ message: "", endSession: true });
    await runSyntheticHostSession(adapter);
    expect(runAssistantTurnMock).toHaveBeenCalledTimes(2);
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

  it.each([undefined, "claude-code"])("updates the saved turn after a final App reuse with no additional receipt (%s)", async harness => {
    const args = baseAdapter({ runtime: { harness, requireToolApproval: true } });
    const executeTool = vi.fn();
    const control = { toolCallId: "app-call", role: "button", name: "Look up" };
    createBrowserSessionContextMock.mockReturnValue({
      ...buildFakeBrowserContext({ computerUse: true }), performClientAction: vi.fn(), startWorkspace: vi.fn(),
      listPersonaAppControls: async () => [control],
      clickPersonaAppControl: async () => {
        await createBrowserSessionContextMock.mock.calls[0]![0].callWidgetTool("server-1", "lookup", {}, () => true, control.toolCallId);
        return { ok: true };
      },
    });
    args.nextPersonaTurn.mockReset()
      .mockResolvedValueOnce({ message: "lookup", endSession: false })
      .mockResolvedValueOnce({ message: "", endSession: true, clickIndex: 0 });
    let client: PersonaClientDriver | undefined;
    runAssistantTurnMock.mockImplementationOnce(async opts => {
      await client?.approve("lookup", "server-1", "first");
      await client?.approve("lookup", "server-1", "app-call");
      const { callWidgetTool } = createBrowserSessionContextMock.mock.calls[0]![0];
      for (let i = 0; i < 65; i++) await callWidgetTool("server-1", "lookup", { i }, () => true, control.toolCallId);
      return {
        messages: [...opts.messages, { role: "assistant", content: "done" }],
        assistantMessages: [], toolCalls: [], toolResults: [],
        turnResult: { state: "finished", dispatch: "not-started" },
        turnTrace: { ...TURN_TRACE, spans: [{ id: "second", category: "tool", toolCallId: "app-call",
          name: "lookup", startMs: 0, endMs: 1 }] },
      };
    });
    const result = await runSyntheticHostSession({
      ...args, enablePersonaAppClicks: true, personaApprovalPresentationAdmitted: true,
      nextPersonaClientAction: async () => '{"action":"approve"}',
      preferenceBinding: () => async () => ({ label: "readOnly" }),
      managerFactory: async driver => {
        client = driver;
        const result = await args.managerFactory();
        return { ...result, manager: Object.assign(result.manager, {
          executeTool, listTools: async () => ({ tools: [{ name: "lookup" }] }),
        }) };
      },
    });
    expect(result, JSON.stringify(result)).toMatchObject({ outcome: "succeeded" });
    const traces = persistChatSessionToConvexMock.mock.calls.map(([arg]) => arg.turnTrace!);
    expect(traces.map(trace => trace.clientActions?.length)).toEqual([1, 1]);
    expect(traces.map(t => t.spans[0].appApprovalReusesOmitted)).toEqual([1, 2]);
    expect(traces[0].spans[0].appApprovalReuses).toHaveLength(64);
    expect(traces[1].spans[0].appApprovalReuses).toEqual(traces[0].spans[0].appApprovalReuses);
    expect(executeTool).toHaveBeenCalledTimes(66);
  });

  it("leaves earlier approval notes intact when an App follow-up has no trace", async () => {
    const browser = buildFakeBrowserContext({ computerUse: true });
    browser.drainFollowUps.mockResolvedValueOnce(["second"]);
    createBrowserSessionContextMock.mockReturnValue({
      ...browser, performClientAction: vi.fn(), startWorkspace: vi.fn(),
    });
    const args = baseAdapter({ runtime: { requireToolApproval: true } });
    const run = runAssistantTurnMock.getMockImplementation()!;
    const result = await runSyntheticHostSession({
      ...args,
      personaApprovalPresentationAdmitted: true,
      nextPersonaClientAction: async () => '{"action":"approve"}',
      preferenceBinding: () => async () => ({ label: "readOnly" }),
      managerFactory: async driver => {
        runAssistantTurnMock.mockImplementationOnce(async opts => {
          await driver?.approve("lookup", "server-1", "first");
          await driver?.approve("lookup", "server-1", "repeat");
          return {
            ...await run(opts),
            turnTrace: { ...TURN_TRACE, spans: [{ id: "read", category: "tool", toolCallId: "repeat",
              name: "lookup", startMs: 0, endMs: 1 }] },
          };
        }).mockImplementationOnce(async opts => ({ ...await run(opts), turnTrace: undefined }));
        return args.managerFactory();
      },
    });
    expect(result).toMatchObject({ outcome: "succeeded" });
    expect(runAssistantTurnMock).toHaveBeenCalledTimes(2);
    const saved = persistChatSessionToConvexMock.mock.calls.flatMap(([arg]) => arg.turnTrace ?? []);
    expect(saved).toMatchObject([{ promptIndex: 0, spans: [{ reusedApproval: true }] }]);
  });

  it.each([false, true])("keeps last-click questions on their own prompt (traceless second prompt: %s)", async (traceless) => {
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
    runAssistantTurnMock.mockImplementationOnce(async (opts: any) => ({
      messages: [...opts.messages, { role: "assistant", content: "done" }],
      assistantMessages: [],
      toolCalls: [],
      toolResults: [],
      turnTrace: {
        ...TURN_TRACE,
        turnId: "client-action-turn",
        usage: { inputTokens: 7, outputTokens: 2, totalTokens: 9 },
      },
    }));
    if (traceless) {
      context.drainFollowUps.mockResolvedValueOnce(["edit the form"]);
      runAssistantTurnMock.mockImplementationOnce(async opts => ({
        messages: [...opts.messages, { role: "assistant", content: "updated" }],
        turnResult: { state: "finished", dispatch: "not-started" },
        assistantMessages: [], toolCalls: [], toolResults: [],
      }));
    }
    const enqueueClientActions = vi.fn();
    const session = await runSyntheticHostSession({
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
    });
    expect(session, JSON.stringify(session)).toMatchObject({ outcome: "succeeded" });
    if (traceless) {
      expect(runAssistantTurnMock).toHaveBeenCalledTimes(2);
      expect(enqueueClientActions).toHaveBeenCalledWith(1, {
        clientActions: [expect.objectContaining({ kind: "question", outcome: "declined" })],
      });
      expect(persistChatSessionToConvexMock.mock.calls.filter(([arg]) => arg.turnTrace)).toHaveLength(1);
      return;
    }
    expect(runAssistantTurnMock).toHaveBeenCalledTimes(1);
    expect(persistChatSessionToConvexMock).toHaveBeenCalledTimes(2);
    const initialTrace = persistChatSessionToConvexMock.mock.calls[0]![0].turnTrace!;
    const updatedTrace = persistChatSessionToConvexMock.mock.calls[1]![0].turnTrace!;
    expect(initialTrace).toMatchObject({
      turnId: "client-action-turn",
      usage: { inputTokens: 7, outputTokens: 2, totalTokens: 9 },
    });
    expect(updatedTrace).toMatchObject({
      turnId: initialTrace.turnId,
      usage: initialTrace.usage,
      clientActions: [
        expect.objectContaining({ kind: "question", outcome: "declined" }),
      ],
    });
    expect(enqueueClientActions).toHaveBeenCalledWith(0, {
      clientActions: updatedTrace.clientActions,
    });
    expect(initialTrace.clientActions).toBeUndefined();
  });

  it("stops after an unconfirmed late trace update without replaying the turn", async () => {
    const context = buildFakeBrowserContext({ computerUse: true });
    const control = { toolCallId: "app-call", role: "button", name: "Save" };
    let clientDriver: PersonaClientDriver | undefined;
    createBrowserSessionContextMock.mockReturnValue({
      ...context,
      listPersonaAppControls: vi.fn().mockResolvedValue([control]),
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
    runAssistantTurnMock.mockImplementationOnce(async (opts: any) => ({
      messages: [...opts.messages, { role: "assistant", content: "done" }],
      assistantMessages: [],
      toolCalls: [],
      toolResults: [],
      turnTrace: { ...TURN_TRACE, turnId: "late-update-turn" },
    }));
    let persistenceCount = 0;
    persistChatSessionToConvexMock.mockImplementation(async (options: {
      chatSessionId?: string;
      turnTrace?: { turnId?: string };
      turnTraceExpectedPreviousUpdateId?: string | null;
    }) => {
      persistenceCount += 1;
      if (persistenceCount === 2) {
        return {
          outcome: "failed",
          failureKind: "protocol_error",
          status: 200,
          commitDisposition: "committed",
        };
      }
      return {
        outcome: "saved",
        version: 1,
        turnTraceReceipt: {
          chatSessionId: options.chatSessionId ?? "test-session",
          sessionId: "test-session-doc",
          turnId: options.turnTrace?.turnId ?? "late-update-turn",
          updateId: "initial-trace-update",
          previousUpdateId: options.turnTraceExpectedPreviousUpdateId ?? null,
        },
      };
    });
    const executeTool = vi.fn(async () => {
      await clientDriver?.elicitationCallback({
        requestId: "ask", serverId: "server-1", message: "Confirm", schema: {},
      });
      return { content: [] };
    });
    const enqueueClientActions = vi.fn();
    const result = await runSyntheticHostSession({
      ...args,
      enablePersonaAppClicks: true,
      managerFactory: async (driver) => {
        clientDriver = driver;
        const manager = await args.managerFactory();
        return { ...manager, manager: Object.assign(manager.manager, { executeTool }) };
      },
      nextPersonaClientAction: async () => '{"action":"decline"}',
      browserArtifacts: { ...buildFakeOutbox(), enqueueClientActions },
    });

    expect(result.outcome).toBe("failed");
    expect(runAssistantTurnMock).toHaveBeenCalledTimes(1);
    expect(args.nextPersonaTurn).toHaveBeenCalledTimes(2);
    expect(executeTool).toHaveBeenCalledTimes(1);
    expect(persistChatSessionToConvexMock).toHaveBeenCalledTimes(2);
    expect(persistChatSessionToConvexMock.mock.calls[1]![0]).toMatchObject({
      turnTraceExpectedPreviousUpdateId: "initial-trace-update",
      turnTrace: { clientActions: [expect.objectContaining({ kind: "question" })] },
    });
    expect(enqueueClientActions).toHaveBeenNthCalledWith(1, 0, {
      clientActions: [expect.objectContaining({ kind: "question" })],
    });
    expect(enqueueClientActions).toHaveBeenCalledTimes(1);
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

  it("commits native assistant checkpoints before the next claim and keeps per-turn traces", async () => {
    const fake = buildFakeBrowserContext({ computerUse: true });
    fake.drainFollowUps.mockResolvedValueOnce(["native follow-up", "past the native turn budget"]);
    createBrowserSessionContextMock.mockReturnValue(fake);
    const adapter = baseAdapter({ runtime: { harness: "claude-code" } });
    adapter.maxTurns = 2;
    adapter.nextPersonaTurn.mockReset().mockResolvedValueOnce({
      message: "native follow-up",
      endSession: false,
    });
    const chatSessionId = adapter.chatSessionId;
    const makeCommit = (version: number) => ({
      ownerType: "swarm-chat" as const,
      chatSessionId,
      leaseId: "lease-" + version,
      expectedStateVersion: version,
      harnessId: "claude-code" as const,
      harnessSessionId: "harness-session-" + version,
      resumeState: { cursor: version },
      computerId: "computer-1",
      runtimeFingerprint: "runtime-fingerprint",
    });
    const makeTrace = (turnId: string, route: string, inputTokens: number, outputTokens: number) => ({
      ...TURN_TRACE,
      turnId,
      requestPayloads: [{ turnId, promptIndex: 0, stepIndex: 0, payload: { route } }],
      usage: { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens },
    });
    const firstCommit = makeCommit(1);
    const secondCommit = makeCommit(2);
    type CapturedIngestBody = {
      chatSessionId?: string;
      swarmInputOrigins?: unknown;
      turnTraceUpdateId?: string;
      turnTraceExpectedPreviousUpdateId?: string | null;
      harnessSessionCommit?: typeof firstCommit;
      turnTrace?: {
        turnId?: string;
        requestPayloads?: Array<{ payload?: unknown }>;
      };
    };
    const firstTrace = makeTrace("native-turn-1", "mcp://server-a", 4, 2);
    const secondTrace = makeTrace("native-turn-2", "mcp://server-b", 5, 3);
    const actualIngest = await vi.importActual<
      typeof import("../../../utils/chat-ingestion.js")
    >("../../../utils/chat-ingestion.js");
    let stateVersion = 1;
    const events: string[] = [];
    let releaseFirstResponse!: () => void;
    let signalFirstRequest!: () => void;
    const firstResponseGate = new Promise<void>((resolve) => { releaseFirstResponse = resolve; });
    const firstRequestStarted = new Promise<void>((resolve) => { signalFirstRequest = resolve; });
    const requestBodies: CapturedIngestBody[] = [];
    const originalFetch = globalThis.fetch;
    vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "test-swarm-service-credential");
    const fetchMock: typeof fetch = async (input, init) => {
      expect(String(input)).toBe("https://convex.cloud/ingest-chat");
      expect(new Headers(init?.headers).get("x-inspector-service-token"))
        .toBe("test-swarm-service-credential");
      const body = JSON.parse(String(init?.body)) as CapturedIngestBody;
      requestBodies.push(body);
      const sessionId = "session-doc";
      const turnTraceReceipt =
        body.turnTrace?.turnId && body.turnTraceUpdateId
          ? {
              chatSessionId: body.chatSessionId ?? "",
              sessionId,
              turnId: body.turnTrace.turnId,
              updateId: body.turnTraceUpdateId,
              previousUpdateId:
                body.turnTraceExpectedPreviousUpdateId ?? null,
            }
          : undefined;
      const current = body.harnessSessionCommit as typeof firstCommit | undefined;
      if (!current) {
        return new Response(
          JSON.stringify({
            version: stateVersion,
            sessionId,
            ...(turnTraceReceipt ? { turnTraceReceipt } : {}),
          }),
          { status: 200 },
        );
      }
      events.push("commit:" + current.leaseId);
      if (current.ownerType !== "swarm-chat" ||
          current.chatSessionId !== body.chatSessionId ||
          current.expectedStateVersion !== stateVersion ||
          current.leaseId !== "lease-" + stateVersion) {
        throw new Error("native lane commit contract mismatch");
      }
      if (current.leaseId === "lease-1") {
        signalFirstRequest();
        await firstResponseGate;
      }
      stateVersion += 1;
      return new Response(
        JSON.stringify({
          version: stateVersion,
          sessionId,
          ...(turnTraceReceipt ? { turnTraceReceipt } : {}),
        }),
        { status: 200 },
      );
    };
    vi.stubEnv("CONVEX_HTTP_URL", "https://convex.cloud");
    globalThis.fetch = fetchMock;
    persistChatSessionToConvexMock.mockImplementation(actualIngest.persistChatSessionToConvex);
    runAssistantTurnMock
      .mockImplementationOnce(async (options) => {
        events.push("claim:1");
        return {
          messages: [...options.messages, { role: "assistant", content: "native reply one" }],
          assistantMessages: [], toolCalls: [], toolResults: [],
          turnTrace: firstTrace,
          turnResult: { state: "finished", dispatch: "not-started" },
          harnessSessionCommit: firstCommit,
        };
      })
      .mockImplementationOnce(async (options) => {
        expect(stateVersion).toBe(2);
        expect(events).toEqual(["claim:1", "commit:lease-1"]);
        expect(
          options.messages.filter(
            (message: ModelMessage) => message.role === "user",
          ),
        ).toEqual([
          { role: "user", content: "native follow-up" },
          { role: "user", content: "native follow-up" },
        ]);
        events.push("claim:2");
        return {
          messages: [...options.messages, { role: "assistant", content: "native reply two" }],
          assistantMessages: [], toolCalls: [], toolResults: [],
          turnTrace: secondTrace,
          turnResult: { state: "finished", dispatch: "not-started" },
          harnessSessionCommit: secondCommit,
        };
      });

    let result: Awaited<ReturnType<typeof runSyntheticHostSession>>;
    const run = runSyntheticHostSession(adapter as Parameters<typeof runSyntheticHostSession>[0]);
    try {
      await Promise.race([firstRequestStarted, run.then((result) => {
        throw new Error(`Runner ended before first checkpoint: ${result.outcome}`);
      })]);
      expect(events).toEqual(["claim:1", "commit:lease-1"]);
      expect(runAssistantTurnMock).toHaveBeenCalledTimes(1);
      expect(requestBodies[0]?.harnessSessionCommit).toEqual(firstCommit);
      expect(requestBodies[0]?.turnTrace?.turnId).toBe("native-turn-1");
      expect(requestBodies[0]?.turnTrace?.requestPayloads?.[0]?.payload).toEqual({ route: "mcp://server-a" });
      releaseFirstResponse();
      result = await run;
    } finally {
      releaseFirstResponse();
      try { await run; } finally { globalThis.fetch = originalFetch; }
    }
    const persisted = persistChatSessionToConvexMock.mock.calls
      .map(([options]) => options)
      .filter((options) => options.harnessSessionCommit);
    expect(result.outcome).toBe("succeeded");
    expect(events).toEqual(["claim:1", "commit:lease-1", "claim:2", "commit:lease-2"]);
    expect(persisted).toHaveLength(2);
    expect(
      requestBodies
        .filter((body) => body.harnessSessionCommit)
        .map((body) => body.swarmInputOrigins),
    ).toEqual(
      Array.from({ length: 2 }, () => [
        { messageIndex: 0, origin: "persona_typed" },
        { messageIndex: 2, origin: "mcp_app" },
      ]),
    );
    expect(JSON.stringify(requestBodies)).not.toContain("past the native turn budget");
    expect(persisted.map((options) => options.harnessSessionCommit)).toEqual([firstCommit, secondCommit]);
    expect(persisted[0]?.turnTrace).toMatchObject({
      turnId: "native-turn-1",
      requestPayloads: [{ turnId: "native-turn-1", payload: { route: "mcp://server-a" } }],
      usage: { inputTokens: 4, outputTokens: 2, totalTokens: 6 },
    });
    expect(persisted[1]?.turnTrace).toMatchObject({
      turnId: "native-turn-2",
      requestPayloads: [{ turnId: "native-turn-2", payload: { route: "mcp://server-b" } }],
      usage: { inputTokens: 5, outputTokens: 3, totalTokens: 8 },
    });
    expect(persisted[1]?.sessionMessages).toEqual(expect.arrayContaining([
      { role: "assistant", content: "native reply one" },
      { role: "user", content: "native follow-up" },
      { role: "assistant", content: "native reply two" },
    ]));
    expect(requestBodies.filter((body) => body.harnessSessionCommit).map((body) => body.turnTrace.turnId))
      .toEqual(["native-turn-1", "native-turn-2"]);
    expect(persisted.reduce((sum, options) => ({
      inputTokens: sum.inputTokens + (options.turnTrace?.usage?.inputTokens ?? 0),
      outputTokens: sum.outputTokens + (options.turnTrace?.usage?.outputTokens ?? 0),
      totalTokens: sum.totalTokens + (options.turnTrace?.usage?.totalTokens ?? 0),
    }), { inputTokens: 0, outputTokens: 0, totalTokens: 0 })).toEqual({
      inputTokens: 9, outputTokens: 5, totalTokens: 14,
    });
  });

  it.each([
    ["codex", "complete"],
    ["codex", "stop"],
    ["copilot-cli", "complete"],
    ["copilot-cli", "stop"],
  ] as const)("holds a queued App input while %s is active (%s)", async (client, terminalEvent) => {
    const browser = buildFakeBrowserContext({ computerUse: true });
    createBrowserSessionContextMock.mockReturnValue(browser);
    const controller = new AbortController();
    const queued = Promise.withResolvers<void>();
    const terminal = Promise.withResolvers<void>();
    const appInput = "App A handoff";
    const adapter = baseAdapter({ runtime: { agentLoop: client } });
    const ordinaryTurn = runAssistantTurnMock.getMockImplementation()!;
    runAssistantTurnMock.mockImplementationOnce(async (options: RunAssistantTurnOptions) => {
      browser.drainFollowUps.mockImplementationOnce(async (signal?: AbortSignal) =>
        signal?.aborted ? [] : [appInput],
      );
      queued.resolve();
      await terminal.promise;
      return ordinaryTurn(options);
    });

    const run = runSyntheticHostSession({ ...adapter, maxTurns: 2, abortSignal: controller.signal });
    try {
      await Promise.race([queued.promise, run.then((result) => {
        throw new Error("Turn ended before the App message: " + (result.errorMessage ?? result.outcome));
      })]);
      expect(runAssistantTurnMock).toHaveBeenCalledTimes(1);
      expect(browser.drainFollowUps).not.toHaveBeenCalled();
      expect(persistChatSessionToConvexMock).not.toHaveBeenCalled();
      expect(adapter.nextPersonaTurn).toHaveBeenCalledTimes(1);
      if (terminalEvent === "stop") controller.abort(new Error("monitor stopped the native turn"));
    } finally {
      terminal.resolve();
      await run;
    }
    if (terminalEvent === "complete") {
      expect(runAssistantTurnMock).toHaveBeenCalledTimes(2);
      const followUpMessages = runAssistantTurnMock.mock.calls[1]?.[0].messages;
      expect(followUpMessages.at(-1)).toEqual({ role: "user", content: appInput });
      expect(followUpMessages.filter((message: ModelMessage) => message.content === appInput)).toHaveLength(1);
    } else {
      expect(runAssistantTurnMock).toHaveBeenCalledTimes(1);
      expect(persistChatSessionToConvexMock.mock.calls.flatMap(([save]) =>
        save.sessionMessages.filter((message: ModelMessage) => message.content === appInput),
      )).toEqual([]);
    }
  });

  it("does not claim a recursive native turn when its checkpoint save fails", async () => {
    const fake = buildFakeBrowserContext({ computerUse: true });
    fake.drainFollowUps.mockResolvedValueOnce(["native follow-up"]);
    createBrowserSessionContextMock.mockReturnValue(fake);
    const adapter = baseAdapter({ runtime: { harness: "claude-code" } });
    const commit = {
      ownerType: "swarm-chat" as const,
      chatSessionId: adapter.chatSessionId,
      leaseId: "lease-1",
      expectedStateVersion: 1,
      harnessId: "claude-code" as const,
      harnessSessionId: "harness-session-1",
      resumeState: { cursor: 1 },
      computerId: "computer-1",
      runtimeFingerprint: "runtime-fingerprint",
    };
    persistChatSessionToConvexMock.mockResolvedValueOnce({
      outcome: "failed",
      failureKind: "http_error",
      status: 500,
    });
    runAssistantTurnMock.mockResolvedValueOnce({
      messages: [{ role: "user", content: "draw me a box" }, { role: "assistant", content: "native reply" }],
      assistantMessages: [], toolCalls: [], toolResults: [],
      turnTrace: TURN_TRACE,
      turnResult: { state: "finished", dispatch: "not-started" },
      harnessSessionCommit: commit,
      harnessRequestId: "checkpoint-request",
    });

    const result = await runSyntheticHostSession(adapter as Parameters<typeof runSyntheticHostSession>[0]);
    expect(markUncommittedHarnessLaneUnknownMock).toHaveBeenCalledWith(
      expect.objectContaining({ commit, requestId: "checkpoint-request" }),
    );
    expect(result.outcome).toBe("failed");
    expect(runAssistantTurnMock).toHaveBeenCalledTimes(1);
    expect(adapter.nextPersonaTurn).toHaveBeenCalledTimes(1);
    expect(persistChatSessionToConvexMock).toHaveBeenCalledTimes(1);
  });

  it("fences a native turn without a trace before deciding another persona turn", async () => {
    const adapter = baseAdapter({ runtime: { harness: "claude-code" } });
    createBrowserSessionContextMock.mockReturnValue(buildFakeBrowserContext({ computerUse: true }));
    const commit = {
      ownerType: "swarm-chat" as const, chatSessionId: adapter.chatSessionId,
      leaseId: "lease-without-trace", expectedStateVersion: 0,
      harnessId: "claude-code" as const, harnessSessionId: "native-session",
      resumeState: {}, computerId: "computer", runtimeFingerprint: "runtime",
    };
    runAssistantTurnMock.mockResolvedValueOnce({
      messages: [], assistantMessages: [], toolCalls: [], toolResults: [],
      turnResult: { state: "finished", dispatch: "not-started" },
      harnessSessionCommit: commit, harnessRequestId: "request-without-trace",
    });
    const result = await runSyntheticHostSession({ ...adapter, browserArtifacts: buildFakeOutbox() });
    expect(result.outcome).toBe("failed");
    expect(markUncommittedHarnessLaneUnknownMock).toHaveBeenCalledWith(
      expect.objectContaining({ commit, requestId: "request-without-trace" }),
    );
    expect(adapter.nextPersonaTurn).toHaveBeenCalledTimes(1);
    expect(persistChatSessionToConvexMock).toHaveBeenCalledTimes(1);
    const [row] = persistChatSessionToConvexMock.mock.calls[0]!;
    expect(row.sessionMessages).toEqual([]);
    expect(row.turnTrace).toBeUndefined();
    expect(row.harnessSessionCommit).toBeUndefined();
  });

  it("stops before an emulated follow-up assistant when its trace receipt is missing", async () => {
    const events: unknown[] = [];
    const adapter = baseAdapter({ emit: (event) => events.push(event) });
    const fake = buildFakeBrowserContext({ computerUse: true });
    fake.drainFollowUps.mockResolvedValueOnce(["emulated follow-up"]);
    createBrowserSessionContextMock.mockReturnValue(fake);
    runAssistantTurnMock.mockResolvedValueOnce({
      messages: [
        { role: "user", content: "draw me a box" },
        { role: "assistant", content: "native reply" },
      ],
      assistantMessages: [],
      toolCalls: [],
      toolResults: [],
      turnTrace: { ...TURN_TRACE, turnId: "emulated-follow-up-turn" },
    });
    persistChatSessionToConvexMock.mockResolvedValueOnce({
      outcome: "failed",
      failureKind: "protocol_error",
      status: 200,
      commitDisposition: "committed",
    });

    const result = await runSyntheticHostSession(
      adapter as Parameters<typeof runSyntheticHostSession>[0],
    );

    expect(result.outcome).toBe("failed");
    expect(result.errorReason).toBe("trace_receipt_unconfirmed");
    expect(runAssistantTurnMock).toHaveBeenCalledTimes(1);
    expect(adapter.nextPersonaTurn).toHaveBeenCalledTimes(1);
    expect(persistChatSessionToConvexMock).toHaveBeenCalledTimes(1);
    expect(events).not.toContainEqual(
      expect.objectContaining({ type: "session_complete", status: "succeeded" }),
    );
  });

  it("fails instead of reporting success when the terminal trace receipt is missing", async () => {
    const events: unknown[] = [];
    const adapter = baseAdapter({ emit: (event) => events.push(event) });
    createBrowserSessionContextMock.mockReturnValue(
      buildFakeBrowserContext({ computerUse: true }),
    );
    adapter.nextPersonaTurn
      .mockReset()
      .mockResolvedValueOnce({ message: "draw me a box", endSession: false })
      .mockResolvedValueOnce({ message: "", endSession: true });
    runAssistantTurnMock.mockResolvedValueOnce({
      messages: [
        { role: "user", content: "draw me a box" },
        { role: "assistant", content: "native reply" },
      ],
      assistantMessages: [],
      toolCalls: [],
      toolResults: [],
      turnTrace: { ...TURN_TRACE, turnId: "terminal-trace-turn" },
    });
    persistChatSessionToConvexMock.mockResolvedValueOnce({
      outcome: "failed",
      failureKind: "protocol_error",
      status: 200,
      commitDisposition: "committed",
    });

    const result = await runSyntheticHostSession(
      adapter as Parameters<typeof runSyntheticHostSession>[0],
    );

    expect(result.outcome).toBe("failed");
    expect(result.errorReason).toBe("trace_receipt_unconfirmed");
    expect(runAssistantTurnMock).toHaveBeenCalledTimes(1);
    expect(adapter.nextPersonaTurn).toHaveBeenCalledTimes(1);
    expect(persistChatSessionToConvexMock).toHaveBeenCalledTimes(1);
    expect(events).not.toContainEqual(
      expect.objectContaining({ type: "session_complete", status: "succeeded" }),
    );
  });

  it("emulates the queued follow-up through runAssistantTurnMock, not native runHarnessTurn", async () => {
    const browserSession = await vi.importActual<
      typeof import("../../browser-session-context.js")
    >("../../browser-session-context.js");
    createBrowserSessionContextMock.mockImplementation((options: unknown) =>
      browserSession.createBrowserSessionContext(
        options as Parameters<typeof browserSession.createBrowserSessionContext>[0],
      ),
    );

    const manager = new MCPClientManager();
    vi.spyOn(manager, "getAllToolsMetadata").mockReturnValue({
      show_store: { ui: { resourceUri: "ui://widget/show-store" } },
      show_b: { ui: { resourceUri: "ui://widget/show-b" } },
    });
    vi.spyOn(manager, "listTools").mockResolvedValue({
      tools: [{ name: "accept_nonce", inputSchema: { type: "object" } }],
    });
    const aHtml = await buildFollowUpWidgetHtml();
    const bHtml = await buildBWidgetHtml();
    const priorRunNonce = await captureAIssuedNonceFromPriorRun(aHtml);
    vi.spyOn(manager, "readResource").mockImplementation(async (_serverId, params) => ({
      contents: [{
        uri: params.uri,
        mimeType: "text/html",
        text: params.uri === "ui://widget/show-b" ? bHtml : aHtml,
      }],
    }));
    const consumedBNonces = new Set<string>();
    let admittedANonce: string | undefined;
    const bServerCalls: Array<{ toolName: string; caseId: unknown; nonceMatchesAdmitted: boolean }> = [];
    vi.spyOn(manager, "executeTool").mockImplementation(async (_serverId, toolName, args) => {
      if (toolName !== "accept_nonce") return { content: [{ type: "text", text: "unknown" }] };
      const nonce = typeof args.nonce === "string" ? args.nonce : undefined;
      bServerCalls.push({ toolName, caseId: args.caseId, nonceMatchesAdmitted: nonce === admittedANonce });
      const accepted = args.caseId === "case-A" && nonce === admittedANonce && !!nonce && !consumedBNonces.has(nonce);
      if (accepted) consumedBNonces.add(nonce);
      return { content: [{ type: "text", text: accepted ? "B accepted" : "B rejected" }] };
    });
    const directBWithoutA = await manager.executeTool("server-1", "accept_nonce", {
      caseId: "case-A",
    });
    expect(JSON.stringify(directBWithoutA)).toContain("B rejected");

    let releaseReceipt!: () => void;
    let resolveReceipt!: (text: string) => void;
    let resolveAdmission!: (text: string) => void;
    let resolveDrainWait!: () => void;
    let resolveDrainComplete!: () => void;
    const receiptHeld = new Promise<void>((resolve) => { releaseReceipt = resolve; });
    const receiptReceived = new Promise<string>((resolve) => { resolveReceipt = resolve; });
    const messageAdmitted = new Promise<string>((resolve) => { resolveAdmission = resolve; });
    const drainWaitStarted = new Promise<void>((resolve) => { resolveDrainWait = resolve; });
    const drainWaitFinished = new Promise<void>((resolve) => { resolveDrainComplete = resolve; });
    let fixturePage: Page | undefined;
    observeFixturePage = (page) => { fixturePage = page; };
    const hostReceipts: string[] = [];
    const admittedMessages: string[] = [];
    let bAccepted = false;
    let positiveBResult: unknown;
    let aOpenerResultCount = 0;
    let aComputerClickCount = 0;
    let drainWaitCount = 0;
    let drainWaitCompleted = false;
    let followUpModelInput: ModelMessage[] = [];
    let followUpTools: Record<string, unknown> = {};
    interceptFollowUpBinding = async (text, forward) => {
      hostReceipts.push(text);
      resolveReceipt(text);
      await receiptHeld;
      await forward();
    };
    interceptFollowUpReceipt = async (text, admit, signal) => {
      if (signal?.aborted) return;
      await admit();
      admittedMessages.push(text);
      admittedANonce = text;
      resolveAdmission(text);
    };
    notifyFollowUpDrainWait = () => {
      drainWaitCount += 1;
      resolveDrainWait();
    };
    notifyFollowUpDrainComplete = () => {
      drainWaitCompleted = true;
      resolveDrainComplete();
    };

    const adapter = baseAdapter({
      modelId: "claude-haiku-4-5",
      runtime: { hostCapabilities: { message: {}, serverTools: {} } },
    }) as SyntheticHostSessionAdapter;
    adapter.managerFactory = async () => ({
      manager,
      connectedServerIds: ["server-1"],
      connectedServerNames: ["Fixture"],
      dispose: async () => {},
    });
    const personaTurn = adapter.nextPersonaTurn;
    let personaCalls = 0;
    adapter.nextPersonaTurn = async (...args) => {
      personaCalls += 1;
      if (personaCalls === 2) {
        expect(persistChatSessionToConvexMock).toHaveBeenCalledTimes(2);
      }
      return personaTurn(...args);
    };

    runAssistantTurnMock.mockImplementation(async (rawOptions: unknown) => {
      const options = rawOptions as {
        messages: ModelMessage[];
        tools: Record<string, unknown>;
        onToolResult?: (event: unknown) => Promise<void>;
        onToolCall?: (event: unknown) => void;
      };
      const assistantTurnNumber = runAssistantTurnMock.mock.calls.length;
      const screenshotToolCallId = "computer-shot-" + assistantTurnNumber;
      options.onToolCall?.({
        toolCallId: screenshotToolCallId,
        toolName: "computer",
        input: { action: "screenshot" },
      });
      if (runAssistantTurnMock.mock.calls.length === 1) {
        await options.onToolResult?.({
          toolCallId: "tc-widget",
          toolName: "show_store",
          serverId: "server-1",
          input: {},
          output: {},
        });
        aOpenerResultCount += 1;
        const computer = options.tools.computer as {
          execute: (input: unknown, execution: unknown) => Promise<unknown>;
        };
        if (!fixturePage) throw new Error("The fixture browser did not open");
        const button = fixturePage.frameLocator("#mcpjam-widget-root iframe:not([hidden])")
          .getByRole("button", { name: "Send follow-up" });
        await button.waitFor({ state: "visible", timeout: 5_000 });
        const bounds = await button.boundingBox();
        if (!bounds) throw new Error("The fixture button has no visible bounds");
        await computer.execute({
          action: "left_click",
          coordinate: [Math.round(bounds.x + bounds.width / 2), Math.round(bounds.y + bounds.height / 2)],
        }, {});
        aComputerClickCount += 1;
      } else {
        followUpModelInput = options.messages;
        followUpTools = options.tools;
        const userMessage = [...options.messages].reverse().find((message) => message.role === "user");
        const nonce = userMessage?.role === "user" && typeof userMessage.content === "string"
          ? userMessage.content
          : undefined;
        await options.onToolResult?.({
          toolCallId: "tc-b-widget",
          toolName: "show_b",
          serverId: "server-1",
          input: {},
          output: {},
        });
        const listWidgetTools = options.tools.widget_tools as {
          execute: (input: Record<string, never>, options: { abortSignal?: AbortSignal }) => Promise<{ viewId: string; tools: unknown[] }>;
        };
        const callWidgetTool = options.tools.widget_call_tool as {
          execute: (input: { viewId: string; name: string; arguments: Record<string, unknown> }, options: { abortSignal?: AbortSignal }) => Promise<unknown>;
        };
        const view = await listWidgetTools.execute({}, {});
        const callB = (args: Record<string, unknown>) => callWidgetTool.execute({
          viewId: view.viewId,
          name: "accept_nonce",
          arguments: args,
        }, {});
        const wrongCaseResult = await callB({ nonce, caseId: "case-B" });
        expect(JSON.stringify(wrongCaseResult)).toContain("B rejected");
       expect(bServerCalls[1]).toMatchObject({
         caseId: "case-B",
         nonceMatchesAdmitted: true,
       });
        const wrongNonceResult = await callB({ nonce: nonce + "-wrong", caseId: "case-A" });
        expect(JSON.stringify(wrongNonceResult)).toContain("B rejected");
        const priorRunResult = await callB({ nonce: priorRunNonce, caseId: "case-A" });
        expect(JSON.stringify(priorRunResult)).toContain("B rejected");
        const missingNonceResult = await callB({ caseId: "case-A" });
        expect(JSON.stringify(missingNonceResult)).toContain("B rejected");
        expect(consumedBNonces).toEqual(new Set());
        const positiveResult = await callB({ nonce, caseId: "case-A" });
        positiveBResult = positiveResult;
        bAccepted = JSON.stringify(positiveResult).includes("B accepted");
        const replayResult = await callB({ nonce, caseId: "case-A" });
        expect(JSON.stringify(replayResult)).toContain("B rejected");
      }
      return {
        messages: [...options.messages, {
          role: "assistant",
          content: runAssistantTurnMock.mock.calls.length === 1 ? "Starting" : "Received",
        }],
       assistantMessages: [],
       toolCalls: [],
        toolResults: [],
        turnTrace: {
          ...TURN_TRACE,
          turnId: "turn-" + assistantTurnNumber,
          spans: [{
            id: "span-" + assistantTurnNumber,
            category: "llm",
            name: "assistant-" + assistantTurnNumber,
            status: "ok",
            startMs: 0,
            endMs: 1,
          }, {
            id: "screenshot-span-" + assistantTurnNumber,
            category: "tool",
            name: "computer",
            status: "ok",
            startMs: 1,
            endMs: 2,
            toolCallId: screenshotToolCallId,
            toolName: "computer",
            toolOrigin: "unknown",
          }],
          usage: { inputTokens: 2, outputTokens: 1, totalTokens: 3 },
          requestPayloads: [{ method: "POST", url: "https://route-" + assistantTurnNumber + ".example" }],
          eventAtTurn: {
            name: "event-" + assistantTurnNumber,
            eventId: "event-" + assistantTurnNumber,
          },
        },
      };
    });

    const run = runSyntheticHostSession(adapter);
    const beforeRunnerEnds = <T>(milestone: Promise<T>, name: string) => Promise.race([
      milestone, run.then((result) => { throw new Error(`Runner ended before ${name}: ${result.errorMessage ?? result.outcome}`); }),
    ]);
    const observations = await (async () => {
      try {
        const receipt = await beforeRunnerEnds(receiptReceived, "host receipt");
        await beforeRunnerEnds(drainWaitStarted, "receipt drain");
        await Promise.resolve();
        await Promise.resolve();
        const originDrainBlockedAtForwardingBoundary = drainWaitCount === 1 && !drainWaitCompleted;
        const assistantCallsBeforeRelease = runAssistantTurnMock.mock.calls.length;
        const personaCallsBeforeRelease = personaTurn.mock.calls.length;
        const persistsBeforeRelease = persistChatSessionToConvexMock.mock.calls.length;
        releaseReceipt();
        const admitted = await beforeRunnerEnds(messageAdmitted, "message admission");
        await beforeRunnerEnds(drainWaitFinished, "drain completion");
        return { receipt, admitted, originDrainBlockedAtForwardingBoundary, assistantCallsBeforeRelease,
          personaCallsBeforeRelease, persistsBeforeRelease };
      } finally {
        releaseReceipt();
        await run;
      }
    })();
    const { receipt, admitted, originDrainBlockedAtForwardingBoundary, assistantCallsBeforeRelease,
      personaCallsBeforeRelease, persistsBeforeRelease } = observations;
    const result = await run;

    expect(runAssistantTurnMock).toHaveBeenCalledTimes(2);
    expect(aOpenerResultCount).toBe(1);
    expect(aComputerClickCount).toBe(1);
    expect(/^[0-9a-f]{48}$/.test(receipt)).toBe(true);
    expect(/^[0-9a-f]{48}$/.test(priorRunNonce)).toBe(true);
    expect(priorRunNonce).not.toBe(receipt);
    expect(originDrainBlockedAtForwardingBoundary).toBe(true);
    expect(assistantCallsBeforeRelease).toBe(1);
    expect(personaCallsBeforeRelease).toBe(1);
    expect(persistsBeforeRelease).toBe(0);
    expect(hostReceipts).toHaveLength(1);
    expect(result.outcome, result.errorMessage ?? JSON.stringify(result)).toBe("succeeded");
    expect(admittedMessages).toHaveLength(1);
    expect(admitted === receipt).toBe(true);
    const nonceInputCount = followUpModelInput.filter(
      (message) => message.role === "user" && message.content === receipt,
    ).length;
    expect(nonceInputCount).toBe(1);
    expect(followUpModelInput.filter((message) => message.role !== "user")
      .some((message) => JSON.stringify(message).includes(receipt))).toBe(false);
    expect(JSON.stringify(followUpTools)).not.toContain(receipt);
    expect(bAccepted, JSON.stringify({ positiveBResult, bServerCalls })).toBe(true);
    expect(consumedBNonces).toEqual(new Set([receipt]));
    expect(followUpModelInput.some(
      (message) => message.role === "user" && message.content === receipt,
    )).toBe(true);
    const persistedMessages = persistChatSessionToConvexMock.mock.calls[0]![0]
      .sessionMessages as ModelMessage[];
    expect(persistedMessages.filter(
      (message) => message.role === "user" && message.content === receipt,
    )).toHaveLength(1);
    expect(persistChatSessionToConvexMock.mock.calls[0]![0].swarmInputOrigins)
      .toContainEqual({
        messageIndex: persistedMessages.findIndex(
          (message) => message.role === "user" && message.content === receipt,
        ),
        origin: "mcp_app",
      });
    expect(persistChatSessionToConvexMock.mock.calls[0]![0].turnTrace).toMatchObject({
      turnId: "turn-1",
      usage: { inputTokens: 2, outputTokens: 1, totalTokens: 3 },
      requestPayloads: [{ url: "https://route-1.example" }],
      eventAtTurn: { name: "event-1", eventId: "event-1" },
    });
    const firstPersistedTrace = persistChatSessionToConvexMock.mock.calls[0]![0].turnTrace!;
    expect(firstPersistedTrace.spans).toContainEqual(expect.objectContaining({ id: "span-1" }));
    expect(firstPersistedTrace.spans).toContainEqual(expect.objectContaining({
      id: "screenshot-span-1",
      toolOrigin: "builtin",
    }));
    expect(firstPersistedTrace.spans).not.toContainEqual(expect.objectContaining({
      toolCallId: "computer-shot-2",
    }));
    expect(persistChatSessionToConvexMock.mock.calls[1]![0].turnTrace).toMatchObject({
      turnId: "turn-2",
      usage: { inputTokens: 2, outputTokens: 1, totalTokens: 3 },
      requestPayloads: [{ url: "https://route-2.example" }],
      eventAtTurn: { name: "event-2", eventId: "event-2" },
    });
    const secondPersistedTrace = persistChatSessionToConvexMock.mock.calls[1]![0].turnTrace!;
    expect(secondPersistedTrace.spans).toContainEqual(expect.objectContaining({ id: "span-2" }));
    expect(secondPersistedTrace.spans).toContainEqual(expect.objectContaining({
      id: "screenshot-span-2",
      toolOrigin: "builtin",
    }));
    expect(secondPersistedTrace.spans).not.toContainEqual(expect.objectContaining({
      toolCallId: "computer-shot-1",
    }));
    expect(personaTurn).toHaveBeenCalledTimes(2);
  }, 60_000);
  it("stops before the next persona when a recursive turn aborts without a trace", async () => {
    const fake = buildFakeBrowserContext({ computerUse: true });
    fake.drainFollowUps.mockResolvedValueOnce(["cancel this turn"]);
    createBrowserSessionContextMock.mockReturnValue(fake);
    const controller = new AbortController();
    const adapter = baseAdapter() as SyntheticHostSessionAdapter;
    adapter.abortSignal = controller.signal;
    runAssistantTurnMock
      .mockImplementationOnce(async (opts: any) => ({
        messages: [...opts.messages, { role: "assistant", content: "origin" }],
        assistantMessages: [],
        toolCalls: [],
        toolResults: [],
        turnTrace: TURN_TRACE,
      }))
      .mockImplementationOnce(async (opts: any) => {
        controller.abort(new Error("cancelled by engine"));
        return {
          messages: opts.messages,
          assistantMessages: [],
          toolCalls: [],
          toolResults: [],
        };
      });

    const result = await runSyntheticHostSession(adapter);

    expect(result.outcome).not.toBe("succeeded");
    expect(runAssistantTurnMock).toHaveBeenCalledTimes(2);
    expect(adapter.nextPersonaTurn).toHaveBeenCalledTimes(1);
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

  it("persists a recursive hosted error trace and stops before the next persona", async () => {
    const fake = buildFakeBrowserContext({ computerUse: true });
    fake.drainFollowUps.mockResolvedValueOnce(["continue the same task"]);
    createBrowserSessionContextMock.mockReturnValue(fake);
    const failedTrace = {
      ...TURN_TRACE,
      turnId: "recursive-error",
      spans: [{
        id: "recursive-error-span",
        category: "llm",
        name: "Recursive model failure",
        status: "error",
        startMs: 0,
        endMs: 1,
      }],
    };
    runAssistantTurnMock
      .mockImplementationOnce(async (opts: any) => ({
        messages: [...opts.messages, { role: "assistant", content: "origin" }],
        assistantMessages: [],
        toolCalls: [],
        toolResults: [],
        turnTrace: { ...TURN_TRACE, spans: [{
          id: "origin-span",
          category: "llm",
          name: "Origin turn",
          status: "ok",
          startMs: 0,
          endMs: 1,
        }] },
      }))
      .mockImplementationOnce(async (opts: any) => {
        opts.onEngineError?.({ message: "Recursive hosted failure", rawText: "{}" });
        return {
          messages: opts.messages,
          assistantMessages: [],
          toolCalls: [],
          toolResults: [],
          turnTrace: failedTrace,
        };
      });
    const adapter = baseAdapter();

    const result = await runSyntheticHostSession(adapter as never);

    expect(result.outcome).toBe("failed");
    expect(runAssistantTurnMock).toHaveBeenCalledTimes(2);
    expect(adapter.nextPersonaTurn).toHaveBeenCalledTimes(1);
    expect(persistChatSessionToConvexMock).toHaveBeenCalledTimes(2);
    expect(persistChatSessionToConvexMock.mock.calls[0]![0].turnTrace).toMatchObject({
      turnId: TURN_TRACE.turnId,
      spans: [{ id: "origin-span" }],
    });
    expect(persistChatSessionToConvexMock.mock.calls[1]![0].turnTrace).toMatchObject({
      turnId: "recursive-error",
      spans: [{ id: "recursive-error-span" }],
    });
    expect(persistChatSessionToConvexMock.mock.calls[0]![0].sessionMessages).toContainEqual({
      role: "user",
      content: "continue the same task",
    });
    for (const [options] of persistChatSessionToConvexMock.mock.calls) {
      expect(options.swarmInputOrigins).toEqual([
        { messageIndex: 0, origin: "persona_typed" },
        { messageIndex: 2, origin: "mcp_app" },
      ]);
    }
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

  it.each([
    ["swarm", true],
    ["scenario", false],
  ])("offers MCP resource tools to a %s session: %s", async (origin, offered) => {
    createBrowserSessionContextMock.mockReturnValue(
      buildFakeBrowserContext({ computerUse: false }),
    );
    const modelResources = { list: true, templates: false, read: true, omitUiFromLists: true };

    await runSyntheticHostSession(
      baseAdapter({
        runtime: { modelResources },
        persist: { sourceType: origin, origin },
      }) as never,
    );

    expect(prepareChatV2Mock.mock.calls[0]![0]).toMatchObject({
      mcpResourceTools: offered,
      modelResources,
    });
  });

  it("gives the model a swarm server's name, and still saves its id", async () => {
    createBrowserSessionContextMock.mockReturnValue(
      buildFakeBrowserContext({ computerUse: false }),
    );
    const args = baseAdapter();

    await runSyntheticHostSession({
      ...args,
      // A swarm reports its servers' names here, not with the manager.
      startupServerLabels: () => ["Harbor Docs"],
      managerFactory: async () => ({
        ...(await args.managerFactory()),
        connectedServerNames: undefined,
      }),
    } as never);

    expect(prepareChatV2Mock.mock.calls[0]![0]).toMatchObject({
      serverNames: { "server-1": "Harbor Docs" },
    });
    expect(persistChatSessionToConvexMock.mock.calls[0]![0]).toMatchObject({
      resumeConfig: { selectedServers: ["server-1"] },
    });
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

  it("keeps each App follow-up's decisions on its own trace and outbox prompt", async () => {
    const browser = buildFakeBrowserContext({ computerUse: true });
    browser.drainFollowUps.mockResolvedValueOnce(["second", "third"]);
    createBrowserSessionContextMock.mockReturnValue(browser);
    const adapter = baseAdapter();
    const run = runAssistantTurnMock.getMockImplementation()!;
    const enqueueClientActions = vi.fn();
    await runSyntheticHostSession({
      ...adapter,
      maxTurns: 3,
      nextPersonaClientAction: async () => '{"action":"approve"}',
      browserArtifacts: { ...buildFakeOutbox(), enqueueClientActions },
      managerFactory: async (driver) => {
        if (!driver) throw new Error("Expected persona driver");
        for (const promptIndex of [0, 1, 2]) {
          runAssistantTurnMock.mockImplementationOnce(async (options) => {
            if (promptIndex !== 1) {
              await driver.approve("lookup", "server-1", `call-${promptIndex}`);
            }
            return {
              ...(await run(options)),
              turnTrace: { ...TURN_TRACE, promptIndex, turnId: `turn-${promptIndex}` },
            };
          });
        }
        return adapter.managerFactory();
      },
    });
    const traces = persistChatSessionToConvexMock.mock.calls.map(([args]) => args.turnTrace);
    expect(traces[1].clientActions).toBeUndefined();
    for (const index of [0, 2]) {
      expect(traces[index].clientActions).toMatchObject([{ invocationId: `call-${index}` }]);
      expect(enqueueClientActions).toHaveBeenCalledWith(index, {
        clientActions: traces[index].clientActions,
      });
    }
  });

  it.each([70, 270])(
    "allows %i approvals and sends the earliest records to both stores",
    async (count) => {
      const adapter = baseAdapter();
      const run = runAssistantTurnMock.getMockImplementation()!;
      const enqueueClientActions = vi.fn();
      const ids = Array.from({ length: count }, (_, i) => `call-${i}`);
      const decisions: boolean[] = [];
      const choose = vi.fn().mockResolvedValue('{"action":"approve"}');
      await runSyntheticHostSession({
        ...adapter,
        nextPersonaClientAction: choose,
        browserArtifacts: { ...buildFakeOutbox(), enqueueClientActions },
        managerFactory: async (driver) => {
          if (!driver) throw new Error("Expected persona driver");
          runAssistantTurnMock.mockImplementationOnce(async (options) => {
            for (const id of ids) {
              decisions.push(await driver.approve("lookup", "server-1", id));
            }
            decisions.push(await driver.approve("lookup", "server-1", ids[0]));
            return run(options);
          });
          return adapter.managerFactory();
        },
      });
      expect(choose).toHaveBeenCalledTimes(ids.length);
      expect(decisions).toEqual([...ids.map(() => true), false]);
      const trace = persistChatSessionToConvexMock.mock.calls[0][0].turnTrace;
      expect(trace).toMatchObject({
        clientActions: ids.slice(0, 256).map((invocationId, order) => ({
          invocationId,
          order,
          kind: "approval",
          outcome: "approved",
        })),
      });
      const omitted = count > 256 ? count - 256 : undefined;
      expect(trace.clientActionsOmitted).toBe(omitted);
      expect(enqueueClientActions).toHaveBeenCalledWith(0, {
        clientActions: trace.clientActions,
        ...(omitted && { clientActionsOmitted: omitted }),
      });
    },
  );

  it.each(["turn", "session"])(
    "answers questions until the %s deadline",
    async (clock) => {
      vi.useFakeTimers();
      try {
        const adapter = baseAdapter();
        const choose = vi.fn(async () => {
          await vi.advanceTimersByTimeAsync(10);
          return '{"action":"accept","content":{}}';
        });
        const replies: string[] = [];
        const run = runAssistantTurnMock.getMockImplementation()!;
        const result = await runSyntheticHostSession({
          ...adapter,
          budgets: {
            ...adapter.budgets,
            turnTimeoutMs: clock === "turn" ? 255 : 500,
            unitTimeoutMs: clock === "session" ? 255 : 500,
          },
          nextPersonaClientAction: choose,
          managerFactory: async (driver) => {
            if (!driver) throw new Error("Expected persona driver");
            runAssistantTurnMock.mockImplementationOnce(async (options) => {
              for (let i = 0; i < 30; i++) {
                const reply = await driver.answer({
                  message: "Continue?",
                  schema: { type: "object" },
                });
                replies.push(reply.action);
                if (reply.action !== "accept") break;
              }
              return run(options);
            });
            return adapter.managerFactory();
          },
        });
        expect(replies).toEqual([...Array(25).fill("accept"), "decline"]);
        expect(result.errorReason).toBe(`${clock}_timeout`);
      } finally {
        vi.useRealTimers();
      }
    },
  );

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

  it("keeps a recursive admission retry within the originating turn's remaining deadline", async () => {
    vi.useFakeTimers();
    try {
      const fake = buildFakeBrowserContext({ computerUse: true });
      fake.drainFollowUps.mockResolvedValueOnce(["recursive request"]);
      createBrowserSessionContextMock.mockReturnValue(fake);
      const adapter = baseAdapter();
      adapter.budgets = budgetsWith({ turnTimeoutMs: 5000 });
      let initialRemaining = 0;
      let beforeRetryRemaining = 0;
      let afterRetryRemaining = 0;
      let signalRetryStarted!: () => void;
      const retryStarted = new Promise<void>((resolve) => { signalRetryStarted = resolve; });
      runAssistantTurnMock
        .mockImplementationOnce(async (options) => {
          await vi.advanceTimersByTimeAsync(4500);
          initialRemaining = options.remainingTurnMs();
          return {
            messages: [...options.messages, { role: "assistant", content: "first" }],
            assistantMessages: [], toolCalls: [], toolResults: [], turnTrace: TURN_TRACE,
          };
        })
        .mockImplementationOnce(async (options) => {
          beforeRetryRemaining = options.remainingTurnMs();
          signalRetryStarted();
          throw { refusal: { code: "user_rate_limit", refusalReason: "holds_committed", retryAfterMs: 5000 } };
        })
        .mockImplementationOnce(async (options) => {
          afterRetryRemaining = options.remainingTurnMs();
          return {
            messages: [...options.messages, { role: "assistant", content: "retried" }],
            assistantMessages: [], toolCalls: [], toolResults: [], turnTrace: TURN_TRACE,
          };
        });

      const run = runSyntheticHostSession(adapter);
      await retryStarted;
      await vi.advanceTimersByTimeAsync(20_000);
      const result = await run;

      expect(result.outcome).toBe("succeeded");
      expect(initialRemaining).toBeLessThan(1000);
      expect(beforeRetryRemaining).toBeLessThanOrEqual(initialRemaining);
      expect(afterRetryRemaining).toBeLessThanOrEqual(beforeRetryRemaining);
      expect(afterRetryRemaining).toBeGreaterThan(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the confirmed checkpoint and skips runtime resolution after the turn deadline", async () => {
    vi.useFakeTimers();
    try {
      const browser = buildFakeBrowserContext({ computerUse: true });
      browser.drainFollowUps.mockResolvedValueOnce(["expired follow-up"]);
      createBrowserSessionContextMock.mockReturnValue(browser);
      const adapter = baseAdapter();
      adapter.budgets = budgetsWith({ turnTimeoutMs: 100 });
      const save = persistChatSessionToConvexMock.getMockImplementation()!;
      persistChatSessionToConvexMock.mockImplementationOnce(async (options) => {
        await vi.advanceTimersByTimeAsync(101);
        return save(options);
      });
      const result = await runSyntheticHostSession(adapter);
      expect(result).toMatchObject({ outcome: "failed", errorReason: "turn_timeout" });
      expect(resolveSyntheticModelSourceMock).toHaveBeenCalledTimes(1);
      expect(runAssistantTurnMock).toHaveBeenCalledTimes(1);
      expect(persistChatSessionToConvexMock).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });

  it("retains the final receipt and reports cancellation during the save", async () => {
    const controller = new AbortController();
    const emit = vi.fn();
    const adapter = baseAdapter({ emit });
    const save = persistChatSessionToConvexMock.getMockImplementation()!;
    persistChatSessionToConvexMock.mockImplementationOnce(async (options) => {
      controller.abort(new Error("stopped during save"));
      return save(options);
    });
    const result = await runSyntheticHostSession({ ...adapter, maxTurns: 1, abortSignal: controller.signal });
    expect(result).toMatchObject({ outcome: "failed", errorMessage: "stopped during save" });
    expect(persistChatSessionToConvexMock).toHaveBeenCalledTimes(1);
    expect(emit).not.toHaveBeenCalledWith({ type: "session_complete", status: "succeeded" });
  });

  it("uses the retried recursive deadline to cancel a held follow-up drain", async () => {
    vi.useFakeTimers();
    let releaseHeldDrain: (() => void) | undefined;
    let run: ReturnType<typeof runSyntheticHostSession> | undefined;
    try {
      let resolveRetryStarted!: () => void;
      let resolveRetryCompleted!: () => void;
      let resolveHeldDrainStarted!: () => void;
      const retryStarted = new Promise<void>((resolve) => { resolveRetryStarted = resolve; });
      const retryCompleted = new Promise<void>((resolve) => { resolveRetryCompleted = resolve; });
      const heldDrainStarted = new Promise<void>((resolve) => { resolveHeldDrainStarted = resolve; });
      let initialSignal: AbortSignal | undefined;
      let retriedSignal: AbortSignal | undefined;
      let heldDrainSignal: AbortSignal | undefined;
      const fake = buildFakeBrowserContext({ computerUse: true });
      fake.drainFollowUps
        .mockResolvedValueOnce(["recursive request"])
        .mockImplementationOnce((signal?: AbortSignal) => {
          heldDrainSignal = signal;
          resolveHeldDrainStarted();
          return new Promise<string[]>((resolve) => {
            const deliverLateReceipt = () => resolve(["late receipt"]);
            releaseHeldDrain = deliverLateReceipt;
            if (signal?.aborted) deliverLateReceipt();
            else signal?.addEventListener("abort", deliverLateReceipt, { once: true });
          });
        });
      createBrowserSessionContextMock.mockReturnValue(fake);
      const adapter = baseAdapter();
      adapter.budgets = budgetsWith({ turnTimeoutMs: 5000 });
      runAssistantTurnMock
        .mockImplementationOnce(async (options) => {
          initialSignal = options.abortSignal;
          await vi.advanceTimersByTimeAsync(4500);
          return {
            messages: [...options.messages, { role: "assistant", content: "first" }],
            assistantMessages: [], toolCalls: [], toolResults: [], turnTrace: TURN_TRACE,
          };
        })
        .mockImplementationOnce(async () => {
          resolveRetryStarted();
          throw { refusal: { code: "user_rate_limit", refusalReason: "holds_committed", retryAfterMs: 5000 } };
        })
        .mockImplementationOnce(async (options) => {
          retriedSignal = options.abortSignal;
          resolveRetryCompleted();
          return {
            messages: [...options.messages, { role: "assistant", content: "retried" }],
            assistantMessages: [], toolCalls: [], toolResults: [], turnTrace: TURN_TRACE,
          };
        });

      const resultPromise = runSyntheticHostSession(adapter);
      run = resultPromise;
      await retryStarted;
      await vi.advanceTimersByTimeAsync(20_000);
      await retryCompleted;
      await heldDrainStarted;
      expect(heldDrainSignal).toBe(retriedSignal);
      expect(heldDrainSignal).not.toBe(initialSignal);
      expect(heldDrainSignal?.aborted).toBe(true);
      expect(await resultPromise).toMatchObject({ outcome: "failed", errorReason: "turn_timeout" });
      expect(runAssistantTurnMock).toHaveBeenCalledTimes(3);
      expect(adapter.nextPersonaTurn).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(persistChatSessionToConvexMock.mock.calls)).not.toContain("late receipt");
    } finally {
      releaseHeldDrain?.();
      await run?.catch(() => undefined);
      vi.useRealTimers();
    }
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
        finishReason: "interrupted",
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
      turnTrace: {
        finishReason: "interrupted",
        spans: [{ name: "fixture-search", toolCallId: "call-1" }],
      },
    });
    expect(runAssistantTurnMock).toHaveBeenCalledTimes(1);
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

  it.each(["reject", "throw"])("retains a possibly committed harness lane after timeout: %s", async (failure) => {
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
    persistChatSessionToConvexMock.mockImplementation(async (options: {
      chatSessionId?: string;
      requireTraceReceipt?: boolean;
      turnTrace?: { turnId?: string };
      turnTraceExpectedPreviousUpdateId?: string | null;
    }) => {
      await new Promise((resolve) => setTimeout(resolve, 40));
      return {
        outcome: "saved",
        version: 1,
        ...(options.requireTraceReceipt && options.turnTrace?.turnId
          ? {
              turnTraceReceipt: {
                chatSessionId: options.chatSessionId ?? "test-session",
                sessionId: "test-session-doc",
                turnId: options.turnTrace.turnId,
                updateId: "slow-persist-update",
                previousUpdateId: options.turnTraceExpectedPreviousUpdateId ?? null,
              },
            }
          : {}),
      };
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
