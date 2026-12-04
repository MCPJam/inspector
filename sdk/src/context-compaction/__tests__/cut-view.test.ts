import { describe, expect, it } from "vitest";
import { findCompactionCut } from "../cut.js";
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
  covers: 4,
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
    expect(view).toHaveLength(1 + contextCompactionFixtureMessages.length - 4);
    expect(view[0].content).toBe("The user compared options.");
    expect(view[1]).toBe(contextCompactionFixtureMessages[4]);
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
