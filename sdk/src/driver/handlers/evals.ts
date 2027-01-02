import type { EvalExecutionContext } from "../../eval-reported.js";
import { EvalSuite } from "../../EvalSuite.js";
import { EvalTest } from "../../EvalTest.js";
import type { HostExecutor } from "../../HostExecutor.js";
import type { DriverContext, MethodHandlers } from "../context.js";
import type { HandleRef } from "../protocol/common.js";
import type { evalMethods } from "../protocol/evals.js";
import { evaluatorFromWire, runEvaluatorFromWire } from "./evaluators.js";
import { EXECUTOR_KINDS } from "./host-runner.js";
import { awaited, notifier } from "./notify.js";

const test = (ctx: DriverContext, self: HandleRef) =>
  ctx.get<EvalTest>(self, "EvalTest");
const suite = (ctx: DriverContext, self: HandleRef) =>
  ctx.get<EvalSuite>(self, "EvalSuite");

type RunOptionParams = {
  onProgress?: { $callback: string };
  onFailure?: { $callback: string };
  onEvent?: { $callback: string };
};

/**
 * Turns the run options' callbacks into engine hooks, and makes the request's
 * cancellation, a client's `driver.cancel`, the run's signal.
 */
export function runOptions<T extends RunOptionParams>(
  ctx: DriverContext,
  { onProgress, onFailure, onEvent, ...rest }: T,
  signal: AbortSignal
) {
  return {
    ...rest,
    signal,
    ...(onProgress && { onProgress: notifier(ctx, onProgress, "onProgress") }),
    ...(onFailure && { onFailure: notifier(ctx, onFailure, "onFailure") }),
    ...(onEvent && { onEvent: awaited(ctx, onEvent) }),
  };
}

export const evalHandlers: MethodHandlers<keyof typeof evalMethods> = {
  async "EvalTest.new"({ config }, ctx) {
    const { evaluators, runEvaluators, ...rest } = config;
    const executeInClient = ctx.callback(config.execute);
    const created = new EvalTest({
      ...rest,
      ...(evaluators && {
        evaluators: {
          mode: evaluators.mode,
          list: evaluators.list.map((wire) => evaluatorFromWire(ctx, wire)),
        },
      }),
      ...(runEvaluators && {
        runEvaluators: runEvaluators.map((wire) =>
          runEvaluatorFromWire(ctx, wire)
        ),
      }),
      // The executor and context live in the driver for the length of one
      // attempt; the client calls back into them by handle.
      execute: (executor: HostExecutor, context: EvalExecutionContext) =>
        ctx.withHandles(
          [
            ["HostExecutor", executor],
            ["EvalExecutionContext", context],
          ],
          async ([executorRef, contextRef]) => {
            await executeInClient({
              executor: executorRef,
              context: contextRef,
            });
          }
        ),
    });
    return { handle: ctx.handles.put("EvalTest", created) };
  },
  async "EvalTest.run"({ self, executor, options }, ctx, signal) {
    return test(ctx, self).run(
      ctx.get<HostExecutor>(executor, ...EXECUTOR_KINDS),
      runOptions(ctx, options, signal)
    );
  },
  async "EvalSuite.new"({ config }, ctx) {
    const { defaults, ...rest } = config ?? {};
    const created = new EvalSuite({
      ...rest,
      ...(defaults && {
        defaults: {
          ...(defaults.iterations !== undefined && {
            iterations: defaults.iterations,
          }),
          ...(defaults.evaluators && {
            evaluators: defaults.evaluators.map((wire) =>
              evaluatorFromWire(ctx, wire)
            ),
          }),
        },
      }),
    });
    return { handle: ctx.handles.put("EvalSuite", created) };
  },
  async "EvalSuite._add"({ self, test: added }, ctx) {
    suite(ctx, self).add(test(ctx, added));
    return null;
  },
  async "EvalSuite.run"({ self, executor, options }, ctx, signal) {
    return suite(ctx, self).run(
      ctx.get<HostExecutor>(executor, ...EXECUTOR_KINDS),
      runOptions(ctx, options ?? {}, signal)
    );
  },
  async "EvalTest.accuracy"({ self }, ctx) {
    return test(ctx, self).accuracy();
  },
  async "EvalTest.precision"({ self }, ctx) {
    return test(ctx, self).precision();
  },
  async "EvalTest.recall"({ self }, ctx) {
    return test(ctx, self).recall();
  },
  async "EvalTest.truePositiveRate"({ self }, ctx) {
    return test(ctx, self).truePositiveRate();
  },
  async "EvalTest.falsePositiveRate"({ self }, ctx) {
    return test(ctx, self).falsePositiveRate();
  },
  async "EvalTest.unexpectedToolCallRate"({ self }, ctx) {
    return test(ctx, self).unexpectedToolCallRate();
  },
  async "EvalTest.averageTokenUse"({ self }, ctx) {
    return test(ctx, self).averageTokenUse();
  },
  async "EvalTest.getResults"({ self }, ctx) {
    return test(ctx, self).getResults() ?? null;
  },
  async "EvalTest.getName"({ self }, ctx) {
    return test(ctx, self).getName();
  },
  async "EvalTest.getConfig"({ self }, ctx) {
    return test(ctx, self).getConfig();
  },
  async "EvalTest.getAllIterations"({ self }, ctx) {
    return test(ctx, self).getAllIterations();
  },
  async "EvalTest.getFailedIterations"({ self }, ctx) {
    return test(ctx, self).getFailedIterations();
  },
  async "EvalTest.getSuccessfulIterations"({ self }, ctx) {
    return test(ctx, self).getSuccessfulIterations();
  },
  async "EvalTest.getFailureReport"({ self }, ctx) {
    return test(ctx, self).getFailureReport();
  },
  async "EvalSuite.accuracy"({ self }, ctx) {
    return suite(ctx, self).accuracy();
  },
  async "EvalSuite.precision"({ self }, ctx) {
    return suite(ctx, self).precision();
  },
  async "EvalSuite.recall"({ self }, ctx) {
    return suite(ctx, self).recall();
  },
  async "EvalSuite.truePositiveRate"({ self }, ctx) {
    return suite(ctx, self).truePositiveRate();
  },
  async "EvalSuite.falsePositiveRate"({ self }, ctx) {
    return suite(ctx, self).falsePositiveRate();
  },
  async "EvalSuite.unexpectedToolCallRate"({ self }, ctx) {
    return suite(ctx, self).unexpectedToolCallRate();
  },
  async "EvalSuite.averageTokenUse"({ self }, ctx) {
    return suite(ctx, self).averageTokenUse();
  },
  async "EvalSuite.getResults"({ self }, ctx) {
    return suite(ctx, self).getResults() ?? null;
  },
  async "EvalSuite.getName"({ self }, ctx) {
    return suite(ctx, self).getName();
  },
  async "EvalExecutionContext.report"({ self, id, value }, ctx) {
    ctx
      .get<EvalExecutionContext>(self, "EvalExecutionContext")
      .report(id, value);
    return null;
  },
};
