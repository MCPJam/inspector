import { describe, expect, it } from "vitest";
import type { ClientActionReceipt } from "../src/contract/client-action-receipt";
import { compileSessionCase, stablePart } from "../src/contract/session-case";
import { matchInputAnswer } from "../src/contract/input-answers";
import { evalSuiteFileCaseV2Schema } from "../src/contract/suite-file";
import {
  createToolApprovalLedger,
  MAX_TOOL_APPROVAL_TIMES,
} from "../src/contract/tool-approvals";

const uuid = (n: number) =>
  `12345678-1234-4234-a234-${String(n).padStart(12, "0")}`;

const receipt = (
  n: number,
  fields: Partial<ClientActionReceipt>
): ClientActionReceipt => ({
  id: uuid(n),
  order: n,
  actor: "person",
  surface: "client",
  kind: "question",
  outcome: "accepted",
  startedAt: n * 100,
  elapsedMs: 50,
  ...fields,
});

/** A Playground chat: book a flight, answer "Which city?", approve the write, click Select in the app. */
const messages = [
  { role: "user", content: [{ type: "text", text: "Book me a flight" }] },
  {
    role: "assistant",
    content: [
      { type: "text", text: "Searching" },
      {
        type: "tool-call",
        toolCallId: "call-search",
        toolName: "search_flights",
        input: { to: "?" },
      },
    ],
  },
  {
    role: "tool",
    content: [
      {
        type: "tool-result",
        toolCallId: "call-search",
        toolName: "search_flights",
        output: {},
      },
    ],
  },
  { role: "user", content: [{ type: "text", text: "Select LA2045" }] },
  {
    role: "assistant",
    content: [
      {
        type: "tool-call",
        toolCallId: "call-book",
        toolName: "book_flight",
        input: { city: "Lima", flight: "LA2045" },
      },
    ],
  },
  {
    role: "user",
    content:
      '[Widget state reported by an app: search_flights]\n{"selected":"LA2045"}',
  },
  { role: "assistant", content: [{ type: "text", text: "Booked." }] },
];

const receipts = [
  receipt(1, {
    serverName: "flights",
    toolName: "book_flight",
    invocationId: "call-book",
    asked: { message: "Which city? (ref 81)", fields: ["city"] },
    reply: { content: { city: "Lima" } },
  }),
  receipt(2, {
    kind: "approval",
    outcome: "approved",
    serverName: "flights",
    toolName: "book_flight",
    invocationId: "call-book",
  }),
];

const interactions = [
  {
    promptIndex: 0,
    stepIndex: 0,
    toolCallId: "call-search",
    action: "left_click",
    actor: "person",
    ok: true,
    locator: { role: { role: "button", name: "Select LA2045" } },
    followUps: ["Select LA2045"],
  },
];

