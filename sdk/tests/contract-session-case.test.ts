import { describe, expect, it } from "vitest";
import type { ClientActionReceipt } from "../src/contract/client-action-receipt";
import { compileSessionCase, stablePart } from "../src/contract/session-case";
import { evalSuiteFileCaseV2Schema } from "../src/contract/suite-file";

const uuid = (n: number) => `12345678-1234-4234-a234-${String(n).padStart(12, "0")}`;

const receipt = (n: number, fields: Partial<ClientActionReceipt>): ClientActionReceipt => ({
  id: uuid(n), order: n, actor: "person", surface: "client", kind: "question", outcome: "accepted",
  startedAt: n * 100, elapsedMs: 50, ...fields,
});

/** A Playground chat: book a flight, answer "Which city?", approve the write, click Select in the app. */
const messages = [
  { role: "user", content: [{ type: "text", text: "Book me a flight" }] },
  {
    role: "assistant",
    content: [
      { type: "text", text: "Searching" },
      { type: "tool-call", toolCallId: "call-search", toolName: "search_flights", input: { to: "?" } },
    ],
  },
  { role: "tool", content: [{ type: "tool-result", toolCallId: "call-search", toolName: "search_flights", output: {} }] },
  { role: "user", content: [{ type: "text", text: "Select LA2045" }] },
  {
    role: "assistant",
    content: [{ type: "tool-call", toolCallId: "call-book", toolName: "book_flight", input: { city: "Lima", flight: "LA2045" } }],
  },
  { role: "user", content: "[Widget state reported by an app: search_flights]\n{\"selected\":\"LA2045\"}" },
  { role: "assistant", content: [{ type: "text", text: "Booked." }] },
];

const receipts = [
  receipt(1, {
    serverName: "flights", toolName: "book_flight", invocationId: "call-book",
    asked: { message: "Which city? (ref 81)", fields: ["city"] }, reply: { content: { city: "Lima" } },
  }),
  receipt(2, { kind: "approval", outcome: "approved", serverName: "flights", toolName: "book_flight", invocationId: "call-book" }),
];

const interactions = [{
  promptIndex: 0, stepIndex: 0, toolCallId: "call-search", action: "left_click", actor: "person", ok: true,
  locator: { role: { role: "button", name: "Select LA2045" } }, followUps: ["Select LA2045"],
}];

