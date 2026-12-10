/**
 * An evaluation report's checkpoint 2, and a retry of its launch: the one
 * sequence the Reports tab, the SDK, MCP and the CLI all reach through
 * `POST /v1/projects/:projectId/reports/:reportId/continue`.
 *
 * 1. `reports:continueReport` approves the goals (or retries), and the report
 *    is in `launching` with its launch keys.
 * 2. The server's revision is recorded through the awaited connect hook, or
 *    null when it wasn't captured.
 * 3. The swarm run launches under `launch.swarmIdempotencyKey`, so its run
 *    group is `launch.swarmRunGroupId` and a retry replays it.
 * 4. The conformance run starts with `launch.conformanceIdempotencyKey` as its
 *    external ID, so a retry finds it instead of starting another.
 * 5. `reports:recordLaunch` records the IDs, or the failure: the report stays
 *    in `launching` with `launch.error`, and a retry repeats the same keys.
 */
import type {
  PlatformReport,
  PlatformReportContinueBody,
} from "@mcpjam/sdk/platform";
import { WebRouteError } from "../web/errors.js";
import { logger } from "../../utils/logger.js";
import { reportRouteFailure } from "../../utils/route-error-report.js";
import {
  isSwarmLaunchRefusal,
  type SwarmLaunchResult,
} from "../../services/swarm-launch/launch-swarm-run.js";
import type { SwarmLaunchRequest } from "../../services/swarm-launch/request.js";

/** A report as the backend answers it, without the versions the route adds. */
export type ReportView = Omit<
  PlatformReport,
  "versions" | "documentVersion" | "document"
> & { latestVersion?: number | null };

/** An interface as an object type, which Convex takes as arguments. */
type Plain<T> = { [K in keyof T]: T[K] };

/** `reports:continueReport`'s arguments. */
export type ContinueReportArgs = Plain<
  { reportId: string } & PlatformReportContinueBody
>;

type LaunchError = { code?: string; message: string };

/** `reports:recordLaunch`'s outcome. */
export type LaunchOutcome =
  | {
      status: "launched";
      swarmRunGroupId: string;
      conformanceRunId: string;
      /** Null: the launch revision wasn't captured, and the draft says so. */
      launchRevisionId: string | null;
    }
  | { status: "failed"; error: LaunchError };

/** What the sequence calls, so a test can stand in for each. */
export interface ReportLaunchPorts {
  continueReport(args: ContinueReportArgs): Promise<ReportView>;
  readReport(reportId: string): Promise<ReportView>;
  recordLaunch(args: {
    reportId: string;
    expectedAttempt: number;
    outcome: LaunchOutcome;
  }): Promise<ReportView>;
  /** The server's revision now, or null when none was recorded. Never throws. */
  captureRevision(serverId: string): Promise<string | null>;
  launchSwarm(request: SwarmLaunchRequest): Promise<SwarmLaunchResult>;
  /** Starts the conformance run, or finds the one under this ID; its run ID. */
  startConformance(serverId: string, externalRunId: string): Promise<string>;
}

/** Whether an answer launches runs: approving checkpoint 2, or a retry. */
export function launchesRuns(answer: { step: string; action: string }) {
  return (
    (answer.step === "goals_review" && answer.action === "approve") ||
    (answer.step === "launching" && answer.action === "retry")
  );
}

/**
 * Answer the report's step and, when the answer launches, launch the runs and
 * record them. A launch that fails still answers with the report, in
 * `launching` with the error: the approval stands, and its approver retries.
 */
