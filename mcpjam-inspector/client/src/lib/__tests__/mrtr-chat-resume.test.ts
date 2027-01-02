import { describe, expect, it } from "vitest";
import type { UIMessage } from "@ai-sdk/react";
import {
  buildMrtrChatResumeBody,
  createInlineFormOutcomes,
  createMrtrResumeOutcomes,
  findSuspendedReadToolCallId,
  findUnresolvedMrtrToolCallId,
} from "../mrtr-chat-resume";

function assistant(parts: unknown[]): UIMessage {
  return { id: "m", role: "assistant", parts } as unknown as UIMessage;
}

describe("findSuspendedReadToolCallId", () => {
  const read = (
    toolCallId: string,
    server: string,
    uri: string,
    state = "input-available"
  ) => ({
    type: "tool-read_mcp_resource",
    toolCallId,
    state,
    input: { server, uri },
  });
  const round = {
    method: "resources/read" as const,
    operationLabel: "manual://setup",
    serverId: "srv-1",
    serverName: "Docs",
  };

  it("matches the read by its URI, not the newest open call", () => {
    const messages = [
      assistant([
        read("call-setup", "Docs", "manual://setup"),
        read("call-billing", "Docs", "manual://billing"),
      ]),
    ];
    expect(findSuspendedReadToolCallId(messages, round)).toBe("call-setup");
  });

  it.each(["Docs", "srv-1", "Docs (srv-1)"])(
    "tells two servers with the same URI apart (%s)",
    (server) => {
      const messages = [
        assistant([
          read("call-mine", server, "manual://setup"),
          read("call-other", "Wiki", "manual://setup"),
        ]),
      ];
      expect(findSuspendedReadToolCallId(messages, round)).toBe("call-mine");
    }
  );

  it("matches a URI longer than the round's capped label", () => {
    const uri = `manual://${"a".repeat(300)}`;
    const messages = [
      assistant([
        read("call-long", "Docs", uri),
        read("call-billing", "Docs", "manual://billing"),
      ]),
    ];
    expect(
      findSuspendedReadToolCallId(messages, {
        ...round,
        operationLabel: `${uri.slice(0, 256)}…`,
      })
    ).toBe("call-long");
  });

  it("finds nothing for an answered read, another URI or a tool call round", () => {
    const answered = [
      assistant([
        read("call-1", "Docs", "manual://setup", "output-available"),
        read("call-2", "Docs", "manual://billing"),
      ]),
    ];
    expect(findSuspendedReadToolCallId(answered, round)).toBeUndefined();
    expect(
      findSuspendedReadToolCallId(
        [assistant([read("call-1", "Docs", "manual://setup")])],
        { ...round, method: "tools/call" }
      )
    ).toBeUndefined();
  });

  it("leaves a round that names its call to that name", () => {
    const messages = [assistant([read("call-1", "Docs", "manual://setup")])];
    expect(
      findSuspendedReadToolCallId(messages, { ...round, toolCallId: "call-2" })
    ).toBeUndefined();
  });
});

describe("findUnresolvedMrtrToolCallId", () => {
  it("finds the open tool call a suspended round belongs to", () => {
    const messages = [
      assistant([
        {
          type: "tool-create_issue",
          toolCallId: "call-1",
          state: "input-available",
        },
      ]),
    ];
    expect(findUnresolvedMrtrToolCallId(messages, "create_issue")).toBe(
      "call-1"
    );
  });

  it("fills only the call the round names, while that call is open", () => {
    const read = (toolCallId: string, state = "input-available") => ({
      type: "tool-read_mcp_resource",
      toolCallId,
      state,
    });
    const find = (...parts: unknown[]) =>
      findUnresolvedMrtrToolCallId([assistant(parts)], "docs://page", "call-a");
    expect(find(read("call-a"), read("call-b"))).toBe("call-a");
    expect(find(read("call-a", "output-available"), read("call-b"))).toBeUndefined();
  });

  it("skips calls that already have output", () => {
    // A resolved call is not the slot the driven result belongs in.
    const messages = [
      assistant([
        {
          type: "tool-create_issue",
          toolCallId: "call-done",
          state: "output-available",
        },
        {
          type: "tool-create_issue",
          toolCallId: "call-open",
          state: "input-available",
        },
      ]),
    ];
    expect(findUnresolvedMrtrToolCallId(messages, "create_issue")).toBe(
      "call-open"
    );
  });

  it("prefers the call whose tool name matches the round's operation", () => {
    // A multi-call step can leave several slots open; only the matching one
    // belongs to this continuation.
    const messages = [
      assistant([
        {
          type: "tool-create_issue",
          toolCallId: "call-a",
          state: "input-available",
        },
        { type: "tool-search", toolCallId: "call-b", state: "input-available" },
      ]),
    ];
    expect(findUnresolvedMrtrToolCallId(messages, "create_issue")).toBe(
      "call-a"
    );
  });

  it("falls back to the newest open call when no name matches", () => {
    const messages = [
      assistant([
        { type: "tool-search", toolCallId: "call-a", state: "input-available" },
        {
          type: "dynamic-tool",
          toolName: "other",
          toolCallId: "call-b",
          state: "input-available",
        },
      ]),
    ];
    expect(findUnresolvedMrtrToolCallId(messages, "create_issue")).toBe(
      "call-b"
    );
  });

  it("returns undefined when the transcript has no open tool call", () => {
    // The caller must then withdraw rather than resume into nothing.
    const messages = [
      assistant([{ type: "text", text: "hi" }]),
      assistant([
        { type: "tool-x", toolCallId: "call-1", state: "output-error" },
      ]),
    ];
    expect(findUnresolvedMrtrToolCallId(messages)).toBeUndefined();
    expect(findUnresolvedMrtrToolCallId([])).toBeUndefined();
  });

  it("ignores user messages", () => {
    const messages = [
      {
        id: "u",
        role: "user",
        parts: [
          { type: "tool-x", toolCallId: "call-1", state: "input-available" },
        ],
      } as unknown as UIMessage,
    ];
    expect(findUnresolvedMrtrToolCallId(messages)).toBeUndefined();
  });
});

