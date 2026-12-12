import { MCPAppsConformanceTest } from "../../apps-conformance/runner.js";
import { MCPAppsConformanceSuite } from "../../apps-conformance/suite.js";
import type { MCPAppsConformanceConfig } from "../../apps-conformance/types.js";
import { MCPTasksConformanceTest } from "../../tasks-conformance/runner.js";
import type { MCPTasksConformanceConfig } from "../../tasks-conformance/types.js";
import type {
  DriverContext,
  MethodHandlers,
  MethodParams,
} from "../context.js";
import type { appsTasksConformanceMethods } from "../protocol/conformance-apps-tasks.js";
import { keptResult } from "./conformance.js";
import { serverConfigFromWire } from "./server-config.js";

type WireApps = MethodParams<"MCPAppsConformanceTest.new">["config"];
type WireTasks = MethodParams<"MCPTasksConformanceTest.new">["config"];

/** The server fields convert like a connection config; the suite options pass through. */
function appsFromWire(
  ctx: DriverContext,
  config: WireApps
): MCPAppsConformanceConfig {
  const { checkIds, fixtures } = config;
  return {
    ...serverConfigFromWire(ctx, config),
    ...(checkIds && { checkIds }),
    ...(fixtures && { fixtures }),
  };
}

function tasksFromWire(
  ctx: DriverContext,
  config: WireTasks
): MCPTasksConformanceConfig {
  const {
    checkIds,
    readinessIds,
    toolName,
    toolArguments,
    checkOverrides,
    pollTimeoutMs,
    inputResponses,
  } = config;
  return {
    ...serverConfigFromWire(ctx, config),
    ...(checkIds && { checkIds }),
    ...(readinessIds && { readinessIds }),
    ...(toolName !== undefined && { toolName }),
    ...(toolArguments && { toolArguments }),
    ...(checkOverrides && { checkOverrides }),
    ...(pollTimeoutMs !== undefined && { pollTimeoutMs }),
    ...(inputResponses && { inputResponses }),
  };
}

const created = (ctx: DriverContext, kind: string, value: unknown) => ({
  handle: ctx.handles.put(kind, value),
});

export const appsTasksConformanceHandlers: MethodHandlers<
  keyof typeof appsTasksConformanceMethods
> = {
  async "MCPAppsConformanceTest.new"({ config }, ctx) {
    const test = new MCPAppsConformanceTest(appsFromWire(ctx, config));
    return created(ctx, "MCPAppsConformanceTest", test);
  },
  async "MCPAppsConformanceTest.run"({ self }, ctx) {
    const test = ctx.get<MCPAppsConformanceTest>(
      self,
      "MCPAppsConformanceTest"
    );
    return keptResult(ctx, await test.run());
  },
  async "MCPAppsConformanceSuite.new"({ config }, ctx) {
    const { target, ...rest } = config;
    const suite = new MCPAppsConformanceSuite({
      ...rest,
      target: serverConfigFromWire(ctx, target),
    });
    return created(ctx, "MCPAppsConformanceSuite", suite);
  },
  async "MCPAppsConformanceSuite.run"({ self }, ctx) {
    const suite = ctx.get<MCPAppsConformanceSuite>(
      self,
      "MCPAppsConformanceSuite"
    );
    return keptResult(ctx, await suite.run());
  },
  async "MCPTasksConformanceTest.new"({ config }, ctx) {
    const test = new MCPTasksConformanceTest(tasksFromWire(ctx, config));
    return created(ctx, "MCPTasksConformanceTest", test);
  },
  async "MCPTasksConformanceTest.run"({ self }, ctx) {
    const test = ctx.get<MCPTasksConformanceTest>(
      self,
      "MCPTasksConformanceTest"
    );
    return keptResult(ctx, await test.run());
  },
};
