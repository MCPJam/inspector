/**
 * Evaluation report shapes, as the Inspector's `/v1` report routes return
 * them. A report moves through fixed steps with three checkpoints that wait
 * for a person; each drafted version freezes one evaluation report document
 * (`EvaluationReport` in the contract). Field names follow the backend's
 * report view, so the routes pass its values through.
 */
import type {
  EvaluationReport,
  EvaluationReportFeature,
} from "../contract/evaluation-report.js";
import type {
  EvaluationReportAction,
  EvaluationReportCoverageOutcome,
  EvaluationReportExclusionCategory,
  EvaluationReportSeverity,
  EvaluationReportStep,
  EvaluationReportSurface,
} from "../contract/evaluation-report-vocabulary.js";

/** A report as `list_reports` lists it. */
export interface PlatformReportSummary {
  reportId: string;
  projectId: string;
  serverId: string;
  /** The product under test, as named when the report was created. */
  productName: string;
  website: string;
  step: EvaluationReportStep;
  /** When the current step started, in epoch milliseconds. */
  stepStartedAt: number;
  /** 0 on entering a step; 1 more per retry. */
  stepAttempt: number;
  /** Why the report failed; set at step `failed`. */
  failure: { step: EvaluationReportStep; reason: string; at: number } | null;
  createdBy: string;
  createdAt: number;
  updatedAt: number;
}

/** A feature in the report's inventory, with the pages that show it. */
export interface PlatformReportFeature {
  id: string;
  name: string;
  surface: EvaluationReportSurface;
  description: string | null;
  /** Found by the search, or written by a person at checkpoint 1. */
  origin: EvaluationReportFeature["origin"];
  sources: { url: string; title: string | null; sourceId: string | null }[];
}

/** The checkpoint-2 choices the launch uses. */
export interface PlatformReportSelection {
  personaIds: string[];
  goalIds: string[];
  /** The clients: environments that include the report's server. */
  environmentIds: string[];
  sessionsPerGoal: number;
  judgeModel: string | null;
  /** Whether the connected account is a test account. */
  testAccount: boolean;
}

/**
 * One checkpoint approval: who approved it, when, and what they submitted.
 * Checkpoint 3's answers are added when the review step ships.
 */
export type PlatformReportApproval = {
  approvedBy: string;
  approvedAt: number;
} & (
  | {
      step: "inventory_review";
      /** The inventory as approved. */
      features: PlatformReportFeature[];
      /** Against the proposed inventory, by name. */
      changes: {
        added: string[];
        removed: string[];
        renamed: { from: string; to: string }[];
      };
    }
  | { step: "goals_review"; selection: PlatformReportSelection }
  | { step: "report_review" }
);

/** The swarm and conformance runs the report started, or why it couldn't. */
export interface PlatformReportLaunch {
  launchedBy: string;
  swarmId: string;
  swarmRunGroupId: string;
  swarmIdempotencyKey: string;
  conformanceIdempotencyKey: string;
  conformanceRunId: string | null;
  /** Null until launched, or when the revision couldn't be captured. */
  launchRevisionId: string | null;
  launchedAt: number | null;
  /** The last launch failure; `continue_report` with `retry` clears it. */
  error: { code: string | null; message: string; at: number } | null;
}

/** One drafted version of the report document. */
export interface PlatformReportVersion {
  version: number;
  status: "draft" | "published";
  createdAt: number;
  publishedAt: number | null;
  /** SHA-256 of the document; set when the version is published. */
  sha256: string | null;
}

/** A report with its state, checkpoint answers, versions and one document. */
export interface PlatformReport extends PlatformReportSummary {
  /** 1 to 3 while the report waits at a checkpoint; null otherwise. */
  checkpoint: 1 | 2 | 3 | null;
  /**
   * Every step entered and every retry, oldest first (the last 50). `by` is
   * the person whose action it was; null for an automated step.
   */
  history: { step: EvaluationReportStep; at: number; by: string | null }[];
  approvals: PlatformReportApproval[];
  cancellation: {
    step: EvaluationReportStep;
    cancelledBy: string;
    cancelledAt: number;
  } | null;
  inventory: {
    features: PlatformReportFeature[];
    outcome: EvaluationReportCoverageOutcome;
    outcomeReason: string | null;
    writtenAt: number;
  } | null;
  selection: PlatformReportSelection | null;
  launch: PlatformReportLaunch | null;
  endRevisionId: string | null;
  /** Every drafted version, oldest first; empty until drafting writes one. */
  versions: PlatformReportVersion[];
  /** The version `document` holds; null when there is no document. */
  documentVersion: number | null;
  /** The version asked for, else the latest one. */
  document: EvaluationReport | null;
}

/** `POST /projects/:projectId/reports`. */
export interface PlatformReportCreateBody {
  serverId: string;
  productName: string;
  website: string;
  /** A repeat from the same account returns the first report. */
  idempotencyKey?: string;
}

/** Checkpoint 1's approval: the whole inventory as approved. */
export interface PlatformReportInventoryInput {
  features: {
    /** Keep a proposed feature's ID; leave it out for a new one. */
    id?: string;
    name: string;
    surface: EvaluationReportSurface;
    description?: string;
    sources: { url: string; title?: string; sourceId?: string }[];
  }[];
}

/** A drafted persona and goal to save at checkpoint 2. */
export interface PlatformReportDraftInput {
  draftId: string;
  featureIds: string[];
  persona:
    { personaId: string } | { name: string; role: string; notes?: string };
  goal: { name?: string; goal: string };
}

/** Checkpoint 2's approval: the goals to run, the clients and settings. */
export interface PlatformReportGoalsInput {
  personaIds: string[];
  goalIds: string[];
  drafts?: PlatformReportDraftInput[];
  environmentIds: string[];
  sessionsPerGoal: number;
  judgeModel?: string;
  testAccount: boolean;
}

/** Checkpoint 3's answers, or what a re-draft applies. */
export interface PlatformReportReviewInput {
  verdicts?: { runId: string; agrees: boolean; note?: string }[];
  exclusions?: {
    runId: string;
    category: EvaluationReportExclusionCategory;
    reason: string;
  }[];
  severities?: { findingId: string; severity: EvaluationReportSeverity }[];
}

/** `POST /projects/:projectId/reports/:reportId/continue`. */
export interface PlatformReportContinueBody {
  /** The step being answered, as last read; another step is refused. */
  step: EvaluationReportStep;
  action: EvaluationReportAction;
  inventory?: PlatformReportInventoryInput;
  goals?: PlatformReportGoalsInput;
  review?: PlatformReportReviewInput;
}

/** `POST /projects/:projectId/reports/:reportId/export`. */
export interface PlatformReportExportBody {
  /** A published version's number; the newest published one when left out. */
  version?: number;
}

/** A published version's PDF, stored on the version by its first export. */
export interface PlatformReportPdf {
  reportId: string;
  version: number;
  /** A name to save the file as. */
  fileName: string;
  /** A signed link to the stored PDF. */
  url: string;
  /** True when an earlier export had stored the file, so it wasn't printed again. */
  reused: boolean;
}

/** The project's report routes. */
export const reportsPath = (projectId: string, tail = "") =>
  `/projects/${encodeURIComponent(projectId)}/reports${tail}`;
