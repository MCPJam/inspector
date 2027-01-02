import { z } from "zod";

import type { FinalizeEvalPassedParams } from "../../eval-tool-execution.js";
import type { EvalSuiteClientOptions } from "../../saved-client-runner.js";
import type {
  McpjamInferenceConnection,
  RunSuiteFileOptions,
  SuiteFileInferenceOptions,
  SuiteFileServerBinding,
} from "../../suite-file-run/types.js";
import {
  callbackRef,
  handleRef,
  type Expect,
  type KeysCovered,
  type PassesThrough,
} from "./common.js";
import { evalSuiteRunOptions } from "./evals.js";
import { serverConfig } from "./mcp-client-manager.js";

const binding = z
  .object({ config: serverConfig, source: z.string().optional() })
  .strict()
  .meta({ id: "SuiteFileServerBinding" });

type _BindingKeys = Expect<
  KeysCovered<z.infer<typeof binding>, SuiteFileServerBinding, never>
>;

/**
 * What `resolveMcpjam` answers. `getAuth` is a callback too: the client
 * returns a function, which crosses as a callback reference.
 */
export const mcpjamConnection = z
  .object({
    baseUrl: z.string(),
    projectId: z.string(),
    getAuth: callbackRef,
    headers: z.record(z.string(), z.string()).optional(),
  })
  .strict();

type _ConnectionKeys = Expect<
  KeysCovered<
    z.infer<typeof mcpjamConnection>,
    McpjamInferenceConnection,
    "projectName"
  >
>;

const inference = z
  .object({
    /**
     * `mcpjam` (MCPJam-hosted inference) needs `resolveMcpjam`; without it
     * the run fails with `CREDENTIALS_MISSING`.
     */
    mode: z.enum(["auto", "byok", "mcpjam"]).optional(),
    providerKeys: z.record(z.string(), z.string()).optional(),
    baseUrls: z.record(z.string(), z.string()).optional(),
    /**
     * Called before every run; answers the MCPJam connection for hosted
     * inference. With no resolver, a run can use BYOK only.
     */
    resolveMcpjam: callbackRef.optional(),
  })
  .strict()
  .meta({ id: "SuiteFileInferenceOptions" });

type _InferenceKeys = Expect<
  KeysCovered<z.infer<typeof inference>, SuiteFileInferenceOptions, never>
>;

export const runSuiteFileOptions = z
  .object({
    servers: z.record(z.string(), binding),
    caseIds: z.array(z.string()).optional(),
    inference,
    hostTemplateId: z.string().optional(),
    importApprovals: z
      .array(z.object({ caseId: z.string(), reason: z.string() }).strict())
      .optional(),
    concurrency: z.number().int().positive().optional(),
    iterationTimeoutMs: z.number().int().positive().optional(),
    maxSteps: z.number().int().positive().optional(),
    setupTimeoutMs: z.number().int().positive().optional(),
    /** Called with each setup, case and iteration event; not waited on. */
    onProgress: callbackRef.optional(),
    /**
     * Called with each event of the run, in order; the run waits for it only
     * once it ends, for 10 seconds at most.
     */
    onEvent: callbackRef.optional(),
  })
  .strict()
  .meta({ id: "RunSuiteFileOptions" });

/**
 * Not carried: `signal` can't cross a process boundary. `surface` and
 * `clientVersion` label the caller for telemetry: the driver sets `surface`
 * to `"sdk"` and leaves `clientVersion` unset, as a TypeScript SDK caller
 * that passes none does.
 */
type _RunSuiteFileKeys = Expect<
  KeysCovered<
    z.infer<typeof runSuiteFileOptions>,
    RunSuiteFileOptions,
    | "signal"
    | "surface"
    | "clientVersion"
    | "filePath"
    | "upload"
    | "uploadReporter"
  >
>;

