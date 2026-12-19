import {
  extractToolCallsFromConversation,
  webLedgerIncomplete,
} from "@/shared/eval-tool-call-projection";
import { gradeWebEcho, type EchoObservation } from "./grade-web-echo";

export type WebBuild = {
  client: string;
  version: string;
  os: string;
  route: string;
  venue: "local" | "hosted";
  accountClass: string;
  workspacePolicy: string;
  harnessRevision: string;
  serverRevision: string;
};

function identity(build: WebBuild) {
  const parts = [
    build.client,
    build.version,
    build.os,
    build.route,
    build.venue,
    build.accountClass,
    build.workspacePolicy,
    build.harnessRevision,
    build.serverRevision,
  ];
  if (
    parts.some(
      (value) => !value?.trim() || value.trim().toLowerCase() === "unknown",
    )
  )
    return null;
  return JSON.stringify(parts);
}

type Trial = {
  attemptId: string;
  build: WebBuild;
  assisted: boolean;
  evidenceRef: string;
};

export type QualificationTrial = Trial & {
  kind: "qualification";
  chatId: string;
  freshChat: boolean;
  driverInstance: string;
  restoredOnFreshRunner: boolean;
  setupVerified: boolean;
  resetVerified: boolean;
  echo: EchoObservation;
};

export type SelectionTrial = Trial & {
  kind: "selection";
  eligible: boolean;
  completed: boolean;
  fullyObserved: boolean;
  forced: boolean;
  messages: readonly unknown[] | null;
  targetTool: string;
  taskPassed: boolean;
  latencyMs: number | null;
  costUsd: number | null;
};

export type ControlTrial = {
  kind: "control";
  attemptId: string;
  fixtureRevision: string;
  driverRevision: string;
  graderRevision: string;
  echo: EchoObservation;
};

type Observation = QualificationTrial | SelectionTrial | ControlTrial;

function qualificationPass(trial: QualificationTrial) {
  return (
    trial.setupVerified &&
    trial.resetVerified &&
    trial.freshChat &&
    !!trial.chatId &&
    !!trial.driverInstance &&
    !!trial.evidenceRef &&
    gradeWebEcho(trial.echo) === "pass"
  );
}

// Chronological order matters: a failure invalidates the previous streak.
function qualified(trials: QualificationTrial[]) {
  const recent = trials.slice(-3);
  return (
    recent.length === 3 &&
    recent.every(qualificationPass) &&
    new Set(recent.map((t) => t.chatId)).size === 3 &&
    new Set(recent.map((t) => t.echo.marker)).size === 3 &&
    new Set(recent.map((t) => t.driverInstance)).size > 1 &&
    (recent[0]?.build.venue === "local" ||
      recent.some((t) => t.restoredOnFreshRunner))
  );
}

function exclusion(trial: SelectionTrial) {
  if (!trial.eligible) return "ineligible";
  if (trial.forced) return "forced";
  if (!trial.completed) return "unfinished";
  if (
    !trial.fullyObserved ||
    !trial.targetTool ||
    !trial.evidenceRef ||
    !trial.messages?.length ||
    webLedgerIncomplete(trial.messages)
  )
    return "unobserved";
  return null;
}

function summarize(trials: SelectionTrial[]) {
  let numerator = 0,
    denominator = 0,
    taskSuccess = 0;
  const exclusions: Record<string, number> = {};
  const observations = trials.map((t) => {
    const reason = exclusion(t);
    const selected =
      reason || !t.messages
        ? null
        : extractToolCallsFromConversation({ messages: t.messages }).some(
            (call) => call.toolName === t.targetTool,
          );
    if (reason) exclusions[reason] = (exclusions[reason] ?? 0) + 1;
    else {
      denominator++;
      if (selected) numerator++;
      if (t.taskPassed) taskSuccess++;
    }
    return {
      attemptId: t.attemptId,
      evidenceRef: t.evidenceRef,
      eligible: t.eligible,
      selected,
      reason,
      latencyMs: t.latencyMs,
      costUsd: t.costUsd,
      taskPassed: t.taskPassed,
    };
  });
  const included = observations.filter((t) => !t.reason);
  const latencies = included.flatMap((t) =>
    t.latencyMs === null ? [] : [t.latencyMs],
  );
  return {
    numerator,
    denominator,
    exclusions,
    taskSuccess,
    meanLatencyMs:
      latencies.length === denominator && denominator
        ? latencies.reduce((a, b) => a + b, 0) / denominator
        : null,
    costUsd:
      denominator && included.every((t) => t.costUsd !== null)
        ? included.reduce((sum, t) => sum + (t.costUsd ?? 0), 0)
        : null,
    observations,
  };
}

/** Export only the selected build. Never serialize conversations, arguments or answers. */
export function compareWebBuild(
  build: WebBuild,
  trials: readonly Observation[],
) {
  const key = identity(build);
  const seen = new Set<string>();
  const controls = [];
  const checks: QualificationTrial[] = [];
  const selections: SelectionTrial[] = [];
  for (const t of trials) {
    if (!t.attemptId || seen.has(t.attemptId))
      throw new Error("Expected unique attempt IDs");
    seen.add(t.attemptId);
    if (t.kind === "control") {
      const { echo, ...revisions } = t;
      controls.push({ ...revisions, verdict: gradeWebEcho(echo) });
      continue;
    }
    if (!key || identity(t.build) !== key) continue;
    if (t.kind === "qualification") checks.push(t);
    else selections.push(t);
  }
  const groups = [false, true].map((assisted) => {
    const runs = checks.filter((t) => t.assisted === assisted);
    return {
      assisted,
      qualified: qualified(runs),
      checks: runs.map((t) => ({
        attemptId: t.attemptId,
        evidenceRef: t.evidenceRef,
        passed: qualificationPass(t),
      })),
      selection: summarize(selections.filter((t) => t.assisted === assisted)),
    };
  });
  return {
    build,
    enabled: groups.some((group) => !group.assisted && group.qualified),
    groups,
    controls,
  };
}

/** The driver owns fresh state, restart and cleanup. Never retry an uncertain send. */
export async function repeatWebSuite(
  build: WebBuild,
  run: (request: {
    freshChat: true;
    restartDriver: boolean;
    marker: string;
  }) => Promise<QualificationTrial>,
) {
  const trials: QualificationTrial[] = [];
  const key = identity(build);
  if (!key) return compareWebBuild(build, trials);
  for (let i = 0; i < 3; i++) {
    const marker = crypto.randomUUID();
    const trial = await run({
      freshChat: true,
      restartDriver: i === 1,
      marker,
    });
    if (identity(trial.build) !== key || trial.echo.marker !== marker)
      throw new Error("Unexpected trial identity");
    trials.push(trial);
    if (!qualificationPass(trial)) break;
  }
  return compareWebBuild(build, trials);
}
