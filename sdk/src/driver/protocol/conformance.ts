import { z } from "zod";

import type { RunConformanceConfig } from "../../conformance-run.js";
import { CONFORMANCE_SUITE_KINDS } from "../../conformance-run-types.js";
import type { OAuthReportOptions } from "../../conformance-reporting.js";
import { MCP_PROTOCOL_VERSIONS } from "../../mcp-client-manager/mcp-protocol-version.js";
import {
  MCP_CHECK_CATEGORIES,
  MCP_CHECK_IDS,
  MCP_LOG_LEVELS,
  MCP_READINESS_IDS,
  REMOVED_MCP_CHECK_IDS,
  RETIRED_MCP_CHECK_IDS,
  RETIRED_MCP_READINESS_IDS,
  type MCPConformanceConfig,
  type MCPConformanceSuiteConfig,
  type RemovedMCPCheckId,
  type RetiredMCPCheckId,
  type RetiredMCPReadinessId,
} from "../../mcp-conformance/types.js";
import type { OAuthProtocolVersion } from "../../oauth/state-machines/types.js";
import {
  MCP_OAUTH_READINESS_IDS,
  type OAuthConformanceConfig,
  type OAuthConformanceSuiteConfig,
  type OAuthRegistrationStrategy,
} from "../../oauth-conformance/types.js";
import {
  callbackRef,
  handleRef,
  handleResult,
  type Equal,
  type Expect,
  type KeysCovered,
} from "./common.js";
import { appsOptions, tasksOptions } from "./conformance-apps-tasks.js";
import { eventsRunOptions, runTimeoutSeconds } from "./events.js";
import {
  httpServerConfig,
  serverConfig,
  stdioServerConfig,
  type BaseOmitted,
  type HttpOmitted,
} from "./mcp-client-manager.js";

const record = z.record(z.string(), z.unknown());
const headers = z.record(z.string(), z.string());
const promptArguments = z
  .custom<Record<string, string>>(
    (value) =>
      value !== null &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.values(value).every((argument) => typeof argument === "string")
  )
  .transform((value) => Object.fromEntries(Object.entries(value)))
  .meta({
    type: "object",
    propertyNames: { type: "string" },
    additionalProperties: { type: "string" },
  });

/** A tool the operator declares safe to call. */
const toolProbe = z
  .object({ toolName: z.string(), arguments: record.optional() })
  .strict();
const logProbe = toolProbe
  .extend({ level: z.enum(MCP_LOG_LEVELS).optional() })
  .strict();
const promptOverride = z
  .object({
    promptName: z.string(),
    arguments: promptArguments.optional(),
  })
  .strict();

/** A current id, or a retired or removed one the engine maps or drops. */
const checkId = z.union([
  z.enum(MCP_CHECK_IDS),
  z.custom<RetiredMCPCheckId>(
    (id) => typeof id === "string" && id in RETIRED_MCP_CHECK_IDS
  ),
  z.custom<RemovedMCPCheckId>(
    (id) => typeof id === "string" && id in REMOVED_MCP_CHECK_IDS
  ),
]);

/** A current advice id, or a retired one the engine swaps for its check. */
const readinessId = z.union([
  z.enum(MCP_READINESS_IDS),
  z.enum(
    Object.keys(RETIRED_MCP_READINESS_IDS) as [
      RetiredMCPReadinessId,
      ...RetiredMCPReadinessId[],
    ]
  ),
]);

