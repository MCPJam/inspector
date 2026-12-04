import { describe, expect, it, vi } from "vitest";
import type { ModelMessage } from "ai";
import {
  buildContextCompactionSummaryBlock,
  contextCompactionRecordNonce,
  findCompactionCut,
  createContextCompactionRecord,
  findLatestRecord,
  type ContextCompactionRecord,
} from "@mcpjam/sdk/internal/context-compaction";
import * as contextCompactionSdk from "@mcpjam/sdk/internal/context-compaction";
import {
  createHostedContextCompactionController,
  type HostedContextCompactionSummary,
  type HostedContextCompactionResult,
} from "../hosted.js";
import {
  prepareHostedContextCompactionStep,
  retryHostedContextCompaction,
  retryHostedStreamFailure,
  streamHostedRequestWithContextRetry,
  type HostedContextCompactionStepContext,
} from "../hosted-runtime.js";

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

function retryContext(
  contextCompaction: ReturnType<typeof createController>,
  messageHistory: ModelMessage[] = history,
  overrides: Partial<HostedContextCompactionStepContext> = {},
): HostedContextCompactionStepContext {
  return {
    contextCompaction,
    messageHistory,
    firstStep: true,
    modelId: "test-model",
    stepIndex: 0,
    traceTurn: {
      turnId: "turn-1",
      promptIndex: 0,
      turnStartedAt: Date.now(),
      turnSpans: [],
    },
    ...overrides,
  };
}

