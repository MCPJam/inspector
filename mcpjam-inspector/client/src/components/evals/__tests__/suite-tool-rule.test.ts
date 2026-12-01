import { describe, expect, it } from "vitest";
import { approvedRuleDigests } from "../suite-tool-rule";
import { approvalArgsDigest } from "../../../../../server/utils/harness/forwarding/approval-bindings";

const content = { tray: "lilac" };
const response = { action: "accept" as const, content };
const requestedSchema = {
  type: "object",
  properties: { tray: { type: "string", enum: ["lilac", "amber"] } },
  required: ["tray"],
};
const form = {
  tool: "choose_tray",
  server: "FormFixture",
  message: "Which tray?",
  schemaText: JSON.stringify(requestedSchema),
  replyText: JSON.stringify(response),
  answers: [
    {
      ...response,
      server: "FormFixture",
      tool: "choose_tray",
      message: "tray?",
    },
  ],
};

describe("approved suite tool rule authoring", () => {
  it("uses the wire digest for exact reordered arguments and the existing case reply", () => {
    expect(approvedRuleDigests('{"b":2,"a":1}', form)).toEqual({
      argumentsDigest: approvalArgsDigest({ a: 1, b: 2 }),
      formFixtureDigest: approvalArgsDigest({
        message: "Which tray?",
        requestedSchema,
        response,
      }),
    });
    expect(approvedRuleDigests("{}")).toEqual({
      argumentsDigest: approvalArgsDigest({}),
    });
  });
  it("requires the first matching saved reply and exact valid schema, and rejects secret references", () => {
    expect(() =>
      approvedRuleDigests("{}", {
        ...form,
        answers: [{ action: "decline" }, ...form.answers],
      }),
    ).toThrow("first matching");
    expect(() =>
      approvedRuleDigests("{}", { ...form, server: "different" }),
    ).toThrow("matching this server");
    expect(() =>
      approvedRuleDigests("{}", {
        ...form,
        schemaText: JSON.stringify({
          ...requestedSchema,
          required: ["missing"],
        }),
      }),
    ).toThrow();
    expect(() =>
      approvedRuleDigests("{}", {
        ...form,
        replyText:
          '{"action":"accept","content":{"tray":"{{secret:example}}"}}',
      }),
    ).toThrow("nonsecret");
    expect(() => approvedRuleDigests("[]")).toThrow("JSON object");
    expect(() =>
      approvedRuleDigests(JSON.stringify({ value: "x".repeat(8192) })),
    ).toThrow("8 KiB");
  });
});
