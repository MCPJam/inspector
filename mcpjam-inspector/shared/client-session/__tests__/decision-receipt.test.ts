import { describe, expect, it } from "vitest";
import { buildDecisionReceipt } from "../decision-receipt";

const id = "12345678-1234-4234-a234-000000000001";
const request = { ownerId: "srv", requestId: "r" };

describe("buildDecisionReceipt", () => {
  it("records a person's answer with what was asked and the reply", () => {
    const receipt = buildDecisionReceipt({
      id, order: 5, startedAt: 1_000, decidedAt: 1_900,
      decision: { kind: "answer", request, action: "accept", content: { city: "Lima", seats: 2, tags: ["a"] } },
      context: { serverId: "srv-1", serverName: "flights", toolName: "book_flight", invocationId: "call-1", message: "Which city?", fields: ["city", "seats"] },
    });
    expect(receipt).toEqual({
      id, order: 5, actor: "person", surface: "client", kind: "question", outcome: "accepted",
      startedAt: 1_000, elapsedMs: 900, serverId: "srv-1", serverName: "flights", toolName: "book_flight",
      invocationId: "call-1", asked: { message: "Which city?", fields: ["city", "seats"] },
      reply: { content: { city: "Lima", seats: 2, tags: ["a"] } },
    });
  });

  it("records an approval and a denial without a reply", () => {
    const decide = (approved: boolean) => buildDecisionReceipt({
      id, order: 1, startedAt: 10, decidedAt: 5,
      decision: { kind: "decide", request, approved },
      context: { toolName: "book_flight", serverName: "flights", invocationId: "call-1" },
    });
    expect(decide(true)).toMatchObject({ kind: "approval", outcome: "approved", elapsedMs: 0 });
    expect(decide(false)).toMatchObject({ kind: "approval", outcome: "denied" });
    expect(decide(true)).not.toHaveProperty("reply");
  });

  it("leaves out a reply that would replay differently, and cuts the question to its limits", () => {
    const answer = (content: Record<string, unknown>) => buildDecisionReceipt({
      id, order: 1, startedAt: 0, decidedAt: 1,
      decision: { kind: "answer", request, action: "accept", content },
      context: { message: "x".repeat(600), fields: Array.from({ length: 30 }, (_, i) => `f${i}`) },
    });
    const long = answer({ note: "y".repeat(4_001) });
    expect(long).not.toHaveProperty("reply");
    expect(long?.asked?.message).toHaveLength(500);
    expect(long?.asked?.fields).toHaveLength(20);
    expect(answer({ _private: "v" })).not.toHaveProperty("reply");
    expect(answer({ nested: { a: 1 } })).not.toHaveProperty("reply");
  });

  const replyTo = (content: Record<string, unknown>) => buildDecisionReceipt({
    id, order: 1, startedAt: 0, decidedAt: 1,
    decision: { kind: "answer", request, action: "accept", content }, context: { message: "?" },
  })?.reply?.content;

  it("keeps an email answer as typed, and still keeps back credentials", () => {
    expect(replyTo({
      email: "ana@example.com", contact: "ana@example.com", password: "ana@example.com",
      note: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
    })).toEqual({
      email: "ana@example.com", contact: "ana@example.com", password: "{{secret:?}}", note: "{{secret:?}}",
    });
  });

  it("keeps back a PIN or one-time code under a plain name, but not a zip code", () => {
    expect(replyTo({
      pin: "4821", loyaltyPin: "1234", pin_code: "0000", OTP: "123456", otp: 654321, passcode: "9876",
      passphrase: "correct horse", mfaCode: "112233", "2fa": "445566", twoFactorCode: "778899", totp: "101010",
      zipCode: "94107", countryCode: "PE", spinner: "on",
    })).toEqual({
      pin: "{{secret:?}}", loyaltyPin: "{{secret:?}}", pin_code: "{{secret:?}}", OTP: "{{secret:?}}",
      otp: "{{secret:?}}", passcode: "{{secret:?}}", passphrase: "{{secret:?}}", mfaCode: "{{secret:?}}",
      "2fa": "{{secret:?}}", twoFactorCode: "{{secret:?}}", totp: "{{secret:?}}",
      zipCode: "94107", countryCode: "PE", spinner: "on",
    });
  });

  it("records a decline with no reply and ignores other decisions", () => {
    expect(buildDecisionReceipt({
      id, order: 1, startedAt: 0, decidedAt: 1,
      decision: { kind: "answer", request, action: "decline", content: { city: "Lima" } }, context: { message: "Which city?" },
    })).toMatchObject({ outcome: "declined", asked: { message: "Which city?" } });
    expect(buildDecisionReceipt({
      id, order: 1, startedAt: 0, decidedAt: 1, decision: { kind: "consent", request, approved: true }, context: {},
    })).toBeUndefined();
  });
});
