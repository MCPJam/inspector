import { afterEach, describe, expect, it, vi } from "vitest";
import { prepareTargetGrounding } from "../target-grounding";
import * as swarmAgent from "../../swarm-agent";
import { bearerTurnAuthorization } from "../../../utils/run-bearer";

function sseStream(events: unknown[]): Response {
  const body =
    events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") +
    "data: [DONE]\n\n";
  return new Response(body, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

function makeFakeManager(onWriteExecute?: () => void) {
  return {
    listTools: vi.fn(async () => ({
      tools: [
        {
          name: "create_item",
          description: "Create an item",
          inputSchema: {
            type: "object",
            properties: { name: { type: "string" } },
          },
          annotations: { readOnlyHint: false, destructiveHint: false },
        },
      ],
    })),
    getToolsForAiSdk: vi.fn(async () => ({
      create_item: {
        description: "Create an item",
        inputSchema: {
          type: "object",
          properties: { name: { type: "string" } },
        },
        execute: async () => {
          onWriteExecute?.();
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({ id: "1", name: "swarm-run-1-item" }),
              },
            ],
          };
        },
      },
    })),
    hasServer: vi.fn(() => true),
    listServers: vi.fn(() => ["srv-1"]),
    getAllToolAnnotations: vi.fn(() => ({
      create_item: { readOnlyHint: false, destructiveHint: false },
    })),
    getAllToolsMetadata: vi.fn(() => ({})),
    getServerInstructions: vi.fn(() => undefined),
    getInitializationInfo: vi.fn(() => undefined),
    getServerSummaries: vi.fn(() => []),
    getConnectionStatus: vi.fn(() => "connected"),
    listResources: vi.fn(async () => ({ resources: [] })),
    listPrompts: vi.fn(async () => ({ prompts: [] })),
  };
}

const BASE_TARGET = {
  hostId: "host-1",
  hostName: "Host One",
  hostConfigId: "hc-1",
  targetId: "t-1",
  modelId: "anthropic/claude-haiku-4.5",
  systemPrompt: "sys",
  requireToolApproval: false,
  serverIds: ["srv-1"],
};

const BASE_PERSONA = {
  personaId: "p-1",
  name: "Tester",
  role: "tester",
  notes: "",
};

const BASE_MODEL = {
  id: "anthropic/claude-haiku-4.5",
  name: "Claude Haiku 4.5",
  provider: "anthropic" as const,
};

