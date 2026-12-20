import { describe, expect, it } from "vitest";
import type { Predicate } from "@/shared/eval-matching";
import { WIDGET_ASSERTION_LABELS, type WidgetAssertion } from "@/shared/steps";
import { assertionSummary } from "../case-steps/assertion-summary";

const summary = (assertion: Predicate | WidgetAssertion, inline = true) => {
  const { Icon: _icon, ...rest } = assertionSummary(assertion, inline);
  return rest;
};

describe("assertionSummary", () => {
  it.each<[string, Predicate, Record<string, string>]>([
    [
      "toolCalledWith, any arguments",
      { type: "toolCalledWith", toolName: "read_me", args: { args: {} } },
      {
        label: "Tool was called with",
        value: "read_me",
        extra: "any arguments",
      },
    ],
    [
      "toolCalledWith with arguments",
      {
        type: "toolCalledWith",
        toolName: "create_view",
        args: { args: { a: 1, b: 2 }, argumentMatching: "exact" },
      },
      {
        label: "Tool was called with",
        value: "create_view",
        extra: "2 arguments, exact match",
      },
    ],
    [
      "toolCalledWith, exact with no arguments",
      {
        type: "toolCalledWith",
        toolName: "read_me",
        args: { args: {}, argumentMatching: "exact" },
      },
      {
        label: "Tool was called with",
        value: "read_me",
        extra: "no arguments",
      },
    ],
    [
      "serverAsked, with its server",
      { type: "serverAsked", server: "flights", messageContains: "Passenger name" },
      { label: "Server asked", value: "Passenger name", extra: "on flights" },
    ],
    [
      "approvalDecided",
      { type: "approvalDecided", toolName: "book_flight", decision: "approved" },
      { label: "Approval decided", value: "book_flight", extra: "approved" },
    ],
    [
      "toolCalledWith blank",
      { type: "toolCalledWith", toolName: "", args: { args: {} } },
      {
        label: "Tool was called with",
        missing: "Fill in the assertion",
        extra: "any arguments",
      },
    ],
    [
      "responseContains",
      { type: "responseContains", needle: "Start" },
      { label: "Response contains", value: "Start" },
    ],
    [
      "responseCloseTo",
      { type: "responseCloseTo", reference: "two boxes", maxDistance: 3 },
      { label: "Response close to", value: "two boxes" },
    ],
    [
      "responseMatches",
      { type: "responseMatches", pattern: "^ok$" },
      { label: "Response matches regex", value: "/^ok$/" },
    ],
    [
      "firstToolWas",
      { type: "firstToolWas", toolName: "read_me" },
      { label: "First tool called was", value: "read_me" },
    ],
  ])("splits a … label: %s", (_name, predicate, expected) => {
    expect(summary(predicate)).toEqual(expected);
  });

  it("reads budget kinds through formatCriterion", () => {
    expect(
      summary({ type: "tokenBudgetUnder", tokens: 250000 }, false),
    ).toEqual({ label: "Token budget under 250000" });
    expect(summary({ type: "turnCountUnder", turns: 3 }, false)).toEqual({
      label: "Fewer than 3 user turns",
    });
  });

  it("uses the inline label for noToolErrors inside a step only", () => {
    expect(summary({ type: "noToolErrors" }, true).label).toBe(
      "No tool errors so far",
    );
    expect(summary({ type: "noToolErrors" }, false).label).toBe(
      "No tool errors",
    );
  });

  it("names the tools of tool-naming kinds", () => {
    expect(summary({ type: "toolNeverCalled", toolName: "rm" })).toEqual({
      label: "Tool was never called",
      value: "rm",
    });
    expect(
      summary({ type: "onlyToolsCalled", toolNames: ["a", "b"] }),
    ).toMatchObject({ value: "a, b" });
    expect(
      summary({ type: "toolCalledBefore", toolName: "a", beforeToolName: "b" }),
    ).toMatchObject({ value: "a → b" });
  });

  it("summarizes widget assertions", () => {
    expect(
      summary({ kind: "textVisible", toolName: "create_view", text: "Start" }),
    ).toEqual({
      label: WIDGET_ASSERTION_LABELS.textVisible,
      value: "Start",
      extra: "in create_view",
    });
    expect(
      summary({ kind: "widgetToolCalled", toolName: "", calledToolName: "x" }),
    ).toMatchObject({ missing: "Pick a view" });
  });
});

describe("assertionSummary outside a step", () => {
  it.each<[string, Predicate]>([
    ["widgetRendered", { type: "widgetRendered", toolName: "cart_view" }],
    [
      "toolInputMatches",
      { type: "toolInputMatches", toolName: "search", patterns: ["q="] },
    ],
    [
      "toolResultMatches",
      { type: "toolResultMatches", toolName: "search", patterns: ["ok"] },
    ],
  ])("%s names its tool in the label", (_kind, predicate) => {
    expect(summary(predicate, false).label).toContain(
      (predicate as { toolName: string }).toolName,
    );
  });

  it.each<[string, Predicate]>([
    ["widgetRendered", { type: "widgetRendered", toolName: "cart_view" }],
    [
      "toolInputMatches",
      { type: "toolInputMatches", toolName: "search", patterns: ["q="] },
    ],
    [
      "toolResultMatches",
      { type: "toolResultMatches", toolName: "search", patterns: ["ok"] },
    ],
  ])("%s names its tool inside a step too", (_kind, predicate) => {
    expect(summary(predicate, true).label).toContain(
      (predicate as { toolName: string }).toolName,
    );
  });

  it("a blank view check keeps its plain label", () => {
    expect(summary({ type: "widgetRendered" }, false).label).toBe(
      summary({ type: "widgetRendered" }, true).label,
    );
  });
});

describe("assertionSummary edge cases", () => {
  it.each(["futureKind", "constructor", "toString"])(
    "shows an unknown kind's name instead of throwing: %s",
    (type) => {
      const future = { type } as unknown as Predicate;
      expect(summary(future).label).toBe(type);
    },
  );

  it.each(["futureKind", "constructor", "toString"])(
    "shows an unknown widget kind's name, not a blank row: %s",
    (kind) => {
      const future = { kind, toolName: "v" } as unknown as WidgetAssertion;
      expect(summary(future)).toEqual({ label: kind });
    },
  );

  it("reads an empty onlyToolsCalled list as no tool", () => {
    expect(summary({ type: "onlyToolsCalled", toolNames: [] })).toEqual({
      label: "No tool should be called",
    });
  });

  const called = (role?: "advisory") =>
    ({
      type: "toolCalledWith",
      toolName: "search",
      args: { args: { q: "x" } },
      ...(role ? { role } : {}),
    }) as Predicate;

  it("grades a gating tool assert by the case's argument matching", () => {
    const { extra } = assertionSummary(called(), true, "exact");
    expect(extra).toBe("1 argument, exact match");
  });

  it("keeps an advisory tool assert's own matching", () => {
    const { extra } = assertionSummary(called("advisory"), true, "exact");
    expect(extra).toBe("1 argument, partial match");
  });
});
