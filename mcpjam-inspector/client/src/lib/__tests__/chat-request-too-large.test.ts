import { describe, expect, it } from "vitest";
import type { UIMessage } from "ai";
import {
  DEFAULT_CHAT_REQUEST_LIMIT_BYTES,
  describeRequestBodyTooLarge,
  extractLimitBytesFromDetails,
  extractRejectedChatTurn,
  formatChatSizeLimit,
  isRequestBodyTooLargeError,
  REQUEST_BODY_TOO_LARGE_CODE,
} from "../chat-request-too-large";

function userMessage(id: string, text: string): UIMessage {
  return {
    id,
    role: "user",
    parts: [{ type: "text", text }],
  };
}

function assistantToolMessage(id: string, output: string): UIMessage {
  return {
    id,
    role: "assistant",
    parts: [
      {
        type: "dynamic-tool",
        toolName: "search_flights",
        toolCallId: `call-${id}`,
        state: "output-available",
        input: { origin: "SFO" },
        output,
      },
    ],
  };
}

describe("chat-request-too-large", () => {
  it("recognizes typed request_body_too_large and legacy body-limit messages", () => {
    expect(
      isRequestBodyTooLargeError({ code: REQUEST_BODY_TOO_LARGE_CODE }),
    ).toBe(true);
    expect(
      isRequestBodyTooLargeError({
        code: "VALIDATION_ERROR",
        message: "Request body exceeds 1MB limit",
      }),
    ).toBe(true);
    expect(
      isRequestBodyTooLargeError({
        message: "Chat request body exceeds 5MB limit",
      }),
    ).toBe(true);
    expect(
      isRequestBodyTooLargeError({
        code: "VALIDATION_ERROR",
        message: "Invalid server id",
      }),
    ).toBe(false);
  });

  it("extracts limitBytes from JSON details and falls back to 5MB", () => {
    expect(
      extractLimitBytesFromDetails(JSON.stringify({ limitBytes: 4 * 1024 * 1024 })),
    ).toBe(4 * 1024 * 1024);
    expect(extractLimitBytesFromDetails("not json")).toBe(
      DEFAULT_CHAT_REQUEST_LIMIT_BYTES,
    );
    expect(extractLimitBytesFromDetails(undefined)).toBe(
      DEFAULT_CHAT_REQUEST_LIMIT_BYTES,
    );
  });

  it("allows editing the last message when prior history fits under the cap", () => {
    const history: UIMessage[] = [
      userMessage("u1", "Hello"),
      assistantToolMessage("a1", "short output"),
    ];
    const oversizedPrompt = userMessage("u2", "x".repeat(200_000));

    const turn = extractRejectedChatTurn(
      [...history, oversizedPrompt],
      512 * 1024,
    );
    expect(turn).toEqual({
      canEditLastMessage: true,
      historyExceedsLimit: false,
      priorHistoryExceedsLimit: false,
      priorMessages: history,
      draftText: "x".repeat(200_000),
      rejectedMessageId: "u2",
    });
  });

  it("drops prepended MCP prompt/skill user messages along with the rejected turn", () => {
    const history: UIMessage[] = [
      userMessage("u1", "Hello"),
      assistantToolMessage("a1", "short output"),
    ];
    const prependedPrompt = userMessage("mcp-prompt-1", "x".repeat(150_000));
    const prependedSkill = userMessage("skill-context-1", "y".repeat(150_000));
    const finalPrompt = userMessage("u2", "Run this");

    const turn = extractRejectedChatTurn(
      [...history, prependedPrompt, prependedSkill, finalPrompt],
      512 * 1024,
    );
    expect(turn).toEqual({
      canEditLastMessage: true,
      historyExceedsLimit: false,
      priorHistoryExceedsLimit: false,
      priorMessages: history,
      draftText: "Run this",
      rejectedMessageId: "u2",
    });
  });

  it("preserves an earlier ordinary user prompt when two sends fail consecutively", () => {
    const earlierPrompt = userMessage("u1", "Earlier prompt");
    const latestPrompt = userMessage("u2", "Latest oversized prompt");

    const turn = extractRejectedChatTurn(
      [earlierPrompt, latestPrompt],
      512 * 1024,
    );
    expect(turn).toEqual({
      canEditLastMessage: true,
      historyExceedsLimit: false,
      priorHistoryExceedsLimit: false,
      priorMessages: [earlierPrompt],
      draftText: "Latest oversized prompt",
      rejectedMessageId: "u2",
    });
  });

  it("allows editing when history is within 64 KiB of the cap but still has room", () => {
    const history: UIMessage[] = [
      userMessage("u1", "Search flights"),
      assistantToolMessage("a1", "x".repeat(500_000)),
    ];
    const largePrompt = userMessage("u2", "y".repeat(40_000));

    const turn = extractRejectedChatTurn(
      [...history, largePrompt],
      512 * 1024,
    );
    expect(turn?.canEditLastMessage).toBe(true);
    expect(turn?.historyExceedsLimit).toBe(false);
  });

  it("flags history as exceeding the cap when prior tool results already fill it", () => {
    const history: UIMessage[] = [
      userMessage("u1", "Search flights"),
      assistantToolMessage("a1", "x".repeat(522_000)),
    ];
    const tinyFollowUp = userMessage("u2", "***");

    const turn = extractRejectedChatTurn(
      [...history, tinyFollowUp],
      512 * 1024,
    );
    expect(turn).toEqual({
      canEditLastMessage: false,
      historyExceedsLimit: true,
      priorHistoryExceedsLimit: true,
      priorMessages: history,
      draftText: "***",
      rejectedMessageId: "u2",
    });
  });

  it("flags history as exceeding the cap when tools already ran on the last user turn", () => {
    const messages: UIMessage[] = [
      userMessage("u1", "Run tool"),
      assistantToolMessage("a1", "done"),
    ];

    const turn = extractRejectedChatTurn(messages, DEFAULT_CHAT_REQUEST_LIMIT_BYTES);
    expect(turn?.canEditLastMessage).toBe(false);
    expect(turn?.historyExceedsLimit).toBe(true);
    expect(turn?.priorHistoryExceedsLimit).toBe(false);
  });

  it("formats chat size limits and includes the limit in DESIGN.md-compliant copy", () => {
    expect(formatChatSizeLimit(5 * 1024 * 1024)).toBe("5 MB");
    expect(formatChatSizeLimit(1024 * 1024)).toBe("1 MB");
    expect(formatChatSizeLimit(512 * 1024)).toBe("512 KB");
    expect(formatChatSizeLimit(undefined)).toBe("5 MB");

    const promptCaused = describeRequestBodyTooLarge({
      historyExceedsLimit: false,
      limitBytes: 5 * 1024 * 1024,
    });
    expect(promptCaused.title).toBe(
      "Couldn't send because the request is too large",
    );
    expect(promptCaused.oneLine).toContain("5 MB chat size limit");
    expect(promptCaused.oneLine).toContain("Shorten it");

    const historyCaused = describeRequestBodyTooLarge({
      historyExceedsLimit: true,
      limitBytes: 5 * 1024 * 1024,
    });
    expect(historyCaused.title).toBe(
      "Couldn't send because the request is too large",
    );
    expect(historyCaused.oneLine).toContain("5 MB chat size limit");
    expect(historyCaused.oneLine).toContain("Edit an earlier message");
  });
});
