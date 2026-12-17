import { canonicalDigest, definitionHash } from "@mcpjam/sdk/contract";
import { evaluatePredicates } from "@mcpjam/sdk/predicates";
import { isWidgetAssertion, resolveCasePromptTurns, type TestStep } from "@/shared/steps";
import type { EvalMatchOptions } from "@mcpjam/sdk/matchers";
import { expect, it } from "vitest";
import { buildEvalIterationVerdict } from "../iteration-verdict";
import { HOSTED_TOOL_ARGUMENTS_SCORER_ID } from "../score-definitions";
import { buildHostedScoreContract } from "../score-rows";
import { buildStepCheckResults } from "../step-verdict-adapters";
import { scoreMatchOptionsFor, withCaseArgumentMatching } from "../tool-assertion-matching";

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

type MatchingFixture = {
  inherited?: EvalMatchOptions["argumentMatching"];
  explicit?: EvalMatchOptions["argumentMatching"];
  missing?: boolean;
  advisory?: boolean;
  assertionPasses?: boolean;
  passes: boolean;
};

it.each<MatchingFixture>([
  { inherited: "exact", passes: false },
  { inherited: "partial", passes: true },
  { inherited: "exact", explicit: "partial", passes: true },
  { inherited: "partial", explicit: "exact", passes: false },
  { inherited: "ignore", explicit: "exact", passes: false },
  { inherited: "exact", explicit: "ignore", passes: true },
  { inherited: "exact", missing: true, passes: false },
  { inherited: "partial", missing: true, passes: false },
  { inherited: undefined, passes: true },
  { inherited: "exact", advisory: true, passes: true },
  { inherited: "partial", explicit: "exact", advisory: true, assertionPasses: false, passes: true },
])("aligns the assertion, matcher and score rows for %j", (fixture) => {
  const { inherited, explicit, missing, advisory, passes } = fixture;
  const steps: TestStep[] = [
    { id: "p", kind: "prompt", prompt: "Echo the fixture" },
    {
      id: "a",
      kind: "assert",
      assertion: {
        ...check,
        role: advisory ? "advisory" : "required",
        args: {
          args: { message: "match fixture" },
          ...(explicit && { argumentMatching: explicit }),
        },
      },
    },
  ];
  const authoredHash = canonicalDigest(steps);
  const matchOptions = inherited ? { argumentMatching: inherited } : undefined;
  const calls = missing ? [] : [
    { toolName: "echo", arguments: { message: "match fixture", extra: true } },
  ];
  const step = withCaseArgumentMatching(steps, matchOptions)[1];
  if (step.kind !== "assert" || isWidgetAssertion(step.assertion) || step.assertion.type !== "toolCalledWith") {
    throw new Error("Expected the tool assertion");
  }
  const [checkResult] = evaluatePredicates({ toolCalls: calls }, [step.assertion]);
  const turnCheckResults = [
    { ...checkResult, scope: { kind: "turn" as const, promptIndex: 0 } },
  ];
  const promptTurns = resolveCasePromptTurns({ steps }, true);
  const { evaluation, passed, predicateResults } = buildEvalIterationVerdict({
    promptTurns,
    toolsCalledByPrompt: [calls],
    isNegativeTest: false,
    effectivePredicates: undefined,
    trace: undefined,
    usage: undefined,
    renderObservations: undefined,
    iterationError: undefined,
    failOnToolError: false,
    pinnedToolErrors: [],
    scriptedCheckFailures: [],
    matchOptions,
    turnCheckResults,
  });
  const contract = buildHostedScoreContract({
    evaluation,
    predicateResults,
    matchOptions: scoreMatchOptionsFor(matchOptions, promptTurns),
  });
  expect(checkResult.passed).toBe(fixture.assertionPasses ?? passes);
  expect(evaluation.promptSummaries[0]).toMatchObject({
    actualToolCalls: calls,
    passed: passes,
  });
  expect(passed).toBe(passes);
  const toolScores = contract.scores.filter((row) => row.scorerId.startsWith("toolCalls:"));
  expect(toolScores.every((row) => row.passed === true)).toBe(passes);
  const checksArguments = !advisory && (explicit ?? inherited) !== "ignore";
  expect(
    toolScores.some((row) => row.scorerId === HOSTED_TOOL_ARGUMENTS_SCORER_ID),
  ).toBe(checksArguments);
  expect(
    contract.evaluationConfig.definitions.some(
      (row) => row.scorerId === HOSTED_TOOL_ARGUMENTS_SCORER_ID,
    ),
  ).toBe(checksArguments);
  for (const score of toolScores) {
    const definition = contract.evaluationConfig.definitions.find(
      (row) => row.scorerId === score.scorerId,
    );
    expect(definition && definitionHash(definition)).toBe(score.definitionHash);
  }
  if (explicit && explicit !== inherited && !advisory) {
    const ordinaryTurns = resolveCasePromptTurns({ steps });
    expect(scoreMatchOptionsFor(matchOptions, promptTurns)).toMatchObject({
      explicitArgumentModes: [[0, 0, explicit]],
    });
    const ordinary = buildHostedScoreContract({
      evaluation,
      matchOptions: scoreMatchOptionsFor(matchOptions, ordinaryTurns),
    });
    const matchHash = (config: typeof contract.evaluationConfig) =>
      config.definitions.find((row) => row.scorerId === "toolCalls:match")
        ?.implementationHash;
    expect(matchHash(contract.evaluationConfig)).not.toBe(matchHash(ordinary.evaluationConfig));
  }
  expect(canonicalDigest(steps)).toBe(authoredHash);
});