const clientOptions = z
  .object({
    client: z.union([z.string(), z.array(z.string())]),
    projectId: z.string(),
    apiKey: z.string(),
    /** A handle from `MCPClientManager.new`. */
    manager: handleRef,
    baseUrl: z.string().optional(),
  })
  .strict()
  .meta({ id: "EvalSuiteClientOptions" });

type _ClientKeys = Expect<
  KeysCovered<z.infer<typeof clientOptions>, EvalSuiteClientOptions, never>
>;

const record = z.record(z.string(), z.unknown());
const query = {
  params: z.object({ self: handleRef }).strict(),
  result: z.unknown(),
};

/**
 * A trace as `EvalResultInput.trace` takes it: a string, a message list, or
 * an object with `messages` and `spans`. Engine-shaped data.
 */
const traceInput = z
  .union([
    z.string(),
    z.array(z.object({ role: z.string(), content: z.unknown() }).loose()),
    record,
  ])
  .meta({ id: "EvalTraceInput" });

const finalizeParams = z
  .object({
    matchPassed: z.boolean(),
    trace: traceInput.optional(),
    iterationError: z.string().nullable().optional(),
    failOnToolError: z.boolean().optional(),
    predicateResults: z
      .array(
        z
          .object({
            passed: z.boolean(),
            predicate: z
              .object({
                role: z.enum(["gating", "advisory", "required"]).optional(),
              })
              .loose()
              .optional(),
          })
          .loose()
      )
      .optional(),
  })
  .strict()
  .meta({ id: "FinalizeEvalPassedParams" });

type _FinalizeKeys = Expect<
  KeysCovered<z.infer<typeof finalizeParams>, FinalizeEvalPassedParams, never>
>;
type _FinalizePasses = Expect<
  PassesThrough<
    z.infer<typeof finalizeParams>,
    FinalizeEvalPassedParams,
    "trace"
  >
>;

export const suiteFileMethods = {
  /**
   * The result's `report` comes back as `{ handle, data }`: the renderers
   * below are methods on that handle, so the engine renders its own report.
   */
  "functions.runSuiteFile": {
    params: z
      .object({ sourceText: z.string(), options: runSuiteFileOptions })
      .strict(),
    result: z.unknown(),
  },
  "StructuredRunReport.renderJson": query,
  "StructuredRunReport.renderJunitXml": query,
  "StructuredRunReport.renderHtml": query,
  "StructuredRunReport.formatLocalSummary": query,
  "functions.traceMessagePartIndicatesToolFailure": {
    params: z.object({ part: z.unknown() }).strict(),
    result: z.boolean(),
  },
  "functions.traceIndicatesToolExecutionFailure": {
    params: z.object({ trace: traceInput.optional() }).strict(),
    result: z.boolean(),
  },
  /** Deprecated in the engine: derive pass/fail from score rows instead. */
  "functions.finalizePassedForEval": {
    params: z.object({ params: finalizeParams }).strict(),
    result: z.boolean(),
  },
  /**
   * Validated against the engine's own schemas. A row may be an
   * `EvaluatorResult` or a legacy `ScoreResult`, as in TypeScript.
   */
  "functions.allGatingEvaluatorsPassed": {
    params: z.object({ results: z.array(record), config: record }).strict(),
    result: z.unknown(),
  },
  "HostRunner.getServerReplayConfigs": query,
  "MCPClientManager.getServerReplayConfigs": query,
  /** Runs the suite with a saved client's settings, fetched from MCPJam. */
  "EvalSuite.runWithClient": {
    params: z
      .object({
        self: handleRef,
        client: clientOptions,
        options: evalSuiteRunOptions.optional(),
      })
      .strict(),
    result: z.unknown(),
  },
} as const;

/** Compile-time drift checks; see `KeysCovered`. */
export type SuiteFileDriftChecks = [
  _BindingKeys,
  _ConnectionKeys,
  _InferenceKeys,
  _RunSuiteFileKeys,
  _ClientKeys,
  _FinalizeKeys,
  _FinalizePasses,
];
