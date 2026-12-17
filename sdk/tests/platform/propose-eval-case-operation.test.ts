import { describe, expect, it, vi } from "vitest";
import { PlatformApiClient } from "../../src/platform/client.js";
import { createEvalCaseOperation } from "../../src/platform/operations.js";
import {
  compileSessionRead,
  proposeEvalCaseOperation,
  readSessionForCase,
} from "../../src/platform/propose-eval-case-operation.js";

const messages = [
  {
    index: 0,
    role: "user",
    content: [{ type: "text", text: "Book me a flight to Lima" }],
  },
  {
    index: 1,
    role: "assistant",
    content: [
      {
        type: "tool-call",
        toolCallId: "call-book",
        toolName: "book_flight",
        input: { city: "Lima" },
      },
    ],
  },
  { index: 2, role: "assistant", content: [{ type: "text", text: "Booked." }] },
];

const clientActions = [
  {
    id: "12345678-1234-4234-a234-000000000001",
    order: 1,
    actor: "person",
    surface: "client",
    kind: "question",
    outcome: "accepted",
    startedAt: 1,
    elapsedMs: 5,
    serverName: "flights",
    toolName: "book_flight",
    asked: { message: "Which city?", fields: ["city"] },
    reply: { content: { city: "Lima" } },
  },
  {
    id: "12345678-1234-4234-a234-000000000002",
    order: 2,
    actor: "person",
    surface: "client",
    kind: "approval",
    outcome: "approved",
    startedAt: 2,
    elapsedMs: 5,
    toolName: "book_flight",
    invocationId: "call-book",
  },
];

const turns = [
  {
    turnId: "t0",
    promptIndex: 0,
    startedAt: 0,
    endedAt: 1,
    spanCount: 1,
    spans: [
      {
        id: "s",
        name: "book_flight",
        category: "tool",
        toolCallId: "call-book",
        serverId: "srv_1",
        startMs: 0,
        endMs: 1,
      },
    ],
  },
  {
    turnId: "t1",
    promptIndex: 1,
    startedAt: 1,
    endedAt: 2,
    spanCount: 0,
    spans: [],
  },
];

function setup(
  prompt?: string,
  recorded: {
    transcript?: readonly unknown[];
    receipts?: readonly unknown[];
    turns?: readonly unknown[];
    appRecording?: unknown;
    /** Messages per page of the session read; all of them when left out. */
    pageSize?: number;
  } = {}
) {
  // The first prompt, as another session might have typed it.
  const transcript =
    recorded.transcript ??
    messages.map((message) =>
      prompt && message.index === 0
        ? { ...message, content: [{ type: "text", text: prompt }] }
        : message
    );
  const requests = vi.fn(async (target: unknown, init?: RequestInit) => {
    const url = new URL(String(target));
    if (url.pathname.endsWith("/projects")) {
      return Response.json({ items: [{ id: "project-1", name: "Trips" }] });
    }
    if (url.pathname.endsWith("/eval-suites")) {
      return Response.json({
        items: [{ id: "suite-1", name: "Flights", projectId: "project-1" }],
      });
    }
    if (url.pathname.endsWith("/cases") && init?.method === "POST") {
      return Response.json({ id: "case-1" }, { status: 201 });
    }
    if (url.pathname.endsWith("/servers")) {
      return Response.json({
        items: [
          { id: "srv_1", projectId: "project-1", name: "flights" },
          { id: "srv_2", projectId: "project-1", name: "trips" },
        ],
      });
    }
    if (url.pathname.endsWith("/trace")) {
      return Response.json({
        sessionId: "session-1",
        projectId: "project-1",
        origin: "playground",
        traceVersion: 1,
        turnCount: Number(url.searchParams.get("limit")) >= 20 ? 3 : 1,
        latestPromptIndex: 1,
        clientActions: recorded.receipts ?? clientActions,
        turns: recorded.turns ?? turns,
        ...(recorded.appRecording !== undefined && {
          appRecording: recorded.appRecording,
        }),
      });
    }
    // The route's window starts AT `afterMessageIndex`.
    const after = Number(url.searchParams.get("afterMessageIndex") ?? 0);
    const page = transcript.slice(
      after,
      after + (recorded.pageSize ?? transcript.length)
    );
    const next = after + page.length;
    return Response.json({
      sessionId: "session-1",
      projectId: "project-1",
      origin: "playground",
      modelId: null,
      version: 1,
      startedAt: 0,
      lastActivityAt: 1,
      toolMode: null,
      environmentId: null,
      messageCount: transcript.length,
      messages: page,
      ...(next < transcript.length && { nextMessageIndex: next }),
    });
  });
  return {
    requests,
    client: new PlatformApiClient({
      baseUrl: "https://fixture.example/api/v1",
      getAuth: () => "test",
      fetch: requests,
    }),
  };
}

