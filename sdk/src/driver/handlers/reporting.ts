import { z } from "zod";

import type { EvalSuite } from "../../EvalSuite.js";
import type { EvalTest } from "../../EvalTest.js";
import type { HostExecutor } from "../../HostExecutor.js";
import type { MCPClientManager } from "../../mcp-client-manager/MCPClientManager.js";
import type { PromptResult } from "../../PromptResult.js";
import type { EvalResultInput } from "../../eval-reporting-types.js";
import {
  createEvalRunReporter,
  type EvalRunReporter,
} from "../../eval-run-reporter.js";
import {
  reportEvalResults,
  reportEvalResultsSafely,
} from "../../report-eval-results.js";
import { uploadEvalArtifact } from "../../upload-eval-artifact.js";
import type {
  DriverContext,
  MethodHandlers,
  MethodParams,
} from "../context.js";
import type { HandleRef } from "../protocol/common.js";
import {
  evalResultInput,
  type reportingMethods,
} from "../protocol/reporting.js";
import { EXECUTOR_KINDS } from "./host-runner.js";

const KIND = "EvalRunReporter";

type ReplaySources = {
  agent?: HandleRef;
  executor?: HandleRef;
  mcpClientManager?: HandleRef;
};

/** Resolves the replay-source handles in a reporting input. */
function withSources<T extends ReplaySources>(
  ctx: DriverContext,
  { agent, executor, mcpClientManager, ...rest }: T
) {
  return {
    ...rest,
    ...(agent && { agent: ctx.get<HostExecutor>(agent, ...EXECUTOR_KINDS) }),
    ...(executor && {
      executor: ctx.get<HostExecutor>(executor, ...EXECUTOR_KINDS),
    }),
    ...(mcpClientManager && {
      mcpClientManager: ctx.get<MCPClientManager>(
        mcpClientManager,
        "MCPClientManager"
      ),
    }),
  };
}

type WireResult =
  MethodParams<"functions.reportEvalResults">["input"]["results"][number];

/**
 * The schema checks every top-level field; only the open trace and
 * widget-snapshot objects are narrowed here, as TypeScript callers' are.
 */
function results(values: readonly WireResult[]): EvalResultInput[] {
  return values.map(({ trace, widgetSnapshots, ...rest }) => ({
    ...rest,
    ...(trace && { trace: trace as EvalResultInput["trace"] }),
    ...(widgetSnapshots && {
      widgetSnapshots: widgetSnapshots as EvalResultInput["widgetSnapshots"],
    }),
  }));
}

const parsedResults = z.array(evalResultInput);

type WireOverrides = MethodParams<"EvalRunReporter.addFromPrompt">["overrides"];

/** Narrows the open widget-snapshot objects in prompt overrides. */
function overrides(values: WireOverrides) {
  if (!values) return undefined;
  const { widgetSnapshots, ...rest } = values;
  return {
    ...rest,
    ...(widgetSnapshots && {
      widgetSnapshots: widgetSnapshots as EvalResultInput["widgetSnapshots"],
    }),
  };
}

const reporter = (ctx: DriverContext, self: HandleRef) =>
  ctx.get<EvalRunReporter>(self, KIND);
const prompt = (ctx: DriverContext, ref: HandleRef) =>
  ctx.get<PromptResult>(ref, "PromptResult");
const lastRun = (ctx: DriverContext, ref: HandleRef) => {
  const run = ctx.get<EvalTest>(ref, "EvalTest").getResults();
  if (!run) throw new Error("That EvalTest hasn't run yet.");
  return run;
};
const lastSuiteRun = (ctx: DriverContext, ref: HandleRef) => {
  const run = ctx.get<EvalSuite>(ref, "EvalSuite").getResults();
  if (!run) throw new Error("That EvalSuite hasn't run yet.");
  return run.tests;
};

export const reportingHandlers: MethodHandlers<keyof typeof reportingMethods> =
  {
    async "functions.reportEvalResults"({ input }, ctx) {
      return reportEvalResults({
        ...withSources(ctx, input),
        results: results(input.results),
      });
    },
    async "functions.reportEvalResultsSafely"({ input }, ctx) {
      return reportEvalResultsSafely({
        ...withSources(ctx, input),
        results: results(input.results),
      });
    },
    async "functions.uploadEvalArtifact"({ input }, ctx) {
      const { customParser, ...rest } = input;
      const parse = customParser ? ctx.callback(customParser) : undefined;
      return uploadEvalArtifact({
        ...withSources(ctx, rest),
        ...(parse && {
          customParser: async (artifact) =>
            results(parsedResults.parse(await parse(artifact))),
        }),
      });
    },
    async "EvalRunReporter.new"({ input }, ctx) {
      const { results: initial, ...rest } = input;
      const created = createEvalRunReporter({
        ...withSources(ctx, rest),
        ...(initial && { results: results(initial) }),
      });
      return { handle: ctx.handles.put(KIND, created) };
    },
    async "EvalRunReporter.add"({ self, result }, ctx) {
      reporter(ctx, self).add(results([result])[0]);
      return null;
    },
    async "EvalRunReporter.record"({ self, result }, ctx) {
      await reporter(ctx, self).record(results([result])[0]);
      return null;
    },
    async "EvalRunReporter.flush"({ self }, ctx) {
      await reporter(ctx, self).flush();
      return null;
    },
    async "EvalRunReporter.finalize"({ self }, ctx) {
      return reporter(ctx, self).finalize();
    },
    async "EvalRunReporter.getBufferedCount"({ self }, ctx) {
      return reporter(ctx, self).getBufferedCount();
    },
    async "EvalRunReporter.getAddedCount"({ self }, ctx) {
      return reporter(ctx, self).getAddedCount();
    },
    async "EvalRunReporter.setExpectedIterations"({ self, count }, ctx) {
      reporter(ctx, self).setExpectedIterations(count);
      return null;
    },
    async "EvalRunReporter.addFromPrompt"(
      { self, promptResult, overrides: wireOverrides },
      ctx
    ) {
      reporter(ctx, self).addFromPrompt(
        prompt(ctx, promptResult),
        overrides(wireOverrides)
      );
      return null;
    },
    async "EvalRunReporter.recordFromPrompt"(
      { self, promptResult, overrides: wireOverrides },
      ctx
    ) {
      await reporter(ctx, self).recordFromPrompt(
        prompt(ctx, promptResult),
        overrides(wireOverrides)
      );
      return null;
    },
    async "EvalRunReporter.addFromRun"({ self, test, options }, ctx) {
      reporter(ctx, self).addFromRun(lastRun(ctx, test), options);
      return null;
    },
    async "EvalRunReporter.recordFromRun"({ self, test, options }, ctx) {
      await reporter(ctx, self).recordFromRun(lastRun(ctx, test), options);
      return null;
    },
    async "EvalRunReporter.addFromSuiteRun"({ self, suite, options }, ctx) {
      reporter(ctx, self).addFromSuiteRun(lastSuiteRun(ctx, suite), options);
      return null;
    },
    async "EvalRunReporter.recordFromSuiteRun"({ self, suite, options }, ctx) {
      await reporter(ctx, self).recordFromSuiteRun(
        lastSuiteRun(ctx, suite),
        options
      );
      return null;
    },
  };
