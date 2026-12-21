/**
 * The spans a web turn persists, and what each one lets a reader trust.
 */
import { describe, expect, it } from "vitest";
import { webLedgerIncomplete } from "@/shared/eval-tool-call-projection";
import type { TurnCall } from "../turn-calls";
import {
  matchWebToolCalls,
  webCallErrorText,
  webTurnMessages,
  webTurnSpans,
  withTurnCalls,
  type WebToolCall,
} from "../web-client-trace";

const call = (state: WebToolCall["state"], ledgerEntryId: string): WebToolCall => ({
  toolName: "echo",
  match: "tool-use-id",
  toolUseId: `toolu_${ledgerEntryId}`,
  ledgerEntryId,
  serverId: "orders",
  state,
  forwardedAt: "2026-11-20T08:00:01.000Z",
  ...(state === "forwarded" ? {} : { settledAt: "2026-11-20T08:00:02.000Z" }),
});

const turn = (calls: WebToolCall[], over: { turnId?: string; failed?: boolean; unread?: boolean } = {}) =>
  webTurnSpans({
    calls,
    turnId: over.turnId ?? "turn-1",
    startedAt: Date.parse("2026-11-20T08:00:00.000Z"),
    endedAt: Date.parse("2026-11-20T08:00:05.000Z"),
    promptIndex: 0,
    modelId: "anthropic/claude-sonnet-4.5",
    ...(over.failed ? { failed: true } : {}),
    ...(over.unread ? { unread: true } : {}),
  });

const narrated: WebToolCall = { toolName: "echo", match: "narration-only" };
const saved = { conversationId: "c-1", url: "https://vendor.example/c/c-1", replyText: "done", toolCalls: [] };

describe("webTurnSpans", () => {
  it("calls the whole turn's evidence incomplete while any call has no recorded outcome", () => {
    const tools = turn([call("forwarded", "open"), call("result", "done"), narrated]).filter(
      (span) => span.category === "tool",
    );
    // A call the wire never showed may not have been seen yet, so the
    // narration-only one is no claim that it never happened.
    expect(tools.map((span) => [span.evidenceRequestId, span.wireCorroborated, span.evidenceStatus])).toEqual([
      ["open", true, "incomplete"],
      ["done", true, "incomplete"],
      [undefined, false, "incomplete"],
    ]);
  });

  it("calls a settled turn's evidence complete, narration-only calls included", () => {
    const tools = turn([call("result", "done"), narrated]).filter((span) => span.category === "tool");
    expect(tools.map((span) => [span.wireCorroborated, span.evidenceStatus])).toEqual([
      [true, "complete"],
      [false, "complete"],
    ]);
  });

  it("calls the evidence incomplete when the turn's ledger could not be read, even for calls the channel saw", () => {
    const channelOnly: WebToolCall = { toolName: "echo", match: "wire-only", ledgerEntryId: "chan-1" };
    const status = (unread: boolean) =>
      turn([channelOnly, narrated], { unread })
        .filter((span) => span.category === "tool")
        .map((span) => span.evidenceStatus);
    expect(status(false)).toEqual(["complete", "complete"]);
    expect(status(true)).toEqual(["incomplete", "incomplete"]);
  });

  it("names a call with no id of its own within its turn, in the spans and the transcript", () => {
    const ids = (turnId: string) => [
      turn([narrated], { turnId }).find((span) => span.category === "tool")?.toolCallId,
      (webTurnMessages(saved, [narrated], turnId)[0]!.content as Array<{ toolCallId?: string }>)[0]!.toolCallId,
    ];
    expect(ids("turn-1")).toEqual(["web-call-turn-1-0", "web-call-turn-1-0"]);
    expect(ids("turn-2")).toEqual(["web-call-turn-2-0", "web-call-turn-2-0"]);
  });

  it("reads a call from another replica, which has no ledger state, as failed by its answer", () => {
    const remote = (isError: boolean): WebToolCall => ({
      toolName: "echo",
      match: "wire-only",
      ledgerEntryId: isError ? "failed" : "worked",
      outcome: { isError, at: 1, ...(isError ? { error: { message: "no" } } : { result: {} }) },
    });
    const tools = turn([remote(true), remote(false)]).filter((span) => span.category === "tool");
    expect(tools.map((span) => span.status)).toEqual(["error", "ok"]);
  });

  it("puts a stopped turn's calls on an errored step", () => {
    const spans = turn([call("result", "done")], { failed: true });
    expect(spans.map((span) => [span.category, span.status])).toEqual([
      ["step", "error"],
      ["tool", "ok"],
    ]);
  });
});