describe("propose_eval_case", () => {
  it("documents the create-only source fields", () => {
    expect(proposeEvalCaseOperation.description).toContain(
      "source.chatSessionId"
    );
    expect(proposeEvalCaseOperation.description).toContain(
      "source.promptIndex"
    );
  });

  it.each([0, undefined])(
    "saves the reviewed proposal with promptIndex %s",
    async (promptIndex) => {
      const { client, requests } = setup();
      const proposal = await proposeEvalCaseOperation.execute(
        { session: "session-1", promptIndex },
        { client }
      );
      expect(
        requests.mock.calls.every(
          ([, init]) => (init?.method ?? "GET") === "GET"
        )
      ).toBe(true);
      expect(proposal.case).not.toHaveProperty("source");

      const input = createEvalCaseOperation.inputSchema.parse({
        suite: "Flights",
        ...proposal.case,
        source: {
          chatSessionId: proposal.sessionId,
          ...(promptIndex !== undefined && { promptIndex }),
        },
      });
      await createEvalCaseOperation.execute(input, { client });

      const posts = requests.mock.calls.filter(
        ([, init]) => init?.method === "POST"
      );
      expect(posts).toHaveLength(1);
      const [url, init] = posts[0]!;
      expect(String(url)).toMatch(/\/eval-suites\/suite-1\/cases$/);
      expect(JSON.parse(String(init?.body))).toEqual({
        ...proposal.case,
        source:
          promptIndex === undefined
            ? { chatSessionId: "session-1" }
            : { chatSessionId: "session-1", promptIndex: 0 },
      });
    }
  );

  it("reads the transcript, every turn's spans and the receipts, and proposes the case", async () => {
    const { client, requests } = setup();
    const result = await proposeEvalCaseOperation.execute(
      { session: "session-1" },
      { client }
    );
    expect(result.sessionId).toBe("session-1");
    expect(result.projectId).toBe("project-1");
    expect(result.case.title).toBe("Book me a flight to Lima");
    expect(result.case.steps[0]).toEqual({
      id: "prompt-1",
      kind: "prompt",
      prompt: "Book me a flight to Lima",
      recordedToolCalls: [
        {
          serverName: "flights",
          toolName: "book_flight",
          arguments: { city: "Lima" },
        },
      ],
    });
    expect(result.case.inputAnswers).toEqual([
      {
        server: "flights",
        tool: "book_flight",
        action: "accept",
        content: { city: "Lima" },
      },
    ]);
    // The approval receipt named no server; the span's server id resolves to its name.
    expect(result.case.toolApprovals).toEqual([
      { server: "flights", tool: "book_flight", action: "approve", times: 1 },
    ]);
    expect(result.proposals.map((p) => p.assertion.type)).toEqual([
      "toolCalledWith",
      "serverAsked",
      "approvalDecided",
    ]);
    const traceCalls = requests.mock.calls
      .map(([target]) => new URL(String(target)))
      .filter((url) => url.pathname.endsWith("/trace"));
    expect(traceCalls).toHaveLength(1);
    expect(traceCalls[0]!.searchParams.get("afterPromptIndex")).toBeNull();
    expect(traceCalls[0]!.searchParams.get("limit")).toBe("20");
    expect(traceCalls[0]!.searchParams.get("includeAppRecording")).toBe("true");
    // Three turns, two read, but every call is named: no note.
    expect(result.notes).toEqual([]);
  });

  it("says a call nothing names may be in a turn that wasn't read", async () => {
    const { client } = setup(undefined, { turns: [turns[1]], receipts: [] });
    const result = await proposeEvalCaseOperation.execute(
      { session: "session-1" },
      { client }
    );
    expect(result.notes).toEqual([
      "The server behind the book_flight call isn't recorded, so a frozen run can't replay it.",
      "Servers were read from the last 1 of 3 turns. Name the server of any earlier call before running the case frozen.",
    ]);
  });

  it("names the server of an approved call, which has no span, from the transcript, its app or its receipt", async () => {
    // Two servers, Tool Approval on: the approved calls ran with no span.
    const call = (toolCallId: string, toolName: string, serverId?: string) => ({
      type: "tool-call",
      toolCallId,
      toolName,
      input: {},
      ...(serverId && { providerOptions: { mcpjam: { serverId } } }),
    });
    const result = (toolCallId: string, toolName: string) => ({
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId,
          toolName,
          output: { type: "json", value: {} },
        },
      ],
    });
    const approved = (
      n: number,
      invocationId: string,
      toolName: string,
      serverName?: string
    ) => ({
      id: `12345678-1234-4234-a234-00000000001${n}`,
      order: n,
      actor: "person",
      surface: "client",
      kind: "approval",
      outcome: "approved",
      startedAt: n,
      elapsedMs: 5,
      toolName,
      invocationId,
      ...(serverName && { serverName }),
    });
    const { client } = setup(undefined, {
      transcript: [
        {
          index: 0,
          role: "user",
          content: [{ type: "text", text: "Plan a trip to Lima and book it" }],
        },
        {
          index: 1,
          role: "assistant",
          content: [call("call-plan", "plan_trip", "srv_2")],
        },
        result("call-plan", "plan_trip"),
        {
          index: 3,
          role: "assistant",
          content: [call("call-map", "show_itinerary")],
        },
        result("call-map", "show_itinerary"),
        {
          index: 5,
          role: "assistant",
          content: [call("call-book", "book_flight")],
        },
        result("call-book", "book_flight"),
      ],
      receipts: [
        approved(1, "call-plan", "plan_trip"),
        approved(2, "call-map", "show_itinerary"),
        approved(3, "call-book", "book_flight", "flights"),
      ],
      turns: [
        {
          turnId: "t0",
          promptIndex: 0,
          startedAt: 0,
          endedAt: 1,
          spanCount: 0,
          spans: [],
        },
      ],
      appRecording: {
        apps: [
          {
            toolCallId: "call-map",
            toolName: "show_itinerary",
            serverId: "srv_2",
          },
        ],
        actions: [],
        summary: { attempted: 0, succeeded: 0, elapsedMs: 0 },
        truncated: false,
      },
    });
    const proposed = await proposeEvalCaseOperation.execute(
      { session: "session-1" },
      { client }
    );
    expect(proposed.case.steps[0]).toMatchObject({
      recordedToolCalls: [
        { serverName: "trips", toolName: "plan_trip", arguments: {} },
        { serverName: "trips", toolName: "show_itinerary", arguments: {} },
        { serverName: "flights", toolName: "book_flight", arguments: {} },
      ],
    });
    expect(proposed.case.toolApprovals).toEqual([
      { server: "trips", tool: "plan_trip", action: "approve", times: 1 },
      { server: "trips", tool: "show_itinerary", action: "approve", times: 1 },
      { server: "flights", tool: "book_flight", action: "approve", times: 1 },
    ]);
    expect(proposed.notes).toEqual([]);
  });

  it("reads each message of a paged transcript once", async () => {
    const { client, requests } = setup(undefined, { pageSize: 2 });
    const result = await proposeEvalCaseOperation.execute(
      { session: "session-1" },
      { client }
    );
    expect(result.case.steps.filter((step) => step.kind === "prompt")).toEqual([
      {
        id: "prompt-1",
        kind: "prompt",
        prompt: "Book me a flight to Lima",
        recordedToolCalls: [
          {
            serverName: "flights",
            toolName: "book_flight",
            arguments: { city: "Lima" },
          },
        ],
      },
    ]);
    const windows = requests.mock.calls
      .map(([target]) => new URL(String(target)))
      .filter((url) => url.pathname.endsWith("/chat-sessions/session-1"))
      .map((url) => url.searchParams.get("afterMessageIndex"));
    expect(windows).toEqual([null, "2"]);
  });

  it("says when the transcript was too long to read to its end", async () => {
    const transcript = [
      ...messages,
      ...Array.from({ length: 20 }, (_, n) => ({
        index: messages.length + n,
        role: "assistant",
        content: [{ type: "text", text: `Reply ${n}` }],
      })),
    ];
    const { client } = setup(undefined, { transcript, pageSize: 1 });
    const result = await proposeEvalCaseOperation.execute(
      { session: "session-1" },
      { client }
    );
    expect(result.notes).toContain(
      "Only the first 20 of 23 messages were read, so later prompts are left out of this case."
    );
  });

  it("leaves a call nothing names without a server, even when the other calls used one", async () => {
    const { client } = setup(undefined, {
      transcript: [
        ...messages.slice(0, 2),
        {
          index: 2,
          role: "assistant",
          content: [
            {
              type: "tool-call",
              toolCallId: "call-plan",
              toolName: "plan_trip",
              input: {},
            },
          ],
        },
      ],
      receipts: [],
    });
    const result = await proposeEvalCaseOperation.execute(
      { session: "session-1" },
      { client }
    );
    expect(result.case.steps[0]).toMatchObject({
      recordedToolCalls: [
        {
          serverName: "flights",
          toolName: "book_flight",
          arguments: { city: "Lima" },
        },
      ],
    });
    expect(result.notes).toEqual([
      "The server behind the plan_trip call isn't recorded, so a frozen run can't replay it.",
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
    expect(
      proposeEvalCaseOperation.inputSchema.safeParse({
        session: "s",
        promptIndex: -1,
      }).success
    ).toBe(false);
  });
});

