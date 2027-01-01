import { z } from "zod";

import { ITERATION_STATUSES } from "../../contract/chain.js";
import type {
  RunToEvalResultsOptions,
  SuiteRunToEvalResultsOptions,
} from "../../eval-result-mapping.js";
import type {
  EvalResultInput,
  MCPJamReportingConfig,
  ReportEvalResultsInput,
} from "../../eval-reporting-types.js";
import type { PromptResult } from "../../PromptResult.js";
import {
  callbackRef,
  handleRef,
  handleResult,
  type Expect,
  type KeysCovered,
  type PassesThrough,
} from "./common.js";
import { matchOptions } from "./functions.js";

/** Reporting to MCPJam, as `EvalTest`/`EvalSuite` runs and the reporters take it. */
export const reportingConfig = z
  .object({
    enabled: z.boolean().optional(),
    /** `signal` stays out: it can't cross a process boundary. */
    transport: z
      .object({
        timeoutMs: z.number().int().positive().optional(),
        operationTimeoutMs: z.number().int().positive().optional(),
        maxResponseBytes: z.number().int().positive().optional(),
        maxRequestBytes: z.number().int().positive().optional(),
        maxArtifactBytes: z.number().int().positive().optional(),
      })
      .strict()
      .optional(),
    apiKey: z.string().optional(),
    baseUrl: z.string().optional(),
    project: z.string().optional(),
    serverNames: z.array(z.string()).optional(),
    serverReplayConfigs: z
      .array(z.looseObject({ serverId: z.string(), url: z.string() }))
      .optional(),
    suiteName: z.string().optional(),
    suiteDescription: z.string().optional(),
    notes: z.string().optional(),
    passCriteria: z
      .object({ minimumPassRate: z.number().min(0).max(100) })
      .strict()
      .optional(),
    strict: z.boolean().optional(),
    failOnToolError: z.boolean().optional(),
    externalRunId: z.string().optional(),
    runGroupId: z.string().optional(),
    framework: z.string().optional(),
    ci: z.record(z.string(), z.unknown()).optional(),
    expectedIterations: z.number().int().positive().optional(),
    tags: z.array(z.string()).optional(),
    runName: z.string().optional(),
    runTags: z.array(z.string()).optional(),
    runMetadata: z
      .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
      .optional(),
    terminalStatus: z.enum(["cancelled", "timed_out"]).optional(),
  })
  .strict()
  .meta({ id: "MCPJamReportingConfig" });

/**
 * Not carried: `host` arrives with saved hosts (plan step 10b);
 * `selectedClient` is set by `runWithClient`; the engine fills
 * `runEvaluations`, `evaluationConfigHash` and `verdictPolicy` itself.
 */
type ReportingOmitted =
  | "host"
  | "selectedClient"
  | "runEvaluations"
  | "evaluationConfigHash"
  | "verdictPolicy"
  | "getAuth"
  | "headers"
  | "suppressRunUrlLog"
  | "declaredSuiteId";

type _ReportingKeys = Expect<
  KeysCovered<
    z.infer<typeof reportingConfig>,
    MCPJamReportingConfig,
    ReportingOmitted
  >
>;

const record = z.record(z.string(), z.unknown());
const toolCall = z
  .object({ toolName: z.string(), arguments: record.optional() })
  .strict();

/**
 * One result to upload. The trace and widget snapshots are open objects:
 * they pass to the engine as given, as TypeScript callers pass them.
 */
export const evalResultInput = z
  .object({
    caseTitle: z.string(),
    passed: z.boolean(),
    query: z.string().optional(),
    durationMs: z.number().min(0).optional(),
    provider: z.string().optional(),
    model: z.string().optional(),
    expectedToolCalls: z.array(toolCall).optional(),
    actualToolCalls: z.array(toolCall).optional(),
    tokens: z
      .object({
        input: z.number().optional(),
        output: z.number().optional(),
        total: z.number().optional(),
      })
      .strict()
      .optional(),
    error: z.string().optional(),
    errorDetails: z.string().optional(),
    trace: record.optional(),
    externalIterationId: z.string().optional(),
    externalCaseId: z.string().optional(),
    caseId: z.string().optional(),
    intent: z.string().nullable().optional(),
    status: z.enum(ITERATION_STATUSES).optional(),
    metadata: record.optional(),
    isNegativeTest: z.boolean().optional(),
    expectedOutput: z.string().optional(),
    advancedConfig: record.optional(),
    widgetSnapshots: z.array(record).optional(),
    matchOptions: matchOptions.optional(),
    billingPaymentId: z.string().optional(),
  })
  .strict()
  .meta({ id: "EvalResultInput" });

type _ResultKeys = Expect<
  KeysCovered<z.infer<typeof evalResultInput>, EvalResultInput, never>
>;

/** Handles the reporter reads replay configs and host snapshots from. */
const replaySources = {
  agent: handleRef.optional(),
  executor: handleRef.optional(),
  mcpClientManager: handleRef.optional(),
};

export const reportInput = reportingConfig
  .extend({
    suiteName: z.string(),
    results: z.array(evalResultInput),
    ...replaySources,
  })
  .meta({ id: "ReportEvalResultsInput" });

type _ReportKeys = Expect<
  KeysCovered<
    z.infer<typeof reportInput>,
    ReportEvalResultsInput,
    ReportingOmitted
  >
>;

