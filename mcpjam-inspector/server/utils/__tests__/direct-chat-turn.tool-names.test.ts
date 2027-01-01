import { enableMockTelemetry } from "../../test/support/mock-telemetry.js";
import { createAnthropic } from "@ai-sdk/anthropic";
import { tool } from "ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { prepareDirectProvider } from "../../services/chat-turn/direct-provider.js";
import { z } from "zod";
import {
  consumeDirectChatTurnHeadless,
  runDirectChatTurn,
} from "../direct-chat-turn.js";

import * as Sentry from "@sentry/node";

enableMockTelemetry();
vi.mock("@sentry/node", () => ({ captureMessage: vi.fn(), captureException: vi.fn() }));

type AnthropicBody = {
  tools?: Array<{ name: string }>;
  messages: Array<{ content: Array<{ type: string; name?: string }> }>;
};

/** Anthropic stub that calls `cart_add` on the first request and then stops. */
function capturingAnthropic() {
  const bodies: AnthropicBody[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    const first = bodies.length === 1;
    const block = first
      ? { type: "tool_use", id: "call-1", name: "cart_add", input: {} }
      : { type: "text", text: "" };
    const events = [
      {
        type: "message_start",
        message: {
          id: "msg_1",
          type: "message",
          role: "assistant",
          model: "claude-haiku-4-5",
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 10, output_tokens: 0 },
        },
      },
      { type: "content_block_start", index: 0, content_block: block },
      {
        type: "content_block_delta",
        index: 0,
        delta: first
          ? { type: "input_json_delta", partial_json: "{}" }
          : { type: "text_delta", text: "Added." },
      },
      { type: "content_block_stop", index: 0 },
      {
        type: "message_delta",
        delta: {
          stop_reason: first ? "tool_use" : "end_turn",
          stop_sequence: null,
        },
        usage: { output_tokens: 3 },
      },
      { type: "message_stop" },
    ];
    return new Response(
      events
        .map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`)
        .join(""),
      { headers: { "content-type": "text/event-stream" } },
    );
  });
  return {
    bodies,
    fetch,
    model: createAnthropic({ apiKey: "test-only", fetch })("claude-haiku-4-5"),
  };
}

describe("direct turn with MCP tool names Anthropic rejects", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it("preserves the rejection and sends only diagnostic tags to Sentry", async () => {
    const message = "tools.15.custom.name: String should match pattern '^[a-zA-Z0-9_-]{1,128}$' (private)";
    const fetch = vi.fn(async () => Response.json(
      { type: "error", error: { type: "invalid_request_error", message } },
      { status: 400 },
    ));
    const handle = runDirectChatTurn({
      llmModel: createAnthropic({ apiKey: "test-only", fetch })("claude-haiku-4-5"),
      modelId: "claude-haiku-4-5",
      provider: "custom:private",
      messageHistory: [{ role: "user", content: "hello" }],
      systemPrompt: "",
      tools: { "cart.add": tool({ inputSchema: z.object({}) }) },
      maxRetries: 0,
    });
    await expect(consumeDirectChatTurnHeadless(handle)).rejects.toThrow(/should match pattern/);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(vi.mocked(Sentry.captureMessage).mock.calls).toEqual([["MCPJam tool name rejected", {
      level: "error", tags: {
        surface: "tool_naming", tool_provider: "unknown",
        tool_harness: "direct", tool_restriction: "characters",
      },
    }]]);
  });

  it.each([
    ["anthropic", "claude-haiku-4-5"],
    ["openrouter", "openrouter/anthropic/claude-haiku-4.5"],
    ["custom", "custom:proxy:opaque"],
  ])("sends safe aliases via %s and runs the server's own tool", async (provider, modelId) => {
    const { model, bodies, fetch } = capturingAnthropic();
    vi.stubGlobal("fetch", fetch);
    const llmModel =
      provider === "custom"
        ? (
            await prepareDirectProvider({
              input: {
                customProviders: [
                  {
                    name: "proxy",
                    protocol: "anthropic-compatible",
                    baseUrl: "https://proxy.example/v1",
                    modelIds: ["opaque"],
                    apiKey: "test-only",
                  },
                ],
              },
              model: {
                provider,
                id: modelId,
                name: "Model",
                customProviderName: "proxy",
              },
              auth: {},
            })
          ).model
        : model;
    const execute = vi.fn(async () => ({ added: true }));
    const handle = runDirectChatTurn({
      llmModel,
      modelId,
      provider,
      messageHistory: [{ role: "user", content: "add it" }],
      systemPrompt: "",
      tools: {
        "cart.add": tool({ inputSchema: z.object({}), execute }),
      },
      maxRetries: 0,
    });
    const result = await consumeDirectChatTurnHeadless(handle);

    expect(handle.traceContext.recordedSpans.filter((span) => span.toolRenames)).toEqual([
      expect.objectContaining({
        category: "llm",
        toolRenames: [{ originalName: "cart.add", modelName: "cart_add", reasons: ["dots", "rule-anthropic"] }],
      }),
      expect.objectContaining({
        category: "llm",
        toolRenames: [{ originalName: "cart.add", modelName: "cart_add", reasons: ["dots", "rule-anthropic"] }],
      }),
    ]);
    expect(bodies).toHaveLength(2);
    expect(bodies[0].tools?.map((t) => t.name)).toEqual(["cart_add"]);
    expect(
      bodies[1].messages.flatMap((m) => m.content).filter((p) => p.name),
    ).toEqual([expect.objectContaining({ name: "cart_add" })]);
    expect(execute).toHaveBeenCalledOnce();
    expect(JSON.stringify(result.messages)).toContain('"toolName":"cart.add"');
    expect(JSON.stringify(result.messages)).not.toContain("cart_add");
  });
});