/** Everything a protocol run takes besides its target. */
const mcpOptions = {
  accessToken: z.string().optional(),
  customHeaders: headers.optional(),
  checkTimeout: z.number().int().positive().optional(),
  categories: z.array(z.enum(MCP_CHECK_CATEGORIES)).optional(),
  checkIds: z.array(checkId).optional(),
  readinessIds: z.array(readinessId).optional(),
  clientName: z.string().optional(),
  protocolVersion: z.enum(MCP_PROTOCOL_VERSIONS).optional(),
  inputRequiredProbe: toolProbe.optional(),
  progressProbe: toolProbe.optional(),
  logProbe: logProbe.optional(),
  logLevelFilteringProbe: logProbe.optional(),
  fixtures: z
    .object({
      toolCalls: z.array(toolProbe).optional(),
      promptGets: z
        .array(
          z
            .object({
              promptName: z.string(),
              arguments: promptArguments.optional(),
            })
            .strict()
        )
        .optional(),
    })
    .strict()
    .optional(),
  promptOverrides: z
    .partialRecord(z.enum(MCP_CHECK_IDS), promptOverride)
    .optional(),
};

/**
 * Not carried: `signal` and `fetchFn` can't cross a process boundary;
 * `__suppressTelemetry` is set by hosts that count the run themselves;
 * `loggingCapabilityProbe`, `streamNotificationsProbe`, `serverRequestsProbe`,
 * `inputRequestKeysProbe`, `inputRequestKindsProbe`,
 * `progressTokenFromActiveRequestProbe`, `progressOnlyWhileInProgressProbe`,
 * `absentParamHeaderProbe`, `missingNameHeaderErrorCodeProbe`,
 * `missingNameHeaderStatusProbe`, and `paramHeaderMismatchRejectedProbe` are
 * Inspector inputs.
 */
type JsOnly =
  | "signal"
  | "fetchFn"
  | "__suppressTelemetry"
  | "loggingCapabilityProbe"
  | "streamNotificationsProbe"
  | "serverRequestsProbe"
  | "inputRequestKeysProbe"
  | "inputRequestKindsProbe"
  | "progressTokenFromActiveRequestProbe"
  | "progressOnlyWhileInProgressProbe"
  | "absentParamHeaderProbe"
  | "missingNameHeaderErrorCodeProbe"
  | "missingNameHeaderStatusProbe"
  | "paramHeaderMismatchRejectedProbe";

export const mcpConformanceConfig = z
  .object({ serverUrl: z.string(), ...mcpOptions })
  .strict()
  .meta({ id: "MCPConformanceConfig" });

type _McpKeys = Expect<
  KeysCovered<
    z.infer<typeof mcpConformanceConfig>,
    MCPConformanceConfig,
    JsOnly
  >
>;

export const mcpConformanceSuiteConfig = z
  .object({
    name: z.string().optional(),
    serverUrl: z.string(),
    defaults: z.object(mcpOptions).strict().optional(),
    runs: z.array(
      z.object({ ...mcpOptions, label: z.string().optional() }).strict()
    ),
  })
  .strict()
  .meta({ id: "MCPConformanceSuiteConfig" });

type _McpSuiteKeys = Expect<
  KeysCovered<
    z.infer<typeof mcpConformanceSuiteConfig>,
    MCPConformanceSuiteConfig,
    "__suppressTelemetry"
  >
>;

export const OAUTH_PROTOCOL_VERSIONS = [
  "2025-03-26",
  "2025-06-18",
  "2025-11-25",
  "2026-07-28",
] as const;
export const REGISTRATION_STRATEGIES = [
  "cimd",
  "dcr",
  "preregistered",
] as const;

type _OAuthEnums = [
  Expect<Equal<(typeof OAUTH_PROTOCOL_VERSIONS)[number], OAuthProtocolVersion>>,
  Expect<
    Equal<(typeof REGISTRATION_STRATEGIES)[number], OAuthRegistrationStrategy>
  >,
];

