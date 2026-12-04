import { describe, expect, it, vi } from "vitest";
import type { ModelMessage } from "ai";
import { createContextCompactionRecord } from "@mcpjam/sdk/internal/context-compaction";
import {
  createHostedContextCompactionController,
  type HostedContextCompactionSummary,
} from "../hosted.js";
import { prepareHostedContextCompactionStep } from "../hosted-runtime.js";

const history: ModelMessage[] = [
  { role: "user", content: "Earlier request" },
  { role: "assistant", content: "Earlier reply" },
  {
    role: "assistant",
    content: [
      {
        type: "text",
        text: "Latest reply",
        providerOptions: {
          mcpjam: { usage: { inputTokens: 9_000, outputTokens: 200 } },
        },
      },
    ],
  },
  { role: "user", content: "Continue" },
];

function createController(
  summarize: (messages: ModelMessage[]) => Promise<HostedContextCompactionSummary>,
  overrides: Partial<Parameters<typeof createHostedContextCompactionController>[0]> = {},
) {
  return createHostedContextCompactionController({
    settings: { enabled: true, threshold: 0.85 },
    contextWindowTokens: 10_000,
    summarize,
    ...overrides,
  });
}

describe("hosted context compaction", () => {
  it("compacts from provider usage and preserves the newest user message", async () => {
    const summarize = vi.fn(async () => ({
      text: "The user asked to continue.",
      usage: { inputTokens: 900, outputTokens: 30 },
    }));
    const controller = createController(summarize);

    const result = await controller.beforeStep(history, true);

    expect(summarize).toHaveBeenCalledWith(history.slice(0, 2));
    expect(result?.trigger).toBe("usage");
    expect(result?.newlyCompacted).toBe(true);
    expect(result?.inputTokensBefore).toBe(9_200);
    expect(result?.summaryTokens).toBe(30);
    expect(result?.messages[0]?.role).toBe("user");
    expect(result?.messages[0]?.content).toContain(
      "<mcpjam-context-summary",
    );
    expect(result?.messages.at(-1)).toEqual(history.at(-1));
  });

  it("does not summarize sponsored or guest turns", async () => {
    const summarize = vi.fn(async () => ({ text: "summary" }));

    await createController(summarize, { isGuest: true }).beforeStep(history, true);
    await createController(summarize, { sponsored: true }).beforeStep(history, true);

    expect(summarize).not.toHaveBeenCalled();
  });

  it("strips compaction metadata from the request copy when no compaction triggers", async () => {
    const record = await createContextCompactionRecord(
      [{ role: "user", content: "Earlier request" }],
      "Earlier requests were summarized.",
      1,
    );
    const usage = { inputTokens: 9_000, outputTokens: 200 };
    const messages: ModelMessage[] = [
      { role: "user", content: "Continue" },
      {
        role: "assistant",
        content: [
          {
            type: "text",
            text: "Earlier reply",
            providerOptions: {
              mcpjam: { compaction: record, usage, retained: true },
            },
          },
        ],
      },
    ];

    const prepared = await prepareHostedContextCompactionStep({
      context: {
        messageHistory: messages,
        modelId: "test-model",
        stepIndex: 0,
        traceTurn: {
          turnId: "turn-1",
          promptIndex: 0,
          turnStartedAt: 0,
          turnSpans: [],
        },
      },
      emit: vi.fn(),
    });

    expect(prepared.result).toBeUndefined();
    expect(prepared.messages[1]).toMatchObject({
      content: [
        { providerOptions: { mcpjam: { retained: true } } },
      ],
    });
    expect(messages[1]).toMatchObject({
      content: [
        { providerOptions: { mcpjam: { compaction: record, usage } } },
      ],
    });
  });

  it("reuses an existing record without another summary call", async () => {
    const key = { id: "key-1", secret: "test signing secret" };
    const summarize = vi.fn(async () => ({ text: "The user asked to continue." }));
    const options = {
      hostedMode: true,
      hostedHistory: true,
      projectId: "project-1",
      chatSessionId: "chat-1",
      signingKeys: { current: key, accepted: [key] },
    };
    const first = await createController(summarize, options).beforeStep(history, true);
    const signedMessage = {
      ...history[1],
      content: [
        {
          type: "text",
          text: "Earlier reply",
          providerOptions: { mcpjam: { compaction: first?.record } },
        },
      ],
    } as ModelMessage;
    const withRecord = [history[0]!, signedMessage, ...history.slice(2)];
    const controller = createController(summarize, options);

    const reused = await controller.beforeStep(withRecord, true);

    expect(reused?.newlyCompacted).toBe(false);
    expect(reused?.record).toEqual(first?.record);
    expect(summarize).toHaveBeenCalledTimes(1);
  });

  it("routes recognized refusals through the same compaction path", async () => {
    const summarize = vi.fn(async () => ({ text: "summary" }));
    const controller = createController(summarize);

    const result = await controller.onRefusal(history, true, {
      error: { code: "context_length_exceeded" },
      message: "Context length exceeded",
      status: 400,
    });

    expect(result?.trigger).toBe("refusal");
    expect(summarize).toHaveBeenCalledTimes(1);
  });
});