describe("setup mid-turn bearer refresh", () => {
  const prevConvexHttpUrl = process.env.CONVEX_HTTP_URL;

  afterEach(() => {
    vi.restoreAllMocks();
    if (prevConvexHttpUrl === undefined) delete process.env.CONVEX_HTTP_URL;
    else process.env.CONVEX_HTTP_URL = prevConvexHttpUrl;
  });

  it("bearerTurnAuthorization resolves an async bearer function on every call", async () => {
    let n = 0;
    const auth = bearerTurnAuthorization(async () => `tok-${++n}`);
    expect(auth).toBeDefined();
    expect(await auth!.getAuthorization()).toBe("Bearer tok-1");
    expect(await auth!.getAuthorization()).toBe("Bearer tok-2");
    expect(await auth!.getCleanupAuthorization()).toBe("Bearer tok-3");
  });

  it("renews the bearer between model steps when the first token expires mid-setup", async () => {
    vi.spyOn(swarmAgent, "reportTargetGrounding").mockResolvedValue({} as never);
    process.env.CONVEX_HTTP_URL = "https://mock.convex.site";

    let token1Expired = false;
    const getBearer = vi.fn(async () =>
      token1Expired ? "token-2" : "token-1",
    );
    const streamAuthHeaders: string[] = [];

    const origFetch = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      if (url.endsWith("/stream")) {
        const auth = new Headers(init?.headers).get("authorization") ?? "";
        streamAuthHeaders.push(auth);
        if (streamAuthHeaders.length === 1) {
          return sseStream([
            {
              type: "tool-input-start",
              toolCallId: "tc-1",
              toolName: "create_item",
            },
            {
              type: "tool-input-available",
              toolCallId: "tc-1",
              toolName: "create_item",
              input: { name: "swarm-run-1-item" },
            },
            {
              type: "finish",
              finishReason: "tool-calls",
              totalUsage: { inputTokens: 1, outputTokens: 1 },
            },
          ]);
        }
        if (token1Expired && auth !== "Bearer token-2") {
          return new Response(JSON.stringify({ error: "Unauthorized" }), {
            status: 401,
            headers: { "Content-Type": "application/json" },
          });
        }
        return sseStream([
          {
            type: "text-delta",
            id: "text-1",
            delta: JSON.stringify({
              ready: true,
              created: [
                {
                  kind: "item",
                  name: "swarm-run-1-item",
                  id: "1",
                  tool: "create_item",
                },
              ],
              missing: [],
              notes: "created",
            }),
          },
          {
            type: "finish",
            finishReason: "stop",
            totalUsage: { inputTokens: 1, outputTokens: 1 },
          },
        ]);
      }
      return origFetch(input, init);
    });

    const manager = makeFakeManager(() => {
      token1Expired = true;
    });

    await prepareTargetGrounding({
      runId: "run-1",
      projectId: "proj-1",
      target: BASE_TARGET,
      persona: BASE_PERSONA,
      goal: "Test goal",
      setupWrites: true,
      modelDefinition: BASE_MODEL,
      managerFactory: async () => ({
        manager: manager as never,
        connectedServerIds: ["srv-1"],
        dispose: async () => {},
      }),
      convexHttpUrl: "https://mock.convex.site",
      bearer: "token-1",
      getBearer,
      signal: new AbortController().signal,
    });

    expect(streamAuthHeaders).toEqual(["Bearer token-1", "Bearer token-2"]);
  });

  it("works as before with a static bearer when getBearer is omitted", async () => {
    vi.spyOn(swarmAgent, "reportTargetGrounding").mockResolvedValue({} as never);
    process.env.CONVEX_HTTP_URL = "https://mock.convex.site";

    const streamAuthHeaders: string[] = [];
    const origFetch = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      if (url.endsWith("/stream")) {
        const auth = new Headers(init?.headers).get("authorization") ?? "";
        streamAuthHeaders.push(auth);
        if (streamAuthHeaders.length === 1) {
          return sseStream([
            {
              type: "tool-input-start",
              toolCallId: "tc-1",
              toolName: "create_item",
            },
            {
              type: "tool-input-available",
              toolCallId: "tc-1",
              toolName: "create_item",
              input: { name: "swarm-run-1-item" },
            },
            {
              type: "finish",
              finishReason: "tool-calls",
              totalUsage: { inputTokens: 1, outputTokens: 1 },
            },
          ]);
        }
        return sseStream([
          {
            type: "text-delta",
            id: "text-1",
            delta: JSON.stringify({
              ready: true,
              created: [
                {
                  kind: "item",
                  name: "swarm-run-1-item",
                  id: "1",
                  tool: "create_item",
                },
              ],
              missing: [],
              notes: "created",
            }),
          },
          {
            type: "finish",
            finishReason: "stop",
            totalUsage: { inputTokens: 1, outputTokens: 1 },
          },
        ]);
      }
      return origFetch(input, init);
    });

    const manager = makeFakeManager();

    await prepareTargetGrounding({
      runId: "run-1",
      projectId: "proj-1",
      target: BASE_TARGET,
      persona: BASE_PERSONA,
      goal: "Test goal",
      setupWrites: true,
      modelDefinition: BASE_MODEL,
      managerFactory: async () => ({
        manager: manager as never,
        connectedServerIds: ["srv-1"],
        dispose: async () => {},
      }),
      convexHttpUrl: "https://mock.convex.site",
      bearer: "static-token",
      signal: new AbortController().signal,
    });

    expect(streamAuthHeaders).toEqual([
      "Bearer static-token",
      "Bearer static-token",
    ]);
  });
});
