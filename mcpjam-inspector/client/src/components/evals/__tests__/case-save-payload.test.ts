import { describe, expect, it } from "vitest";
import type { TestStep } from "@/shared/steps";
import {
  advancedConfigForUpdate,
  buildCaseSavePayload,
  buildCaseUpdatePayload,
  buildDraftTestCase,
  normalizeAdvancedConfig,
  type CaseSaveForm,
} from "../case-save-payload";
import { loadCaseSteps } from "../load-case-steps";
import type { EvalCase } from "../types";

const steps: TestStep[] = [
  { id: "p1", kind: "prompt", prompt: "Draw a box" },
  {
    id: "a1",
    kind: "assert",
    assertion: {
      type: "toolCalledWith",
      toolName: "create_view",
      args: { args: {} },
    },
  },
];

const form = (over: Partial<CaseSaveForm> = {}): CaseSaveForm => ({
  title: "Case",
  runs: 3,
  steps,
  ...over,
});

describe("buildCaseSavePayload", () => {
  it.each([
    {
      name: "inherit envelope sends an empty list",
      form: form({
        predicates: {
          mode: "inherit",
          list: [{ type: "noToolErrors" }],
        },
      }),
      check: (p: ReturnType<typeof buildCaseSavePayload>) =>
        expect(p.predicates).toEqual({ mode: "inherit", list: [] }),
    },
    {
      name: "expectedOutput is trimmed",
      form: form({ expectedOutput: "  two boxes  " }),
      check: (p: ReturnType<typeof buildCaseSavePayload>) =>
        expect(p.expectedOutput).toBe("two boxes"),
    },
    {
      name: '"" is kept to clear expectedOutput',
      form: form({ expectedOutput: "" }),
      check: (p: ReturnType<typeof buildCaseSavePayload>) =>
        expect(p.expectedOutput).toBe(""),
    },
    {
      name: "judgeConfigOverride is omitted when undefined",
      form: form(),
      check: (p: ReturnType<typeof buildCaseSavePayload>) =>
        expect("judgeConfigOverride" in p).toBe(false),
    },
  ])("$name", ({ form: input, check }) => {
    check(buildCaseSavePayload(input, { isNegativeTest: false }));
  });

  it("a negative case sends no expected tool calls", () => {
    const positive = buildCaseSavePayload(form(), { isNegativeTest: false });
    const negative = buildCaseSavePayload(form(), { isNegativeTest: true });
    expect(positive.expectedToolCalls.length).toBeGreaterThan(0);
    expect(negative.expectedToolCalls).toEqual([]);
    expect(negative.isNegativeTest).toBe(true);
    expect(negative.query).toBe("Draw a box");
  });
});

describe("buildDraftTestCase", () => {
  it("is an untitled case with the suite's models", () => {
    const cases = [
      { models: [{ provider: "openai", model: "openai/gpt-5.4-mini" }] },
    ] as Pick<EvalCase, "models">[];
    const draft = buildDraftTestCase("draft:prompt", cases as EvalCase[]);
    expect(draft).toMatchObject({
      _id: "draft:prompt",
      title: "Untitled test case",
      runs: 5,
      models: [{ provider: "openai", model: "openai/gpt-5.4-mini" }],
    });
  });

  it("falls back to the default model for an empty suite", () => {
    expect(buildDraftTestCase("draft:prompt", undefined).models).toEqual([
      { model: "anthropic/claude-haiku-4.5", provider: "anthropic" },
    ]);
  });
});

describe("normalizeAdvancedConfig", () => {
  it("drops blank settings and keeps the tool-error switch", () => {
    expect(
      normalizeAdvancedConfig({
        system: "  ",
        temperature: "",
        failOnToolError: false,
      }),
    ).toEqual({ failOnToolError: false });
    expect(normalizeAdvancedConfig({ system: "" })).toBeUndefined();
  });
});

describe("advancedConfigForUpdate", () => {
  it.each([
    {
      next: { temperature: 0.2 },
      stored: undefined,
      sent: { temperature: 0.2 },
    },
    { next: undefined, stored: { failOnToolError: false }, sent: {} },
    { next: undefined, stored: undefined, sent: undefined },
    { next: undefined, stored: { system: "" }, sent: undefined },
  ])(
    "sends $sent for next $next over stored $stored",
    ({ next, stored, sent }) => {
      expect(advancedConfigForUpdate(next, stored)).toEqual(sent);
    },
  );
});

describe("loadCaseSteps", () => {
  it("prefers the case's stored steps", () => {
    expect(loadCaseSteps({ steps })).toEqual(steps);
  });

  it("reads a missing case as no steps", () => {
    expect(loadCaseSteps(undefined)).toEqual([]);
    expect(loadCaseSteps(null)).toEqual([]);
  });

  it("bridges a case with no steps through its query", () => {
    const loaded = loadCaseSteps({ query: "List my workspaces" });
    expect(loaded[0]).toMatchObject({
      kind: "prompt",
      prompt: "List my workspaces",
    });
  });
});

describe("buildCaseUpdatePayload", () => {
  it("sends each cleared override as null", () => {
    const payload = buildCaseUpdatePayload(form(), {
      isNegativeTest: false,
      storedAdvancedConfig: undefined,
    });
    expect(payload).toMatchObject({
      matchOptions: null,
      predicates: null,
      judgeConfigOverride: null,
    });
    expect(payload.advancedConfig).toBeUndefined();
  });

  it("clears the stored replies and approval rules when the form has none, and keeps set ones", () => {
    const stored = { isNegativeTest: false, storedAdvancedConfig: undefined };
    expect(buildCaseUpdatePayload(form(), stored)).toMatchObject({
      inputAnswers: null,
      toolApprovals: null,
    });
    const inputAnswers = [{ action: "cancel" as const }];
    const toolApprovals = [{ tool: "book_flight", action: "deny" as const }];
    expect(
      buildCaseUpdatePayload(form({ inputAnswers, toolApprovals }), stored),
    ).toMatchObject({ inputAnswers, toolApprovals });
  });

  it("sends {} for a cleared advanced config and keeps a set one", () => {
    expect(
      buildCaseUpdatePayload(form(), {
        isNegativeTest: false,
        storedAdvancedConfig: { failOnToolError: false },
      }).advancedConfig,
    ).toEqual({});
    expect(
      buildCaseUpdatePayload(
        form({ advancedConfig: { failOnToolError: false } }),
        { isNegativeTest: false, storedAdvancedConfig: undefined },
      ).advancedConfig,
    ).toEqual({ failOnToolError: false });
  });
});