describe("compileSessionCase", () => {
  const compiled = compileSessionCase({
    title: "Books a flight",
    messages,
    receipts,
    interactions,
    toolCallServers: { "call-search": "flights", "call-book": "flights" },
  });

  it("turns what the person did into the script", () => {
    const [prompt, click] = compiled.case.steps;
    expect(prompt).toEqual({
      id: "prompt-1",
      kind: "prompt",
      prompt: "Book me a flight",
      recordedToolCalls: [
        {
          serverName: "flights",
          toolName: "search_flights",
          arguments: { to: "?" },
        },
        {
          serverName: "flights",
          toolName: "book_flight",
          arguments: { city: "Lima", flight: "LA2045" },
        },
      ],
    });
    expect(click).toEqual({
      id: "app-0-0",
      kind: "interact",
      toolName: "search_flights",
      action: {
        kind: "click",
        target: { role: { role: "button", name: "Select LA2045" } },
      },
    });
    // The app's follow-up message and the widget state are not typed prompts.
    expect(
      compiled.case.steps.filter((step) => step.kind === "prompt")
    ).toHaveLength(1);
    expect(compiled.case.inputAnswers).toEqual([
      {
        server: "flights",
        tool: "book_flight",
        action: "accept",
        content: { city: "Lima" },
      },
    ]);
    expect(compiled.case.toolApprovals).toEqual([
      { server: "flights", tool: "book_flight", action: "approve", times: 1 },
    ]);
  });

  it("proposes loose checks the recording satisfies", () => {
    expect(compiled.proposals.map((p) => p.assertion)).toEqual([
      {
        type: "toolCalledWith",
        toolName: "search_flights",
        args: { args: { to: "?" }, argumentMatching: "partial" },
      },
      {
        type: "toolCalledWith",
        toolName: "book_flight",
        args: {
          args: { city: "Lima", flight: "LA2045" },
          argumentMatching: "partial",
        },
      },
      {
        type: "serverAsked",
        server: "flights",
        messageContains: "Which city?",
      },
      {
        type: "approvalDecided",
        server: "flights",
        toolName: "book_flight",
        decision: "approved",
      },
    ]);
    expect(compiled.proposals.every((p) => p.satisfied)).toBe(true);
    for (const proposal of compiled.proposals) {
      expect(
        compiled.case.steps.find((step) => step.id === proposal.stepId)
      ).toMatchObject({ kind: "assert" });
    }
    expect(compiled.notes).toEqual([]);
  });

  it("is a valid suite-file case", () => {
    expect(
      evalSuiteFileCaseV2Schema.safeParse({ id: "c_books", ...compiled.case })
        .success
    ).toBe(true);
  });

  it("caps each approval rule at what the person approved, and keeps denials apart", () => {
    const { case: testCase } = compileSessionCase({
      title: "t",
      messages,
      receipts: [
        receipt(3, {
          kind: "approval",
          outcome: "approved",
          serverName: "flights",
          toolName: "book_flight",
        }),
        receipt(4, {
          kind: "approval",
          outcome: "approved",
          serverName: "flights",
          toolName: "book_flight",
        }),
        receipt(5, {
          kind: "approval",
          outcome: "denied",
          serverName: "flights",
          toolName: "cancel_booking",
        }),
        receipt(6, {
          kind: "approval",
          outcome: "approved",
          actor: "model",
          toolName: "x",
        }),
      ],
    });
    expect(testCase.toolApprovals).toEqual([
      { server: "flights", tool: "book_flight", action: "approve", times: 2 },
      { server: "flights", tool: "cancel_booking", action: "deny", times: 1 },
    ]);
  });

  it("tells two questions from one tool apart by the stable part of their text", () => {
    const { case: testCase } = compileSessionCase({
      title: "t",
      messages,
      receipts: [
        receipt(7, {
          serverName: "flights",
          toolName: "book_flight",
          asked: { message: "Which city? 2026-12-12" },
          reply: { content: { city: "Lima" } },
        }),
        receipt(8, {
          serverName: "flights",
          toolName: "book_flight",
          asked: { message: "Seat for passenger 2?" },
          reply: { content: { seat: "1A" } },
        }),
      ],
    });
    expect(testCase.inputAnswers).toEqual([
      {
        server: "flights",
        tool: "book_flight",
        message: "Which city?",
        action: "accept",
        content: { city: "Lima" },
      },
      {
        server: "flights",
        tool: "book_flight",
        message: "Seat for passenger",
        action: "accept",
        content: { seat: "1A" },
      },
    ]);
  });

  it("returns notes instead of failing for what it can't compile", () => {
    const result = compileSessionCase({
      title: "t",
      messages,
      receipts: [
        receipt(9, {
          serverName: "flights",
          toolName: "book_flight",
          asked: { message: "Which city?" },
        }),
      ],
      interactions: [
        {
          promptIndex: 0,
          stepIndex: 1,
          toolCallId: "call-search",
          action: "scroll",
          actor: "person",
          ok: true,
        },
      ],
    });
    expect(result.notes).toEqual([
      "1 app action had no element to target and was left out.",
      "The server behind the search_flights call isn't recorded, so a frozen run can't replay it.",
      "The server behind the book_flight call isn't recorded, so a frozen run can't replay it.",
      'The reply to "Which city?" wasn\'t recorded. Add it before saving.',
    ]);
    expect(result.case.inputAnswers).toBeUndefined();
    expect(
      compileSessionCase({
        title: "t",
        messages: [
          { role: "user", content: "[Tool run by the user: x]\nbody" },
        ],
      }).notes
    ).toEqual([
      "This session has no prompt typed by a person to start a case from.",
    ]);
  });

  it("compiles only the turn a prompt opened", () => {
    const later = [
      ...messages,
      { role: "user", content: "Cancel it" },
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "call-cancel",
            toolName: "cancel_booking",
            input: {},
          },
        ],
      },
    ];
    const result = compileSessionCase({
      title: "t",
      messages: later,
      receipts,
      soleServer: "flights",
      promptIndex: 3,
    });
    expect(result.case.steps[0]).toMatchObject({
      kind: "prompt",
      prompt: "Cancel it",
    });
    expect(result.case.inputAnswers).toBeUndefined();
    expect(result.case.toolApprovals).toBeUndefined();
  });
});