describe("buildMrtrChatResumeBody", () => {
  it("names the tool-call slot the driven result fills", () => {
    expect(
      buildMrtrChatResumeBody({
        toolCallId: "call-1",
        serverId: "srv-1",
        continuationId: "cont-1",
        round: 2,
        responses: { branch: { action: "decline" } },
      })
    ).toEqual({
      mrtrResume: {
        toolCallId: "call-1",
        serverId: "srv-1",
        continuationId: "cont-1",
        round: 2,
        responses: { branch: { action: "decline" } },
      },
    });
  });
});

describe("createMrtrResumeOutcomes", () => {
  it("fails a completed round whose call returned an MCP error result", async () => {
    const outcomes = createMrtrResumeOutcomes();
    const failed = outcomes.track("call-1", () => new Promise<void>(() => {}));
    outcomes.settle("call-1", { outcome: "completed", toolError: true });
    await expect(failed).resolves.toBeInstanceOf(Error);
    const applied = outcomes.track("call-1", () => new Promise<void>(() => {}));
    outcomes.settle("call-1", { outcome: "completed" });
    await expect(applied).resolves.toBeUndefined();
  });

  it("leaves the next round on the same tool call pending when the earlier turn ends", async () => {
    const outcomes = createMrtrResumeOutcomes();
    let endFirst!: () => void;
    const first = outcomes.track(
      "call-1",
      () => new Promise<void>((resolve) => (endFirst = resolve)),
    );
    outcomes.settle("call-1");
    await expect(first).resolves.toBeUndefined();

    let next = "pending";
    const second = outcomes.track("call-1", () => new Promise<void>(() => {}));
    void second.then(() => (next = "settled"));
    endFirst();
    await Promise.resolve();
    await Promise.resolve();
    expect(next).toBe("pending");

    outcomes.settle("call-1");
    await expect(second).resolves.toBeUndefined();
  });

  it("credits each turn's end to its own round", async () => {
    const outcomes = createMrtrResumeOutcomes();
    let endFirst!: () => void;
    const first = outcomes.track(
      "call-1",
      () => new Promise<void>((resolve) => (endFirst = resolve)),
    );
    let endSecond!: () => void;
    const second = outcomes.track(
      "call-1",
      () => new Promise<void>((resolve) => (endSecond = resolve)),
    );
    outcomes.finish(true);
    endFirst();
    await expect(first).resolves.toMatchObject({ name: "AbortError" });

    outcomes.finish(false);
    endSecond();
    await expect(second).resolves.toMatchObject({ code: "refused" });
  });

  it("withdraws an aborted turn and refuses one that ends without applying", async () => {
    const outcomes = createMrtrResumeOutcomes();
    const stopped = outcomes.track("call-1", async () => outcomes.finish(true));
    await expect(stopped).resolves.toMatchObject({ name: "AbortError" });
    const skipped = outcomes.track("call-1", async () =>
      outcomes.finish(false),
    );
    await expect(skipped).resolves.toMatchObject({ code: "refused" });
  });
});

describe("createInlineFormOutcomes", () => {
  const call = (state: string, extra: Record<string, unknown> = {}) =>
    ({
      id: "assistant",
      role: "assistant",
      parts: [{ type: "tool-create_part", toolCallId: "call-1", state, ...extra }],
    }) as never;

  it("waits only for an open tool call", () => {
    const outcomes = createInlineFormOutcomes();
    expect(outcomes.track("call-1", [call("output-available")])).toBeUndefined();
    expect(outcomes.track("call-2", [call("input-available")])).toBeUndefined();
    expect(outcomes.track("call-1", [call("input-available")])).toBeDefined();
  });

  it("keeps a coded tool error and fails on the turn's error", async () => {
    const outcomes = createInlineFormOutcomes();
    const errored = outcomes.track("call-1", [call("input-available")]);
    outcomes.observe([
      call("output-error", { errorText: "CONTINUATION_DENIED" }),
    ]);
    await expect(errored).resolves.toMatchObject({
      code: "CONTINUATION_DENIED",
    });
    const refused = outcomes.track("call-1", [call("input-available")]);
    outcomes.observe([
      call("output-available", {
        output: {
          isError: true,
          content: [{ type: "text", text: "PLUGIN_TOOL_FAILED" }],
        },
      }),
    ]);
    await expect(refused).resolves.toMatchObject({
      code: "PLUGIN_TOOL_FAILED",
    });
    const failed = outcomes.track("call-1", [call("input-available")]);
    const stream = new Error("fetch failed");
    outcomes.fail(stream);
    await expect(failed).resolves.toBe(stream);
  });

  it("withdraws an answer on a stopped turn and applies one in its final message", async () => {
    const outcomes = createInlineFormOutcomes();
    const stopped = outcomes.track("call-1", [call("input-available")]);
    outcomes.finish(true, call("input-available"));
    await expect(stopped).resolves.toMatchObject({ name: "AbortError" });
    const applied = outcomes.track("call-1", [call("input-available")]);
    outcomes.finish(false, call("output-available"));
    await expect(applied).resolves.toBeUndefined();
  });
});
