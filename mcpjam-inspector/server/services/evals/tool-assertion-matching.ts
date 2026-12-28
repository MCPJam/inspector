import {
  MATCH_OPTIONS_DEFAULTS,
  resolveMatchOptions,
  type EvalMatchOptions,
} from "@mcpjam/sdk/matchers";
import { checkRole } from "@mcpjam/sdk/predicates";
import { isWidgetAssertion, type PromptTurn, type TestStep } from "@/shared/steps";

/** Hash the effective matcher rules. An explicit mode equal to its default has no effect. */
export function scoreMatchOptionsFor(
  options: EvalMatchOptions | undefined,
  turns: readonly PromptTurn[],
): Record<string, unknown> {
  const resolved = resolveMatchOptions(undefined, options);
  const overrides = turns.flatMap((turn, index) =>
    Object.entries(turn.expectedArgumentModes ?? {}).flatMap(([call, mode]) =>
      mode === resolved.argumentMatching ? [] : [[index, Number(call), mode]],
    ),
  );
  return overrides.length
    ? { ...resolved, explicitArgumentModes: overrides }
    : resolved;
}

/**
 * Required tool checks also become case matcher expectations. Apply the
 * case mode to their execution copy so a skipped check and a completed one
 * describe the same scorer. Leave the authored steps in the case snapshot.
 */
export function withCaseArgumentMatching(
  steps: TestStep[],
  options?: EvalMatchOptions,
): TestStep[] {
  const mode = options?.argumentMatching;
  // An absent mode already means partial. Keep its existing scorer identity.
  if (!mode || mode === MATCH_OPTIONS_DEFAULTS.argumentMatching) return steps;
  return steps.map((step) => {
    if (step.kind !== "assert") return step;
    const { assertion } = step;
    if (
      isWidgetAssertion(assertion) ||
      assertion.type !== "toolCalledWith" ||
      checkRole(assertion) === "advisory" ||
      assertion.args.argumentMatching !== undefined
    ) {
      return step;
    }
    return {
      ...step,
      assertion: {
        ...assertion,
        args: { ...assertion.args, argumentMatching: mode },
      },
    };
  });
}
