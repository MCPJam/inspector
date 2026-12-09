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

  it("validates the authored shape", () => {
    expect(predicateSchema.safeParse({ type: "serverAsked", messageContains: "" }).success).toBe(false);
    expect(predicateSchema.safeParse({ type: "approvalDecided", toolName: "x", decision: "maybe" }).success).toBe(false);
    expect(predicateSchema.safeParse({ type: "approvalDecided", toolName: "x", decision: "denied", minCount: 1 }).success).toBe(true);
  });
});