describe("a single-prompt save", () => {
  it("keeps a multi-round question, which names only its tool, on the prompt that called the tool", () => {
    // A multi-round round names the tool that asked, not the call.
    const round = receipt(3, {
      serverName: "flights",
      toolName: "search_flights",
      asked: { message: "Which city?", fields: ["city"] },
      reply: { content: { city: "Lima" } },
    });
    const first = compileSessionCase({
      title: "t",
      messages,
      receipts: [round],
      soleServer: "flights",
      promptIndex: 0,
    });
    expect(first.case.inputAnswers).toEqual([
      expect.objectContaining({
        tool: "search_flights",
        content: { city: "Lima" },
      }),
    ]);
    const second = compileSessionCase({
      title: "t",
      messages,
      receipts: [round],
      soleServer: "flights",
      promptIndex: 1,
    });
    expect(second.case.inputAnswers).toBeUndefined();
  });
});

/** A prompt whose book_flight calls each have a result, or a denial, in the transcript. */
function bookings(calls: readonly { id: string; result?: unknown }[]) {
  return [
    { role: "user", content: "Book these flights" },
    ...calls.flatMap(
      ({ id, result = { type: "json", value: { booked: true } } }) => [
        {
          role: "assistant",
          content: [
            {
              type: "tool-call",
              toolCallId: id,
              toolName: "book_flight",
              input: { flight: id },
            },
          ],
        },
        {
          role: "tool",
          content: [
            {
              type: "tool-result",
              toolCallId: id,
              toolName: "book_flight",
              output: result,
            },
          ],
        },
      ]
    ),
  ];
}

const approval = (
  n: number,
  invocationId: string,
  outcome: "approved" | "denied" = "approved"
) =>
  receipt(n, {
    kind: "approval",
    outcome,
    serverName: "flights",
    toolName: "book_flight",
    invocationId,
  });