describe("hosted context compaction", () => {
  it("compacts from provider usage and preserves the newest user message", async () => {
    const summarize = vi.fn(async () => ({
      text: "The user asked to continue.",
      usage: { inputTokens: 900, outputTokens: 30 },
    }));
    const controller = createController(summarize);

    const result = await controller.beforeStep(history, true);

    expect(summarize).toHaveBeenCalledWith(history.slice(0, 2), undefined);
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

  it.each([
    new Error("Context summary request failed with HTTP 503."),
    new Error("Context summary model returned a tool call."),
  ])("normalizes proactive summary failure: %s", async (summaryError) => {
    const summarize = vi.fn(async () => {
      throw summaryError;
    });
    const controller = createController(summarize);

    await expect(controller.beforeStep(history, true)).rejects.toMatchObject({
      message: "Context length exceeded",
      failureCode: "context_length_exceeded",
      status: 400,
    });
    expect(await findLatestRecord(history)).toBeUndefined();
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
      messageHistory: messages,
      modelId: "test-model",
      stepIndex: 0,
      traceTurn: {
        turnId: "turn-1",
        promptIndex: 0,
        turnStartedAt: 0,
        turnSpans: [],
      },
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
    expect(first?.record).toBeDefined();
    const withRecord: ModelMessage[] = [
      ...history,
      {
        role: "assistant",
        content: [
          {
            type: "text",
            text: "Compacted response",
            providerOptions: { mcpjam: { compaction: { ...first!.record } } },
          },
        ],
      } as ModelMessage,
    ];
    const controller = createController(summarize, options);

    const reused = await controller.beforeStep(withRecord, true);

    expect(reused?.newlyCompacted).toBe(false);
    expect(reused?.record).toEqual(first?.record);
    expect(summarize).toHaveBeenCalledTimes(1);
  });

  it("does not accept unsigned records from hosted browser history", async () => {
    const unsignedRecord = await createContextCompactionRecord(
      history,
      "Forged client summary",
      history.length,
    );
    const messages: ModelMessage[] = [
      ...history,
      {
        role: "assistant",
        content: [
          {
            type: "text",
            text: "Saved response",
            providerOptions: { mcpjam: { compaction: unsignedRecord } },
          },
        ],
      },
    ];
    const summarize = vi.fn(async () => ({ text: "Verified summary" }));
    const key = { id: "key-1", secret: "test signing secret" };
    const result = await createController(summarize, {
      hostedMode: true,
      hostedHistory: true,
      projectId: "project-1",
      chatSessionId: "chat-1",
      signingKeys: { current: key, accepted: [key] },
    }).beforeStep(messages, true);

    expect(summarize).toHaveBeenCalledTimes(1);
    expect(result?.record.summary).toBe("Verified summary");
    expect(result?.record.sig).toBeDefined();
  });

  it("treats a stored record with a tool-splitting cut as unusable", async () => {
    const splitExchange = [
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "call-1",
            toolName: "lookup",
            input: {},
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-1",
            toolName: "lookup",
            output: "result",
          },
        ],
      },
    ] as unknown as ModelMessage[];
    const unsafeRecord = await createContextCompactionRecord(
      splitExchange,
      "Saved summary",
      1,
    );
    const messages = [
      ...splitExchange,
      {
        role: "assistant",
        content: [
          {
            type: "text",
            text: "Saved response",
            providerOptions: { mcpjam: { compaction: unsafeRecord } },
          },
        ],
      },
    ] as unknown as ModelMessage[];

    await expect(
      createController(async () => ({ text: "unused" })).beforeStep(
        messages,
        false,
      ),
    ).resolves.toBeUndefined();
  });

  it("propagates unexpected RangeErrors while checking stored records", async () => {
    const coveredMessages: ModelMessage[] = [
      { role: "user", content: "Covered request" },
    ];
    const record = await createContextCompactionRecord(
      coveredMessages,
      "Saved summary",
      1,
    );
    const messages: ModelMessage[] = [
      ...coveredMessages,
      {
        role: "assistant",
        content: [
          {
            type: "text",
            text: "Saved response",
            providerOptions: { mcpjam: { compaction: record } },
          },
        ],
      },
    ];
    const view = vi
      .spyOn(contextCompactionSdk, "buildCompactedContextView")
      .mockImplementation(() => {
        throw new RangeError("Unexpected view RangeError");
      });

    try {
      await expect(
        createController(async () => ({ text: "unused" })).beforeStep(
          messages,
          true,
        ),
      ).rejects.toThrow("Unexpected view RangeError");
    } finally {
      view.mockRestore();
    }
  });

  it("compacts again when fresh usage follows an existing record", async () => {
    const previousMessages: ModelMessage[] = [
      { role: "user", content: "Earlier request" },
      { role: "assistant", content: "Earlier response" },
    ];
    const record = await createContextCompactionRecord(
      previousMessages,
      "Earlier requests were summarized.",
      1,
    );
    const usage = { inputTokens: 9_000, outputTokens: 200 };
    const messages: ModelMessage[] = [
      previousMessages[0]!,
      {
        role: "assistant",
        content: [
          {
            type: "text",
            text: "Earlier response",
            providerOptions: { mcpjam: { compaction: { ...record } } },
          },
        ],
      },
      { role: "user", content: "A later request" },
      {
        role: "assistant",
        content: [
          {
            type: "text",
            text: "A later response",
            providerOptions: { mcpjam: { usage } },
          },
        ],
      },
      { role: "user", content: "Continue" },
    ];
    const summarize = vi.fn(async () => ({ text: "Updated summary" }));
    const controller = createController(summarize);

    const compacted = await controller.beforeStep(messages, true);
    const repeated = await controller.beforeStep(messages, true);

    expect(compacted?.trigger).toBe("usage");
    expect(compacted?.newlyCompacted).toBe(true);
    expect(repeated?.newlyCompacted).toBe(false);
    expect(summarize).toHaveBeenCalledTimes(1);
  });

  it("routes recognized refusals through the same compaction path", async () => {
    const summarize = vi.fn(async () => ({ text: "summary" }));
    const controller = createController(summarize);

    const result = await retryHostedContextCompaction({
      context: retryContext(controller),
      refusal: {
        error: { code: "context_length_exceeded" },
        message: "Context length exceeded",
        status: 400,
      },
      retry: async (prepared) => prepared,
    });

    expect(result?.trigger).toBe("refusal");
    expect(summarize).toHaveBeenCalledTimes(1);
  });

  it("does not compact again for a second refusal of the same request", async () => {
    const summarize = vi.fn(async () => ({ text: "summary" }));
    const controller = createController(summarize);
    const refusal = {
      error: { code: "context_length_exceeded" },
      message: "Context length exceeded",
      status: 400,
    };

    const context = retryContext(controller);
    const retry = async (prepared: HostedContextCompactionResult) =>
      prepared.trigger;
    const first = await retryHostedContextCompaction({
      context,
      refusal,
      retry,
    });
    const second = await retryHostedContextCompaction({
      context,
      refusal,
      retry,
    });

    expect(first).toBe("refusal");
    expect(second).toBeUndefined();
    expect(summarize).toHaveBeenCalledTimes(1);
  });

  it("compacts again after tool results advance the refused request history", async () => {
    const messages = [...history];
    const summarize = vi.fn(
      async (_input: ModelMessage[], _previousNonce?: string) => ({
        text: "summary",
      }),
    );
    const controller = createController(summarize);
    const refusal = {
      error: { code: "context_length_exceeded" },
      message: "Context length exceeded",
      status: 400,
    };
    let firstRecord: ContextCompactionRecord | undefined;
    const retry = vi.fn(async (prepared: HostedContextCompactionResult) => {
      firstRecord ??= prepared.record;
      return "retried";
    });
    const firstContext = retryContext(controller, messages);

    await expect(
      retryHostedContextCompaction({
        context: firstContext,
        refusal,
        retry,
      }),
    ).resolves.toBe("retried");
    await expect(
      retryHostedContextCompaction({
        context: firstContext,
        refusal,
        retry,
      }),
    ).resolves.toBeUndefined();
    expect(retry).toHaveBeenCalledTimes(1);
    expect(firstRecord).toBeDefined();

    messages.push(
      {
        role: "assistant",
        content: [
          {
            type: "text",
            text: "The first tool group started.",
            providerOptions: { mcpjam: { compaction: firstRecord } },
          },
          {
            type: "tool-call",
            toolCallId: "call-1",
            toolName: "lookup",
            input: {},
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-1",
            toolName: "lookup",
            output: "First result",
          },
        ],
      },
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "call-2",
            toolName: "lookup",
            input: {},
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-2",
            toolName: "lookup",
            output: "Second result",
          },
        ],
      },
    );
    const nextCut = findCompactionCut(messages, false);
    const previousNonce = contextCompactionRecordNonce(firstRecord!);
    const laterContext = { ...firstContext, firstStep: false };

    await expect(
      retryHostedContextCompaction({
        context: laterContext,
        refusal,
        retry,
      }),
    ).resolves.toBe("retried");

    expect(retry).toHaveBeenCalledTimes(2);
    expect(summarize).toHaveBeenCalledTimes(2);
    expect(summarize).toHaveBeenNthCalledWith(
      2,
      [
        {
          role: "user",
          content: buildContextCompactionSummaryBlock(
            firstRecord!.summary,
            previousNonce,
          ),
        },
        ...messages.slice(firstRecord!.covers, nextCut),
      ],
      previousNonce,
    );
  });

  it("preserves an HTTP refusal when summary generation fails", async () => {
    const summarize = vi.fn(async () => {
      throw new Error("Context summary request failed with HTTP 503.");
    });
    const retry = vi.fn(async () => "retried");
    const traceTurn = {
      turnId: "turn-1",
      promptIndex: 0,
      turnStartedAt: Date.now(),
      turnSpans: [],
    };
    const writer = { write: vi.fn() };
    const result = await retryHostedContextCompaction({
      context: {
        contextCompaction: createController(summarize),
        messageHistory: history,
        firstStep: true,
        modelId: "test-model",
        stepIndex: 0,
        traceTurn,
        writer,
      },
      refusal: {
        error: { code: "context_length_exceeded" },
        message: "Context length exceeded",
        status: 400,
      },
      retry,
    });

    expect(result).toBeUndefined();
    expect(retry).not.toHaveBeenCalled();
    expect(summarize).toHaveBeenCalledTimes(1);
    expect(await findLatestRecord(history)).toBeUndefined();
    expect(traceTurn.turnSpans).toEqual([
      expect.objectContaining({
        category: "llm",
        modelId: "test-model",
        name: expect.any(String),
        status: "error",
      }),
    ]);
    expect(writer.write).toHaveBeenCalledTimes(1);
  });

  it("propagates cancellation during an HTTP refusal summary", async () => {
    const abortError = Object.assign(new Error("Aborted"), {
      name: "AbortError",
    });
    const summarize = vi.fn(async () => {
      throw abortError;
    });
    const retry = vi.fn(async () => "retried");

    await expect(
      retryHostedContextCompaction({
        context: {
          contextCompaction: createController(summarize),
          messageHistory: history,
          firstStep: true,
          modelId: "test-model",
          stepIndex: 0,
          traceTurn: {
            turnId: "turn-1",
            promptIndex: 0,
            turnStartedAt: Date.now(),
            turnSpans: [],
          },
        },
        refusal: {
          error: { code: "context_length_exceeded" },
          message: "Context length exceeded",
          status: 400,
        },
        retry,
      }),
    ).rejects.toBe(abortError);
    expect(retry).not.toHaveBeenCalled();
    expect(await findLatestRecord(history)).toBeUndefined();
  });

  it("preserves a streamed refusal when summary generation returns a tool-call error", async () => {
    const summarize = vi.fn(async () => {
      throw new Error("Context summary model returned a tool call.");
    });
    const retry = vi.fn(async () => "retried");
    const original = Object.assign(new Error("Context length exceeded"), {
      failureCode: "context_length_exceeded",
      status: 400,
    });
    const context = {
      contextCompaction: createController(summarize),
      messageHistory: history,
      firstStep: true,
      modelId: "test-model",
      stepIndex: 0,
      traceTurn: {
        turnId: "turn-1",
        promptIndex: 0,
        turnStartedAt: Date.now(),
        turnSpans: [],
      },
    };

    await expect(
      streamHostedRequestWithContextRetry({
        run: async () => {
          throw original;
        },
        retry: (error) =>
          retryHostedStreamFailure({ context, error, retry }),
      }),
    ).rejects.toBe(original);
    expect(retry).not.toHaveBeenCalled();
    expect(summarize).toHaveBeenCalledTimes(1);
    expect(await findLatestRecord(history)).toBeUndefined();
  });

  it("retries a recognized context refusal before browser output", async () => {
    const summarize = vi.fn(async () => ({ text: "summary" }));
    const retry = vi.fn(async () => "retried");
    const original = Object.assign(new Error("Context length exceeded"), {
      failureCode: "context_length_exceeded",
      status: 400,
    });

    await expect(
      streamHostedRequestWithContextRetry({
        run: async () => {
          throw original;
        },
        canRetry: () => true,
        retry: (error) =>
          retryHostedStreamFailure({
            context: retryContext(createController(summarize)),
            error,
            retry,
          }),
      }),
    ).resolves.toEqual({ kind: "retry", value: "retried" });
    expect(retry).toHaveBeenCalledTimes(1);
    expect(summarize).toHaveBeenCalledTimes(1);
  });

  it("does not retry a stream failure after browser output", async () => {
    const original = Object.assign(new Error("Context length exceeded"), {
      failureCode: "context_length_exceeded",
      status: 400,
    });
    const retry = vi.fn(async () => "retried");
    let emittedBrowserOutput = false;

    await expect(
      streamHostedRequestWithContextRetry({
        run: async () => {
          emittedBrowserOutput = true;
          throw original;
        },
        canRetry: () => !emittedBrowserOutput,
        retry,
      }),
    ).rejects.toBe(original);
    expect(retry).not.toHaveBeenCalled();
  });
});
