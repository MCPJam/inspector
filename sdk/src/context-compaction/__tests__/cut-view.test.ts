import { describe, expect, it } from "vitest";
import { assertSafeCompactionCut, findCompactionCut } from "../cut.js";
import {
  buildCompactedContextView,
  buildContextCompactionSummaryInput,
} from "../view.js";
import { contextCompactionFixtureMessages } from "./fixtures.js";
import type {
  ContextCompactionMessage,
  ContextCompactionRecord,
} from "../types.js";

const record: ContextCompactionRecord = {
  v: 1,
  summary: "The user compared options.",
  covers: 3,
  digest: "a".repeat(64),
};

describe("context compaction cuts and views", () => {
  it("cuts before the latest assistant tool call and preserves its complete group", () => {
    const cut = findCompactionCut(contextCompactionFixtureMessages, false);
    expect(cut).toBe(3);
    expect(contextCompactionFixtureMessages.slice(cut).map((message) => message.role)).toEqual([
      "assistant",
      "tool",
      "assistant",
      "user",
    ]);
  });

  it("leaves the previous turn's final answer out of the first-step summary", () => {
    expect(
      findCompactionCut(contextCompactionFixtureMessages, true)
    ).toBe(5);
  });

  it("rejects cuts that separate a tool call from its result", () => {
    const messages: ContextCompactionMessage[] = [
      { role: "user", content: "Find the source." },
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "call-1",
            toolName: "search",
            input: { query: "source" },
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-1",
            toolName: "search",
            output: "source result",
          },
        ],
      },
      { role: "assistant", content: "Here is the result." },
    ];
    const createSummary = (value: ContextCompactionRecord) => ({
      role: "user",
      content: value.summary,
    });

    expect(findCompactionCut(messages, false)).toBe(1);
    expect(() =>
      buildCompactedContextView(
        messages,
        { ...record, covers: 2 },
        createSummary,
      ),
    ).toThrow("cannot separate a tool call from its result");
    expect(() =>
      buildContextCompactionSummaryInput(
        messages,
        undefined,
        2,
        createSummary,
      ),
    ).toThrow("cannot separate a tool call from its result");
    expect(() =>
      buildContextCompactionSummaryInput(
        messages,
        { ...record, covers: 2 },
        3,
        createSummary,
      ),
    ).toThrow("cannot separate a tool call from its result");
    expect(
      buildContextCompactionSummaryInput(messages, undefined, 3, createSummary),
    ).toEqual(messages.slice(0, 3));
  });

  it("allows a cut after a provider-executed result inline in assistant content", () => {
    const messages: ContextCompactionMessage[] = [
      { role: "user", content: "Take a screenshot." },
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "call-inline",
            toolName: "screenshot",
            input: {},
            providerExecuted: true,
          },
          {
            type: "tool-result",
            toolCallId: "call-inline",
            toolName: "screenshot",
            output: "captured",
          },
        ],
      },
      { role: "assistant", content: "The screenshot is ready." },
      { role: "user", content: "Continue." },
    ];

    expect(() => assertSafeCompactionCut(messages, 2)).not.toThrow();
  });

  it("treats typed UI tool parts as cut barriers", () => {
    const messages: ContextCompactionMessage[] = [
      { role: "user", content: "Find the source." },
      {
        role: "assistant",
        parts: [
          {
            type: "tool-search",
            toolCallId: "call-1",
            state: "input-available",
          },
        ],
      },
      {
        role: "tool",
        content: [{ type: "tool-result", toolCallId: "call-1" }],
      },
      { role: "assistant", content: "Here is the result." },
    ];

    expect(findCompactionCut(messages, false)).toBe(1);
  });

  it("preserves the newest user message when it is inside the summarized prefix", () => {
    const messages = contextCompactionFixtureMessages.map(
      (message) => message
    );
    const wideRecord = { ...record, covers: messages.length };
    const view = buildCompactedContextView(
      messages,
      wideRecord,
      (value): ContextCompactionMessage => ({
        role: "user",
        content: value.summary,
      })
    );
    expect(view.map((message) => message.role)).toEqual(["user", "user"]);
    expect(view[1]).toBe(messages[messages.length - 1]);
  });

  it("summarizes the previous summary and only the newly covered suffix", () => {
    const messages = contextCompactionFixtureMessages;
    const previous = { ...record, covers: 2 };
    const input = buildContextCompactionSummaryInput(
      messages,
      previous,
      5,
      (value): ContextCompactionMessage => ({
        role: "user",
        content: `<summary>${value.summary}</summary>`,
      }),
    );

    expect(input).toEqual([
      { role: "user", content: `<summary>${previous.summary}</summary>` },
      ...messages.slice(2, 5),
    ]);
  });

  it("does not repeat the newest user message when it is outside the prefix", () => {
    const view = buildCompactedContextView(
      contextCompactionFixtureMessages,
      record,
      (value): ContextCompactionMessage => ({
        role: "user",
        content: value.summary,
      })
    );
    expect(view).toHaveLength(
      1 + contextCompactionFixtureMessages.length - record.covers,
    );
    expect(view[0].content).toBe("The user compared options.");
    expect(view[1]).toBe(
      contextCompactionFixtureMessages[record.covers],
    );
  });

  it("rejects a cut that cannot name a leading prefix", () => {
    expect(() =>
      buildCompactedContextView(
        contextCompactionFixtureMessages,
        { ...record, covers: 0 },
        (value): ContextCompactionMessage => ({
          role: "user",
          content: value.summary,
        })
      )
    ).toThrow("message prefix");
  });
});