describe("an approve rule's cap", () => {
  // call-1 ran with Tool Approval off; the person turned it on and approved call-2.
  const recording = compileSessionCase({
    title: "t",
    messages: bookings([{ id: "call-1" }, { id: "call-2" }]),
    receipts: [approval(1, "call-2")],
    soleServer: "flights",
  });

  it("counts a call that ran before Tool Approval was on, and says so", () => {
    expect(recording.case.toolApprovals).toEqual([
      { server: "flights", tool: "book_flight", action: "approve", times: 2 },
    ]);
    expect(recording.notes).toEqual([
      "1 book_flight call ran before Tool Approval was on, so its approval rule allows 2 calls.",
    ]);
  });

  it("keeps a replay on the recording for both calls, and marks a third as off it", () => {
    // On replay every call to a tool with a rule asks for approval.
    const ledger = createToolApprovalLedger(recording.case.toolApprovals);
    const call = { server: "flights", tool: "book_flight", arguments: {} };
    expect(ledger.decide(call)).toEqual({ action: "approve", index: 0 });
    expect(ledger.decide(call)).toEqual({ action: "approve", index: 0 });
    expect(ledger.decide(call)).toEqual({
      action: "deny",
      reason: "over-cap",
      index: 0,
    });
  });

  it("leaves out denied calls and other servers' calls, and keeps deny rules at the denials made", () => {
    const result = compileSessionCase({
      title: "t",
      messages: bookings([
        { id: "call-1" },
        { id: "call-2" },
        { id: "call-hotel" },
        { id: "call-3" },
        { id: "call-4", result: { type: "execution-denied", reason: "no" } },
      ]),
      receipts: [approval(1, "call-3"), approval(2, "call-4", "denied")],
      toolCallServers: {
        "call-1": "flights",
        "call-2": "flights",
        "call-hotel": "hotels",
        "call-3": "flights",
        "call-4": "flights",
      },
    });
    expect(result.case.toolApprovals).toEqual([
      { server: "flights", tool: "book_flight", action: "approve", times: 3 },
      { server: "flights", tool: "book_flight", action: "deny", times: 1 },
    ]);
    expect(result.notes).toEqual([
      "2 book_flight calls ran before Tool Approval was on, so its approval rule allows 3 calls.",
    ]);
  });

  it("gives a tool the person only denied an approve rule for the calls that ran first", () => {
    const result = compileSessionCase({
      title: "t",
      messages: bookings([
        { id: "call-1" },
        { id: "call-2", result: { type: "execution-denied", reason: "no" } },
      ]),
      receipts: [approval(1, "call-2", "denied")],
      soleServer: "flights",
    });
    expect(result.case.toolApprovals).toEqual([
      { server: "flights", tool: "book_flight", action: "approve", times: 1 },
      { server: "flights", tool: "book_flight", action: "deny", times: 1 },
    ]);
    expect(result.notes).toEqual([
      "1 book_flight call ran before Tool Approval was on, so its approval rule allows 1 call.",
    ]);
  });

  it("stops at the most calls a rule may allow", () => {
    const calls = Array.from(
      { length: MAX_TOOL_APPROVAL_TIMES + 5 },
      (_, n) => ({ id: `call-${n}` })
    );
    const result = compileSessionCase({
      title: "t",
      messages: bookings(calls),
      receipts: [approval(1, "call-0")],
      soleServer: "flights",
    });
    expect(result.case.toolApprovals).toEqual([
      {
        server: "flights",
        tool: "book_flight",
        action: "approve",
        times: MAX_TOOL_APPROVAL_TIMES,
      },
    ]);
    expect(
      evalSuiteFileCaseV2Schema.safeParse({ id: "c_many", ...result.case })
        .success
    ).toBe(true);
  });
});

describe("typing recorded as a secret", () => {
  it("keeps the placeholder in the step and asks the author to name the secret", () => {
    const result = compileSessionCase({
      title: "t",
      messages,
      soleServer: "flights",
      interactions: [
        {
          promptIndex: 0,
          stepIndex: 0,
          toolCallId: "call-search",
          toolName: "search_flights",
          action: "type",
          actor: "person",
          ok: true,
          locator: { role: { role: "textbox", name: "Loyalty PIN" } },
          text: "{{secret:?}}",
        },
      ],
    });
    expect(result.case.steps[1]).toMatchObject({
      kind: "interact",
      action: { kind: "type", text: "{{secret:?}}" },
    });
    expect(result.notes).toContain(
      "A value typed in an app was recorded as a secret. Replace {{secret:?}} with {{secret:NAME}}, naming a project secret, before running the case."
    );
  });
});

describe("a reply recorded as a secret", () => {
  it("keeps the placeholder in the saved reply and asks the author to name the secret", () => {
    const result = compileSessionCase({
      title: "t",
      messages,
      soleServer: "flights",
      receipts: [
        receipt(1, {
          serverName: "flights",
          toolName: "book_flight",
          invocationId: "call-book",
          asked: {
            message: "Confirm with your loyalty PIN",
            fields: ["pin", "codes", "seat"],
          },
          reply: {
            content: {
              pin: "{{secret:?}}",
              codes: ["{{secret:?}}", "A1"],
              seat: "1A",
            },
          },
        }),
      ],
    });
    expect(result.case.inputAnswers).toEqual([
      {
        server: "flights",
        tool: "book_flight",
        action: "accept",
        content: {
          pin: "{{secret:?}}",
          codes: ["{{secret:?}}", "A1"],
          seat: "1A",
        },
      },
    ]);
    expect(result.notes).toEqual([
      '2 values in the reply to "Confirm with your loyalty PIN" were recorded as a secret. Replace {{secret:?}} with {{secret:NAME}}, naming a project secret, before running the case.',
    ]);
  });

  it('says "a question" when the question itself wasn\'t recorded', () => {
    const result = compileSessionCase({
      title: "t",
      messages,
      soleServer: "flights",
      receipts: [
        receipt(1, {
          serverName: "flights",
          toolName: "book_flight",
          reply: { content: { pin: "{{secret:?}}" } },
        }),
      ],
    });
    expect(result.notes).toEqual([
      "A value in the reply to a question was recorded as a secret. Replace {{secret:?}} with {{secret:NAME}}, naming a project secret, before running the case.",
    ]);
  });
});