describe("compileSessionCase", () => {
  const compiled = compileSessionCase({
    title: "Books a flight", messages, receipts, interactions,
    toolCallServers: { "call-search": "flights", "call-book": "flights" },
  });

  it("turns what the person did into the script", () => {
    const [prompt, click] = compiled.case.steps;
    expect(prompt).toEqual({
      id: "prompt-1", kind: "prompt", prompt: "Book me a flight",
      recordedToolCalls: [
        { serverName: "flights", toolName: "search_flights", arguments: { to: "?" } },
        { serverName: "flights", toolName: "book_flight", arguments: { city: "Lima", flight: "LA2045" } },
      ],
    });
    expect(click).toEqual({
      id: "app-0-0", kind: "interact", toolName: "search_flights",
      action: { kind: "click", target: { role: { role: "button", name: "Select LA2045" } } },
    });
    // The app's follow-up message and the widget state are not typed prompts.
    expect(compiled.case.steps.filter((step) => step.kind === "prompt")).toHaveLength(1);
    expect(compiled.case.inputAnswers).toEqual([
      { server: "flights", tool: "book_flight", action: "accept", content: { city: "Lima" } },
    ]);
    expect(compiled.case.toolApprovals).toEqual([
      { server: "flights", tool: "book_flight", action: "approve", times: 1 },
    ]);
  });

  it("proposes loose checks the recording satisfies", () => {
    expect(compiled.proposals.map((p) => p.assertion)).toEqual([
      { type: "toolCalledWith", toolName: "search_flights", args: { args: { to: "?" }, argumentMatching: "partial" } },
      { type: "toolCalledWith", toolName: "book_flight", args: { args: { city: "Lima", flight: "LA2045" }, argumentMatching: "partial" } },
      { type: "serverAsked", server: "flights", messageContains: "Which city?" },
      { type: "approvalDecided", server: "flights", toolName: "book_flight", decision: "approved" },
    ]);
    expect(compiled.proposals.every((p) => p.satisfied)).toBe(true);
    for (const proposal of compiled.proposals) {
      expect(compiled.case.steps.find((step) => step.id === proposal.stepId)).toMatchObject({ kind: "assert" });
    }
    expect(compiled.notes).toEqual([]);
  });

  it("is a valid suite-file case", () => {
    expect(evalSuiteFileCaseV2Schema.safeParse({ id: "c_books", ...compiled.case }).success).toBe(true);
  });

  it("caps each approval rule at what the person approved, and keeps denials apart", () => {
    const { case: testCase } = compileSessionCase({
      title: "t", messages,
      receipts: [
        receipt(3, { kind: "approval", outcome: "approved", serverName: "flights", toolName: "book_flight" }),
        receipt(4, { kind: "approval", outcome: "approved", serverName: "flights", toolName: "book_flight" }),
        receipt(5, { kind: "approval", outcome: "denied", serverName: "flights", toolName: "cancel_booking" }),
        receipt(6, { kind: "approval", outcome: "approved", actor: "model", toolName: "x" }),
      ],
    });
    expect(testCase.toolApprovals).toEqual([
      { server: "flights", tool: "book_flight", action: "approve", times: 2 },
      { server: "flights", tool: "cancel_booking", action: "deny", times: 1 },
    ]);
  });

  it("tells two questions from one tool apart by the stable part of their text", () => {
    const { case: testCase } = compileSessionCase({
      title: "t", messages,
      receipts: [
        receipt(7, { serverName: "flights", toolName: "book_flight", asked: { message: "Which city? 2026-12-12" }, reply: { content: { city: "Lima" } } }),
        receipt(8, { serverName: "flights", toolName: "book_flight", asked: { message: "Seat for passenger 2?" }, reply: { content: { seat: "1A" } } }),
      ],
    });
    expect(testCase.inputAnswers).toEqual([
      { server: "flights", tool: "book_flight", message: "Which city?", action: "accept", content: { city: "Lima" } },
      { server: "flights", tool: "book_flight", message: "Seat for passenger", action: "accept", content: { seat: "1A" } },
    ]);
  });

  it("returns notes instead of failing for what it can't compile", () => {
    const result = compileSessionCase({
      title: "t", messages,
      receipts: [receipt(9, { serverName: "flights", toolName: "book_flight", asked: { message: "Which city?" } })],
      interactions: [{ promptIndex: 0, stepIndex: 1, toolCallId: "call-search", action: "scroll", actor: "person", ok: true }],
    });
    expect(result.notes).toEqual([
      "1 app action had no element to target and was left out.",
      "The server behind the search_flights call isn't recorded, so a frozen run can't replay it.",
      "The server behind the book_flight call isn't recorded, so a frozen run can't replay it.",
      'The reply to "Which city?" wasn\'t recorded. Add it before saving.',
    ]);
    expect(result.case.inputAnswers).toBeUndefined();
    expect(compileSessionCase({ title: "t", messages: [{ role: "user", content: "[Tool run by the user: x]\nbody" }] }).notes)
      .toEqual(["This session has no prompt typed by a person to start a case from."]);
  });

  it("compiles only the turn a prompt opened", () => {
    const later = [...messages, { role: "user", content: "Cancel it" }, {
      role: "assistant", content: [{ type: "tool-call", toolCallId: "call-cancel", toolName: "cancel_booking", input: {} }],
    }];
    const result = compileSessionCase({ title: "t", messages: later, receipts, soleServer: "flights", promptIndex: 3 });
    expect(result.case.steps[0]).toMatchObject({ kind: "prompt", prompt: "Cancel it" });
    expect(result.case.inputAnswers).toBeUndefined();
    expect(result.case.toolApprovals).toBeUndefined();
  });
});

describe("a single-prompt save", () => {
  it("keeps a multi-round question, which names only its tool, on the prompt that called the tool", () => {
    // A multi-round round names the tool that asked, not the call.
    const round = receipt(3, {
      serverName: "flights", toolName: "search_flights",
      asked: { message: "Which city?", fields: ["city"] }, reply: { content: { city: "Lima" } },
    });
    const first = compileSessionCase({ title: "t", messages, receipts: [round], soleServer: "flights", promptIndex: 0 });
    expect(first.case.inputAnswers).toEqual([
      expect.objectContaining({ tool: "search_flights", content: { city: "Lima" } }),
    ]);
    const second = compileSessionCase({ title: "t", messages, receipts: [round], soleServer: "flights", promptIndex: 1 });
    expect(second.case.inputAnswers).toBeUndefined();
  });
});

describe("typing recorded as a secret", () => {
  it("keeps the placeholder in the step and asks the author to name the secret", () => {
    const result = compileSessionCase({
      title: "t", messages, soleServer: "flights",
      interactions: [{
        promptIndex: 0, stepIndex: 0, toolCallId: "call-search", toolName: "search_flights", action: "type",
        actor: "person", ok: true, locator: { role: { role: "textbox", name: "Loyalty PIN" } }, text: "{{secret:?}}",
      }],
    });
    expect(result.case.steps[1]).toMatchObject({ kind: "interact", action: { kind: "type", text: "{{secret:?}}" } });
    expect(result.notes).toContain(
      "A value typed in an app was recorded as a secret. Replace {{secret:?}} with {{secret:NAME}}, naming a project secret, before running the case."
    );
  });
});

describe("stablePart", () => {
  it("keeps the words before the first that carries a number", () => {
    expect(stablePart("Which city? (ref 81)")).toBe("Which city?");
    expect(stablePart("Seat for passenger 2?")).toBe("Seat for passenger");
    expect(stablePart("Confirm booking 4471")).toBe("Confirm booking");
    expect(stablePart("42 seats left")).toBeUndefined();
  });
});
