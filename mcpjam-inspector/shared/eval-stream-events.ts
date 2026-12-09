import type { EvalTraceBlobV1 } from "./eval-trace";
import type { LiveBrowserFrame } from "./browser-live-frame";
import type { TestStepKind } from "./steps";

export type EvalStreamToolCall = {
  toolName: string;
  arguments: Record<string, unknown>;
  /** Joins the call to a failure in the trace, so a live view can tell a retry. */
  toolCallId?: string;
};

/**
 * Lifecycle status for one authored step (or, at turn granularity, the
 * implicit turn that an authored step expands into). Drives the live "ticking"
 * of the left-pane step cards during a quick run.
 *
 * v1 is keyed by `turnIndex` + `kind` (turn granularity): a `prompt`/`toolCall`
 * step maps 1:1 to a turn, while `interact`/`assert` steps fold into a turn's
 * widget checks (`stepsToPromptTurns`) and report at turn resolution. `stepId`
 * is optional now and becomes the primary key once authored-step identity is
 * threaded through the conversion (per-card ticking) — adding it later is not a
 * breaking change.
 */
// `skipped` (PR6/PR5): a step the fail-fast engine never ran because an earlier
// `assert`/`interact` failed. The step card greys out rather than ticking ok/fail.
export type EvalStepStatus = "running" | "ok" | "fail" | "skipped" | "not_applicable";

export type QuickRunExecutionSummary = {
  total: number;
  completed: number;
  failed: number;
  inProgress: number;
  skipped?: number;
  unavailable?: number;
  iterations?: Array<{
    iterationId?: string;
    status:
      | "completed"
      | "in_progress"
      | "failed"
      | "timed_out"
      | "setup_failed"
      | "left_recording"
      | "cancelled"
      | "skipped"
      | "unavailable";
    result?: string;
  }>;
};

export function formatQuickRunExecutionFailure(failed: number): string {
  const iterations = failed === 1 ? "iteration" : "iterations";
  return `Couldn't complete ${failed} ${iterations}. Check the case history.`;
}

export const QUICK_RUN_INCOMPLETE_MESSAGE =
  "Couldn't complete the quick run. Check the case history.";

export function isQuickRunExecutionSummary(
  value: unknown,
): value is QuickRunExecutionSummary {
  if (!value || typeof value !== "object") return false;
  const summary = value as Record<string, unknown>;
  const iterationStatuses = new Set([
    "completed",
    "in_progress",
    "failed",
    "timed_out",
    "setup_failed",
    "left_recording",
    "cancelled",
    "skipped",
    "unavailable",
  ]);
  const iterationsAreValid =
    summary.iterations === undefined ||
    (Array.isArray(summary.iterations) &&
      summary.iterations.every((iteration) => {
        if (!iteration || typeof iteration !== "object") return false;
        const item = iteration as Record<string, unknown>;
        return (
          (item.iterationId === undefined ||
            typeof item.iterationId === "string") &&
          typeof item.status === "string" &&
          iterationStatuses.has(item.status) &&
          (item.result === undefined || typeof item.result === "string")
        );
      }));
  return typeof summary.total === "number" &&
    typeof summary.completed === "number" &&
    typeof summary.failed === "number" &&
    typeof summary.inProgress === "number" &&
    (summary.skipped === undefined || typeof summary.skipped === "number") &&
    (summary.unavailable === undefined ||
      typeof summary.unavailable === "number") &&
    iterationsAreValid;
}

export type EvalStreamEvent =
  | { type: "turn_start"; turnIndex: number; prompt: string }
  | { type: "text_delta"; content: string }
  | {
      type: "tool_call";
      toolName: string;
      toolCallId: string;
      args: Record<string, unknown>;
    }
  | {
      type: "tool_result";
      toolCallId: string;
      result: unknown;
      isError?: boolean;
    }
  | {
      type: "step_finish";
      stepNumber: number;
      usage?: { inputTokens: number; outputTokens: number };
    }
  | {
      type: "trace_snapshot";
      turnIndex: number;
      stepIndex?: number;
      snapshotKind: "step_finish" | "turn_finish" | "failure";
      trace: EvalTraceBlobV1;
      actualToolCalls: EvalStreamToolCall[];
      usage: {
        inputTokens: number;
        outputTokens: number;
        totalTokens: number;
      };
    }
  | { type: "turn_finish"; turnIndex: number }
  /**
   * One live browser frame from the headless-Chromium harness, emitted as each
   * Computer Use action completes. Shared with the swarm stream (see
   * `swarmEventToEvalPayload`) so an eval quick-run watching a widget render
   * gets the same live view a swarm run does. The reducer appends these onto the
   * live trace envelope, where the replay filmstrip already knows how to draw
   * them.
   */
  | { type: "browser_frame"; frame: LiveBrowserFrame }
  | {
      type: "step_status";
      turnIndex: number;
      stepId?: string;
      kind: TestStepKind;
      status: EvalStepStatus;
      detail?: string;
    }
  | {
      type: "complete";
      iterationId?: string;
      iteration: unknown;
      executionSummary?: QuickRunExecutionSummary;
    }
  | { type: "error"; message: string; details?: string };