describe("an approve rule and a deny rule for one tool", () => {
  it("replays the calls in the order the person decided them", () => {
    // call-a ran before Tool Approval was on, call-b was denied, call-c approved.
    const result = compileSessionCase({
      title: "t",
      messages: bookings([
        { id: "call-a" },
        { id: "call-b", result: { type: "execution-denied", reason: "no" } },
        { id: "call-c" },
      ]),
      receipts: [approval(1, "call-b", "denied"), approval(2, "call-c")],
      soleServer: "flights",
    });
    expect(result.case.toolApprovals).toEqual([
      { server: "flights", tool: "book_flight", action: "approve", times: 1 },
      { server: "flights", tool: "book_flight", action: "deny", times: 1 },
      { server: "flights", tool: "book_flight", action: "approve", times: 1 },
    ]);
    const ledger = createToolApprovalLedger(result.case.toolApprovals);
    const call = { server: "flights", tool: "book_flight", arguments: {} };
    expect(
      [ledger.decide(call), ledger.decide(call), ledger.decide(call)].map(
        (decision) => decision.action
      )
    ).toEqual(["approve", "deny", "approve"]);
    // One check per decision, not per rule.
    expect(
      result.proposals
        .map((p) => p.assertion)
        .filter((a) => a.type === "approvalDecided")
    ).toHaveLength(2);
  });
});

describe("two questions from one tool that differ only by a number", () => {
  it("gives each question its own reply on replay", () => {
    const seat = (n: number, passenger: number, value: string) =>
      receipt(n, {
        serverName: "flights",
        toolName: "book_flight",
        asked: { message: `Seat for passenger ${passenger}?` },
        reply: { content: { seat: value } },
      });
    const { case: testCase } = compileSessionCase({
      title: "t",
      messages,
      receipts: [seat(1, 1, "1A"), seat(2, 2, "2B")],
    });
    const asked = (passenger: number) =>
      matchInputAnswer(testCase.inputAnswers, {
        server: "flights",
        tool: "book_flight",
        message: `Seat for passenger ${passenger}?`,
      })?.answer.content;
    expect(asked(1)).toEqual({ seat: "1A" });
    expect(asked(2)).toEqual({ seat: "2B" });
    // The first reply keeps the stable text, so a question whose number
    // changes between runs still gets it.
    expect(testCase.inputAnswers).toEqual([
      expect.objectContaining({ message: "Seat for passenger 2?" }),
      expect.objectContaining({ message: "Seat for passenger" }),
    ]);
  });
});

describe("a single-prompt save of a tool other prompts called too", () => {
  const twoPrompts = [
    { role: "user", content: "Book a flight" },
    {
      role: "assistant",
      content: [
        {
          type: "tool-call",
          toolCallId: "call-1",
          toolName: "book_flight",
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
          toolName: "book_flight",
          output: {},
        },
      ],
    },
    { role: "user", content: "Book another" },
    {
      role: "assistant",
      content: [
        {
          type: "tool-call",
          toolCallId: "call-2",
          toolName: "book_flight",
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
          toolName: "book_flight",
          output: {},
        },
      ],
    },
  ];
  // Approvals that name only their tool, not the call.
  const unnamed = [1, 2].map((n) =>
    receipt(n, {
      kind: "approval",
      outcome: "approved",
      serverName: "flights",
      toolName: "book_flight",
    })
  );

  it("leaves out an approval that names no call, and says so", () => {
    const result = compileSessionCase({
      title: "t",
      messages: twoPrompts,
      receipts: unnamed,
      soleServer: "flights",
      promptIndex: 1,
    });
    expect(result.case.toolApprovals).toBeUndefined();
    expect(result.notes).toEqual([
      "2 book_flight approvals don't name their calls, and other prompts called book_flight too, so they were left out. Add an approval rule if this prompt needs one.",
    ]);
  });

  it("keeps it when only this prompt called the tool", () => {
    const result = compileSessionCase({
      title: "t",
      messages: twoPrompts.slice(3),
      receipts: unnamed.slice(0, 1),
      soleServer: "flights",
      promptIndex: 0,
    });
    expect(result.case.toolApprovals).toEqual([
      { server: "flights", tool: "book_flight", action: "approve", times: 1 },
    ]);
    expect(result.notes).toEqual([]);
  });
});

