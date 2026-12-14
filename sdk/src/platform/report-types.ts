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
  EvaluationReportSource,
} from "../contract/evaluation-report.js";
import type {
  EvaluationReportAction,
  EvaluationReportCoverageOutcome,
  EvaluationReportExclusionCategory,
  EvaluationReportSeverity,
  EvaluationReportStep,
  EvaluationReportSurface,
  EvaluationReportWaitingFor,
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
  /** The newest draft or published version, or null before the first draft. */
  latestVersion: number | null;
  createdBy: string;
  createdAt: number;
  updatedAt: number;
}

/** A page coverage found or tried to read, with its stored source ID. */
export type PlatformReportSource = Omit<EvaluationReportSource, "id"> & {
  sourceId: string;
};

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

/** A drafted persona and goal, as checkpoint 2 proposes it. */
export interface PlatformReportDraft {
  /** Unique in the proposals. */
  draftId: string;
  /** The inventory features the goal covers. */
  featureIds: string[];
  /** A new persona. Drafts that share one carry the same fields. */
  persona: { name: string; role: string; notes?: string };
  goal: { name?: string; goal: string };
  /** No listed MCP tool obviously does a cited feature. */
  noMcpTool: boolean;
}

/**
 * What checkpoint 2 proposes: the project's goals and personas that cover the
 * inventory, and drafts for the features they don't.
 */
export interface PlatformReportProposals {
  /** Project goals for the report's server that use at least one feature. */
  goals: { goalId: string; featureIds: string[] }[];
  /** Project personas, with the features their matched goals use. */
  personas: { personaId: string; featureIds: string[] }[];
  /** Send each one to keep back in `goals.drafts`, edited or not. */
  drafts: PlatformReportDraft[];
  /** Features no project goal or draft covers, in inventory order. */
  uncoveredFeatureIds: string[];
  /** Why matching or drafting didn't run; then `drafts` is empty. */
  outcomeReason: string | null;
  writtenAt: number;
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
  | {
      step: "goals_review";
      selection: PlatformReportSelection;
      /** The drafts saved, and the goal and persona each became. */
      drafts?: {
        draftId: string;
        featureIds: string[];
        goalId: string;
        personaId: string;
      }[];
      /** Against the proposals; null when the report had none. */
      changes?: {
        goals: { added: string[]; removed: string[] };
        /** By draft ID. */
        drafts: {
          kept: string[];
          edited: string[];
          dropped: string[];
          added: string[];
        };
      } | null;
    }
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
  /**
   * Checkpoint 2's proposals; null until the generation step finishes, and
   * absent from a backend that doesn't propose yet.
   */
  proposals?: PlatformReportProposals | null;
  /** Present on planning-aware deployments. A report starts at revision zero. */
  planningRevision?: number;
  planning?: PlatformReportPlanning | null;
  /** Pages as of this read. Checkpoint write responses can omit the source list. */
  sources?: PlatformReportSource[];
  /** Billed coverage searches and page reads. */
  coverageSpend: {
    searches: number;
    pageReads: number;
    costUsd: number;
  } | null;
  /** What is still keeping the report from drafting, as of the last check. */
  waitingFor: EvaluationReportWaitingFor[] | null;
  /** When the swarm sessions settled, in epoch milliseconds. */
  runsSettledAt: number | null;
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

/**
 * A drafted persona and goal to save at checkpoint 2: a proposed draft as
 * returned, edited or not, or a new one.
 */
export interface PlatformReportDraftInput {
  draftId: string;
  featureIds: string[];
  persona:
    { personaId: string } | { name: string; role: string; notes?: string };
  goal: { name?: string; goal: string };
  /** For a proposed draft, the proposal's value is the one saved. */
  noMcpTool?: boolean;
}

/** Select existing environments or ask the report to set up project hosts. */
export type PlatformReportClients =
  | { environmentIds: string[]; hostIds?: never }
  | { hostIds: string[]; environmentIds?: never };

/** A saved goal selection can have empty goal and client lists while it is being edited. */
export type PlatformReportPlanningGoals = {
  personaIds: string[];
  goalIds: string[];
  drafts?: PlatformReportDraftInput[];
  sessionsPerGoal: number;
  judgeModel?: string;
} & PlatformReportClients;

export type PlatformReportGoalsInput = PlatformReportPlanningGoals & {
  testAccount: boolean;
};

export type PlatformReportPlanningDraft =
  | { inventory: PlatformReportInventoryInput; goals?: never }
  | { goals: PlatformReportPlanningGoals; inventory?: never };

export type PlatformReportPlanning = { editedBy: string; editedAt: number } & (
  | { step: "inventory_review"; inventory: PlatformReportInventoryInput }
  | { step: "goals_review"; goals: PlatformReportPlanningGoals }
);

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
  expectedPlanningRevision?: number;
  planning?: PlatformReportPlanningDraft;
  /** Fresh answer from the reviewer when approving a saved goal selection. */
  testAccount?: boolean;
  /** The reviewed version. A newer draft requires a fresh review. */
  version?: number;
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

/** Per-reviewer defaults. Use an empty client list to clear the selection. */
export type PlatformReportPreferences = {
  projectId: string | null;
  hostIds: string[];
  sessionsPerGoal: number | null;
  judgeModel: string | null;
};
