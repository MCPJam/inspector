import { z } from "zod";

import type { EvalSuiteConfig } from "../../EvalSuite.js";
import type { EvalTestConfig, EvalTestRunOptions } from "../../EvalTest.js";
import type { EvaluatorDefinition } from "../../contract/evaluator-types.js";
import type { ReportedMeasurement } from "../../eval-reported.js";
import {
  callbackRef,
  handleRef,
  handleResult,
  type Expect,
  type KeysCovered,
  type PassesThrough,
} from "./common.js";
import { matchOptions } from "./functions.js";
import { reportingConfig } from "./reporting.js";

/** What a custom evaluator declares about itself, as the engine records it. */
const evaluatorDefinition = z
  .object({
    scorerId: z.string(),
    idSource: z.enum(["explicit", "generated", "platform"]),
    scorerVersion: z.string(),
    implementationHash: z.string(),
    label: z.string().optional(),
    deterministic: z.boolean(),
    passThreshold: z.number(),
    role: z.enum(["gating", "advisory", "required"]),
    onError: z.enum(["fail", "ignore"]).optional(),
    onSkipped: z.enum(["fail", "ignore"]).optional(),
    model: z.string().optional(),
  })
  .strict()
  .meta({ id: "EvaluatorDefinition" });

/** `scope` is an assertion's evidence scope, which `assertion()` sets. */
type _DefinitionKeys = Expect<
  KeysCovered<z.infer<typeof evaluatorDefinition>, EvaluatorDefinition, "scope">
>;

/**
 * An evaluator, sent as a descriptor: `assertion` and `judge` are rebuilt in
 * the driver with the engine's own factories (their rules and options keep
 * the engine's field names); `custom` is a definition plus an `evaluate`
 * callback that answers with an `EvaluatorRawOutcome`.
 */
export const evaluatorDescriptor = z
  .discriminatedUnion("kind", [
    z
      .object({
        kind: z.literal("assertion"),
        input: z.looseObject({ type: z.string() }),
      })
      .strict(),
    z
      .object({
        kind: z.literal("judge"),
        options: z.looseObject({
          id: z.string(),
          model: z.string(),
          apiKey: z.string(),
        }),
      })
      .strict(),
    z
      .object({
        kind: z.literal("custom"),
        definition: evaluatorDefinition,
        evaluate: callbackRef,
        timeoutMs: z.number().int().positive().optional(),
      })
      .strict(),
  ])
  .meta({ id: "EvaluatorDescriptor" });

const evaluatorList = z.array(evaluatorDescriptor);

/** A case-level evaluator run on the case's iterations together. */
const runEvaluator = z
  .object({
    definition: evaluatorDefinition,
    evaluate: callbackRef,
    timeoutMs: z.number().int().positive().optional(),
  })
  .strict()
  .meta({ id: "RunEvaluator" });

const reportedMeasurement = z
  .object({
    id: z.string(),
    version: z.string(),
    label: z.string().optional(),
    passThreshold: z.number().min(0).max(1).optional(),
  })
  .strict()
  .meta({ id: "ReportedMeasurement" });

type _ReportedKeys = Expect<
  KeysCovered<z.infer<typeof reportedMeasurement>, ReportedMeasurement, never>
>;

export const evalTestConfig = z
  .object({
    id: z.string(),
    name: z.string(),
    /**
     * Called with `{ executor, context }` handles: the executor answers
     * `HostExecutor.run`, the context answers `EvalExecutionContext.report`.
     */
    execute: callbackRef,
    billableSteps: z.number().int().positive().optional(),
    externalCaseId: z.string().optional(),
    isNegativeTest: z.boolean().optional(),
    expectedOutput: z.string().optional(),
    expectedToolCalls: z
      .array(
        z
          .object({
            toolName: z.string(),
            arguments: z.record(z.string(), z.unknown()).optional(),
          })
          .strict()
          .meta({ id: "EvalExpectedToolCall" })
      )
      .optional(),
    matchOptions: matchOptions.optional(),
    intent: z.string().min(1).max(64).optional(),
    evaluators: z
      .object({
        mode: z.enum(["inherit", "extend", "replace"]),
        list: evaluatorList,
      })
      .strict()
      .meta({ id: "EvaluatorOverride" })
      .optional(),
    runEvaluators: z.array(runEvaluator).optional(),
    reported: z.array(reportedMeasurement).optional(),
  })
  .strict()
  .meta({ id: "EvalTestConfig" });

/** The legacy `test`, `predicates` and `scorers` spellings; Python never exposes them. */
type EvalTestOmitted = "test" | "predicates" | "scorers";

type _EvalTestKeys = Expect<
  KeysCovered<z.infer<typeof evalTestConfig>, EvalTestConfig, EvalTestOmitted>
>;
type _EvalTestPasses = Expect<
  PassesThrough<
    z.infer<typeof evalTestConfig>,
    EvalTestConfig,
    "execute" | "evaluators" | "runEvaluators"
  >
>;