describe("more replies than a case holds", () => {
  it("keeps the first 20 and says the rest were left out", () => {
    const result = compileSessionCase({
      title: "t",
      messages,
      soleServer: "flights",
      receipts: Array.from({ length: 21 }, (_, n) =>
        receipt(n + 1, {
          serverName: "flights",
          toolName: `tool_${n}`,
          asked: { message: "Which city?" },
          reply: { content: { city: "Lima" } },
        })
      ),
    });
    expect(result.case.inputAnswers).toHaveLength(20);
    expect(result.notes).toEqual([
      "The recording has 21 replies; a case holds 20, so the rest were left out.",
    ]);
  });
});

describe("context the chat adds on the user's side", () => {
  it("is not a typed prompt when its subject holds brackets", () => {
    const result = compileSessionCase({
      title: "t",
      messages: [
        { role: "user", content: "Book me a flight" },
        {
          role: "user",
          content: [
            {
              type: "text",
              text: "[Skill loaded by the user: flights [QA]]\nUse the QA fares",
            },
          ],
        },
      ],
    });
    expect(result.case.steps.filter((step) => step.kind === "prompt")).toEqual([
      { id: "prompt-1", kind: "prompt", prompt: "Book me a flight" },
    ]);
  });
});

describe("long input that would make a regex backtrack", () => {
  // Each of these took seconds with the regexes they replaced.
  it("reads a message that looks like a context header's start in linear time", () => {
    const text = "[" + ": ".repeat(100_000);
    const started = performance.now();
    const result = compileSessionCase({
      title: "t",
      messages: [{ role: "user", content: text }],
    });
    expect(performance.now() - started).toBeLessThan(1000);
    expect(result.case.steps[0]).toMatchObject({ kind: "prompt" });
  });

  it.each(["\t", "(", "-"])(
    "finds a question's stable part in linear time with %j repeated",
    (filler) => {
      const started = performance.now();
      stablePart(`Book ${filler.repeat(100_000)}x 1`);
      expect(performance.now() - started).toBeLessThan(1000);
    }
  );
});

describe("stablePart", () => {
  it("keeps the words before the first that carries a number", () => {
    expect(stablePart("Which city? (ref 81)")).toBe("Which city?");
    expect(stablePart("Seat for passenger 2?")).toBe("Seat for passenger");
    expect(stablePart("Confirm booking 4471")).toBe("Confirm booking");
    expect(stablePart("42 seats left")).toBeUndefined();
    expect(stablePart("Pick a seat ( - 12")).toBe("Pick a seat");
  });
});

describe("compiler issues", () => {
  const messages = [
    { role: "user", content: [{ type: "text", text: "Find the Q3 note" }] },
    {
      role: "assistant",
      content: [
        {
          type: "tool-call",
          toolCallId: "c1",
          toolName: "search",
          input: { q: "Q3" },
        },
      ],
    },
  ];

  it("gives every note a code, in the same order and words", () => {
    const compiled = compileSessionCase({ title: "t", messages });
    expect(compiled.issues.map((issue) => issue.code)).toEqual([
      "server_unnamed",
    ]);
    expect(compiled.issues.map((issue) => issue.message)).toEqual(
      compiled.notes
    );
  });

  it("codes a session with no typed prompt as no_prompt", () => {
    const compiled = compileSessionCase({
      title: "t",
      messages: messages.slice(1),
    });
    expect(compiled.issues).toEqual([
      { code: "no_prompt", message: compiled.notes[0] },
    ]);
  });
});
