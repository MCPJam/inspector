/**
 * The events an eval run sends to `onEvent`. They are a live view: the
 * result `run()` returns is the record, and only `runFinish` says whether
 * the run passed. Later versions may add event types: ignore the ones you
 * don't recognize.
 */
import type { IterationStatus } from "./contract/chain.js";
import type { EvaluatorResult } from "./contract/evaluator-types.js";
import type { EvalTraceInput } from "./eval-reporting-types.js";

/** Fields every event carries. */
export type EvalRunEventBase = {
  /** One per top-level `run()` call; a suite's cases and clients share it. */
  runId: string;
  /** When the event happened, as an ISO-8601 timestamp. */
  time: string;
};

/** An iteration: its case, its 1-based number and, across saved clients, its client. */
export type EvalIterationRef = {
  caseId: string;
  iterationNumber: number;
  client?: string;
};

/**
 * How a run ended. `aborted`: its signal or `runTimeoutMs` stopped it.
 * `stopped`: MCPJam refused to start or pay for it. `errored`: it threw.
 */
export type EvalRunTermination =
  "completed" | "aborted" | "stopped" | "errored";

export type EvalRunStartEvent = EvalRunEventBase & {
  type: "runStart";
  surface: "sdk" | "cli" | "vitest";
  plannedCases: number;
  plannedIterations: number;
};

/** A suite file's MCPJam organization and project. */
export type EvalIdentityEvent = EvalRunEventBase & {
  type: "identity";
  organizationId: string;
  projectId: string;
};

/** A suite file's setup steps, before its first case. */
export type EvalSetupEvent = EvalRunEventBase & {
  type: "setup";
  stage: "connect" | "discover" | "credentials" | "lease";
  server?: string;
  model?: string;
};

export type EvalCaseStartEvent = EvalRunEventBase & {
  type: "caseStart";
  caseId: string;
  /** 0-based position among the run's cases, of `total`. */
  index: number;
  total: number;
  iterations: number;
  client?: string;
};

export type EvalIterationStartEvent = EvalRunEventBase &
  EvalIterationRef & { type: "iterationStart" };

/**
 * One attempt's agent run finished. Grading follows the last attempt; with
 * `retries`, a failed attempt is followed by the next one.
 */
export type EvalExecutionFinishEvent = EvalRunEventBase &
  EvalIterationRef & {
    type: "executionFinish";
    status: IterationStatus;
    /** 1-based; above 1 only when the run retries. */
    attempt: number;
    durationMs: number;
    tokens: { input: number; output: number; total: number };
    /** This attempt's trace. Absent past the capture limit, or if it can't be copied. */
    trace?: EvalTraceInput;
    error?: string;
  };

/**
 * Grading finished, as `EvalTest` graded the iteration. `status` can say
 * `cancelled` after an `executionFinish` that said `completed`, when the run
 * was cancelled during grading, and a suite file can later name a refusal
 * as the cause in its result.
 */
export type EvalIterationFinishEvent = EvalRunEventBase &
  EvalIterationRef & {
    type: "iterationFinish";
    status: IterationStatus;
    /** Whether it counts as a success; a cancelled iteration never does. */
    passed: boolean;
    evaluatorResults: EvaluatorResult[];
    error?: string;
    /** The case's finished iterations so far, of `total`. */
    completed: number;
    total: number;
  };

export type EvalCaseFinishEvent = EvalRunEventBase & {
  type: "caseFinish";
  caseId: string;
  state: "completed" | "interrupted";
  client?: string;
};

export type EvalRunFinishEvent = EvalRunEventBase & {
  type: "runFinish";
  termination: EvalRunTermination;
  /** A suite file's verdict; otherwise, every planned iteration passed. */
  passed: boolean;
  iterations: {
    planned: number;
    finished: number;
    passed: number;
    failed: number;
  };
  error?: string;
};

/**
 * One event of an eval run. Later versions may add event types: ignore the
 * ones you don't recognize.
 */
export type EvalRunEvent =
  | EvalRunStartEvent
  | EvalIdentityEvent
  | EvalSetupEvent
  | EvalCaseStartEvent
  | EvalIterationStartEvent
  | EvalExecutionFinishEvent
  | EvalIterationFinishEvent
  | EvalCaseFinishEvent
  | EvalRunFinishEvent;

/** The callbacks a run reports failures for. */
export type EvalObserverCallback = "onProgress" | "onFailure" | "onEvent";

export type EvalObserverError = {
  callback: EvalObserverCallback;
  message: string;
};
