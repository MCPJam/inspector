import { describe, expect, it, vi } from "vitest";
import { PlatformApiClient } from "../../src/platform/client.js";
import { proposeEvalCaseOperation } from "../../src/platform/propose-eval-case-operation.js";

const messages = [
  { index: 0, role: "user", content: [{ type: "text", text: "Book me a flight to Lima" }] },
  {
    index: 1,
    role: "assistant",
    content: [{ type: "tool-call", toolCallId: "call-book", toolName: "book_flight", input: { city: "Lima" } }],
  },
  { index: 2, role: "assistant", content: [{ type: "text", text: "Booked." }] },
];

const clientActions = [
  {
    id: "12345678-1234-4234-a234-000000000001", order: 1, actor: "person", surface: "client", kind: "question",
    outcome: "accepted", startedAt: 1, elapsedMs: 5, serverName: "flights", toolName: "book_flight",
    asked: { message: "Which city?", fields: ["city"] }, reply: { content: { city: "Lima" } },
  },
  {
    id: "12345678-1234-4234-a234-000000000002", order: 2, actor: "person", surface: "client", kind: "approval",
    outcome: "approved", startedAt: 2, elapsedMs: 5, toolName: "book_flight", invocationId: "call-book",
  },
];

function setup(prompt?: string) {
  // The first prompt, as another session might have typed it.
  const transcript = messages.map((message) =>
    prompt && message.index === 0
      ? { ...message, content: [{ type: "text", text: prompt }] }
      : message
  );
  const requests = vi.fn(async (target: unknown) => {
    const url = new URL(String(target));
    if (url.pathname.endsWith("/servers")) {
      return Response.json({ items: [{ id: "srv_1", projectId: "project-1", name: "flights" }] });
    }
    if (url.pathname.endsWith("/trace")) {
      return Response.json({
        sessionId: "session-1", projectId: "project-1", origin: "playground", traceVersion: 1,
        turnCount: Number(url.searchParams.get("limit")) >= 20 ? 3 : 1,
        latestPromptIndex: 1,
        clientActions,
        turns: [
          { turnId: "t0", promptIndex: 0, startedAt: 0, endedAt: 1, spanCount: 1,
            spans: [{ id: "s", name: "book_flight", category: "tool", toolCallId: "call-book", serverId: "srv_1", startMs: 0, endMs: 1 }] },
          { turnId: "t1", promptIndex: 1, startedAt: 1, endedAt: 2, spanCount: 0, spans: [] },
        ],
      });
    }
    return Response.json({
      sessionId: "session-1", projectId: "project-1", origin: "playground", modelId: null, version: 1,
      startedAt: 0, lastActivityAt: 1, toolMode: null, environmentId: null, messageCount: transcript.length, messages: transcript,
    });
  });
  return {
    requests,
    client: new PlatformApiClient({ baseUrl: "https://fixture.example/api/v1", getAuth: () => "test", fetch: requests }),
  };
}

describe("propose_eval_case", () => {
  it("reads the transcript, every turn's spans and the receipts, and proposes the case", async () => {
    const { client, requests } = setup();
    const result = await proposeEvalCaseOperation.execute({ session: "session-1" }, { client });
    expect(result.sessionId).toBe("session-1");
    expect(result.projectId).toBe("project-1");
    expect(result.case.title).toBe("Book me a flight to Lima");
    expect(result.case.steps[0]).toEqual({
      id: "prompt-1", kind: "prompt", prompt: "Book me a flight to Lima",
      recordedToolCalls: [{ serverName: "flights", toolName: "book_flight", arguments: { city: "Lima" } }],
    });
    expect(result.case.inputAnswers).toEqual([
      { server: "flights", tool: "book_flight", action: "accept", content: { city: "Lima" } },
    ]);
    // The approval receipt named no server; the span's server id resolves to its name.
    expect(result.case.toolApprovals).toEqual([{ server: "flights", tool: "book_flight", action: "approve", times: 1 }]);
    expect(result.proposals.map((p) => p.assertion.type)).toEqual(["toolCalledWith", "serverAsked", "approvalDecided"]);
    const traceCalls = requests.mock.calls.map(([target]) => new URL(String(target))).filter((url) => url.pathname.endsWith("/trace"));
    expect(traceCalls).toHaveLength(1);
    expect(traceCalls[0]!.searchParams.get("afterPromptIndex")).toBeNull();
    expect(traceCalls[0]!.searchParams.get("limit")).toBe("20");
    expect(traceCalls[0]!.searchParams.get("includeAppRecording")).toBe("true");
    // Three turns, two read: the note says the earlier calls may need a server.
    expect(result.notes).toEqual([
      "Servers were read from the last 2 of 3 turns. Name the server of any earlier call before running the case frozen.",
    ]);
  });

  it.each([
    [
      "cuts a long first sentence at the last whole word that fits",
      "Find me the cheapest morning flight from Santiago to Lima on the next Tuesday, with a window seat",
      "Find me the cheapest morning flight from Santiago to Lima on the next Tuesday…",
    ],
    [
      "ends at the first sentence when that fits",
      "Book me a flight to Lima. Pick the cheapest morning departure and pay with the card saved on my account.",
      "Book me a flight to Lima.",
    ],
    [
      "keeps a prompt that fits as it is",
      "Book me a flight to Lima. Use my saved card.",
      "Book me a flight to Lima. Use my saved card.",
    ],
  ])(
    "titles the case from the first prompt: %s",
    async (_label, prompt, title) => {
      const result = await proposeEvalCaseOperation.execute(
        { session: "session-1" },
        { client: setup(prompt).client }
      );
      expect(result.case.title).toBe(title);
      expect(result.case.title.length).toBeLessThanOrEqual(80);
    }
  );

  it("is read-only and advertised under its public name", () => {
    expect(proposeEvalCaseOperation.name).toBe("propose_eval_case");
    expect(proposeEvalCaseOperation.readOnly).toBe(true);
    expect(proposeEvalCaseOperation.inputSchema.safeParse({ session: "s", promptIndex: -1 }).success).toBe(false);
  });
});
