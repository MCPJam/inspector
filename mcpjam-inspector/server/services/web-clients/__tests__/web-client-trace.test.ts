/**
 * The spans a web turn persists, and what each one lets a reader trust.
 */
import { describe, expect, it } from "vitest";
import { matchWebToolCalls, webTurnMessages, webTurnSpans, type WebToolCall } from "../web-client-trace";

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

const turn = (calls: WebToolCall[], over: { turnId?: string; failed?: boolean } = {}) =>
  webTurnSpans({
    calls,
    turnId: over.turnId ?? "turn-1",
    startedAt: Date.parse("2026-11-20T08:00:00.000Z"),
    endedAt: Date.parse("2026-11-20T08:00:05.000Z"),
    promptIndex: 0,
    modelId: "anthropic/claude-sonnet-4.5",
    ...(over.failed ? { failed: true } : {}),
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

  it("names a call with no id of its own within its turn, in the spans and the transcript", () => {
    const ids = (turnId: string) => [
      turn([narrated], { turnId }).find((span) => span.category === "tool")?.toolCallId,
      (webTurnMessages(saved, [narrated], turnId)[0]!.content as Array<{ toolCallId?: string }>)[0]!.toolCallId,
    ];
    expect(ids("turn-1")).toEqual(["web-call-turn-1-0", "web-call-turn-1-0"]);
    expect(ids("turn-2")).toEqual(["web-call-turn-2-0", "web-call-turn-2-0"]);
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
          jsonrpcId: 3,
          toolName: "ToolSearch",
          argsHash: "h",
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
