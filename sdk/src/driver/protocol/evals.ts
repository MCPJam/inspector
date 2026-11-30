import { z } from "zod";

import type { EvalSuiteConfig } from "../../EvalSuite.js";
import type { EvalTestConfig, EvalTestRunOptions } from "../../EvalTest.js";
import {
  callbackRef,
  handleRef,
  handleResult,
  type Expect,
  type KeysCovered,
  type PassesThrough,
} from "./common.js";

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
  })
  .strict()
  .meta({ id: "EvalTestConfig" });

/**
 * Not carried yet: evaluators, expected tool calls and reported measurements
 * (plan step 9), and the legacy `test`, `predicates` and `scorers` spellings,
 * which Python never exposes.
 */
type EvalTestOmitted =
  | "test"
  | "predicates"
  | "scorers"
  | "reported"
  | "runEvaluators"
  | "evaluators"
  | "expectedToolCalls"
  | "matchOptions"
  | "intent";

type _EvalTestKeys = Expect<
  KeysCovered<z.infer<typeof evalTestConfig>, EvalTestConfig, EvalTestOmitted>
>;
type _EvalTestPasses = Expect<
  PassesThrough<z.infer<typeof evalTestConfig>, EvalTestConfig, "execute">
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
};

export const evalTestRunOptions = z
  .object({ iterations: z.number().int().positive(), ...runOptionShape })
  .strict()
  .meta({ id: "EvalTestRunOptions" });

/**
 * Not carried yet: reporting config (plan step 10) and the progress and
 * failure callbacks (plan step 9). The rest are internal or can't cross.
 */
type RunOptionsOmitted =
  | "mcpjam"
  | "onProgress"
  | "onFailure"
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
  PassesThrough<z.infer<typeof evalTestRunOptions>, EvalTestRunOptions>
>;

export const evalSuiteConfig = z
  .object({ name: z.string().optional() })
  .strict()
  .meta({ id: "EvalSuiteConfig" });

/** Suite defaults and match options arrive with plan step 9, reporting with 10. */
type _SuiteKeys = Expect<
  KeysCovered<
    z.infer<typeof evalSuiteConfig>,
    EvalSuiteConfig,
    "defaults" | "mcpjam" | "matchOptions"
  >
>;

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
  "EvalSuite.add": {
    params: z.object({ self: handleRef, test: handleRef }).strict(),
    result: z.null(),
  },
  "EvalSuite.run": {
    params: z
      .object({
        self: handleRef,
        executor: handleRef,
        options: z
          .object({
            iterations: z.number().int().positive().optional(),
            ...runOptionShape,
          })
          .strict()
          .meta({ id: "EvalSuiteRunOptions" })
          .optional(),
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
} as const;

/** Compile-time drift checks; see `KeysCovered` and `PassesThrough`. */
export type DriftChecks = [
  _EvalTestKeys,
  _EvalTestPasses,
  _RunOptionKeys,
  _RunOptionPasses,
  _SuiteKeys,
];
