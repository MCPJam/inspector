import type { EvalSuite } from "../../EvalSuite.js";
import type { HostRunner } from "../../HostRunner.js";
import type { MCPClientManager } from "../../mcp-client-manager/MCPClientManager.js";
import { z } from "zod";

import {
  allGatingEvaluatorsPassed,
  evaluationConfigSnapshotSchema,
  evaluatorResultSchema,
  scoreResultSchema,
} from "../../contract/index.js";
import type { EvalTraceInput } from "../../eval-reporting-types.js";
import {
  finalizePassedForEval,
  traceIndicatesToolExecutionFailure,
  traceMessagePartIndicatesToolFailure,
} from "../../eval-tool-execution.js";
import {
  renderStructuredRunHtml,
  renderStructuredRunJson,
  renderStructuredRunJUnitXml,
  type StructuredRunReport,
} from "../../structured-reporting.js";
import {
  formatLocalEvalRunSummary,
  isLocalEvalRunReport,
} from "../../suite-file-run/report.js";
import { runSuiteFileOn } from "../../suite-file-run/run-suite-file.js";
import { SuiteFileRunError } from "../../suite-file-run/errors.js";
import { loadDriverEvalEngine } from "../app-engine.js";
import type { McpjamInferenceConnection } from "../../suite-file-run/types.js";
import type { DriverContext, MethodHandlers } from "../context.js";
import type { CallbackRef, HandleRef } from "../protocol/common.js";
import {
  mcpjamConnection,
  type suiteFileMethods,
} from "../protocol/suite-files.js";
import { runOptions } from "./evals.js";
import { awaited, notifier } from "./notify.js";
import { serverConfigFromWire } from "./server-config.js";

const REPORT = "StructuredRunReport";
const report = (ctx: DriverContext, self: HandleRef) =>
  ctx.get<StructuredRunReport>(self, REPORT);

const runner = (ctx: DriverContext, self: HandleRef) =>
  ctx.get<HostRunner>(self, "HostRunner");

/**
 * The engine's `resolveMcpjam`, backed by the client's callback. Its answer
 * is validated, and its `getAuth` reference becomes a function the engine
 * calls for every mint, retry and revoke, so a refreshed token is used.
 */
function mcpjamResolver(
  ctx: DriverContext,
  ref: CallbackRef
): () => Promise<McpjamInferenceConnection> {
  const resolve = ctx.callback(ref);
  return async () => {
    const { getAuth, headers, ...connection } = mcpjamConnection.parse(
      await resolve()
    );
    const auth = ctx.callback(getAuth);
    return {
      ...connection,
      ...(headers && { headers }),
      getAuth: async () =>
        z
          .string()
          .min(1)
          .parse(await auth()),
    };
  };
}

export const suiteFileHandlers: MethodHandlers<keyof typeof suiteFileMethods> =
  {
    async "functions.runSuiteFile"({ sourceText, options }, ctx, signal) {
      const {
        servers,
        onProgress,
        onEvent,
        inference: { resolveMcpjam, ...inference },
        ...rest
      } = options;
      // The app's engine when it's installed, as `mcpjam test` runs it.
      const engine = await loadDriverEvalEngine().catch((error: unknown) => {
        throw new SuiteFileRunError({
          code: "SETUP_FAILED",
          phase: "setup",
          category: "setup",
          message: `MCPJam's eval engine could not be loaded: ${error instanceof Error ? error.message : String(error)}`,
        });
      });
      const result = await runSuiteFileOn(engine.runtime, sourceText, {
        ...rest,
        inference: {
          ...inference,
          ...(resolveMcpjam && {
            resolveMcpjam: mcpjamResolver(ctx, resolveMcpjam),
          }),
        },
        surface: "sdk",
        signal,
        servers: Object.fromEntries(
          Object.entries(servers).map(([name, { config, source }]) => [
            name,
            {
              config: serverConfigFromWire(ctx, config),
              ...(source !== undefined && { source }),
            },
          ])
        ),
        ...(onProgress && {
          onProgress: notifier(ctx, onProgress, "onProgress"),
        }),
        ...(onEvent && { onEvent: awaited(ctx, onEvent) }),
      });
      if (engine.warning) result.warnings.push(engine.warning);
      return {
        ...result,
        report: {
          handle: ctx.handles.put(REPORT, result.report),
          data: result.report,
        },
      };
    },
    async "StructuredRunReport.renderJson"({ self }, ctx) {
      return renderStructuredRunJson(report(ctx, self));
    },
    async "StructuredRunReport.renderJunitXml"({ self }, ctx) {
      return renderStructuredRunJUnitXml(report(ctx, self));
    },
    async "StructuredRunReport.renderHtml"({ self }, ctx) {
      return renderStructuredRunHtml(report(ctx, self));
    },
    async "StructuredRunReport.formatLocalSummary"({ self }, ctx) {
      const local = report(ctx, self);
      if (!isLocalEvalRunReport(local)) {
        throw new Error("That report isn't from a local suite-file run.");
      }
      return formatLocalEvalRunSummary(local);
    },
    async "functions.traceMessagePartIndicatesToolFailure"({ part }) {
      return traceMessagePartIndicatesToolFailure(part);
    },
    // A trace is engine-shaped data; the engine reads it defensively.
    async "functions.traceIndicatesToolExecutionFailure"({ trace }) {
      return traceIndicatesToolExecutionFailure(
        trace as EvalTraceInput | undefined
      );
    },
    async "functions.finalizePassedForEval"({ params }) {
      const { trace, ...rest } = params;
      return finalizePassedForEval({
        ...rest,
        ...(trace !== undefined && { trace: trace as EvalTraceInput }),
      });
    },
    async "functions.allGatingEvaluatorsPassed"({ results, config }) {
      return allGatingEvaluatorsPassed(
        z
          .array(z.union([evaluatorResultSchema, scoreResultSchema]))
          .parse(results),
        evaluationConfigSnapshotSchema.parse(config)
      );
    },
    async "HostRunner.getServerReplayConfigs"({ self }, ctx) {
      return runner(ctx, self).getServerReplayConfigs() ?? null;
    },
    async "MCPClientManager.getServerReplayConfigs"({ self }, ctx) {
      return (
        ctx
          .get<MCPClientManager>(self, "MCPClientManager")
          .getServerReplayConfigs() ?? null
      );
    },
    async "EvalSuite.runWithClient"({ self, client, options }, ctx, signal) {
      const suite = ctx.get<EvalSuite>(self, "EvalSuite");
      const { manager, client: names, ...rest } = client;
      const resolved = {
        ...rest,
        manager: ctx.get<MCPClientManager>(manager, "MCPClientManager"),
      };
      const run = runOptions(ctx, options ?? {}, signal);
      // The two overloads differ only in whether `client` is one name or many.
      return typeof names === "string"
        ? suite.runWithClient({ ...resolved, client: names }, run)
        : suite.runWithClient({ ...resolved, client: names }, run);
    },
  };
