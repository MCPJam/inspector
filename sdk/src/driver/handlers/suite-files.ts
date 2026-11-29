import type { EvalSuite } from "../../EvalSuite.js";
import type { HostRunner } from "../../HostRunner.js";
import type { MCPClientManager } from "../../mcp-client-manager/MCPClientManager.js";
import { z } from "zod";

import {
  allGatingScorersPassed,
  evaluationConfigSnapshotSchema,
  scoreResultSchema,
} from "../../contract/index.js";
import { traceMessagePartIndicatesToolFailure } from "../../eval-tool-execution.js";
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
import { runSuiteFile } from "../../suite-file-run/run-suite-file.js";
import type { DriverContext, MethodHandlers } from "../context.js";
import type { HandleRef } from "../protocol/common.js";
import type { suiteFileMethods } from "../protocol/suite-files.js";
import { runOptions } from "./evals.js";
import { notifier } from "./notify.js";
import { serverConfigFromWire } from "./server-config.js";

const REPORT = "StructuredRunReport";
const report = (ctx: DriverContext, self: HandleRef) =>
  ctx.get<StructuredRunReport>(self, REPORT);

const runner = (ctx: DriverContext, self: HandleRef) =>
  ctx.get<HostRunner>(self, "HostRunner");

export const suiteFileHandlers: MethodHandlers<keyof typeof suiteFileMethods> =
  {
    async "functions.runSuiteFile"({ sourceText, options }, ctx) {
      const { servers, onProgress, ...rest } = options;
      const result = await runSuiteFile(sourceText, {
        ...rest,
        surface: "sdk",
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
      });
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
    async "functions.allGatingScorersPassed"({ scores, config }) {
      return allGatingScorersPassed(
        z.array(scoreResultSchema).parse(scores),
        evaluationConfigSnapshotSchema.parse(config)
      );
    },
    async "HostRunner.getHostSnapshot"({ self }, ctx) {
      return runner(ctx, self).getHostSnapshot() ?? null;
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
    async "EvalSuite.runWithClient"({ self, client, options }, ctx) {
      const suite = ctx.get<EvalSuite>(self, "EvalSuite");
      const { manager, client: names, ...rest } = client;
      const resolved = {
        ...rest,
        manager: ctx.get<MCPClientManager>(manager, "MCPClientManager"),
      };
      const run = runOptions(ctx, options ?? {});
      // The two overloads differ only in whether `client` is one name or many.
      return typeof names === "string"
        ? suite.runWithClient({ ...resolved, client: names }, run)
        : suite.runWithClient({ ...resolved, client: names }, run);
    },
  };
