import { spendRefusalOf } from "../admission-retry";
import { SYNTHETIC_SESSION_APPROVAL_DENIAL } from "@/shared/tool-approval";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getCanonicalModelId, type ModelDefinition } from "@/shared/types";

/**
 * PR 3a: `drainAssistantTurn` is now a thin wrapper over `resolveTurnRuntime`
 * + `runUnifiedAssistantTurn`. These tests exercise the REAL adapter + facade
 * end-to-end, mocking only the leaf engines (`runAssistantTurn` for the hosted
 * branch, `runDirectChatTurn` / `consumeDirectChatTurnHeadless` for the direct
 * branch), the org model-factory (local model build), and `fetch` (the
 * local-usage writeback). That way the byte-parity contract — hosted endpoints
 * + extra body fields, the direct engine's 30-step default, the local-usage
 * writeback — is asserted against the actual wiring, not a re-stub of it.
 */

const runAssistantTurnMock = vi.fn();
const runDirectChatTurnMock = vi.fn();
const consumeDirectChatTurnHeadlessMock = vi.fn();
const assertOrgModelAllowedMock = vi.fn();
const buildOrgModelFromResolvedConfigMock = vi.fn();
// `resolveSyntheticModelSource` is the resolution boundary both `drainAssistantTurn`
// (via `resolveTurnRuntime`) and the empty-session fallback use.
const resolveSyntheticModelSourceMock = vi.fn();

vi.mock("../../../utils/assistant-turn.js", async () => {
  const actual = await vi.importActual<
    typeof import("../../../utils/assistant-turn.js")
  >("../../../utils/assistant-turn.js");
  return {
    ...actual,
    runAssistantTurn: (...args: unknown[]) => runAssistantTurnMock(...args),
  };
});

vi.mock("../../../utils/direct-chat-turn.js", async () => {
  const actual = await vi.importActual<
    typeof import("../../../utils/direct-chat-turn.js")
  >("../../../utils/direct-chat-turn.js");
  return {
    ...actual,
    runDirectChatTurn: (...args: unknown[]) => runDirectChatTurnMock(...args),
    consumeDirectChatTurnHeadless: (...args: unknown[]) =>
      consumeDirectChatTurnHeadlessMock(...args),
  };
});

