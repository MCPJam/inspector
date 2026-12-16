import { canonicalDigest } from "@mcpjam/sdk/contract";
import { evaluatePredicates } from "@mcpjam/sdk/predicates";
import type { TestStep } from "@/shared/steps";
import { expect, it } from "vitest";
import { buildHostedScoreContract } from "../score-rows";
import { buildStepCheckResults } from "../step-verdict-adapters";
import { withCaseArgumentMatching } from "../tool-assertion-matching";

const check = {
  type: "toolCalledWith" as const,
  toolName: "echo",
  args: { args: { message: "hello" } },
};

it("preserves the default, explicit modes, advisory checks and authored steps", () => {
  const steps: TestStep[] = [
    { id: "p", kind: "prompt", prompt: "Echo hello" },
    { id: "a", kind: "assert", assertion: { ...check, role: "required" } },
    {
      id: "b",
      kind: "assert",
      assertion: {
        ...check,
        args: { ...check.args, argumentMatching: "partial" },
      },
    },
    { id: "c", kind: "assert", assertion: { ...check, role: "advisory" } },
  ];
  const authored = canonicalDigest(steps);
  expect(withCaseArgumentMatching(steps)).toEqual(steps);
  expect(
    withCaseArgumentMatching(steps, { argumentMatching: "partial" }),
  ).toEqual(steps);
  const resolved = withCaseArgumentMatching(steps, {
    argumentMatching: "exact",
  });
  expect(resolved[1]).toMatchObject({
    assertion: { args: { argumentMatching: "exact" } },
  });
  expect(resolved.slice(2)).toEqual(steps.slice(2));
  expect(canonicalDigest(steps)).toBe(authored);
});

it("scores a skipped check under the same definition as an executed exact check", () => {
  const steps = withCaseArgumentMatching(
    [
      { id: "p", kind: "prompt", prompt: "Echo hello" },
      { id: "a", kind: "assert", assertion: check },
    ],
    { argumentMatching: "exact" },
  );
  const skipped = buildStepCheckResults(
    {
      assertionResults: [],
      skippedSteps: [
        { stepId: "a", stepIndex: 1, kind: "assert", reason: "stopped" },
      ],
    },
    steps,
  );
  const executed = evaluatePredicates(
    {
      toolCalls: [
        { toolName: "echo", arguments: { message: "hello", extra: true } },
      ],
    },
    [{ ...check, args: { ...check.args, argumentMatching: "exact" } }],
  );
  expect(executed[0]?.passed).toBe(false);
  const expected = buildHostedScoreContract({
    predicateResults: executed.map((row) => ({
      ...row,
      scope: { kind: "turn", promptIndex: 0 },
    })),
  });
  expect(
    buildHostedScoreContract({ predicateResults: skipped }).evaluationConfig,
  ).toEqual(expected.evaluationConfig);
});