describe("the session reader propose_eval_cases shares", () => {
  it("counts the messages cut where a replay needs them whole: a prompt or a tool call's arguments", async () => {
    const transcript = [
      { ...messages[0], truncated: true },
      {
        ...messages[1],
        truncated: true,
        truncatedFields: [{ path: "content[0].input.city", reason: "length" }],
      },
      {
        ...messages[2],
        truncated: true,
        truncatedFields: [{ path: "content[0].text", reason: "length" }],
      },
      // The same reply stored as a plain string is cut at `content`.
      {
        role: "assistant",
        content: "Sunny.",
        truncated: true,
        truncatedFields: [{ path: "content", reason: "length" }],
      },
    ];
    const { client } = setup(undefined, { transcript });
    const read = await readSessionForCase({ client }, "session-1", undefined);
    expect(read.cutMessages).toBe(2);
    expect(read.goalRunId).toBeNull();
  });

  it("codes every note, the read's own included", async () => {
    const { client } = setup(undefined, { turns: [turns[1]], receipts: [] });
    const read = await readSessionForCase({ client }, "session-1", undefined);
    const compiled = compileSessionRead(read, {});
    expect(compiled.issues.map((issue) => issue.code)).toEqual([
      "server_unnamed",
      "spans_partial",
    ]);
    expect(compiled.issues.map((issue) => issue.message)).toEqual(
      compiled.notes
    );
  });
});