vi.mock("@mcpjam/sdk/model-factory", async () => {
  const actual = await vi.importActual<
    typeof import("@mcpjam/sdk/model-factory")
  >("@mcpjam/sdk/model-factory");
  return {
    ...actual,
    assertOrgModelAllowed: (...args: unknown[]) =>
      assertOrgModelAllowedMock(...args),
    buildOrgModelFromResolvedConfig: (...args: unknown[]) =>
      buildOrgModelFromResolvedConfigMock(...args),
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

import { drainAssistantTurn } from "../runner.js";
import { applyActingServerSkillGate } from "../../../utils/server-skill-acting-gate.js";
import { buildServerSkillBanner } from "../../../../shared/server-skill-banner.js";
import type { RunAssistantTurnOptions } from "../../../utils/assistant-turn.js";
import {
  harnessReasoningEffortRefusalReason,
  turnReasoningEffortOf,
} from "../../../utils/harness/harness-availability.js";
import { getHarnessAdapter } from "../../../utils/harness/registry.js";
import {
  __resetHostedModelCatalogForTests,
  __setHostedCatalogForTests,
} from "../../hosted-model-catalog.js";

const TURN_TRACE = {
  turnId: "test-turn",
  promptIndex: 0,
  startedAt: 0,
  endedAt: 0,
  spans: [],
  usage: { totalTokens: 7 },
  finishReason: "stop",
};

/** The fields the model-id tests read off the options the engine received. */
type CapturedTurnOptions = {
  endpointPath?: string;
  harness?: string;
  modelDefinition: ModelDefinition;
  extraBodyFields?: Record<string, unknown>;
};

/**
 * Stub the hosted engine (`runAssistantTurn`): capture options, return the
 * input messages + a turnTrace as a successful headless turn.
 */
function buildHostedEngineStub(captureCalls: unknown[]) {
  return vi.fn(async (opts: any) => {
    captureCalls.push(opts);
    return {
      messages: [
        ...opts.messages,
        { role: "assistant", content: "Hosted reply" },
      ],
      assistantMessages: [],
      toolCalls: [],
      toolResults: [],
      turnTrace: TURN_TRACE,
      turnResult: { state: "finished", dispatch: "not-started" },
    };
  });
}

/**
 * Stub the direct engine pair. `runDirectChatTurn` captures options + returns a
 * handle; `consumeDirectChatTurnHeadless` returns a successful headless result.
 */
function stubDirectEngine(
  captureCalls: unknown[],
  overrides: { aborted?: boolean; engineError?: { message: string } } = {},
) {
  runDirectChatTurnMock.mockImplementation((opts: any) => {
    captureCalls.push(opts);
    if (overrides.engineError) {
      opts.onEngineError?.({
        message: overrides.engineError.message,
        rawText: overrides.engineError.message,
        promptIndex: 0,
      });
    }
    return { handleSentinel: true };
  });
  consumeDirectChatTurnHeadlessMock.mockImplementation(async () => ({
    messages: [{ role: "assistant", content: "local reply" }],
    steps: [],
    totalUsage: { totalTokens: 7 },
    finishReason: "stop",
    spans: [],
    turnTrace: TURN_TRACE,
    aborted: overrides.aborted === true,
  }));
}

const baseArgs = (overrides: Record<string, unknown> = {}) => ({
  messages: [{ role: "user", content: "hi" }],
  modelId: "openai/gpt-4o-mini",
  systemPrompt: "system",
  tools: {} as any,
  mcpClientManager: {} as any,
  chatSessionId: "sess_1",
  selectedServers: ["server-a"],
  projectId: "proj-1",
  authHeader: "Bearer abc",
  modelDefinition: {
    id: "openai/gpt-4o-mini",
    name: "GPT-4o mini",
    provider: "openai",
  } as ModelDefinition,
  ...overrides,
});

const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
const originalFetch = globalThis.fetch;

beforeEach(() => {
  vi.stubEnv("CONVEX_HTTP_URL", "https://convex.test");
  globalThis.fetch = fetchMock as never;
  runAssistantTurnMock.mockReset();
  runDirectChatTurnMock.mockReset();
  consumeDirectChatTurnHeadlessMock.mockReset();
  assertOrgModelAllowedMock.mockReset();
  buildOrgModelFromResolvedConfigMock.mockReset();
  buildOrgModelFromResolvedConfigMock.mockReturnValue({ model: true });
  resolveSyntheticModelSourceMock.mockReset();
  fetchMock.mockClear();
});

afterEach(() => {
  vi.unstubAllEnvs();
  globalThis.fetch = originalFetch;
  vi.clearAllMocks();
});

describe("drainAssistantTurn — model-aware dispatch", () => {
  it("hands the hosted engine the servers' instructions for a harness turn", async () => {
    const calls: unknown[] = [];
    runAssistantTurnMock.mockImplementation(buildHostedEngineStub(calls));
    resolveSyntheticModelSourceMock.mockResolvedValue({ source: "mcpjam" });

    await drainAssistantTurn(
      baseArgs({
        serverInstructions: "## docs\nSearch first.",
      }) as Parameters<typeof drainAssistantTurn>[0],
    );

    expect(calls[0]).toMatchObject({
      systemPrompt: "system",
      serverInstructions: "## docs\nSearch first.",
    });
  });

  it("routes MCPJam-provided models through the hosted engine on the default /stream endpoint", async () => {
    const calls: unknown[] = [];
    runAssistantTurnMock.mockImplementation(buildHostedEngineStub(calls));
    resolveSyntheticModelSourceMock.mockResolvedValue({ source: "mcpjam" });

    const result = await drainAssistantTurn(
      baseArgs() as Parameters<typeof drainAssistantTurn>[0],
    );

    expect(runAssistantTurnMock).toHaveBeenCalledTimes(1);
    expect(runDirectChatTurnMock).not.toHaveBeenCalled();
    expect(result.modelSource).toBe("mcpjam");
    expect(result.turnTrace).toEqual(TURN_TRACE);
    const opts = calls[0] as any;
    expect(opts.approvalMode).toBe("auto-deny");
    expect(opts.streamSink).toBe("none");
    expect(opts.persistMode).toBe("caller");
    expect(opts.sourceType).toBe("scenario");
    expect(opts.origin).toBe("scenario");
    expect(opts.authContext).toEqual({
      kind: "user_bearer",
      token: "Bearer abc",
    });
    // JAM-paid path pins the default `/stream` endpoint. The old dispatch left
    // endpointPath undefined; passing "/stream" is byte-identical on the wire
    // (`resolvedEndpointPath = endpointPath ?? "/stream"`).
    expect(opts.endpointPath).toBe("/stream");
    // MCPJam never sets a providerKey.
    expect(opts.extraBodyFields?.providerKey).toBeUndefined();
    // Hosted engines never post the local-usage writeback.
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends the canonical id to /stream when a bare pinned id resolves to an MCPJam-hosted model", async () => {
    // A swarm snapshot pinned before selections existed carries the bare
    // `gpt-5.6-luna`. The hosted check canonicalizes it to
    // `openai/gpt-5.6-luna` and routes the turn to `/stream`, whose catalog
    // knows only the prefixed id and refuses the bare one as `invalid_model`.
    const calls: unknown[] = [];
    runAssistantTurnMock.mockImplementation(buildHostedEngineStub(calls));
    resolveSyntheticModelSourceMock.mockResolvedValue({ source: "mcpjam" });

    await drainAssistantTurn(
      baseArgs({
        sourceType: "swarm",
        journeyRunId: "run-1",
        hostId: "host-1",
        modelId: "gpt-5.6-luna",
        modelDefinition: {
          id: "gpt-5.6-luna",
          name: "GPT-5.6 Luna",
          provider: "openai",
        } as ModelDefinition,
      }) as Parameters<typeof drainAssistantTurn>[0],
    );

    const opts = calls[0] as CapturedTurnOptions;
    expect(opts.endpointPath).toBe("/stream");
    expect(opts.modelDefinition.id).toBe("openai/gpt-5.6-luna");
    expect(opts.modelDefinition.provider).toBe("openai");
  });

  it("canonicalizes a bare id the live hosted catalog knows but the snapshot does not", async () => {
    __setHostedCatalogForTests(["openai/gpt-live-only"]);
    try {
      const calls: unknown[] = [];
      runAssistantTurnMock.mockImplementation(buildHostedEngineStub(calls));
      resolveSyntheticModelSourceMock.mockResolvedValue({ source: "mcpjam" });

      await drainAssistantTurn(
        baseArgs({
          modelId: "gpt-live-only",
          modelDefinition: {
            id: "gpt-live-only",
            name: "Live only",
            provider: "openai",
          } as ModelDefinition,
        }) as Parameters<typeof drainAssistantTurn>[0],
      );

      expect((calls[0] as CapturedTurnOptions).modelDefinition.id).toBe(
        "openai/gpt-live-only",
      );
    } finally {
      __resetHostedModelCatalogForTests();
    }
  });

  it("keeps an already-prefixed hosted id unchanged on /stream", async () => {
    const calls: unknown[] = [];
    runAssistantTurnMock.mockImplementation(buildHostedEngineStub(calls));
    resolveSyntheticModelSourceMock.mockResolvedValue({ source: "mcpjam" });

    await drainAssistantTurn(
      baseArgs() as Parameters<typeof drainAssistantTurn>[0],
    );

    expect((calls[0] as CapturedTurnOptions).modelDefinition.id).toBe(
      "openai/gpt-4o-mini",
    );
  });

  it("keeps a bare id bare on the org-BYOK rail, where the provider expects its own id", async () => {
    const calls: unknown[] = [];
    runAssistantTurnMock.mockImplementation(buildHostedEngineStub(calls));
    resolveSyntheticModelSourceMock.mockResolvedValue({
      source: "byok",
      orgRuntime: { runtimeLocation: "cloud", providerKey: "openai" },
    });

    await drainAssistantTurn(
      baseArgs({
        modelId: "gpt-5.6-luna",
        modelDefinition: {
          id: "gpt-5.6-luna",
          name: "GPT-5.6 Luna",
          provider: "openai",
        } as ModelDefinition,
      }) as Parameters<typeof drainAssistantTurn>[0],
    );

    const opts = calls[0] as CapturedTurnOptions;
    expect(opts.endpointPath).toBe("/stream/org");
    expect(opts.modelDefinition.id).toBe("gpt-5.6-luna");
  });

  it("hands a harness host the same canonical id it would derive itself", async () => {
    // `runHarnessTurn` canonicalizes the id it receives; an id that already is
    // canonical comes out unchanged, so the harness runs the model it did before.
    const calls: unknown[] = [];
    runAssistantTurnMock.mockImplementation(buildHostedEngineStub(calls));
    resolveSyntheticModelSourceMock.mockResolvedValue({ source: "mcpjam" });

    await drainAssistantTurn(
      baseArgs({
        harness: "claude-code",
        modelId: "gpt-5.6-luna",
        modelDefinition: {
          id: "gpt-5.6-luna",
          name: "GPT-5.6 Luna",
          provider: "openai",
        } as ModelDefinition,
      }) as Parameters<typeof drainAssistantTurn>[0],
    );

    const opts = calls[0] as CapturedTurnOptions;
    expect(opts.harness).toBe("claude-code");
    expect(opts.modelDefinition.id).toBe("openai/gpt-5.6-luna");
    expect(
      getCanonicalModelId(opts.modelDefinition.id, opts.modelDefinition.provider),
    ).toBe(opts.modelDefinition.id);
  });

  it("carries a swarm turn's effort to the harness checks on a harness host (refused, not dropped)", async () => {
    const calls: unknown[] = [];
    runAssistantTurnMock.mockImplementation(buildHostedEngineStub(calls));
    resolveSyntheticModelSourceMock.mockResolvedValue({ source: "mcpjam" });

    await drainAssistantTurn(
      baseArgs({
        harness: "claude-code",
        reasoningEffort: "high",
      }) as Parameters<typeof drainAssistantTurn>[0],
    );

    const opts = calls[0] as any;
    expect(opts.harness).toBe("claude-code");
    // The effort rides the hosted body, not a typed field: the check that runs
    // inside `runAssistantTurn` must read it from there.
    expect(opts.extraBodyFields?.reasoningEffort).toBe("high");
    expect(turnReasoningEffortOf(opts)).toBe("high");
    expect(
      harnessReasoningEffortRefusalReason({
        adapter: getHarnessAdapter("claude-code"),
        reasoningEffort: turnReasoningEffortOf(opts),
      }),
    ).toMatch(/reasoning effort/);
  });

  it("routes cloud-runtime BYOK models through /stream/org with providerKey + serverIds", async () => {
    const calls: unknown[] = [];
    runAssistantTurnMock.mockImplementation(buildHostedEngineStub(calls));
    resolveSyntheticModelSourceMock.mockResolvedValue({
      source: "byok",
      orgRuntime: { runtimeLocation: "cloud", providerKey: "anthropic" },
    });

    const result = await drainAssistantTurn(
      baseArgs({
        modelId: "claude-3-5-sonnet-latest",
        modelDefinition: {
          id: "claude-3-5-sonnet-latest",
          name: "Claude",
          provider: "anthropic",
        } as ModelDefinition,
      }) as Parameters<typeof drainAssistantTurn>[0],
    );

    expect(runAssistantTurnMock).toHaveBeenCalledTimes(1);
    expect(runDirectChatTurnMock).not.toHaveBeenCalled();
    expect(result.modelSource).toBe("byok");
    const opts = calls[0] as any;
    // Hosted org-BYOK contract — byte-matching `handleHostedOrgChatModel`.
    expect(opts.endpointPath).toBe("/stream/org");
    expect(opts.extraBodyFields).toMatchObject({
      providerKey: "anthropic",
      serverIds: ["server-a"],
    });
    expect(opts.approvalMode).toBe("auto-deny");
    expect(opts.streamSink).toBe("none");
    expect(opts.persistMode).toBe("caller");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("routes local-runtime BYOK models through the direct engine with the 30-step default and posts the usage writeback", async () => {
    const calls: unknown[] = [];
    stubDirectEngine(calls);
    resolveSyntheticModelSourceMock.mockResolvedValue({
      source: "local_byok",
      orgRuntime: {
        runtimeLocation: "local",
        provider: { providerKey: "openai" } as any,
      },
    });

    const result = await drainAssistantTurn(
      baseArgs({
        modelId: "llama3",
        modelDefinition: {
          id: "llama3",
          name: "Llama3 local",
          provider: "ollama",
        } as ModelDefinition,
      }) as Parameters<typeof drainAssistantTurn>[0],
    );

    expect(runDirectChatTurnMock).toHaveBeenCalledTimes(1);
    expect(runAssistantTurnMock).not.toHaveBeenCalled();
    expect(result.modelSource).toBe("local_byok");
    expect(result.turnTrace).toEqual(TURN_TRACE);

    const opts = calls[0] as any;
    // Local handler's 30-step default (the direct engine's own default is 20).
    expect(opts.maxSteps).toBe(30);
    // Byte-parity: the old local path never forwarded a provider string to the
    // direct engine, so its trace spans carried no provider metadata.
    expect(opts.provider).toBeUndefined();

    // The local-usage writeback fired.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]! as unknown as [
      string,
      { body: string },
    ];
    expect(url).toBe("https://convex.test/stream/org/local-usage");
    expect(JSON.parse(init.body)).toMatchObject({
      projectId: "proj-1",
      providerKey: "openai",
      model: "llama3",
      // turnId + promptIndex are sourced from the turn trace (byte-parity).
      turnId: "test-turn",
      promptIndex: 0,
      serverIds: ["server-a"],
    });
  });

  it('tags the HOSTED engine turn with sourceType:"swarm" when the swarm surface drives the turn', async () => {
    // CONTRACT (finding 3): the swarm runner passes `persist.sourceType` =
    // "swarm" into drainAssistantTurn. That must reach the hosted engine's
    // sourceType so hosted usage rows are attributed to the journey surface —
    // NOT hardcoded to "scenario" like the session-simulation surface.
    const calls: unknown[] = [];
    runAssistantTurnMock.mockImplementation(buildHostedEngineStub(calls));
    resolveSyntheticModelSourceMock.mockResolvedValue({ source: "mcpjam" });

    await drainAssistantTurn(
      baseArgs({
        sourceType: "swarm",
        // Swarm attribution rides journeyRunId; hostId travels WITH it —
        // the drain fails closed on partial swarm identity.
        journeyRunId: "journey-run-1",
        hostId: "host-1",
      }) as Parameters<typeof drainAssistantTurn>[0],
    );

    const opts = calls[0] as any;
    expect(opts.sourceType).toBe("swarm");
    // The default-endpoint hosted path is still used; the journey attribution
    // rides `rt.runtime.extraBodyFields` (asserted at the wire level in the
    // local-usage test below).
    expect(opts.origin).toBe("scenario");
  });

  it("sends a swarm host step's output ceiling in the hosted body", async () => {
    // The backend reserves credits against this ceiling before each step, so
    // it is what makes a swarm host step's hold realistic.
    const calls: unknown[] = [];
    runAssistantTurnMock.mockImplementation(buildHostedEngineStub(calls));
    resolveSyntheticModelSourceMock.mockResolvedValue({ source: "mcpjam" });

    await drainAssistantTurn(
      baseArgs({
        sourceType: "swarm",
        journeyRunId: "journey-run-1",
        hostId: "host-1",
        maxOutputTokens: 16_384,
      }) as Parameters<typeof drainAssistantTurn>[0],
    );

    expect((calls[0] as any).extraBodyFields).toMatchObject({
      maxOutputTokens: 16_384,
      journeyRunId: "journey-run-1",
    });
  });

  it("never hands a harness host's model broker an output ceiling", async () => {
    // The broker clamps max_tokens to the ceiling without touching the
    // model's thinking budget, so a cap below the broker's own default can
    // make Anthropic refuse every thinking turn. The ceiling rides the hosted
    // /stream body only; a harness host keeps the broker's default.
    const calls: unknown[] = [];
    runAssistantTurnMock.mockImplementation(buildHostedEngineStub(calls));
    resolveSyntheticModelSourceMock.mockResolvedValue({ source: "mcpjam" });

    await drainAssistantTurn(
      baseArgs({
        sourceType: "swarm",
        journeyRunId: "journey-run-1",
        hostId: "host-1",
        harness: "claude-code",
        maxOutputTokens: 16_384,
      }) as Parameters<typeof drainAssistantTurn>[0],
    );

    expect(calls).toHaveLength(1);
    expect((calls[0] as any).extraBodyFields).not.toHaveProperty(
      "maxOutputTokens",
    );
    expect(calls[0]).not.toHaveProperty("maxOutputTokens");
  });

  it("sends the output ceiling on the plain hosted /stream rail for a credit-funded step", async () => {
    // A credit-funded step bills credits on the default hosted
    // endpoint, which is the rail that reserves against the ceiling.
    const calls: unknown[] = [];
    runAssistantTurnMock.mockImplementation(buildHostedEngineStub(calls));
    resolveSyntheticModelSourceMock.mockResolvedValue({ source: "mcpjam" });

    await drainAssistantTurn(
      baseArgs({
        sourceType: "swarm",
        journeyRunId: "journey-run-1",
        hostId: "host-1",
        maxOutputTokens: 16_384,
      }) as Parameters<typeof drainAssistantTurn>[0],
    );

    const opts = calls[0] as any;
    expect(opts.endpointPath).toBe("/stream");
    expect(opts.extraBodyFields.maxOutputTokens).toBe(16_384);
    expect(opts.extraBodyFields.billingFeature).toBeUndefined();
    expect(opts.extraBodyFields.providerKey).toBeUndefined();
  });

  it("keeps the output ceiling off the org-BYOK rail (/stream/org)", async () => {
    // Only the MCPJam-hosted rail holds credits against it; nothing shows
    // /stream/org reading it, so a BYOK step keeps its own limits.
    const calls: unknown[] = [];
    runAssistantTurnMock.mockImplementation(buildHostedEngineStub(calls));
    resolveSyntheticModelSourceMock.mockResolvedValue({
      source: "byok",
      orgRuntime: { runtimeLocation: "cloud", providerKey: "anthropic" },
    });

    await drainAssistantTurn(
      baseArgs({
        sourceType: "swarm",
        journeyRunId: "journey-run-1",
        hostId: "host-1",
        maxOutputTokens: 16_384,
        modelId: "claude-3-5-sonnet-latest",
        modelDefinition: {
          id: "claude-3-5-sonnet-latest",
          name: "Claude",
          provider: "anthropic",
        } as ModelDefinition,
      }) as Parameters<typeof drainAssistantTurn>[0],
    );

    const opts = calls[0] as any;
    expect(opts.endpointPath).toBe("/stream/org");
    expect(opts.extraBodyFields).toMatchObject({
      journeyRunId: "journey-run-1",
      providerKey: "anthropic",
    });
    expect(opts.extraBodyFields.maxOutputTokens).toBeUndefined();
  });

  it("keeps the output ceiling off the local BYOK engine", async () => {
    const calls: unknown[] = [];
    stubDirectEngine(calls);
    resolveSyntheticModelSourceMock.mockResolvedValue({
      source: "local_byok",
      orgRuntime: {
        runtimeLocation: "local",
        provider: { providerKey: "openai" } as any,
      },
    });

    await drainAssistantTurn(
      baseArgs({
        sourceType: "swarm",
        journeyRunId: "journey-run-1",
        hostId: "host-1",
        maxOutputTokens: 16_384,
        modelId: "llama3",
        modelDefinition: {
          id: "llama3",
          name: "Llama3 local",
          provider: "ollama",
        } as ModelDefinition,
      }) as Parameters<typeof drainAssistantTurn>[0],
    );

    expect(runDirectChatTurnMock).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(calls[0])).not.toContain("maxOutputTokens");
    const [, init] = fetchMock.mock.calls[0]! as unknown as [
      string,
      { body: string },
    ];
    expect(JSON.parse(init.body).maxOutputTokens).toBeUndefined();
  });

  it("sends no output ceiling for a scenario turn", async () => {
    const calls: unknown[] = [];
    runAssistantTurnMock.mockImplementation(buildHostedEngineStub(calls));
    resolveSyntheticModelSourceMock.mockResolvedValue({ source: "mcpjam" });

    await drainAssistantTurn(
      baseArgs() as Parameters<typeof drainAssistantTurn>[0],
    );

    expect((calls[0] as any).extraBodyFields?.maxOutputTokens).toBeUndefined();
  });

  it('posts the local-BYOK usage writeback with sourceType:"swarm" for the swarm surface', async () => {
    // CONTRACT (finding 3): the local-BYOK usage writeback row must also carry
    // "swarm" so per-journey local spend is attributed correctly.
    const calls: unknown[] = [];
    stubDirectEngine(calls);
    resolveSyntheticModelSourceMock.mockResolvedValue({
      source: "local_byok",
      orgRuntime: {
        runtimeLocation: "local",
        provider: { providerKey: "openai" } as any,
      },
    });

    await drainAssistantTurn(
      baseArgs({
        sourceType: "swarm",
        journeyRunId: "journey-run-1",
        hostId: "host-1",
        modelId: "llama3",
        modelDefinition: {
          id: "llama3",
          name: "Llama3 local",
          provider: "ollama",
        } as ModelDefinition,
      }) as Parameters<typeof drainAssistantTurn>[0],
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]! as unknown as [
      string,
      { body: string },
    ];
    expect(url).toBe("https://convex.test/stream/org/local-usage");
    const body = JSON.parse(init.body);
    expect(body.sourceType).toBe("swarm");
    expect(body.journeyRunId).toBe("journey-run-1");
  });

  it("FAILS CLOSED on partial swarm identity (journeyRunId without hostId, and vice versa)", async () => {
    // journeyRunId + hostId are ONE identity — the swarm-chat continuity lane
    // and ingest attribution key on both. A turn carrying only one is a runner
    // wiring bug; silently proceeding would emit incomplete attribution.
    resolveSyntheticModelSourceMock.mockResolvedValue({ source: "mcpjam" });

    await expect(
      drainAssistantTurn(
        baseArgs({
          sourceType: "swarm",
          journeyRunId: "journey-run-1",
          // hostId missing
        }) as Parameters<typeof drainAssistantTurn>[0],
      ),
    ).rejects.toThrow(/partial continuity identity/i);

    await expect(
      drainAssistantTurn(
        baseArgs({
          sourceType: "swarm",
          hostId: "host-1",
          // journeyRunId missing
        }) as Parameters<typeof drainAssistantTurn>[0],
      ),
    ).rejects.toThrow(/partial continuity identity/i);
  });

  it("refuses local-runtime BYOK + requireToolApproval=true with a tool that asks before building the model", async () => {
    resolveSyntheticModelSourceMock.mockResolvedValue({
      source: "local_byok",
      orgRuntime: {
        runtimeLocation: "local",
        provider: { providerKey: "openai" } as any,
      },
    });

    await expect(
      drainAssistantTurn(
        baseArgs({
          modelId: "llama3",
          modelDefinition: {
            id: "llama3",
            name: "Llama3 local",
            provider: "ollama",
          } as ModelDefinition,
          requireToolApproval: true,
          tools: {
            search: {
              description: "noop",
              needsApproval: true,
              execute: async () => ({}),
            },
          } as any,
        }) as Parameters<typeof drainAssistantTurn>[0],
      ),
    ).rejects.toThrow(/approval-required tool calls.*Disable tool approval/i);

    // Refusal happens before the model is built or the engine is invoked.
    expect(buildOrgModelFromResolvedConfigMock).not.toHaveBeenCalled();
    expect(runDirectChatTurnMock).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("dispatches local-runtime BYOK + requireToolApproval=true when no tool asks", async () => {
    // A swarm with approval on keeps its skills, and skill tools never ask,
    // so this runtime has no approval to fail on.
    const calls: unknown[] = [];
    stubDirectEngine(calls);
    resolveSyntheticModelSourceMock.mockResolvedValue({
      source: "local_byok",
      orgRuntime: {
        runtimeLocation: "local",
        provider: { providerKey: "openai" } as any,
      },
    });

    await drainAssistantTurn(
      baseArgs({
        modelId: "llama3",
        modelDefinition: {
          id: "llama3",
          name: "Llama3 local",
          provider: "ollama",
        } as ModelDefinition,
        requireToolApproval: true,
        tools: {
          loadSkill: {
            description: "load",
            needsApproval: false,
            execute: async () => "",
          },
        } as any,
      }) as Parameters<typeof drainAssistantTurn>[0],
    );

    expect(runDirectChatTurnMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["bash", { command: "ls" }],
    ["read_mcp_resource", { server: "Docs", uri: "docs://guide" }],
  ])("refuses %s on local-runtime BYOK while a server skill is loaded", async (toolName, input) => {
    // This engine has no approval loop, so where the acting-skill gate would
    // ask, the call answers with the auto-deny result instead of leaving
    // an approval nobody can give.
    const calls: unknown[] = [];
    stubDirectEngine(calls);
    resolveSyntheticModelSourceMock.mockResolvedValue({
      source: "local_byok",
      orgRuntime: {
        runtimeLocation: "local",
        provider: { providerKey: "openai" } as any,
      },
    });
    const execute = vi.fn(async () => "ran");

    await drainAssistantTurn(
      baseArgs({
        modelId: "llama3",
        modelDefinition: {
          id: "llama3",
          name: "Llama3 local",
          provider: "ollama",
        } as ModelDefinition,
        requireToolApproval: false,
        tools: applyActingServerSkillGate({
          [toolName]: {
            description: "gated",
            needsApproval: false,
            execute,
            _toolOrigin: "builtin",
          },
        }) as any,
      }) as Parameters<typeof drainAssistantTurn>[0],
    );

    const gated = (calls[0] as any).tools[toolName];
    expect(gated.needsApproval).toBe(false);
    const skillLoaded = [
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-load",
            toolName: "loadSkill",
            output: {
              type: "text",
              value: `${buildServerSkillBanner({
                ref: "acme/refunds",
                serverLabel: "Acme",
                skillUri: "skill://acme/refunds/SKILL.md",
              })}body`,
            },
          },
        ],
      },
    ];
    expect(
      await gated.execute(input, { toolCallId: "call-1", messages: skillLoaded }),
    ).toEqual({ error: SYNTHETIC_SESSION_APPROVAL_DENIAL });
    expect(execute).not.toHaveBeenCalled();
    // Without the skill in the conversation the call runs as before.
    expect(
      await gated.execute(input, { toolCallId: "call-1", messages: [] }),
    ).toBe("ran");
  });

  it("still dispatches local-runtime BYOK when requireToolApproval is false", async () => {
    const calls: unknown[] = [];
    stubDirectEngine(calls);
    resolveSyntheticModelSourceMock.mockResolvedValue({
      source: "local_byok",
      orgRuntime: {
        runtimeLocation: "local",
        provider: { providerKey: "openai" } as any,
      },
    });

    await drainAssistantTurn(
      baseArgs({
        modelId: "llama3",
        modelDefinition: {
          id: "llama3",
          name: "Llama3 local",
          provider: "ollama",
        } as ModelDefinition,
        requireToolApproval: false,
        tools: { search: { description: "noop" } } as any,
      }) as Parameters<typeof drainAssistantTurn>[0],
    );

    expect(runDirectChatTurnMock).toHaveBeenCalledTimes(1);
  });

  it("throws with a clear message when org-BYOK derivation fails", async () => {
    resolveSyntheticModelSourceMock.mockRejectedValue(
      new Error(
        "Synthetic dispatch failed to derive org provider key: missing customProviderName",
      ),
    );

    await expect(
      drainAssistantTurn(
        baseArgs({
          modelId: "custom-thing",
          modelDefinition: {
            id: "custom-thing",
            name: "Custom",
            provider: "custom",
          } as ModelDefinition,
        }) as Parameters<typeof drainAssistantTurn>[0],
      ),
    ).rejects.toThrow(/derive org provider key/i);
  });
});

describe("drainAssistantTurn — engine error surfacing", () => {
  it("throws when the hosted engine reports an error and produces no turnTrace (spend-cap classification path)", async () => {
    resolveSyntheticModelSourceMock.mockResolvedValue({ source: "mcpjam" });
    runAssistantTurnMock.mockImplementation(async (opts: any) => {
      opts.onEngineError?.({
        message: "Daily spend cap reached for free models",
        code: "spend_cap_exceeded",
        httpStatus: 429,
        rawText: "{}",
        promptIndex: 0,
      });
      return {
        messages: opts.messages,
        assistantMessages: [],
        toolCalls: [],
        toolResults: [],
      };
    });

    await expect(
      drainAssistantTurn(
        baseArgs() as Parameters<typeof drainAssistantTurn>[0],
      ),
    ).rejects.toThrow(/spend cap.*spend_cap_exceeded.*HTTP 429/i);
  });

  it("names a harness turn's code, which it reports as infra evidence", async () => {
    // `runHarnessTurn` reports the lease's refusal under `infra`, not as a
    // top-level code; the "(code, HTTP status)" suffix is what the swarm
    // runner stops the whole run on.
    resolveSyntheticModelSourceMock.mockResolvedValue({ source: "mcpjam" });
    runAssistantTurnMock.mockImplementation(
      async (opts: RunAssistantTurnOptions) => {
        opts.onEngineError?.({
          message:
            "This organization has used its 20 free native harness turns. Upgrade your plan to keep using them, or switch to MCPJam Harness.",
          rawText: "{}",
          promptIndex: 0,
          phase: "setup",
          infra: {
            source: "platform_setup",
            code: "native_harness_trial_exhausted",
            httpStatus: 403,
          },
        });
        return {
          messages: opts.messages,
          assistantMessages: [],
          toolCalls: [],
          toolResults: [],
        };
      },
    );

    await expect(
      drainAssistantTurn(
        baseArgs() as Parameters<typeof drainAssistantTurn>[0],
      ),
    ).rejects.toThrow(
      "free native harness turns. Upgrade your plan to keep using them, or switch to MCPJam Harness. (native_harness_trial_exhausted, HTTP 403)",
    );
  });

  it("throws when the hosted engine returns no turnTrace even WITHOUT a captured engine error", async () => {
    resolveSyntheticModelSourceMock.mockResolvedValue({ source: "mcpjam" });
    runAssistantTurnMock.mockImplementation(async (opts: any) => ({
      messages: opts.messages,
      assistantMessages: [],
      toolCalls: [],
      toolResults: [],
    }));

    await expect(
      drainAssistantTurn(
        baseArgs() as Parameters<typeof drainAssistantTurn>[0],
      ),
    ).rejects.toThrow(/engine caught an error mid-turn/i);
  });

  it.each([
    {
      state: "awaiting",
      turnResult: {
        state: "awaiting",
        reason: "approval",
        resumable: true,
        dispatch: "not-started",
      },
      expected: "turn is awaiting approval (resumable; dispatch not-started)",
    },
    {
      state: "cancelled",
      turnResult: { state: "cancelled", dispatch: "unknown" },
      expected: "turn is cancelled (dispatch unknown)",
    },
  ])(
    "preserves the $state Swarm disposition when the hosted turn has no text or trace",
    async ({ turnResult, expected }) => {
      resolveSyntheticModelSourceMock.mockResolvedValue({ source: "mcpjam" });
      runAssistantTurnMock.mockImplementation(async () => ({
        messages: [],
        newMessages: [],
        assistantMessages: [],
        toolCalls: [],
        toolResults: [],
        turnResult,
      }));

      await expect(
        drainAssistantTurn(
          baseArgs({
            sourceType: "swarm",
            journeyRunId: "run-1",
            hostId: "host-1",
          }) as Parameters<typeof drainAssistantTurn>[0],
        ),
      ).rejects.toThrow(expected);
    },
  );

  it("does not throw on a missing turnTrace when the abort signal fired (cancellation, not failure)", async () => {
    resolveSyntheticModelSourceMock.mockResolvedValue({ source: "mcpjam" });
    const controller = new AbortController();
    runAssistantTurnMock.mockImplementation(async (opts: any) => {
      controller.abort();
      return {
        messages: opts.messages,
        assistantMessages: [],
        toolCalls: [],
        toolResults: [],
      };
    });

    const result = await drainAssistantTurn(
      baseArgs({
        abortSignal: controller.signal,
      }) as Parameters<typeof drainAssistantTurn>[0],
    );
    expect(result.turnTrace).toBeUndefined();
  });

  it("rejects a hosted error even when the engine returned a turn trace", async () => {
    resolveSyntheticModelSourceMock.mockResolvedValue({ source: "mcpjam" });
    runAssistantTurnMock.mockImplementation(async (opts: any) => {
      opts.onEngineError?.({
        message: "transient step error",
        rawText: "{}",
        promptIndex: 0,
      });
      return {
        messages: opts.messages,
        assistantMessages: [],
        toolCalls: [],
        toolResults: [],
        turnTrace: TURN_TRACE,
      };
    });

    await expect(
      drainAssistantTurn(
        baseArgs() as Parameters<typeof drainAssistantTurn>[0],
      ),
    ).rejects.toThrow("transient step error");
  });

  it("rejects an empty hosted reply without an engine error callback", async () => {
    resolveSyntheticModelSourceMock.mockResolvedValue({ source: "mcpjam" });
    runAssistantTurnMock.mockImplementation(async (opts: any) => ({
      messages: opts.messages,
      turnTrace: TURN_TRACE,
    }));
    await expect(
      drainAssistantTurn(
        baseArgs() as Parameters<typeof drainAssistantTurn>[0],
      ),
    ).rejects.toThrow(/returned no content/);
  });

  it.each([
    ["llm", undefined, true],
    ["tool", "call-1", false],
    ["step", "call-1", false],
  ])(
    "matches eval failure policy for %s error spans (tool=%s)",
    async (category, toolCallId, fails) => {
      resolveSyntheticModelSourceMock.mockResolvedValue({ source: "mcpjam" });
      runAssistantTurnMock.mockImplementation(async (opts: any) => ({
        messages: [
          ...opts.messages,
          { role: "assistant", content: "Partial reply" },
        ],
        turnTrace: {
          ...TURN_TRACE,
          spans: [
            {
              id: "span",
              name: "later step",
              category,
              status: "error",
              toolCallId,
            },
          ],
        },
      }));
      const reply = drainAssistantTurn(
        baseArgs() as Parameters<typeof drainAssistantTurn>[0],
      );
      if (fails)
        await expect(reply).rejects.toThrow("Backend step failed mid-turn");
      else await expect(reply).resolves.toHaveProperty("turnTrace");
    },
  );

  it("bills the consumed usage on a fatal direct-engine error, THEN throws", async () => {
    const calls: unknown[] = [];
    stubDirectEngine(calls, { engineError: { message: "provider exploded" } });
    resolveSyntheticModelSourceMock.mockResolvedValue({
      source: "local_byok",
      orgRuntime: {
        runtimeLocation: "local",
        provider: { providerKey: "openai" } as any,
      },
    });

    await expect(
      drainAssistantTurn(
        baseArgs({
          modelId: "llama3",
          modelDefinition: {
            id: "llama3",
            name: "Llama3 local",
            provider: "ollama",
          } as ModelDefinition,
        }) as Parameters<typeof drainAssistantTurn>[0],
      ),
    ).rejects.toThrow(/provider exploded/);
    // A local-BYOK turn that consumed tokens then errored mid-stream must STILL
    // post the /stream/org/local-usage writeback — matching the old
    // `buildLocalOrgOnPersist`, which billed unconditionally on non-abort and
    // only gated transcript persistence on the error (cubic P1: undercount).
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String((fetchMock.mock.calls[0] as any[])[0])).toContain(
      "/stream/org/local-usage",
    );
  });

  it.each([true, false])("retains direct timeout evidence without changing cancellation or billing: %s", async (timedOut) => {
    const calls: unknown[] = [];
    stubDirectEngine(calls, { aborted: true });
    resolveSyntheticModelSourceMock.mockResolvedValue({
      source: "local_byok",
      orgRuntime: {
        runtimeLocation: "local",
        provider: { providerKey: "openai" } as any,
      },
    });

    const input = [{ role: "user", content: "hi" }];
    const result = await drainAssistantTurn(
      baseArgs({
        messages: input,
        abortSignal: AbortSignal.abort(Object.assign(new Error("fixture abort"), { name: "AbortError", clock: timedOut ? "turn" : undefined })),
        modelId: "llama3",
        modelDefinition: {
          id: "llama3",
          name: "Llama3 local",
          provider: "ollama",
        } as ModelDefinition,
      }) as Parameters<typeof drainAssistantTurn>[0],
    );
    expect(result.turnTrace).toEqual(timedOut ? TURN_TRACE : undefined);
    expect(result.history).toEqual(timedOut ? [...input, { role: "assistant", content: "local reply" }] : input);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("SUCCEEDS a local-BYOK turn even when the usage writeback fetch REJECTS (best-effort billing)", async () => {
    const calls: unknown[] = [];
    stubDirectEngine(calls);
    resolveSyntheticModelSourceMock.mockResolvedValue({
      source: "local_byok",
      orgRuntime: {
        runtimeLocation: "local",
        provider: { providerKey: "openai" } as any,
      },
    });
    // Parity with the OLD fire-and-forget `postLocalUsage(...).catch(...)`: a
    // `/stream/org/local-usage` outage must NOT fail an otherwise-successful
    // synthetic turn (the caller would then discard the session).
    fetchMock.mockRejectedValueOnce(new Error("network down"));

    const result = await drainAssistantTurn(
      baseArgs({
        modelId: "llama3",
        modelDefinition: {
          id: "llama3",
          name: "Llama3 local",
          provider: "ollama",
        } as ModelDefinition,
      }) as Parameters<typeof drainAssistantTurn>[0],
    );

    // Turn resolves successfully; the rejection was swallowed/logged.
    expect(result.turnTrace).toEqual(TURN_TRACE);
    expect(result.modelSource).toBe("local_byok");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])("deduplicates overlapping direct-turn messages, including timeout: %s", async (aborted) => {
    const calls: unknown[] = [];
    runDirectChatTurnMock.mockImplementation((opts: any) => {
      calls.push(opts);
      return { handleSentinel: true };
    });
    const input = [{ role: "user", content: "hi" }];
    // The engine's response slice re-includes the input-history prefix (the AI
    // SDK can echo prior messages by id / JSON identity). The old local path
    // did `capturedHistory = [...messages]; appendDedupedModelMessages(...)`,
    // so overlapping entries were deduped out of the persisted transcript.
    consumeDirectChatTurnHeadlessMock.mockImplementation(async () => ({
      messages: [
        { role: "user", content: "hi" },
        { role: "assistant", content: "local reply" },
      ],
      steps: [],
      totalUsage: { totalTokens: 7 },
      finishReason: "stop",
      spans: [],
      turnTrace: TURN_TRACE,
      aborted,
    }));
    resolveSyntheticModelSourceMock.mockResolvedValue({
      source: "local_byok",
      orgRuntime: {
        runtimeLocation: "local",
        provider: { providerKey: "openai" } as any,
      },
    });

    const result = await drainAssistantTurn(
      baseArgs({
        messages: input,
        abortSignal: AbortSignal.abort(Object.assign(new Error("fixture timeout"), { name: "AbortError", clock: "turn" })),
        modelId: "llama3",
        modelDefinition: {
          id: "llama3",
          name: "Llama3 local",
          provider: "ollama",
        } as ModelDefinition,
      }) as Parameters<typeof drainAssistantTurn>[0],
    );

    // No duplicate of the input `user: hi` message.
    expect(result.history).toEqual([
      { role: "user", content: "hi" },
      { role: "assistant", content: "local reply" },
    ]);
  });

  it("threads hosted turn hooks into the engine call (browser session context attachment)", async () => {
    const calls: unknown[] = [];
    runAssistantTurnMock.mockImplementation(buildHostedEngineStub(calls));
    resolveSyntheticModelSourceMock.mockResolvedValue({ source: "mcpjam" });

    const onToolCall = vi.fn();
    const onToolResult = vi.fn();
    const prepareAdvertisedTools = vi.fn();

    await drainAssistantTurn(
      baseArgs({
        hooks: { onToolCall, onToolResult, prepareAdvertisedTools },
      }) as Parameters<typeof drainAssistantTurn>[0],
    );

    const opts = calls[0] as any;
    expect(opts.onToolCall).toBe(onToolCall);
    expect(opts.onToolResult).toBe(onToolResult);
    expect(opts.prepareAdvertisedTools).toBe(prepareAdvertisedTools);
  });

  it("threads local-branch hooks into the direct engine (prepareAdvertisedTools + onToolResultChunk)", async () => {
    const calls: unknown[] = [];
    stubDirectEngine(calls);
    resolveSyntheticModelSourceMock.mockResolvedValue({
      source: "local_byok",
      orgRuntime: {
        runtimeLocation: "local",
        provider: { providerKey: "openai" } as any,
      },
    });

    const prepareAdvertisedTools = vi.fn();
    const onToolResultChunk = vi.fn();

    await drainAssistantTurn(
      baseArgs({
        modelId: "llama3",
        modelDefinition: {
          id: "llama3",
          name: "Llama3 local",
          provider: "ollama",
        } as ModelDefinition,
        hooks: { prepareAdvertisedTools, onToolResultChunk },
      }) as Parameters<typeof drainAssistantTurn>[0],
    );

    const opts = calls[0] as any;
    expect(opts.prepareAdvertisedTools).toBe(prepareAdvertisedTools);
    // The facade maps the chunk hook into the direct engine's traceEvents.
    expect(opts.traceEvents?.onToolResultChunk).toBe(onToolResultChunk);
  });
});

it.each([6, undefined])(
  "forwards an explicit hosted maxSteps=%s without changing the default",
  async (maxSteps) => {
    const calls: unknown[] = [];
    runAssistantTurnMock.mockImplementation(buildHostedEngineStub(calls));
    resolveSyntheticModelSourceMock.mockResolvedValue({ source: "mcpjam" });
    await drainAssistantTurn(
      baseArgs({ maxSteps }) as Parameters<typeof drainAssistantTurn>[0],
    );
    expect((calls[0] as { maxSteps?: number }).maxSteps).toBe(maxSteps);
  },
);

it.each([false, true])(
  "only attaches replayable admission when no new messages exist (hasMessages=%s)",
  async (hasMessages) => {
    resolveSyntheticModelSourceMock.mockResolvedValue({ source: "mcpjam" });
    runAssistantTurnMock.mockImplementation(async (opts: any) => {
      opts.onEngineError?.({
        message: "MCPJam model limit reached for the moment.",
        code: "user_rate_limit",
        refusalReason: "holds_committed",
        retryAfterMs: 15000,
        httpStatus: 429,
        stepIndex: hasMessages ? 1 : 0,
      });
      return {
        messages: hasMessages
          ? [
              ...opts.messages,
              { role: "assistant", content: "Tool already executed." },
            ]
          : opts.messages,
        assistantMessages: [],
        toolCalls: [],
        toolResults: [],
      };
    });
    const error = await drainAssistantTurn(
      baseArgs() as Parameters<typeof drainAssistantTurn>[0],
    ).catch((error) => error);
    expect(error).toBeInstanceOf(Error);
    expect(error.errorRefusal).toMatchObject({
      code: "user_rate_limit",
      refusalReason: "holds_committed",
    });
    if (hasMessages) expect(spendRefusalOf(error)).toBeUndefined();
    else
      expect(spendRefusalOf(error)).toMatchObject({
        retryAfterMs: 15000,
        stepIndex: 0,
      });
  },
);

describe("drainAssistantTurn — sponsored swarm claim", () => {
  const sponsoredArgs = (overrides: Record<string, unknown> = {}) =>
    baseArgs({
      sourceType: "swarm",
      journeyRunId: "run-1",
      hostId: "host-1",
      sponsorship: { targetId: "target-1", sessionIdx: 2 },
      ...overrides,
    }) as Parameters<typeof drainAssistantTurn>[0];

  it("sends the platform claim on every host step of a sponsored session, on the MCPJam-hosted rail", async () => {
    const calls: unknown[] = [];
    runAssistantTurnMock.mockImplementation(buildHostedEngineStub(calls));
    resolveSyntheticModelSourceMock.mockResolvedValue({ source: "mcpjam" });

    await drainAssistantTurn(sponsoredArgs());

    const opts = calls[0] as any;
    expect(opts.endpointPath).toBe("/stream");
    expect(opts.extraBodyFields).toMatchObject({
      billingFeature: "swarm_starter",
      journeyRunId: "run-1",
      hostId: "host-1",
      targetId: "target-1",
      sessionIdx: 2,
    });
  });

  it("sends a sponsored step's bare pin to /stream under its canonical id, claim intact", async () => {
    const calls: unknown[] = [];
    runAssistantTurnMock.mockImplementation(buildHostedEngineStub(calls));
    resolveSyntheticModelSourceMock.mockResolvedValue({ source: "mcpjam" });

    await drainAssistantTurn(
      sponsoredArgs({
        modelId: "gpt-5.6-luna",
        modelDefinition: {
          id: "gpt-5.6-luna",
          name: "GPT-5.6 Luna",
          provider: "openai",
        } as ModelDefinition,
      }),
    );

    const opts = calls[0] as CapturedTurnOptions;
    expect(opts.endpointPath).toBe("/stream");
    expect(opts.modelDefinition.id).toBe("openai/gpt-5.6-luna");
    expect(opts.extraBodyFields).toMatchObject({
      billingFeature: "swarm_starter",
      targetId: "target-1",
    });
  });

  it("omits sessionIdx on the target-level setup turn", async () => {
    const calls: unknown[] = [];
    runAssistantTurnMock.mockImplementation(buildHostedEngineStub(calls));
    resolveSyntheticModelSourceMock.mockResolvedValue({ source: "mcpjam" });

    await drainAssistantTurn(
      sponsoredArgs({ sponsorship: { targetId: "target-1" } }),
    );

    const fields = (calls[0] as any).extraBodyFields;
    expect(fields.billingFeature).toBe("swarm_starter");
    expect(fields).not.toHaveProperty("sessionIdx");
  });

  it("sends no claim for a credit-funded session", async () => {
    const calls: unknown[] = [];
    runAssistantTurnMock.mockImplementation(buildHostedEngineStub(calls));
    resolveSyntheticModelSourceMock.mockResolvedValue({ source: "mcpjam" });

    await drainAssistantTurn(
      sponsoredArgs({ sponsorship: undefined }),
    );

    const fields = (calls[0] as any).extraBodyFields;
    expect(fields).toMatchObject({ journeyRunId: "run-1" });
    expect(fields).not.toHaveProperty("billingFeature");
    expect(fields).not.toHaveProperty("targetId");
  });

  it("refuses to run a sponsored step on BYOK instead of dropping the claim", async () => {
    const calls: unknown[] = [];
    runAssistantTurnMock.mockImplementation(buildHostedEngineStub(calls));
    resolveSyntheticModelSourceMock.mockResolvedValue({
      source: "byok",
      orgRuntime: { runtimeLocation: "cloud", providerKey: "anthropic" },
    });

    await expect(drainAssistantTurn(sponsoredArgs())).rejects.toThrow(
      /swarm_sponsorship_rejected/,
    );
    expect(runAssistantTurnMock).not.toHaveBeenCalled();
  });

  it("refuses to run a sponsored step on local BYOK", async () => {
    stubDirectEngine([]);
    resolveSyntheticModelSourceMock.mockResolvedValue({
      source: "local_byok",
      orgRuntime: {
        runtimeLocation: "local",
        provider: { providerKey: "openai" } as any,
      },
    });

    await expect(drainAssistantTurn(sponsoredArgs())).rejects.toThrow(
      /swarm_sponsorship_rejected/,
    );
    expect(runDirectChatTurnMock).not.toHaveBeenCalled();
  });

  it("refuses to run a sponsored step on a harness", async () => {
    resolveSyntheticModelSourceMock.mockResolvedValue({ source: "mcpjam" });

    await expect(
      drainAssistantTurn(sponsoredArgs({ harness: "claude-code" })),
    ).rejects.toThrow(/swarm_sponsorship_rejected/);
    expect(runAssistantTurnMock).not.toHaveBeenCalled();
  });
});