describe("a client tool's span", () => {
  it("is a point at the time the vendor saved for it, not a bar across the turn", () => {
    const calls = matchWebToolCalls({
      wire: [],
      conversation: [{ toolName: "ToolSearch", toolUseId: "toolu_01", clientTool: true, at: "2026-11-20T08:00:01.500Z" }],
      serverOfConnector: () => undefined,
    });
    expect(calls[0]).toMatchObject({ match: "client-tool", at: "2026-11-20T08:00:01.500Z" });
    const [span] = turn(calls).filter((each) => each.category === "tool");
    expect(span).toMatchObject({ toolName: "ToolSearch", startMs: 1_500, endMs: 1_500 });
  });

  it("sits at the turn's start when the vendor saved no time, and never past its end", () => {
    const untimed = turn([{ toolName: "ToolSearch", match: "client-tool" }]).find((each) => each.category === "tool");
    expect(untimed).toMatchObject({ startMs: 0, endMs: 0 });
    const late = turn([{ toolName: "ToolSearch", match: "client-tool", at: "2026-11-20T08:01:00.000Z" }]).find(
      (each) => each.category === "tool",
    );
    expect(late).toMatchObject({ startMs: 5_000, endMs: 5_000 });
  });
});

describe("matchWebToolCalls", () => {
  it("labels the client's own tools and never pairs one with a call MCPJam forwarded", () => {
    const calls = matchWebToolCalls({
      wire: [
        {
          id: "entry-1",
          connectorId: "conn-1",
          toolName: "ToolSearch",
          state: "result",
          forwardedAt: "2026-11-30T08:00:02.000Z",
        },
      ],
      conversation: [
        { toolName: "ToolSearch", toolUseId: "toolu_01", clientTool: true },
        { toolName: "ToolSearch" },
      ],
      serverOfConnector: () => "excalidraw",
    });
    expect(calls.map((found) => [found.toolName, found.match, found.ledgerEntryId])).toEqual([
      ["ToolSearch", "time-only", "entry-1"],
      ["ToolSearch", "client-tool", undefined],
    ]);
    const spans = turn(calls).filter((span) => span.category === "tool");
    expect(spans.map((span) => [span.toolOrigin, span.wireCorroborated])).toEqual([
      ["mcp", true],
      ["native", false],
    ]);
    const parts = webTurnMessages(saved, calls, "turn-1")[0]!.content as Array<{
      providerOptions?: { mcpjam?: { webClientMatch?: string } };
    }>;
    expect(parts[1]?.providerOptions?.mcpjam?.webClientMatch).toBe("client-tool");
  });

  it("gives a refused call that carries no id the id its refusal was recorded under", () => {
    const calls = matchWebToolCalls({
      wire: [],
      conversation: [{ toolName: "echo" }, { toolName: "echo" }, { toolName: "list", toolUseId: "toolu_1" }],
      serverOfConnector: () => undefined,
      blocked: [
        { toolName: "echo", toolCallId: "web-blocked-1" },
        { toolName: "list", toolCallId: "toolu_1" },
      ],
    });
    // One refusal names one call; a call with the vendor's own id keeps it.
    expect(calls.map((found) => [found.toolName, found.policyBlockId, found.toolUseId])).toEqual([
      ["echo", "web-blocked-1", undefined],
      ["echo", undefined, undefined],
      ["list", undefined, "toolu_1"],
    ]);
    const ids = (webTurnMessages(saved, calls, "turn-1")[0]!.content as Array<{ toolCallId?: string }>)
      .map((part) => part.toolCallId)
      .slice(0, 3);
    expect(ids).toEqual(["web-blocked-1", "web-call-turn-1-1", "toolu_1"]);
  });
});

describe("a failed call's words", () => {
  const denied = { isError: true, result: { isError: true, content: [{ type: "text", text: "Permission denied" }] }, at: 1 };

  it("are the server's: its error message first, then the text a failed tool returned", () => {
    expect(webCallErrorText({ isError: true, error: { code: -32000, message: "Upstream down" }, at: 1 })).toBe("Upstream down");
    expect(webCallErrorText(denied)).toBe("Permission denied");
    expect(webCallErrorText({ isError: true, result: { isError: true, content: [] }, at: 1 })).toMatch(/^The server returned an error with no message/);
  });

  it("stay on the card after a reload", () => {
    const failed: WebToolCall = { toolName: "echo", match: "tool-use-id", toolUseId: "toolu_1", ledgerEntryId: "e1", outcome: denied };
    const [, answers] = webTurnMessages(saved, [failed], "turn-1");
    expect(answers).toMatchObject({
      role: "tool",
      content: [{ toolCallId: "toolu_1", output: { type: "error-text", value: "Permission denied" } }],
    });
  });
});

