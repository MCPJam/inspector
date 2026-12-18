import { swarmVerdictLabel, swarmVerdictValueLabel } from "@mcpjam/sdk/contract";
import {
  Check,
  CircleAlert,
  Clock3,
  Loader2,
  OctagonX,
  TimerOff,
} from "lucide-react";
import {
  PREDICATE_KIND_LABELS,
  isKnownPredicateKind,
} from "@/shared/predicate-kinds";
import type {
  SwarmSessionLifecycle,
  SwarmSessionVerdict,
  SwarmSessionVerdictValue,
} from "@mcpjam/sdk/contract";
const tones = {
  neutral: "text-muted-foreground",
  positive: "text-success",
  negative: "text-destructive",
  warning: "text-warning-foreground",
} as const;
export function lifecycleChip(lifecycle: SwarmSessionLifecycle) {
  return {
    label: executionDisplay[lifecycleOutcome[lifecycle]].label,
    tone: tones.neutral,
  };
}

const lifecycleOutcome = {
  pending: "pending",
  running: "running",
  ran: "succeeded",
  broke: "failed",
  limited: "rate_limited",
  withdrawn: "stopped",
} as const satisfies Record<SwarmSessionLifecycle, string>;

const executionDisplay = {
  pending: { label: "Pending", Icon: Clock3 },
  running: { label: "Running", Icon: Loader2 },
  succeeded: { label: "Finished", Icon: Check },
  failed: { label: "Execution failed", Icon: CircleAlert },
  rate_limited: { label: "Rate limited", Icon: TimerOff },
  canceled: { label: "Canceled", Icon: OctagonX },
  stopped: { label: "Stopped", Icon: OctagonX },
};

export function isCanceledSwarmAttempt(errorCode?: string | null) {
  return errorCode === "canceled";
}

type SwarmAttemptCellOutcome =
  Exclude<keyof typeof executionDisplay, "canceled" | "stopped"> | "queued";

export function swarmAttemptExecution(
  outcome: SwarmAttemptCellOutcome,
  verdict?: SwarmSessionVerdict,
  errorCode?: string | null,
): keyof typeof executionDisplay {
  if (isCanceledSwarmAttempt(errorCode)) return "canceled";
  if (
    (outcome === "failed" && errorCode === "stale_runner") ||
    (!errorCode && verdict?.lifecycle === "withdrawn")
  ) {
    return "stopped";
  }
  return outcome === "queued" ? "pending" : outcome;
}

export function sessionStatusPresentation(
  outcome: SwarmAttemptCellOutcome,
  verdict?: SwarmSessionVerdict,
  errorCode?: string | null,
) {
  const execution = swarmAttemptExecution(outcome, verdict, errorCode);
  const { label, Icon } = executionDisplay[execution];
  if (execution === "running") {
    return { label, Icon, iconClassName: "animate-spin motion-reduce:animate-none" };
  }
  if (execution === "pending") return { label, Icon };
  if (execution === "canceled") {
    return { label: `${label} · Not graded`, Icon };
  }
  let grade = "Not graded";
  if (verdict?.verdict === "passed") grade = "Goal met";
  else if (verdict?.verdict === "failed") grade = "Goal not met";
  else if (
    verdict?.reason === "judgeErrored" ||
    verdict?.reason === "criteriaGradingErrored"
  ) {
    grade = "Grading failed";
  } else if (verdict?.reason === "gradingUnavailable") {
    grade = "Grading unavailable";
  } else if (verdict?.verdict === "inconclusive") {
    grade = "Inconclusive";
  } else if (
    verdict?.grading.state === "queued" ||
    verdict?.grading.state === "running"
  ) {
    grade = "Grading";
  }
  return { label: `${label} · ${grade}`, Icon };
}
export function verdictBadge(verdict?: SwarmSessionVerdict) {
  return {
    label: swarmVerdictLabel(verdict),
    tone: verdict ? runVerdictBadge(verdict.verdict).tone : tones.neutral,
  };
}
export function runVerdictBadge(verdict: SwarmSessionVerdictValue) {
  return {
    label: swarmVerdictValueLabel(verdict),
    tone: {
      passed: tones.positive,
      failed: tones.negative,
      inconclusive: tones.warning,
      notEstablished: tones.neutral,
    }[verdict],
  };
}

export function observationLabel(kind: string) {
  return isKnownPredicateKind(kind) ? PREDICATE_KIND_LABELS[kind] : "Evaluator";
}