/** Everything an OAuth flow takes besides its target. */
const oauthOptions = {
  protocolVersion: z.enum(OAUTH_PROTOCOL_VERSIONS),
  registrationStrategy: z.enum(REGISTRATION_STRATEGIES),
  auth: z
    .discriminatedUnion("mode", [
      z
        .object({
          mode: z.literal("interactive"),
          /** Opens the authorization URL; the default opens a browser. */
          openUrl: callbackRef.optional(),
        })
        .strict(),
      z.object({ mode: z.literal("headless") }).strict(),
      z
        .object({
          mode: z.literal("client_credentials"),
          clientId: z.string(),
          clientSecret: z.string(),
        })
        .strict(),
    ])
    .optional(),
  client: z
    .object({
      preregistered: z
        .object({ clientId: z.string(), clientSecret: z.string().optional() })
        .strict()
        .optional(),
      /** RFC 7591 client metadata, in its own snake_case names. */
      dynamicRegistration: z.looseObject({}).optional(),
      clientIdMetadataUrl: z.string().optional(),
    })
    .strict()
    .optional(),
  scopes: z.string().optional(),
  customHeaders: headers.optional(),
  redirectUrl: z.string().optional(),
  allowPrivateNetwork: z.boolean().optional(),
  stepTimeout: z.number().int().positive().optional(),
  verification: z
    .object({
      profile: z
        .object({
          enabled: z.boolean().optional(),
          expectSameAccount: z.boolean().optional(),
        })
        .strict()
        .optional(),
      listTools: z.boolean().optional(),
      callTool: z
        .object({ name: z.string(), params: record.optional() })
        .strict()
        .optional(),
      timeout: z.number().int().positive().optional(),
    })
    .strict()
    .optional(),
  oauthConformanceChecks: z.boolean().optional(),
  readinessIds: z.array(z.enum(MCP_OAUTH_READINESS_IDS)).optional(),
  /** The tool and the scope to leave out for `oauth_insufficient_scope_403`. */
  insufficientScopeProbe: z
    .object({
      toolName: z.string().optional(),
      scope: z.string().optional(),
      arguments: record.optional(),
    })
    .strict()
    .optional(),
  /** Called with each progress message; not waited on. */
  onProgress: callbackRef.optional(),
};

export const oauthConformanceConfig = z
  .object({ serverUrl: z.string(), ...oauthOptions })
  .strict()
  .meta({ id: "OAuthConformanceConfig" });

type _OAuthKeys = Expect<
  KeysCovered<
    z.infer<typeof oauthConformanceConfig>,
    OAuthConformanceConfig,
    JsOnly
  >
>;

const oauthFlow = z.object(oauthOptions).partial().strict();

export const oauthConformanceSuiteConfig = z
  .object({
    name: z.string().optional(),
    serverUrl: z.string(),
    defaults: oauthFlow.optional(),
    flows: z.array(oauthFlow.extend({ label: z.string().optional() }).strict()),
  })
  .strict()
  .meta({ id: "OAuthConformanceSuiteConfig" });

type _OAuthSuiteKeys = Expect<
  KeysCovered<
    z.infer<typeof oauthConformanceSuiteConfig>,
    OAuthConformanceSuiteConfig,
    "__suppressTelemetry"
  >
>;

/**
 * Every server field of either transport except the target, and except the
 * protocol pin: the run's own `protocolVersion` governs every suite.
 */
const serverFields = {
  ...stdioServerConfig.omit({ command: true, args: true }).shape,
  ...httpServerConfig.omit({
    url: true,
    mcpProtocolVersion: true,
    versionNegotiation: true,
  }).shape,
};

export const runConformanceConfig = z
  .object({
    server: serverConfig,
    suites: z.array(z.enum(CONFORMANCE_SUITE_KINDS)).optional(),
    runTimeoutSeconds: runTimeoutSeconds.optional(),
    events: eventsRunOptions.optional(),
    protocolVersion: z.enum(MCP_PROTOCOL_VERSIONS).optional(),
    protocol: z.object(mcpOptions).strict().optional(),
    oauth: z
      .object({
        serverUrl: z.string(),
        ...oauthOptions,
        registrationStrategy: z.enum([...REGISTRATION_STRATEGIES, "auto"]),
      })
      .strict()
      .optional(),
    /**
     * The Apps and Tasks suites' options, with any server field but the
     * target (`url`, `command`, `args`), which comes from `server`.
     */
    apps: z
      .object({ ...serverFields, ...appsOptions })
      .strict()
      .optional(),
    tasks: z
      .object({ ...serverFields, ...tasksOptions })
      .strict()
      .optional(),
    engineVersion: z.string().optional(),
    /** Called as each suite starts and ends; not waited on. */
    onProgress: callbackRef.optional(),
  })
  .strict()
  .meta({ id: "RunConformanceConfig" });