describe("withTurnCalls", () => {
  const raw = (ledgerEntryId: string, toolName: string, extra: Partial<TurnCall> = {}): TurnCall => ({
    ledgerEntryId,
    toolName,
    arguments: { id: ledgerEntryId },
    at: 1,
    ...extra,
  });

  it("pairs another replica's calls with ChatGPT's narrated ones by tool, in order", () => {
    const narrated = (toolName: string): WebToolCall => ({ toolName, match: "narration-only" });
    const calls = withTurnCalls(
      [narrated("search"), narrated("fetch"), narrated("search")],
      [raw("e1", "search"), raw("e2", "search"), raw("e3", "fetch"), raw("e4", "other")],
    );
    expect(calls.map((call) => [call.toolName, call.match, call.ledgerEntryId])).toEqual([
      ["search", "time-only", "e1"],
      ["fetch", "time-only", "e3"],
      ["search", "time-only", "e2"],
      ["other", "wire-only", "e4"],
    ]);
  });

  describe("a receipt the backend keeps under its own id, with no tool use id to join on", () => {
    const receipt = (ledgerEntryId: string, toolName = "search", extra: Partial<WebToolCall> = {}): WebToolCall => ({
      toolName,
      match: "time-only",
      ledgerEntryId,
      state: "result",
      input: { q: ledgerEntryId },
      forwardedAt: "2026-11-20T08:00:01.000Z",
      settledAt: "2026-11-20T08:00:02.000Z",
      ...extra,
    });
    const answer = { isError: false, result: { hits: 1 }, at: 2 };

    it("takes its channel record, with the server's answer, and leaves the ledger complete", () => {
      const calls = withTurnCalls([receipt("backend-1")], [raw("channel-1", "search", { outcome: answer })]);
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({ state: "result", match: "time-only", input: { q: "backend-1" }, outcome: answer });
      expect(webLedgerIncomplete(webTurnMessages(saved, calls, "turn-1"))).toBe(false);
    });

    it("never takes a record another call owns by its own id", () => {
      const calls = withTurnCalls(
        [receipt("channel-1"), receipt("backend-2")],
        [raw("channel-1", "search", { outcome: answer }), raw("channel-2", "search", { outcome: { ...answer, at: 3 } })],
      );
      expect(calls.map((call) => [call.input, call.outcome?.at])).toEqual([
        [{ q: "channel-1" }, 2],
        [{ q: "backend-2" }, 3],
      ]);
    });

    it("takes a record of its own server's tool, not a same-named tool on another server", () => {
      const calls = withTurnCalls(
        [receipt("backend-1", "search", { serverId: "orders" }), receipt("backend-2", "search", { serverId: "billing" })],
        [raw("channel-1", "search", { serverId: "billing", outcome: answer })],
      );
      expect(calls.map((call) => [call.serverId, call.outcome?.at])).toEqual([
        ["orders", undefined],
        ["billing", 2],
      ]);
      // A call or record with no known server still pairs by tool, as before.
      const unknown = withTurnCalls([receipt("backend-3")], [raw("channel-3", "search", { serverId: "billing", outcome: answer })]);
      expect(unknown).toHaveLength(1);
      expect(unknown[0]?.outcome).toEqual(answer);
    });

    it("does not take a record that names its own tool use id, or one of another tool", () => {
      const calls = withTurnCalls(
        [receipt("backend-1")],
        [raw("channel-1", "search", { toolUseId: "toolu_other" }), raw("channel-2", "fetch")],
      );
      expect(calls.map((call) => [call.match, call.state])).toEqual([
        ["time-only", "result"],
        ["wire-only", undefined],
        ["wire-only", undefined],
      ]);
    });
  });

  it("never pairs a raw call with a call the run's policy refused", () => {
    const refused: WebToolCall = { toolName: "search", match: "narration-only", policyBlockId: "block-1" };
    expect(withTurnCalls([refused], [raw("e1", "search")]).map((call) => call.match)).toEqual([
      "narration-only",
      "wire-only",
    ]);
  });

  it("keeps a sink copy's arguments out of grading, in the transcript too", () => {
    const [call] = withTurnCalls([], [raw("e1", "search", { inexactArguments: true })]);
    expect(call).toMatchObject({ inexactArguments: true });
    const [assistant] = webTurnMessages(saved, call ? [call] : [], "turn-1");
    expect(assistant).toMatchObject({
      content: [{ providerOptions: { mcpjam: { webClientMatch: "wire-only", inexactArguments: true } } }],
    });
  });
});
