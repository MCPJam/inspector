import type { EvalExecutionContext } from "../../eval-reported.js";
import { EvalSuite } from "../../EvalSuite.js";
import { EvalTest } from "../../EvalTest.js";
import type { HostExecutor } from "../../HostExecutor.js";
import type { MethodHandlers } from "../context.js";
import type { evalMethods } from "../protocol/evals.js";
import { EXECUTOR_KINDS } from "./host-runner.js";

export const evalHandlers: MethodHandlers<keyof typeof evalMethods> = {
  async "EvalTest.new"({ config }, ctx) {
    const executeInClient = ctx.callback(config.execute);
    const test = new EvalTest({
      ...config,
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
    return { handle: ctx.handles.put("EvalTest", test) };
  },
  async "EvalTest.run"({ self, executor, options }, ctx) {
    return ctx
      .get<EvalTest>(self, "EvalTest")
      .run(ctx.get<HostExecutor>(executor, ...EXECUTOR_KINDS), options);
  },
  async "EvalSuite.new"({ config }, ctx) {
    return { handle: ctx.handles.put("EvalSuite", new EvalSuite(config)) };
  },
  async "EvalSuite.add"({ self, test }, ctx) {
    ctx
      .get<EvalSuite>(self, "EvalSuite")
      .add(ctx.get<EvalTest>(test, "EvalTest"));
    return null;
  },
  async "EvalSuite.run"({ self, executor, options }, ctx) {
    return ctx
      .get<EvalSuite>(self, "EvalSuite")
      .run(ctx.get<HostExecutor>(executor, ...EXECUTOR_KINDS), options ?? {});
  },
  async "EvalExecutionContext.report"({ self, id, value }, ctx) {
    ctx
      .get<EvalExecutionContext>(self, "EvalExecutionContext")
      .report(id, value);
    return null;
  },
};
