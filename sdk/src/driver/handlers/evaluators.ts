import { z } from "zod";

import type { EvaluatorOverride } from "../../EvalTest.js";
import { assertion, judge, type JudgeOptions } from "../../evaluators/index.js";
import type { RunEvaluator } from "../../run-evaluators.js";
import type { DriverContext, MethodParams } from "../context.js";
import type { CallbackRef } from "../protocol/common.js";
import { toWire } from "../wire.js";

type EvalTestConfigParams = MethodParams<"EvalTest.new">["config"];
type WireEvaluator = NonNullable<
  EvalTestConfigParams["evaluators"]
>["list"][number];
type WireRunEvaluator = NonNullable<
  EvalTestConfigParams["runEvaluators"]
>[number];
type Evaluator = EvaluatorOverride["list"][number];

/** What a client's `evaluate` may answer: the engine's raw outcome kinds. */
export const rawOutcome = z.discriminatedUnion("kind", [
  z.looseObject({
    kind: z.literal("scored"),
    score: z.number(),
    explanation: z.string().optional(),
  }),
  z.looseObject({
    kind: z.literal("skipped"),
    explanation: z.string().optional(),
  }),
  z.looseObject({
    kind: z.literal("not_applicable"),
    explanation: z.string().optional(),
  }),
]);

/** What a client's run evaluator answers: an outcome and its coverage. */
export const runOutcome = z.object({
  outcome: rawOutcome,
  observation: z.looseObject({
    eligibleIterations: z.number().int().min(0),
    exclusions: z.array(
      z.object({ iterationId: z.string(), reason: z.string() })
    ),
  }),
});

function evaluating<T extends z.ZodType>(
  ctx: DriverContext,
  ref: CallbackRef,
  schema: T
): (context: unknown) => Promise<z.output<T>> {
  const call = ctx.callback(ref);
  // The context holds engine objects (prompt results); the client gets data.
  return async (context) => schema.parse(await call(toWire(context)));
}

/** Rebuilds an evaluator from its descriptor with the engine's factories. */
export function evaluatorFromWire(
  ctx: DriverContext,
  wire: WireEvaluator
): Evaluator {
  switch (wire.kind) {
    case "assertion":
      // The engine validates the rule and throws on one it can't run.
      return assertion(wire.input as Parameters<typeof assertion>[0]);
    case "judge":
      // Likewise: `judge()` validates its options.
      return judge(wire.options as JudgeOptions);
    case "custom":
      return {
        definition: wire.definition,
        evaluate: evaluating(ctx, wire.evaluate, rawOutcome),
        ...(wire.timeoutMs !== undefined && { timeoutMs: wire.timeoutMs }),
      };
  }
}

export function runEvaluatorFromWire(
  ctx: DriverContext,
  wire: WireRunEvaluator
): RunEvaluator {
  return {
    definition: wire.definition,
    evaluate: evaluating(ctx, wire.evaluate, runOutcome),
    ...(wire.timeoutMs !== undefined && { timeoutMs: wire.timeoutMs }),
  };
}
