import { z } from "zod";

import {
  MCP_APPS_CHECK_IDS,
  type MCPAppsConformanceConfig,
  type MCPAppsConformanceSuiteConfig,
  type MCPAppsConformanceSuiteDefaults,
} from "../../apps-conformance/types.js";
import type {
  HttpServerConfig,
  StdioServerConfig,
} from "../../mcp-client-manager/types.js";
import {
  MCP_TASKS_CHECK_IDS,
  MCP_TASKS_READINESS_IDS,
  MCP_TASKS_TOOL_CHECK_IDS,
  REMOVED_MCP_TASKS_CHECK_IDS,
  RENAMED_MCP_TASKS_CHECK_IDS,
  type MCPTasksConformanceConfig,
  type RemovedMCPTasksCheckId,
  type RenamedMCPTasksCheckId,
} from "../../tasks-conformance/types.js";
import {
  handleRef,
  handleResult,
  type Equal,
  type Expect,
  type KeysCovered,
} from "./common.js";
import {
  httpServerConfig,
  serverConfig,
  stdioServerConfig,
} from "./mcp-client-manager.js";

const record = z.record(z.string(), z.unknown());

/** The Apps suite's own options; the rest of its config is the server's. */
export const appsOptions = {
  checkIds: z.array(z.enum(MCP_APPS_CHECK_IDS)).optional(),
  /** Tools the operator declares safe to call. */
  fixtures: z
    .object({
      toolCalls: z
        .array(
          z
            .object({ toolName: z.string(), arguments: record.optional() })
            .strict()
        )
        .optional(),
    })
    .strict()
    .optional(),
};

/** A current id, or a renamed or removed one the engine maps or drops. */
const tasksCheckId = z.union([
  z.enum(MCP_TASKS_CHECK_IDS),
  z.custom<RenamedMCPTasksCheckId>(
    (id) => typeof id === "string" && id in RENAMED_MCP_TASKS_CHECK_IDS
  ),
  z.custom<RemovedMCPTasksCheckId>(
    (id) => typeof id === "string" && id in REMOVED_MCP_TASKS_CHECK_IDS
  ),
]);

/** The Tasks suite's own options; the rest of its config is the server's. */
export const tasksOptions = {
  checkIds: z.array(tasksCheckId).optional(),
  readinessIds: z.array(z.enum(MCP_TASKS_READINESS_IDS)).optional(),
  toolName: z.string().optional(),
  toolArguments: record.optional(),
  /** Per check, the tool (and arguments and input) that check provokes. */
  checkOverrides: z
    .partialRecord(
      z.enum(MCP_TASKS_TOOL_CHECK_IDS),
      z
        .object({
          toolName: z.string(),
          toolArguments: record.optional(),
          inputResponses: record.optional(),
        })
        .strict()
    )
    .optional(),
  pollTimeoutMs: z.number().int().positive().optional(),
  inputResponses: record.optional(),
};

/** A server config, either transport, with a suite's own options. */
const withServer = <T extends z.ZodRawShape>(shape: T, id: string) =>
  z
    .union([
      stdioServerConfig.extend(shape).meta({ id: `${id}Stdio` }),
      httpServerConfig.extend(shape).meta({ id: `${id}Http` }),
    ])
    .meta({ id });

export const appsConformanceConfig = withServer(
  appsOptions,
  "MCPAppsConformanceConfig"
);
export const tasksConformanceConfig = withServer(
  tasksOptions,
  "MCPTasksConformanceConfig"
);

/**
 * The keys each config adds to the server config, which `KeysCovered`
 * can't see through the transport union. Not carried: `signal` can't cross
 * a process boundary; `__suppressTelemetry` is set by hosts.
 */
type ServerKeys = keyof StdioServerConfig | keyof HttpServerConfig;
type JsOnly = "signal" | "__suppressTelemetry";
type _AppsOwnKeys = Expect<
  Equal<
    Exclude<keyof MCPAppsConformanceConfig, ServerKeys>,
    keyof typeof appsOptions | JsOnly
  >
>;
type _TasksOwnKeys = Expect<
  Equal<
    Exclude<keyof MCPTasksConformanceConfig, ServerKeys>,
    keyof typeof tasksOptions | JsOnly
  >
>;

const appsRunOptions = z.object(appsOptions).strict();

type _AppsDefaultKeys = Expect<
  KeysCovered<
    z.infer<typeof appsRunOptions>,
    MCPAppsConformanceSuiteDefaults,
    JsOnly
  >
>;

export const appsConformanceSuiteConfig = z
  .object({
    name: z.string().optional(),
    target: serverConfig,
    defaults: appsRunOptions.optional(),
    runs: z.array(appsRunOptions.extend({ label: z.string().optional() })),
  })
  .strict()
  .meta({ id: "MCPAppsConformanceSuiteConfig" });

type _AppsSuiteKeys = Expect<
  KeysCovered<
    z.infer<typeof appsConformanceSuiteConfig>,
    MCPAppsConformanceSuiteConfig,
    "__suppressTelemetry"
  >
>;

const run = {
  params: z.object({ self: handleRef }).strict(),
  result: z.unknown(),
};

/** Results stay in the engine as `ConformanceResult` handles (D56). */
export const appsTasksConformanceMethods = {
  "MCPAppsConformanceTest.new": {
    params: z.object({ config: appsConformanceConfig }).strict(),
    result: handleResult,
  },
  "MCPAppsConformanceTest.run": run,
  "MCPAppsConformanceSuite.new": {
    params: z.object({ config: appsConformanceSuiteConfig }).strict(),
    result: handleResult,
  },
  "MCPAppsConformanceSuite.run": run,
  "MCPTasksConformanceTest.new": {
    params: z.object({ config: tasksConformanceConfig }).strict(),
    result: handleResult,
  },
  "MCPTasksConformanceTest.run": run,
} as const;

/** Compile-time drift checks; see `KeysCovered`. */
export type AppsTasksDriftChecks = [
  _AppsOwnKeys,
  _TasksOwnKeys,
  _AppsDefaultKeys,
  _AppsSuiteKeys,
];