const runOptionShape = {
  concurrency: z.number().int().positive().optional(),
  retries: z.number().int().nonnegative().optional(),
  timeoutMs: z.number().int().positive().optional(),
  runTimeoutMs: z.number().int().positive().optional(),
  summary: z.enum(["none", "table"]).optional(),
  maxCapturedBytes: z.number().int().positive().optional(),
  scorerConcurrency: z.number().int().positive().optional(),
  scorerTimeoutMs: z.number().int().positive().optional(),
  evaluatorConcurrency: z.number().int().positive().optional(),
  evaluatorTimeoutMs: z.number().int().positive().optional(),
  apiKey: z.string().optional(),
  clientVersion: z.string().optional(),
  /** Called as `(completed, total)`; the engine doesn't wait for it. */
  onProgress: callbackRef.optional(),
  /** Called with the failure report when an iteration fails. */
  onFailure: callbackRef.optional(),
  /**
   * Called with each event of the run, in order; the run waits for it only
   * once it ends, for 10 seconds at most.
   */
  onEvent: callbackRef.optional(),
  /** Saves the run's results to MCPJam. */
  mcpjam: reportingConfig.optional(),
};

export const evalTestRunOptions = z
  .object({ iterations: z.number().int().positive(), ...runOptionShape })
  .strict()
  .meta({ id: "EvalTestRunOptions" });

/** Internal, or can't cross a process boundary. */
type RunOptionsOmitted =
  | "onEvent"
  | "signal"
  | "mcpjamAuth"
  | "surface"
  | "__evalRunContext"
  | "__suppressMcpjamAutoSave"
  | "__suppressTelemetry";

type _RunOptionKeys = Expect<
  KeysCovered<
    z.infer<typeof evalTestRunOptions>,
    EvalTestRunOptions,
    RunOptionsOmitted
  >
>;
type _RunOptionPasses = Expect<
  PassesThrough<
    z.infer<typeof evalTestRunOptions>,
    EvalTestRunOptions,
    "onProgress" | "onFailure" | "onEvent"
  >
>;

export const evalSuiteConfig = z
  .object({
    name: z.string().optional(),
    defaults: z
      .object({
        iterations: z.number().int().positive().optional(),
        evaluators: evaluatorList.optional(),
      })
      .strict()
      .optional(),
    matchOptions: matchOptions.optional(),
    mcpjam: reportingConfig.optional(),
  })
  .strict()
  .meta({ id: "EvalSuiteConfig" });

type _SuiteKeys = Expect<
  KeysCovered<z.infer<typeof evalSuiteConfig>, EvalSuiteConfig, never>
>;

export const evalSuiteRunOptions = z
  .object({
    iterations: z.number().int().positive().optional(),
    ...runOptionShape,
  })
  .strict()
  .meta({ id: "EvalSuiteRunOptions" });

const selfOnly = z.object({ self: handleRef }).strict();
const query = { params: selfOnly, result: z.unknown() };

export const evalMethods = {
  "EvalTest.new": {
    params: z.object({ config: evalTestConfig }).strict(),
    result: handleResult,
  },
  "EvalTest.run": {
    params: z
      .object({
        self: handleRef,
        executor: handleRef,
        options: evalTestRunOptions,
      })
      .strict(),
    result: z.unknown(),
  },
  "EvalSuite.new": {
    params: z.object({ config: evalSuiteConfig.optional() }).strict(),
    result: handleResult,
  },
  /**
   * Private: Python's `EvalSuite.add` is synchronous, as TypeScript's is,
   * and sends added cases through this before the suite's next call.
   */
  "EvalSuite._add": {
    params: z.object({ self: handleRef, test: handleRef }).strict(),
    result: z.null(),
  },
  "EvalSuite.run": {
    params: z
      .object({
        self: handleRef,
        executor: handleRef,
        options: evalSuiteRunOptions.optional(),
      })
      .strict(),
    result: z.unknown(),
  },
  "EvalExecutionContext.report": {
    params: z
      .object({
        self: handleRef,
        id: z.string(),
        value: z.union([z.boolean(), z.number()]),
      })
      .strict(),
    result: z.null(),
  },
  // The engine computes these over its last run; Python asks rather than
  // re-deriving the formulas.
  "EvalTest.accuracy": query,
  "EvalTest.precision": query,
  "EvalTest.recall": query,
  "EvalTest.truePositiveRate": query,
  "EvalTest.falsePositiveRate": query,
  "EvalTest.unexpectedToolCallRate": query,
  "EvalTest.averageTokenUse": query,
  "EvalTest.getResults": query,
  "EvalTest.getName": query,
  "EvalTest.getConfig": query,
  "EvalTest.getAllIterations": query,
  "EvalTest.getFailedIterations": query,
  "EvalTest.getSuccessfulIterations": query,
  "EvalTest.getFailureReport": query,
  "EvalSuite.accuracy": query,
  "EvalSuite.precision": query,
  "EvalSuite.recall": query,
  "EvalSuite.truePositiveRate": query,
  "EvalSuite.falsePositiveRate": query,
  "EvalSuite.unexpectedToolCallRate": query,
  "EvalSuite.averageTokenUse": query,
  "EvalSuite.getResults": query,
  "EvalSuite.getName": query,
} as const;

/** Compile-time drift checks; see `KeysCovered` and `PassesThrough`. */
export type DriftChecks = [
  _DefinitionKeys,
  _ReportedKeys,
  _EvalTestKeys,
  _EvalTestPasses,
  _RunOptionKeys,
  _RunOptionPasses,
  _SuiteKeys,
];
