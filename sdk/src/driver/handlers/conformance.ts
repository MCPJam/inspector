import { runConformance } from "../../conformance-run.js";
import {
  renderConformanceReportJson,
  renderConformanceReportJUnitXml,
  toConformanceReport,
  type ConformanceReport,
  type SupportedConformanceResult,
} from "../../conformance-reporting.js";
import { MCPConformanceTest } from "../../mcp-conformance/runner.js";
import { MCPConformanceSuite } from "../../mcp-conformance/suite.js";
import { OAuthConformanceTest } from "../../oauth-conformance/runner.js";
import { OAuthConformanceSuite } from "../../oauth-conformance/suite.js";
import type { OAuthConformanceAuthConfig } from "../../oauth-conformance/types.js";
import type {
  DriverContext,
  MethodHandlers,
  MethodParams,
} from "../context.js";
import type { CallbackRef, HandleRef } from "../protocol/common.js";
import type { conformanceMethods } from "../protocol/conformance.js";
import { notifier } from "./notify.js";
import { eventsFromWire } from "./events.js";
import {
  serverConfigFromWire,
  serverOptionsFromWire,
} from "./server-config.js";

const RESULT = "ConformanceResult";
const REPORT = "ConformanceReport";

type WireAuth = NonNullable<
  MethodParams<"OAuthConformanceTest.new">["config"]["auth"]
>;

function authFromWire(
  ctx: DriverContext,
  auth: WireAuth
): OAuthConformanceAuthConfig {
  if (auth.mode !== "interactive") return auth;
  if (!auth.openUrl) return { mode: "interactive" };
  const open = ctx.callback(auth.openUrl);
  return {
    mode: "interactive",
    openUrl: async (url) => {
      await open(url);
    },
  };
}

/** Turns an OAuth flow's callback references into engine functions. */
function oauthFromWire<T extends { auth?: WireAuth; onProgress?: CallbackRef }>(
  ctx: DriverContext,
  { auth, onProgress, ...rest }: T
) {
  return {
    ...rest,
    ...(auth && { auth: authFromWire(ctx, auth) }),
    ...(onProgress && { onProgress: notifier(ctx, onProgress, "onProgress") }),
  };
}

/** A run's result, kept for `ConformanceResult.toReport`. */
export const keptResult = <T>(ctx: DriverContext, value: T) =>
  kept(ctx, RESULT, value);

const kept = <T>(ctx: DriverContext, kind: string, value: T) => ({
  handle: ctx.handles.put(kind, value),
  data: value,
});

const created = (ctx: DriverContext, kind: string, value: unknown) => ({
  handle: ctx.handles.put(kind, value),
});

export const conformanceHandlers: MethodHandlers<
  keyof typeof conformanceMethods
> = {
  async "MCPConformanceTest.new"({ config }, ctx) {
    return created(ctx, "MCPConformanceTest", new MCPConformanceTest(config));
  },
  async "MCPConformanceTest.run"({ self }, ctx) {
    const test = ctx.get<MCPConformanceTest>(self, "MCPConformanceTest");
    return kept(ctx, RESULT, await test.run());
  },
  async "MCPConformanceSuite.new"({ config }, ctx) {
    return created(ctx, "MCPConformanceSuite", new MCPConformanceSuite(config));
  },
  async "MCPConformanceSuite.run"({ self }, ctx) {
    const suite = ctx.get<MCPConformanceSuite>(self, "MCPConformanceSuite");
    return kept(ctx, RESULT, await suite.run());
  },
  async "OAuthConformanceTest.new"({ config }, ctx) {
    const test = new OAuthConformanceTest(oauthFromWire(ctx, config));
    return created(ctx, "OAuthConformanceTest", test);
  },
  async "OAuthConformanceTest.run"({ self }, ctx) {
    const test = ctx.get<OAuthConformanceTest>(self, "OAuthConformanceTest");
    return kept(ctx, RESULT, await test.run());
  },
  async "OAuthConformanceSuite.new"({ config }, ctx) {
    const { defaults, flows, ...rest } = config;
    const suite = new OAuthConformanceSuite({
      ...rest,
      ...(defaults && { defaults: oauthFromWire(ctx, defaults) }),
      flows: flows.map((flow) => oauthFromWire(ctx, flow)),
    });
    return created(ctx, "OAuthConformanceSuite", suite);
  },
  async "OAuthConformanceSuite.run"({ self }, ctx) {
    const suite = ctx.get<OAuthConformanceSuite>(self, "OAuthConformanceSuite");
    return kept(ctx, RESULT, await suite.run());
  },
  async "ConformanceResult.toReport"({ self, options }, ctx) {
    const result = ctx.get<SupportedConformanceResult>(self, RESULT);
    return kept(ctx, REPORT, toConformanceReport(result, options));
  },
  async "ConformanceReport.renderJson"({ self }, ctx: DriverContext) {
    return renderConformanceReportJson(report(ctx, self));
  },
  async "ConformanceReport.renderJunitXml"({ self }, ctx) {
    return renderConformanceReportJUnitXml(report(ctx, self));
  },
  async "functions.runConformance"({ config }, ctx, signal) {
    const { server, oauth, apps, tasks, events, onProgress, ...rest } = config;
    const run = await runConformance({
      ...rest,
      signal,
      server: serverConfigFromWire(ctx, server),
      ...(events && { events: eventsFromWire(ctx, events) }),
      ...(apps && { apps: serverOptionsFromWire(ctx, apps) }),
      ...(tasks && { tasks: serverOptionsFromWire(ctx, tasks) }),
      ...(oauth && { oauth: oauthFromWire(ctx, oauth) }),
      ...(onProgress && {
        onProgress: notifier(ctx, onProgress, "onProgress"),
      }),
    });
    const reports = Object.entries(run.reports).flatMap(([kind, value]) =>
      value ? [[kind, kept(ctx, REPORT, value)] as const] : []
    );
    return { ...run, reports: Object.fromEntries(reports) };
  },
};

function report(ctx: DriverContext, self: HandleRef): ConformanceReport {
  return ctx.get<ConformanceReport>(self, REPORT);
}
