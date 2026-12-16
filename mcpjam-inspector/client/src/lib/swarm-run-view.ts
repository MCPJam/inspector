/**
 * What `swarmRuns:getSwarmRun` answers: one swarm run's state, counts, goal
 * runs and the launch that starts its goals. Hand-mirrored from the backend's
 * swarm run view (two-repo layout), in the backend's names: `sessionsPerTarget`
 * is what the public API calls `iterations`.
 *
 * The launch is the swarm launch record the Inspector keeps
 * (`shared/swarm-launch.ts`), plus whether the viewer can resume it.
 */
import type { LaunchRecordView } from "@/shared/swarm-launch";
import type { RunServerAvailabilitySummary } from "@/lib/swarm-api";

export type SwarmRunState =
  | "launching"
  | "running"
  | "stopping"
  | "stopped"
  | "issues"
  | "complete";

/** A launch as the swarm run reads it: the record, and whether the viewer may resume it. */
export interface SwarmRunLaunch extends LaunchRecordView {
  /**
   * The viewer started this launch, it stopped or was interrupted, and a goal
   * is left to start.
   */
  canResume: boolean;
}

/** Execution: `errored` sessions broke; a session graded as failing did not. */
export interface SwarmRunSessionCounts {
  total: number;
  succeeded: number;
  errored: number;
  rateLimited: number;
  pending: number;
}

export interface SwarmRunGoalScoreCounts {
  graded: number;
  passed: number;
  failed: number;
  pending: number;
}

export interface SwarmRunGradingCounts {
  pendingSessions: number;
  passedTrials: number;
  failedTrials: number;
  runsDecided: number;
  runsPending: number;
  runsNotEstablished: number;
  runsIntegrityFailed: number;
}

export interface SwarmRunGoalRun {
  runId: string;
  goalId: string;
  goalName: string;
  status: string;
  cancelRequested: boolean;
  cleanupPending: boolean;
  sessionsPerTarget: number;
  environmentIds: string[];
  createdAt: number;
  sessions: SwarmRunSessionCounts;
  grading: {
    status: "pending" | "decided" | "notEstablished" | "integrityFailed" | "none";
    pendingSessions?: number;
    passedTrials?: number;
    failedTrials?: number;
    verdict?: string;
  };
  goalScore: SwarmRunGoalScoreCounts | null;
}

export interface SwarmRunView {
  swarmRunId: string;
  swarmId: string | null;
  swarmName: string | null;
  createdAt: number;
  state: SwarmRunState;
  /** The state is final, the launch is not launching, and no grading is pending. */
  settled: boolean;
  totals: {
    runs: number;
    sessions: SwarmRunSessionCounts;
    grading: SwarmRunGradingCounts;
    goalScore: SwarmRunGoalScoreCounts;
  };
  /** Oldest first; empty while a launch has started no goal run. */
  runs: SwarmRunGoalRun[];
  launch: SwarmRunLaunch | null;
}

/** One swarm run in `journeyRuns:getSwarmOverview`'s `swarmRuns`, newest first. */
export interface SwarmOverviewSwarmRun {
  swarmRunId: string;
  /** The swarm the launch was for; null for a run launched goal by goal. */
  swarmId: string | null;
  /** That swarm's name; null for no swarm, or one without a name. */
  swarmName: string | null;
  state: SwarmRunState;
  settled: boolean;
  /** Oldest first; empty while a launch has started no goal run. */
  runIds: string[];
  createdAt: number;
  /** Grouped per-server availability across all goals in this swarm run (absent on old runs). */
  serverAvailabilitySummary?: RunServerAvailabilitySummary;
}
