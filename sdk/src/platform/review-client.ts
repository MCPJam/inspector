/**
 * The session review methods of `PlatformApiClient`, kept out of `client.ts`
 * like the mock server methods: the client extends this class and implements
 * `request`.
 */
import type { EvalBacktestDraft } from "../contract/eval-backtest.js";
import type { PlatformBenchmarkPlan } from "./eval-benchmarks.js";
import { MockServerClient } from "./mock-client.js";
import type {
  PlatformReviewAnchor,
  PlatformReviewFinding,
  PlatformReviewFindingInput,
  PlatformReviewQueue,
  PlatformReviewSuggestion,
  PlatformSessionNote,
} from "./review-types.js";

export type FindingResolution = {
  evaluator: { id: string; version: number } | null;
  state: "open" | "verified" | "reopened";
  supportingRunId: string | null;
  advisory?: {
    runId: string;
    iterations: { iterationId: string; passed: boolean }[];
  };
};

type Acceptance = {
  projectId: string;
  suiteId: string;
  runId: string;
  findingId: string;
  decidedAt: number;
};

type Options = { signal?: AbortSignal };

type ApprovalRef = { projectId: string; planHash: string; allowanceId: string };
export type ApprovalStatus = ApprovalRef & {
  limitMicros: number;
  reservedMicros: number;
  settledMicros: number;
  remainingMicros: number;
  coveredCosts: string[];
  expiresAt: number;
  status: "active" | "exhausted" | "revoked" | "expired";
  nextAction: "check_plan" | "stop";
};

type ReviewScope = { projectId: string; suiteId: string; runId: string };
type Evidence = {
  runId: string;
  iterationId: string;
  sessionId: string;
  result: "passed" | "failed";
  toolCalls: string[];
  truncated: boolean;
};
type Match = Evidence & { reason: string };
export type ReviewEvidence = ReviewScope &
  Evidence & {
    current: Match[];
    previous: Match[];
    partial: boolean;
  };
export type ReviewDecision =
  | { status: "stale"; nextAction: "refresh_review" }
  | (ReviewScope & { findingId: string } & (
        | { status: "proposed"; nextAction: "await_member_decision" }
        | { status: "dismissed"; nextAction: "stop" }
        | {
            status: "accepted";
            decidedAt: number;
            nextAction: "check_experiment_eligibility" | "stop";
          }
      ));

const project = (projectId: string) =>
  `/projects/${encodeURIComponent(projectId)}`;

type ApprovalMockPin = { kind: "mock"; serverId: string; mockVersion: number };
type PreviewPin = {
  kind: "preview";
  serverId: string;
  buildId: string;
  catalogHash: string;
};
export type BenchmarkApprovalRef = { projectId: string; requestId: string };
export type BenchmarkApproval = BenchmarkApprovalRef & {
  selection?: {
    skillScope?: PlatformBenchmarkPlan["skillScope"];
    suiteId: string;
    caseIds: string[];
    environmentIds: string[];
    repetitions: number;
    approvedPreview?: {
      climbId: string;
      control: PreviewPin;
      candidate: PreviewPin;
      readOnly: true;
    };
  };
  pins?: { testCaseId: string; evalScenarioRevisionId?: string }[];
  approvedMock?: {
    climbId: string;
    control: ApprovalMockPin;
    candidate: ApprovalMockPin;
  };
  verificationOf?: string;
  suiteId: string;
  planHash: string;
  inputHash: string;
  expiresAt: number;
  limitMicros: number;
  remainingMicros?: number;
  requiredMicros?: number;
  coveredCosts: string[];
  allowedVariants: string[];
  requiresNarrowing: boolean;
  status:
    ApprovalStatus["status"] | "running" | "pending" | "declined" | "stale";
  allowanceId?: string;
};

export abstract class ReviewClient extends MockServerClient {
  requestBenchmarkApproval(
    {
      projectId,
      ...body
    }: {
      projectId: string;
      suiteId: string;
      caseIds?: string[];
      environmentIds?: string[];
      skillScope?: PlatformBenchmarkPlan["skillScope"];
      verificationOf?: string;
      limitMicros?: number;
      approvedMock?: {
        climbId: string;
        control: ApprovalMockPin;
        candidate: ApprovalMockPin;
      };
      approvedPreview?: {
        climbId: string;
        control: PreviewPin;
        candidate: PreviewPin;
        readOnly: true;
      };
      repetitions: number;
      planHash: string;
      inputHash: string;
    },
    options?: Options
  ): Promise<BenchmarkApprovalRef> {
    return this.request(
      "POST",
      `${project(projectId)}/benchmark-approvals`,
      { body },
      options
    );
  }

  getBenchmarkApproval(
    { projectId, requestId }: BenchmarkApprovalRef,
    options?: Options
  ): Promise<BenchmarkApproval> {
    return this.request(
      "GET",
      `${project(projectId)}/benchmark-approvals/${encodeURIComponent(requestId)}`,
      {},
      options
    );
  }

