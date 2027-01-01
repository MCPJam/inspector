import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { stepsSchema } from "../../src/contract/steps.js";
import {
  authoredEvalCaseSchema,
  authoredCaseBlockedReason,
  evalAuthoringDraftSchema,
} from "../../src/contract/eval-authoring.js";

describe("shared authoring contract", () => {
  it("keeps the worker model schema identical to the SDK step schema", () => {
    const fixture = JSON.parse(
      readFileSync(
        new URL(
          "../../src/contract/__fixtures__/eval-authoring-steps-schema.json",
          import.meta.url
        ),
        "utf8"
      )
    );
    // Native Zod conversion preserves open record values; the AI helper closes them.
    expect(fixture).toEqual(
      z.toJSONSchema(stepsSchema, { target: "draft-7", unrepresentable: "any" })
    );
  });
  it("preserves prompt-only imports and explicit-check cases", () => {
    const legacy = authoredEvalCaseSchema.parse({
      title: "Existing case",
      steps: [{ id: "p", kind: "prompt", prompt: "Find a document" }],
      expectedOutput: "Document found",
    });
    expect(authoredCaseBlockedReason(legacy)).toBeUndefined();
    expect(legacy.runs).toBe(5);
    expect(legacy.models).toEqual([]);
    const checked = authoredEvalCaseSchema.parse({
      ...legacy,
      expectedOutput: undefined,
      checks: {
        mode: "replace",
        list: [{ type: "responseContains", needle: "found" }],
      },
    });
    expect(authoredCaseBlockedReason(checked)).toBeUndefined();
  });
  it("rejects extra library evaluator tag keys in inline assertions", () => {
    expect(
      stepsSchema.safeParse([
        {
          id: "a",
          kind: "assert",
          assertion: {
            type: "noToolErrors",
            evaluator: { id: "example", version: 1, label: "Extra" },
          },
        },
      ]).success
    ).toBe(false);
  });
  it("opens an App from an entrypoint only with empty arguments", () => {
    const call = {
      id: "c",
      kind: "toolCall",
      serverName: "s",
      toolName: "show",
    };
    const parse = (step: object) => stepsSchema.safeParse([step]);
    expect(
      parse({ ...call, arguments: {}, entrypoint: "global" }).success
    ).toBe(true);
    expect(
      parse({ ...call, arguments: {}, entrypoint: "thread" }).success
    ).toBe(true);
    expect(
      parse({ ...call, arguments: {}, entrypoint: "inline" }).success
    ).toBe(false);
    const withArguments = parse({
      ...call,
      arguments: { city: "Lima" },
      entrypoint: "global",
    });
    expect(withArguments.error?.issues[0]?.message).toBe(
      "toolCall step arguments must be {} when entrypoint is set. Remove the arguments, or remove entrypoint to call the tool with them."
    );
    // A call without an entrypoint parses to exactly what was written.
    const plain = { ...call, arguments: { city: "Lima" } };
    expect(JSON.stringify(stepsSchema.parse([plain]))).toBe(
      JSON.stringify([plain])
    );
  });
  it("asserts what a view tool returned with exactly one of fields or contains", () => {
    const parse = (assertion: object) =>
      stepsSchema.safeParse([{ id: "a", kind: "assert", assertion }]).success;
    const view = {
      kind: "viewToolReturned",
      toolName: "show_parts",
      viewToolName: "read_view",
    };
    expect(parse({ ...view, contains: "washer" })).toBe(true);
    expect(
      parse({ ...view, arguments: { page: 2 }, fields: { selected: ["m6"] } })
    ).toBe(true);
    expect(parse(view)).toBe(false);
    expect(parse({ ...view, fields: { a: 1 }, contains: "a" })).toBe(false);
    expect(parse({ ...view, fields: {} })).toBe(false);
    expect(parse({ ...view, contains: "" })).toBe(false);
    expect(parse({ ...view, contains: "x".repeat(5001) })).toBe(false);
    expect(parse({ ...view, viewToolName: "", contains: "a" })).toBe(false);
    expect(parse({ ...view, contains: "a", extra: true })).toBe(false);
  });
  it("retains human evidence and revision-scoped review", () => {
    const draft = evalAuthoringDraftSchema.parse({
      version: 1,
      draftId: "d",
      revision: 2,
      case: {
        title: "Refusal",
        steps: [{ id: "p", kind: "prompt", prompt: "Invalid request" }],
        isNegativeTest: true,
      },
      issues: [],
      additions: [],
      review: "required",
      evidenceNotes: ["The project ID was supplied by the reviewer."],
    });
    expect(draft.evidenceNotes).toHaveLength(1);
    expect(draft.review).toBe("required");
  });
});