/**
 * Not carried, besides the JavaScript-only members: `login`, the shared login
 * the CLI passes to every suite (undocumented); `__telemetryRunSource`, which
 * labels Inspector-hosted runs.
 */
type _RunKeys = Expect<
  KeysCovered<
    z.infer<typeof runConformanceConfig>,
    RunConformanceConfig,
    | "signal"
    | "login"
    | "onTaskProgress"
    | "__suppressTelemetry"
    | "__telemetryRunSource"
  >
>;

/** The apps and tasks options cover the engine's, less the server's own. */
type SuiteOmitted =
  "signal" | "__suppressTelemetry" | BaseOmitted | HttpOmitted;
type _RunSuiteKeys = [
  Expect<
    KeysCovered<
      NonNullable<z.infer<typeof runConformanceConfig>["apps"]>,
      NonNullable<RunConformanceConfig["apps"]>,
      SuiteOmitted
    >
  >,
  Expect<
    KeysCovered<
      NonNullable<z.infer<typeof runConformanceConfig>["tasks"]>,
      NonNullable<RunConformanceConfig["tasks"]>,
      SuiteOmitted
    >
  >,
];

const reportOptions = z
  .object({ oauthUnscoredCheckIds: z.array(z.string()).optional() })
  .strict()
  .meta({ id: "OAuthReportOptions" });

type _ReportOptionKeys = Expect<
  KeysCovered<z.infer<typeof reportOptions>, OAuthReportOptions, never>
>;

const run = {
  params: z.object({ self: handleRef }).strict(),
  result: z.unknown(),
};
const query = run;

/**
 * Results and reports stay in the engine as `ConformanceResult` and
 * `ConformanceReport` handles: each method answers `{ handle, data }`, and
 * the reporting methods take the handle back, so the engine reads its own
 * object instead of one Python rebuilt.
 */
export const conformanceMethods = {
  "MCPConformanceTest.new": {
    params: z.object({ config: mcpConformanceConfig }).strict(),
    result: handleResult,
  },
  "MCPConformanceTest.run": run,
  "MCPConformanceSuite.new": {
    params: z.object({ config: mcpConformanceSuiteConfig }).strict(),
    result: handleResult,
  },
  "MCPConformanceSuite.run": run,
  "OAuthConformanceTest.new": {
    params: z.object({ config: oauthConformanceConfig }).strict(),
    result: handleResult,
  },
  "OAuthConformanceTest.run": run,
  "OAuthConformanceSuite.new": {
    params: z.object({ config: oauthConformanceSuiteConfig }).strict(),
    result: handleResult,
  },
  "OAuthConformanceSuite.run": run,
  "ConformanceResult.toReport": {
    params: z
      .object({ self: handleRef, options: reportOptions.optional() })
      .strict(),
    result: z.unknown(),
  },
  "ConformanceReport.renderJson": query,
  "ConformanceReport.renderJunitXml": query,
  /** Its `reports` come back as `{ handle, data }`, one per suite. */
  "functions.runConformance": {
    params: z.object({ config: runConformanceConfig }).strict(),
    result: z.unknown(),
  },
} as const;

/** Compile-time drift checks; see `KeysCovered`. */
export type ConformanceDriftChecks = [
  _McpKeys,
  _McpSuiteKeys,
  _OAuthEnums,
  _OAuthKeys,
  _OAuthSuiteKeys,
  _RunKeys,
  _RunSuiteKeys,
  _ReportOptionKeys,
];