  getApprovalStatus(
    { projectId, planHash, allowanceId }: ApprovalRef,
    options?: Options
  ): Promise<ApprovalStatus> {
    return this.request(
      "GET",
      `${project(projectId)}/eval-approval-status`,
      {
        query: { planHash, allowanceId },
      },
      options
    );
  }

  searchReviewEvidence(
    {
      projectId,
      runId,
      suiteId,
      sessionId,
    }: ReviewScope & { sessionId: string },
    options?: Options
  ): Promise<ReviewEvidence> {
    const path = `${project(projectId)}/eval-runs/${encodeURIComponent(runId)}/review-evidence`;
    return this.request(
      "GET",
      path,
      { query: { suiteId, sessionId } },
      options
    );
  }

  getReviewStatus(
    {
      projectId,
      runId,
      suiteId,
      findingId,
      decidedAt,
    }: ReviewScope & { findingId: string; decidedAt?: number },
    options?: Options
  ): Promise<ReviewDecision> {
    const path = `${project(projectId)}/eval-runs/${encodeURIComponent(runId)}/review-status`;
    return this.request(
      "GET",
      path,
      { query: { suiteId, findingId, decidedAt } },
      options
    );
  }

  /** The sessions of an eval run worth reading, each with a digest. */
  getReviewQueue(
    params: { projectId: string; runId: string },
    options?: Options
  ): Promise<PlatformReviewQueue> {
    const path = `${project(params.projectId)}/eval-runs/${encodeURIComponent(params.runId)}/review-queue`;
    return this.request("GET", path, {}, options);
  }

  /** The notes on one session, or on every session of a run. */
  listSessionNotes(
    params: { projectId: string; sessionId?: string; runId?: string },
    options?: Options
  ): Promise<{ notes: PlatformSessionNote[] }> {
    const { projectId, sessionId, runId } = params;
    return this.request(
      "GET",
      `${project(projectId)}/session-notes`,
      { query: { session: sessionId, run: runId } },
      options
    );
  }

  addSessionNote(
    params: {
      projectId: string;
      sessionId: string;
      kind?: "note" | "nothing_to_note";
      anchor: PlatformReviewAnchor;
      body: string;
    },
    options?: Options
  ): Promise<{ id: string }> {
    const { projectId, ...body } = params;
    return this.request(
      "POST",
      `${project(projectId)}/session-notes`,
      { body },
      options
    );
  }

  /** Changes the body of a note the caller wrote through an agent. */
  updateSessionNote(
    params: { projectId: string; noteId: string; body: string },
    options?: Options
  ): Promise<{ id: string; updated: true }> {
    const path = `${project(params.projectId)}/session-notes/${encodeURIComponent(params.noteId)}`;
    return this.request(
      "PATCH",
      path,
      { body: { body: params.body } },
      options
    );
  }

  /** Removes a note the caller wrote through an agent. */
  removeSessionNote(
    params: { projectId: string; noteId: string },
    options?: Options
  ): Promise<{ id: string; removed: true }> {
    const path = `${project(params.projectId)}/session-notes/${encodeURIComponent(params.noteId)}`;
    return this.request("DELETE", path, {}, options);
  }

  getFindingResolution(
    params: Acceptance & { outcomeRunId?: string },
    options?: Options
  ): Promise<FindingResolution> {
    const { projectId, decidedAt, ...scope } = params;
    return this.request(
      "GET",
      `${project(projectId)}/review-findings/resolution`,
      { query: { ...scope, decidedAt: String(decidedAt) } },
      options
    );
  }

  proposeFindingEvaluator(
    params: Acceptance & { toolName: string },
    options?: Options
  ): Promise<EvalBacktestDraft> {
    const { projectId, ...body } = params;
    return this.request(
      "POST",
      `${project(projectId)}/review-findings/evaluator-draft`,
      { body },
      options
    );
  }

  proposeReviewFindings(
    params: {
      projectId: string;
      runId: string;
      suiteId?: string;
      findings: PlatformReviewFindingInput[];
    },
    options?: Options
  ): Promise<{ findingIds: string[] }> {
    const path = `${project(params.projectId)}/eval-runs/${encodeURIComponent(params.runId)}/review-findings`;
    return this.request(
      "POST",
      path,
      { body: { suiteId: params.suiteId, findings: params.findings } },
      options
    );
  }

  /** A run's findings and suggestions, or (with `status: "accepted"`) the project's accepted findings. */
  listReviewFindings(
    params: { projectId: string; runId?: string; status?: "accepted" },
    options?: Options
  ): Promise<{
    findings: PlatformReviewFinding[];
    suggestions?: PlatformReviewSuggestion[];
  }> {
    const { projectId, runId, status } = params;
    return this.request(
      "GET",
      `${project(projectId)}/review-findings`,
      { query: { run: runId, status } },
      options
    );
  }
}
