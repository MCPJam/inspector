/**
 * A study turn drawn on the client page: the stamp the route checked is
 * written on the turn trace sent to ingest, a stopped turn's included, and is
 * never handed to the engine. A turn on today's page carries none.
 *
 * Same mocked-handler shape as `web-chat-turn-app-message.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClientPageStamp } from "@/shared/client-page-version";

interface HandlerOptions {
  clientPage?: ClientPageStamp;
  onConversationComplete?: (
    history: unknown[],
    turnTrace: Record<string, unknown>,
  ) => Promise<unknown>;
  onPartialTurn?: (trace: Record<string, unknown>) => Promise<void>;
}

const handlers = vi.hoisted(() => ({
  mcpjamFree: vi.fn(async (_options: HandlerOptions) => new Response("mcpjam")),
}));

vi.mock("../mcpjam-stream-handler.js", () => ({
  handleMCPJamFreeChatModel: handlers.mcpjamFree,
  warnIfChatAbortSignalMissing: vi.fn(),
}));

vi.mock("../org-model-stream-handler.js", () => ({
  resolveLocalOrgMaxSteps: () => 30,
  handleHostedOrgChatModel: vi.fn(),
  handleLocalOrgChatModel: vi.fn(),
}));

vi.mock("../org-model-config.js", () => ({
  deriveOrgProviderKey: vi.fn(() => ({ ok: true, key: "openai" })),
  isLocalRuntimeEligible: vi.fn(() => false),
  resolveOrgProviderRuntime: vi.fn(),
}));

vi.mock("../chat-v2-orchestration.js", () => ({
  prepareChatV2: vi.fn(async () => ({
    allTools: {},
    enhancedSystemPrompt: "",
    resolvedTemperature: undefined,
    scrubMessages: (m: unknown[]) => m,
    progressivePlan: undefined,
    discoveryState: undefined,
  })),
  buildWidgetModelContextSystemPrompt: vi.fn(() => ""),
}));

vi.mock("../mcp-tool-result-model-output.js", () => ({
  convertToMcpjamModelMessages: vi.fn(async () => []),
}));

const persistChatSessionToConvex = vi.hoisted(() =>
  vi.fn(async (_options: { turnTrace?: Record<string, unknown> }) => ({
    outcome: "saved" as const,
    version: 1,
  })),
);
vi.mock("../chat-ingestion.js", async () => {
  const actual =
    await vi.importActual<typeof import("../chat-ingestion")>(
      "../chat-ingestion",
    );
  return { ...actual, persistChatSessionToConvex };
});

const persistPartialTurnToConvex = vi.hoisted(() =>
  vi.fn(async (_options: { turnTrace?: Record<string, unknown> }) => ({
    outcome: "saved" as const,
  })),
);
vi.mock("../partial-turn-ingestion.js", async () => {
  const actual = await vi.importActual<
    typeof import("../partial-turn-ingestion")
  >("../partial-turn-ingestion");
  return { ...actual, persistPartialTurnToConvex };
});

import { streamWebChatTurn } from "../web-chat-turn";

const STAMP: ClientPageStamp = {
  version: "1",
  bundle: "3.33.0+web@1766318400000",
};

function args(clientPage?: ClientPageStamp) {
  const c = {
    req: {
      raw: { headers: new Headers(), signal: undefined },
      header: () => undefined,
    },
  } as never;
  return {
    manager: {
      disconnectAllServers: vi.fn(async () => {}),
      hasServer: () => false,
    } as never,
    prepare: {
      selectedServerIds: [],
      modelDefinition: {
        name: "m",
        id: "gpt-5-nano",
        provider: "openai",
      } as never,
      uiMessages: [],
    },
    persist: {
      chatSessionId: "chat-1",
      projectId: "p1",
      scenarioId: "study-1",
      sourceType: "scenario" as const,
      origin: "scenario" as const,
      originalMessages: [],
      selectedServerIds: [],
      captureToolSnapshot: false,
      ...(clientPage ? { clientPage } : {}),
    },
    runtime: {
      authHeader: "Bearer t",
      clientIp: null,
      abortSignal: undefined,
      c,
    },
  };
}

const TURN_TRACE = {
  turnId: "turn-1",
  promptIndex: 0,
  startedAt: 1,
  endedAt: 2,
  spans: [],
  modelId: "gpt-5-nano",
};

async function engineOptions(clientPage?: ClientPageStamp) {
  await streamWebChatTurn(args(clientPage) as never);
  return handlers.mcpjamFree.mock.calls[0]![0];
}

describe("streamWebChatTurn: the client page a study turn was drawn on", () => {
  beforeEach(() => {
    handlers.mcpjamFree.mockClear();
    persistChatSessionToConvex.mockClear();
    persistPartialTurnToConvex.mockClear();
    vi.stubEnv("CONVEX_HTTP_URL", "https://convex.example.com");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("writes the stamp on the turn trace it persists, and not on the engine's options", async () => {
    const options = await engineOptions(STAMP);
    expect(options).not.toHaveProperty("clientPage");
    await options.onConversationComplete!([], { ...TURN_TRACE });
    expect(
      persistChatSessionToConvex.mock.calls[0]?.[0]?.turnTrace,
    ).toMatchObject({ turnId: "turn-1", clientPage: STAMP });
  });

  it("writes it on a stopped turn's trace too", async () => {
    const options = await engineOptions(STAMP);
    await options.onPartialTurn!({ ...TURN_TRACE, outcome: "stopped" });
    expect(
      persistPartialTurnToConvex.mock.calls[0]?.[0]?.turnTrace,
    ).toMatchObject({ turnId: "turn-1", clientPage: STAMP });
  });

  it("leaves a turn on today's page without one", async () => {
    const options = await engineOptions();
    await options.onConversationComplete!([], { ...TURN_TRACE });
    await options.onPartialTurn!({ ...TURN_TRACE, outcome: "stopped" });
    expect(
      persistChatSessionToConvex.mock.calls[0]?.[0]?.turnTrace,
    ).not.toHaveProperty("clientPage");
    expect(
      persistPartialTurnToConvex.mock.calls[0]?.[0]?.turnTrace,
    ).not.toHaveProperty("clientPage");
  });
});
