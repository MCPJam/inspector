import { describe, expect, it } from "vitest";
import { evaluatePredicate, predicateSchema } from "../src/predicates/index";
import type { IterationTranscript } from "../src/predicates/index";

const transcript = (clientDecisions?: IterationTranscript["clientDecisions"]): IterationTranscript => ({
  toolCalls: [],
  ...(clientDecisions && { clientDecisions }),
});

const decisions: IterationTranscript["clientDecisions"] = [
  { kind: "question", server: "flights", tool: "book_flight", message: "Which city? (ref 81)", outcome: "accepted" },
  { kind: "approval", server: "flights", tool: "book_flight", outcome: "approved" },
  { kind: "approval", server: "flights", tool: "book_flight", outcome: "denied", offRecording: true },
];

describe("client decision checks", () => {
  it("serverAsked passes on a question that contains the text, from the named server", () => {
    expect(evaluatePredicate(transcript(decisions), { type: "serverAsked", messageContains: "Which city?" }).passed).toBe(true);
    expect(evaluatePredicate(transcript(decisions), { type: "serverAsked", server: "flights", messageContains: "city" }).passed).toBe(true);
    const otherServer = evaluatePredicate(transcript(decisions), { type: "serverAsked", server: "hotels", messageContains: "city" });
    expect(otherServer.passed).toBe(false);
    expect(otherServer.reason).toContain("expected at least 1");
    expect(evaluatePredicate(transcript(decisions), { type: "serverAsked", messageContains: "city", minCount: 2 }).passed).toBe(false);
  });

  it("approvalDecided counts calls to the tool with the decision", () => {
    expect(evaluatePredicate(transcript(decisions), { type: "approvalDecided", toolName: "book_flight", decision: "approved" }).passed).toBe(true);
    expect(evaluatePredicate(transcript(decisions), { type: "approvalDecided", toolName: "book_flight", decision: "denied" }).passed).toBe(true);
    expect(evaluatePredicate(transcript(decisions), { type: "approvalDecided", toolName: "book_flight", decision: "approved", minCount: 2 }).passed).toBe(false);
    expect(evaluatePredicate(transcript(decisions), { type: "approvalDecided", toolName: "list_bookings", decision: "approved" }).passed).toBe(false);
  });

  it("fails closed when the run recorded no decisions", () => {
    const result = evaluatePredicate(transcript(), { type: "serverAsked", messageContains: "city" });
    expect(result.passed).toBe(false);
    expect(result.reason).toContain("no client decisions");
  });

  describe("serverAsked with answer", () => {
    const asked: IterationTranscript["clientDecisions"] = [
      { kind: "question", server: "cad", message: "Choose a CAD part", outcome: "accepted", content: { part: "cad://parts/bolt-m6", qty: 2 } },
      { kind: "question", server: "cad", message: "Choose a CAD part", outcome: "accepted", content: { part: "cad://parts/washer-m6", qty: 4, tags: ["steel", "m6"], rush: false } },
      { kind: "question", server: "cad", message: "Share your location?", outcome: "declined" },
    ];
    const check = (answer: Extract<Parameters<typeof evaluatePredicate>[1], { type: "serverAsked" }>["answer"], minCount?: number) =>
      evaluatePredicate(transcript(asked), { type: "serverAsked", messageContains: "Choose a CAD part", answer, ...(minCount && { minCount }) });

    it("counts only questions answered with the action and every listed field", () => {
      const result = check({ action: "accept", fields: { part: "cad://parts/washer-m6" } });
      expect(result.passed).toBe(true);
      expect(result.reason).toBe('asked 2 questions containing "Choose a CAD part"; 1 answered accept with part = "cad://parts/washer-m6"');
      expect(check({ action: "accept", fields: { part: "cad://parts/washer-m6" } }, 2).passed).toBe(false);
      expect(check({ action: "accept" }, 2).passed).toBe(true);
    });

    it("compares numbers, booleans and lists exactly, lists in order", () => {
      expect(check({ action: "accept", fields: { qty: 4, rush: false, tags: ["steel", "m6"] } }).passed).toBe(true);
      expect(check({ action: "accept", fields: { qty: "4" } }).passed).toBe(false);
      expect(check({ action: "accept", fields: { tags: ["m6", "steel"] } }).passed).toBe(false);
      expect(check({ action: "accept", fields: { tags: ["steel"] } }).passed).toBe(false);
      expect(check({ action: "accept", fields: { color: "red" } }).passed).toBe(false);
    });

    it("says what was asked and how it was answered when too few match", () => {
      const result = check({ action: "accept", fields: { part: "cad://parts/nut-m6" } });
      expect(result.passed).toBe(false);
      expect(result.reason).toBe('asked 2 questions containing "Choose a CAD part"; 0 answered accept with part = "cad://parts/nut-m6"; expected at least 1');
      expect(check({ action: "decline" }).reason).toBe('asked 2 questions containing "Choose a CAD part"; 0 answered decline; expected at least 1');
    });

    it("matches a decline by its action", () => {
      const result = evaluatePredicate(transcript(asked), { type: "serverAsked", messageContains: "location", answer: { action: "decline" } });
      expect(result.passed).toBe(true);
      expect(result.reason).toBe('asked 1 question containing "location"; 1 answered decline');
    });

    it("refuses fields that cannot be sent with the action", () => {
      const parse = (answer: unknown) => predicateSchema.safeParse({ type: "serverAsked", messageContains: "x", answer }).success;
      expect(parse({ action: "accept", fields: { city: "Lima", guests: 2, refundable: true, seats: ["12A"] } })).toBe(true);
      expect(parse({ action: "decline" })).toBe(true);
      expect(parse({ action: "decline", fields: { city: "Lima" } })).toBe(false);
      expect(parse({ action: "accept", fields: {} })).toBe(false);
      expect(parse({ action: "ignore" })).toBe(false);
      expect(parse({ action: "accept", fields: { note: "x".repeat(4000) } })).toBe(false);
      expect(parse({ action: "accept", fields: { nested: { a: 1 } } })).toBe(false);
      expect(parse({ action: "accept", extra: true })).toBe(false);
    });
  });

  it("validates the authored shape", () => {
    expect(predicateSchema.safeParse({ type: "serverAsked", messageContains: "" }).success).toBe(false);
    expect(predicateSchema.safeParse({ type: "approvalDecided", toolName: "x", decision: "maybe" }).success).toBe(false);
    expect(predicateSchema.safeParse({ type: "approvalDecided", toolName: "x", decision: "denied", minCount: 1 }).success).toBe(true);
  });
});