export async function continueReport(
  args: ContinueReportArgs,
  ports: ReportLaunchPorts,
): Promise<ReportView> {
  const view = await ports.continueReport(args);
  if (!launchesRuns(args) || view.step !== "launching") return view;
  const outcome = await launchRuns(view, ports);
  if (outcome.status === "failed") {
    logger.warn("[reports] launch failed", {
      reportId: view.reportId,
      code: outcome.error.code,
    });
  }
  const attempt = {
    reportId: view.reportId,
    expectedAttempt: view.stepAttempt,
  };
  if (outcome.status === "failed")
    return ports.recordLaunch({ ...attempt, outcome });
  try {
    return await ports.recordLaunch({ ...attempt, outcome });
  } catch (error) {
    // An interrupted response can follow a successful write. Preserve a
    // completed, cancelled, or retried launch before recording a failure.
    const latest = await ports.readReport(view.reportId);
    if (latest.step !== "launching" || latest.stepAttempt !== view.stepAttempt)
      return latest;
    reportRouteFailure("[reports] could not record both runs", error, {
      source: "reports.record_launch",
      hop: "mcpjam_internal",
      context: { reportId: view.reportId, projectId: view.projectId },
    });
    return ports.recordLaunch({
      ...attempt,
      outcome: {
        status: "failed",
        error: {
          code: "LAUNCH_RECORD_FAILED",
          message:
            "Both runs started. Retry the launch to attach those runs to this report.",
        },
      },
    });
  }
}

class LaunchFailure extends Error {
  constructor(readonly launchError: LaunchError) {
    super(launchError.message);
  }
}

async function launchRuns(
  view: ReportView,
  ports: ReportLaunchPorts,
): Promise<LaunchOutcome> {
  try {
    return { status: "launched", ...(await startRuns(view, ports)) };
  } catch (error) {
    if (error instanceof LaunchFailure) {
      return { status: "failed", error: error.launchError };
    }
    throw error;
  }
}

async function startRuns(view: ReportView, ports: ReportLaunchPorts) {
  const { launch, selection } = view;
  if (!launch || !selection) {
    throw new LaunchFailure({
      code: "LAUNCH_SETTINGS_MISSING",
      message:
        "This report has no launch settings to start from. Cancel it and start a new report.",
    });
  }
  const launchRevisionId = await ports.captureRevision(view.serverId);
  const swarm = await ports
    .launchSwarm({
      swarm: launch.swarmId,
      goals: selection.goalIds.map((goalId) => ({ goalId })),
      iterations: selection.sessionsPerGoal,
      environmentIds: selection.environmentIds,
      idempotencyKey: launch.swarmIdempotencyKey,
    })
    .catch(failedTo(SWARM_DID_NOT_START, view));
  checkSwarmRun(swarm, launch.swarmRunGroupId);
  const conformanceRunId = await ports
    .startConformance(view.serverId, launch.conformanceIdempotencyKey)
    .catch(failedTo(CONFORMANCE_DID_NOT_START, view));
  return {
    swarmRunGroupId: launch.swarmRunGroupId,
    conformanceRunId,
    launchRevisionId,
  };
}

const SWARM_DID_NOT_START = "Couldn't start the swarm run.";
const CONFORMANCE_DID_NOT_START =
  "The swarm run started, but the conformance run couldn't start.";

/** Throws unless the swarm run is the one the report follows. */
function checkSwarmRun(result: SwarmLaunchResult, runGroupId: string) {
  if (isSwarmLaunchRefusal(result)) {
    const { code, message } = result.body.error;
    throw new LaunchFailure({
      code,
      message: `${SWARM_DID_NOT_START} ${message}`,
    });
  }
  // A retry reopens a confirmed empty failed launch under the same group and keys.
  if (result.body.launch.state === "failed") {
    throw new LaunchFailure({
      code: "SWARM_RUN_FAILED",
      message:
        "None of the swarm run's goals started. Check the goals and clients, then retry the launch.",
    });
  }
  if (result.body.swarmRunId !== runGroupId) {
    throw new LaunchFailure({
      code: "SWARM_RUN_MISMATCH",
      message:
        "The swarm run started under a different ID than this report expects, so the report can't follow it. Cancel this report and start a new one.",
    });
  }
}

/**
 * A step's error as the launch error people read: a refusal's own sentence,
 * which says what to change, or ours, with the detail kept in the logs.
 */
function failedTo(what: string, view: ReportView) {
  return (error: unknown): never => {
    if (error instanceof WebRouteError) {
      throw new LaunchFailure({
        code: error.code,
        message: `${what} ${error.message}`,
      });
    }
    reportRouteFailure("[reports] launch step failed", error, {
      source: "reports.launch",
      hop: "mcpjam_internal",
      context: { reportId: view.reportId, projectId: view.projectId },
    });
    throw new LaunchFailure({
      code: "INTERNAL_ERROR",
      message: `${what} Try again in a minute.`,
    });
  };
}
