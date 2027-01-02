import { describe, expect, it } from "vitest";
import {
  createToolApprovalLedger,
  partialArgumentsMatch,
  toolApprovalsSchema,
} from "../src/contract/tool-approvals";

describe("toolApprovals", () => {
  it("decides by tool, server and partial arguments; the first fitting rule wins", () => {
    const ledger = createToolApprovalLedger([
      {
        server: "flights",
        tool: "book_flight",
        arguments: { city: "Lima" },
        action: "approve",
      },
      { tool: "book_flight", action: "deny" },
    ]);
    expect(
      ledger.decide({
        server: "flights",
        tool: "book_flight",
        arguments: { city: "Lima", seats: 1 },
      })
    ).toEqual({ action: "approve", index: 0 });
    expect(
      ledger.decide({
        server: "flights",
        tool: "book_flight",
        arguments: { city: "Cusco" },
      })
    ).toEqual({ action: "deny", index: 1 });
    expect(
      ledger.decide({
        server: "hotels",
        tool: "book_flight",
        arguments: { city: "Lima" },
      })
    ).toEqual({ action: "deny", index: 1 });
    expect(ledger.decide({ tool: "list_bookings", arguments: {} })).toEqual({
      action: "deny",
      reason: "no-rule",
    });
  });

  it("caps a rule at `times` decisions per iteration, then denies as over the cap", () => {
    const rules = [
      { tool: "book_flight", action: "approve" as const, times: 1 },
    ];
    const ledger = createToolApprovalLedger(rules);
    expect(ledger.decide({ tool: "book_flight", arguments: {} })).toEqual({
      action: "approve",
      index: 0,
    });
    expect(ledger.decide({ tool: "book_flight", arguments: {} })).toEqual({
      action: "deny",
      reason: "over-cap",
      index: 0,
    });
    // A new iteration starts a new ledger.
    expect(
      createToolApprovalLedger(rules).decide({
        tool: "book_flight",
        arguments: {},
      }).action
    ).toBe("approve");
  });

  it("passes a call on from a used-up rule to the next rule that fits", () => {
    // The person approved one booking, then denied the next.
    const ledger = createToolApprovalLedger([
      { server: "flights", tool: "book_flight", action: "approve", times: 1 },
      { server: "flights", tool: "book_flight", action: "deny", times: 1 },
    ]);
    const call = { server: "flights", tool: "book_flight", arguments: {} };
    expect(ledger.decide(call)).toEqual({ action: "approve", index: 0 });
    expect(ledger.decide(call)).toEqual({ action: "deny", index: 1 });
    expect(ledger.decide(call)).toEqual({
      action: "deny",
      reason: "over-cap",
      index: 0,
    });
  });

  it("matches nested objects partially and arrays exactly", () => {
    expect(
      partialArgumentsMatch(
        { trip: { to: "LIM" } },
        { trip: { to: "LIM", from: "SCL" } }
      )
    ).toBe(true);
    expect(
      partialArgumentsMatch({ seats: ["1A"] }, { seats: ["1A", "1B"] })
    ).toBe(false);
    expect(
      partialArgumentsMatch({ when: "2026-12-12" }, { when: "Dec 12" })
    ).toBe(false);
    expect(partialArgumentsMatch({ note: null }, { note: null })).toBe(true);
  });

  it("validates the authored list", () => {
    expect(
      toolApprovalsSchema.safeParse([
        { tool: "x", action: "approve", times: 0 },
      ]).success
    ).toBe(false);
    expect(
      toolApprovalsSchema.safeParse([{ tool: "x", action: "maybe" }]).success
    ).toBe(false);
    expect(
      toolApprovalsSchema.safeParse([{ tool: "x", action: "deny", extra: 1 }])
        .success
    ).toBe(false);
    expect(
      toolApprovalsSchema.safeParse(
        Array.from({ length: 21 }, () => ({ tool: "x", action: "deny" }))
      ).success
    ).toBe(false);
    expect(
      toolApprovalsSchema.safeParse([
        {
          tool: "x",
          action: "approve",
          arguments: { note: "y".repeat(4_001) },
        },
      ]).success
    ).toBe(false);
    expect(
      toolApprovalsSchema.safeParse([
        {
          server: "flights",
          tool: "x",
          action: "approve",
          arguments: { a: 1 },
          times: 2,
        },
      ]).success
    ).toBe(true);
  });
});
