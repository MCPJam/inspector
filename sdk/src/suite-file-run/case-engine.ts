/**
 * The contract between `runSuiteFile` and an engine that runs one case.
 *
 * `mcpjam test` runs each case on the MCPJam app's own eval engine
 * (`@mcpjam/inspector/eval-engine`), so a suite file gets the grading, budgets
 * and verdicts a hosted run gives it. `runSuiteFile` keeps everything around
 * the case: validation, credentials, metering, connecting the servers, the
 * tool policy snapshot, the v2 decision and the report.
 *
 * The engine returns each iteration as the app records it: its lifecycle
 * status, the task verdict, and the row metadata the app writes (`scores`
 * and `evaluationConfig` among it). That is the same evidence the backend
 * reads off a hosted iteration row, so the decision is made by the same rule.
 */

import type { LanguageModel } from "ai";
import type { MCPClientManager } from "../mcp-client-manager/index.js";
import type { EvalSuiteFileToolPolicy } from "../contract/suite-file.js";
import type { EvalTraceInput } from "../eval-reporting-types.js";
import type { ResolvedEvalSuiteFileCase } from "../suite-file-loader.js";

/**
 * The version of this contract. An engine exports the version it was built
 * against (`EVAL_ENGINE_CONTRACT_VERSION`), and a caller runs only an engine
 * whose version matches its own. Bumped when the contract changes.
 */
export const SUITE_FILE_CASE_ENGINE_CONTRACT_VERSION = 1 as const;

export type SuiteFileCaseEngineInput = {
  testCase: ResolvedEvalSuiteFileCase;
  /** The model the caller planned for the case, on its own key or its lease. */
  model: { id: string; provider: string };
  /**
   * Builds that model. The engine resolves no credentials of its own, and
   * passes the iteration the model is for, so a provider refusal is labeled
   * on that iteration (an engine that passes none: on the case alone).
   */
  createModel: (iterationNumber?: number) => LanguageModel;
  /** Connected to every target server. */
  manager: MCPClientManager;
  /**
   * A new manager, not connected, for connections the engine opens itself: a
   * case with saved replies (`inputAnswers`) answers its servers' questions
   * on its own. Absent: such a case fails setup.
   */
  createClientManager?: () => MCPClientManager;
  /** The target servers' ids in `manager`. */
  serverIds: readonly string[];
  /**
   * The client the run emulates: a host config, as the app stores one.
   * Absent: no client profile.
   */
  hostConfig?: Record<string, unknown>;
  toolPolicy?: EvalSuiteFileToolPolicy;
  /** Bounds each iteration. Absent: the app's own limit. */
  iterationTimeoutMs?: number;
  /** Iterations of the case in flight at once. Absent: one. */
  iterationConcurrency?: number;
  /** Stops the case at once: what is in flight is cancelled, nothing more starts. */
  signal?: AbortSignal;
  /**
   * Runs as each iteration starts, before its first model call. A throw
   * refuses that iteration: the engine records it, and every iteration it
   * had not started yet, `skipped` with the error.
   */
  beforeIteration?: (iterationNumber: number) => Promise<void>;
  /**
   * Runs the real agent a client names (`harness` in `hostConfig`) on this
   * machine: for the member who set it up (the CLI login's subject), with
   * its model calls sent on the caller's project lease. Only for an engine
   * that says it can (`SuiteFileCaseEngineModule.checkLocalHarness`).
   */
  localHarness?: SuiteFileLocalHarness;
};

export type SuiteFileLocalHarness = {
  projectId: string;
  /** The AuthKit `sub` of the CLI login. */
  subject: string;
  email?: string;
  /** Sends one provider request (`/v1/messages`, `/v1/responses`) on the lease. */
  modelFetch: (path: string, init: RequestInit) => Promise<Response>;
};

/** Why a client's real agent can't run here, or nothing when it can. */
export type SuiteFileLocalHarnessCheck =
  | { ok: true }
  | { ok: false; reason: string; message: string };

/** One iteration, as the app's engine recorded it. */
export type SuiteFileCaseEngineIteration = {
  iterationNumber: number;
  /**
   * The lifecycle status the app wrote (`completed`, `failed`,
   * `setup_failed`, `timed_out`, `cancelled`, `skipped`), or `pending` for an
   * iteration the engine never started.
   */
  status: string;
  /** The task verdict; meaningful only for a completed iteration. */
  passed: boolean;
  error?: string;
  toolCalls: Array<{ toolName: string; arguments: Record<string, unknown> }>;
  usage: { inputTokens: number; outputTokens: number; totalTokens: number };
  /** The iteration row's metadata, as the app writes it. */
  metadata?: Record<string, unknown>;
  /** Conversation, spans, prompts, and widget snapshots for opt-in upload. */
  trace?: EvalTraceInput;
  durationMs: number;
};

export type SuiteFileCaseEngineResult = {
  iterations: SuiteFileCaseEngineIteration[];
  /** The limits the engine ran the case under, for the report. */
  limits?: {
    maxStepsPerTurn: number;
    iterationTimeoutMs: number;
    /** Iterations it ran at once, after its own cap. */
    iterationConcurrency?: number;
  };
};

export type SuiteFileCaseEngine = (
  input: SuiteFileCaseEngineInput
) => Promise<SuiteFileCaseEngineResult>;
