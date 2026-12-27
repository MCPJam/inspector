import type { IterationEffort, IterationStatus } from "@mcpjam/sdk/contract";
import type { RunnerBrowserInteractionStep } from "@/shared/eval-trace";
import type { ClientDecisionLog } from "./client-decisions";

/**
 * What the person's side of one iteration says about its outcome: whether the
 * run left its recording, whether an Interact step failed,
 * and the effort the journey took.
 */
export type RecordingOutcome = {
  /** Decisions the run made off its recording. */
  offRecording: number;
  /** An Interact step failed: its app or target never appeared, or the click didn't land. */
  interactFailed: boolean;
  effort: IterationEffort;
};

const CLICK_ACTIONS = new Set(["left_click", "double_click", "right_click"]);

/**
 * Read from the decisions channel and the app clicks the run made for the
 * person. Absent where the runner had no channel (a harness host answers its
 * own questions), so the iteration reports neither marks nor effort.
 */
export function recordingOutcome(args: {
  log: ClientDecisionLog | undefined;
  interactionFailures: readonly unknown[];
  browserInteractionSteps: readonly RunnerBrowserInteractionStep[];
}): RecordingOutcome | undefined {
  const { log } = args;
  if (!log) return undefined;
  // Clicks the run made on the person's behalf (authored Interact steps), not
  // the ones a model chose through Computer Use, and only those that landed.
  const clicks = args.browserInteractionSteps.filter(
    (step) =>
      CLICK_ACTIONS.has(step.action) &&
      step.source === "scripted" &&
      step.ok !== false,
  );
  const ms = (values: number[]) => values.reduce((sum, value) => sum + value, 0);
  return {
    offRecording: log.details.filter((detail) => detail.mark).length,
    interactFailed: args.interactionFailures.length > 0,
    effort: {
      questions: log.decisions.filter((decision) => decision.kind === "question").length,
      approvals: log.decisions.filter((decision) => decision.kind === "approval").length,
      clicks: clicks.length,
      decisionMs: ms(log.details.map((detail) => detail.ms)) + ms(clicks.map((click) => click.elapsedMs)),
    },
  };
}

/**
 * The status the runner writes. A graded failure after the run left its
 * recording ends `left_recording`: the journey changed, so the failure says
 * nothing comparable about the server, and verdicts and gates leave it out.
 * A pass stays `completed` with its marks. A target that never appeared stays
 * a failure, because the recorded click itself could not be replayed.
 */
export function statusAfterRecording(
  status: IterationStatus,
  passed: boolean,
  outcome: RecordingOutcome | undefined,
): IterationStatus {
  return status === "completed" &&
    !passed &&
    outcome !== undefined &&
    outcome.offRecording > 0 &&
    !outcome.interactFailed
    ? "left_recording"
    : status;
}