const reporterInput = reportingConfig
  .extend({
    suiteName: z.string(),
    results: z.array(evalResultInput).optional(),
    queueLimits: z
      .object({
        maxCount: z.number().int().positive().optional(),
        maxBytes: z.number().int().positive().optional(),
      })
      .strict()
      .optional(),
    ...replaySources,
  })
  .meta({ id: "EvalRunReporterInput" });

const conversionShape = {
  casePrefix: z.string(),
  provider: z.string().optional(),
  model: z.string().optional(),
  promptSelector: z.enum(["first", "last"]).optional(),
  failOnToolError: z.boolean().optional(),
};

/** How an EvalTest run becomes results. */
const runConversion = z
  .object({
    ...conversionShape,
    expectedToolCalls: z.array(toolCall).optional(),
    caseId: z.string().optional(),
    intent: z.string().nullable().optional(),
  })
  .strict()
  .meta({ id: "RunToEvalResultsOptions" });

type _RunConversionKeys = Expect<
  KeysCovered<z.infer<typeof runConversion>, RunToEvalResultsOptions, never>
>;

/** How an EvalSuite run becomes results; per-test maps key on test name. */
const suiteConversion = z
  .object({
    ...conversionShape,
    expectedToolCallsByTest: z.record(z.string(), z.array(toolCall)).optional(),
    caseIdByTest: z.record(z.string(), z.string()).optional(),
    intentByTest: z.record(z.string(), z.string().nullable()).optional(),
  })
  .strict()
  .meta({ id: "SuiteRunToEvalResultsOptions" });

type _SuiteConversionKeys = Expect<
  KeysCovered<
    z.infer<typeof suiteConversion>,
    SuiteRunToEvalResultsOptions,
    never
  >
>;

/**
 * Fields a prompt's result may override; the prompt supplies the rest. The
 * options of `PromptResult.toEvalResult` and of the reporter's prompt calls.
 */
export const promptOverrides = evalResultInput
  .omit({ actualToolCalls: true, tokens: true, trace: true })
  .partial()
  .extend({ failOnToolError: z.boolean().optional() })
  .optional();

type PromptOverridesTs = Parameters<PromptResult["toEvalResult"]>[0];
type _PromptOverrideKeys = Expect<
  KeysCovered<
    NonNullable<z.infer<typeof promptOverrides>>,
    NonNullable<PromptOverridesTs>,
    never
  >
>;
type _PromptOverridesPass = Expect<
  PassesThrough<
    NonNullable<z.infer<typeof promptOverrides>>,
    NonNullable<PromptOverridesTs>,
    "widgetSnapshots"
  >
>;

const reporterCall = <T extends z.ZodRawShape>(extra: T) => ({
  params: z.object({ self: handleRef, ...extra }).strict(),
  result: z.unknown(),
});

export const reportingMethods = {
  "functions.reportEvalResults": {
    params: z.object({ input: reportInput }).strict(),
    result: z.unknown(),
  },
  "functions.reportEvalResultsSafely": {
    params: z.object({ input: reportInput }).strict(),
    result: z.unknown(),
  },
  "functions.uploadEvalArtifact": {
    params: z
      .object({
        input: reportingConfig
          .extend({
            suiteName: z.string(),
            artifact: z.union([z.string(), z.record(z.string(), z.unknown())]),
            format: z.enum(["junit-xml", "jest-json", "vitest-json", "custom"]),
            /** Parses a `custom` artifact into results; may be async. */
            customParser: callbackRef.optional(),
            ...replaySources,
          })
          .meta({ id: "UploadEvalArtifactInput" }),
      })
      .strict(),
    result: z.unknown(),
  },
  "EvalRunReporter.new": {
    params: z.object({ input: reporterInput }).strict(),
    result: handleResult,
  },
  "EvalRunReporter.add": reporterCall({ result: evalResultInput }),
  "EvalRunReporter.record": reporterCall({ result: evalResultInput }),
  "EvalRunReporter.flush": reporterCall({}),
  "EvalRunReporter.finalize": reporterCall({}),
  "EvalRunReporter.getBufferedCount": reporterCall({}),
  "EvalRunReporter.getAddedCount": reporterCall({}),
  "EvalRunReporter.setExpectedIterations": reporterCall({
    count: z.number().int().positive(),
  }),
  "EvalRunReporter.addFromPrompt": reporterCall({
    promptResult: handleRef,
    overrides: promptOverrides,
  }),
  "EvalRunReporter.recordFromPrompt": reporterCall({
    promptResult: handleRef,
    overrides: promptOverrides,
  }),
  /**
   * Run results reach the client as data, so the client names the test (or
   * suite) whose last run to convert, and the driver reads it there.
   */
  "EvalRunReporter.addFromRun": reporterCall({
    test: handleRef,
    options: runConversion,
  }),
  "EvalRunReporter.recordFromRun": reporterCall({
    test: handleRef,
    options: runConversion,
  }),
  "EvalRunReporter.addFromSuiteRun": reporterCall({
    suite: handleRef,
    options: suiteConversion,
  }),
  "EvalRunReporter.recordFromSuiteRun": reporterCall({
    suite: handleRef,
    options: suiteConversion,
  }),
} as const;

/** Compile-time drift checks; see `KeysCovered`. */
export type ReportingDriftChecks = [
  _ReportingKeys,
  _ReportKeys,
  _ResultKeys,
  _RunConversionKeys,
  _SuiteConversionKeys,
  _PromptOverrideKeys,
  _PromptOverridesPass,
];
