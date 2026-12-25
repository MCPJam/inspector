/**
 * Detached hosted execution for one leased readiness run.
 *
 * ## What this is, and what already existed
 *
 * The backend has owned the durable side of readiness runs for a while:
 * scoped rows, idempotent creation, a claim/lease/heartbeat protocol,
 * cancellation, a recovery cron for dead nodes, blob-backed reports. Nothing
 * consumed it. This is the consumer — the half that actually executes a run
 * while holding the lease, which is why it is net-new code against a protocol
 * that is not.
 *
 * ## The shape, and why it is this shape
 *
 * The v1 start route calls `requestReadinessRun`, gets `{runId, jobId}` back —
 * so the creator holds the lease immediately, with no window in which a run
 * exists that nobody owns — answers `202`, and hands the lease to this module,
 * which runs in-process and detached. Same arrangement the eval routes use for
 * the same reason: a readiness run dials a third party's server and takes
 * longer than any request should be held open.
 *
 * The worker's first call claims the run, `pending` to `running`, so a run's
 * status says whether a node is executing it. A resumed run arrives claimed.
 *
 * The heartbeat is what makes an in-process detachment safe. A node that dies
 * mid-run stops heartbeating, and the backend's recovery cron re-queues the
 * run with a FRESH job id — so this node coming back from the dead cannot
 * write into the attempt that replaced it. Every write here is job-id guarded
 * on the backend for exactly that reason.
 *
 * ## Cancellation
 *
 * A user who cancels wants the dialling to STOP, not to finish quietly and be
 * discarded. The heartbeat answers `alive: false` once the lease is gone, and
 * that aborts the run in flight — which matters because the thing being
 * stopped is traffic to somebody else's server.
 */

import { submissionFindingInputs } from "./submission-finding-inputs.js";
import { logger } from "../../utils/logger.js";
import { captureServerEventForActor } from "../../utils/analytics.js";
import type { ServerAnalyticsActor } from "../../utils/analytics.js";
import {
  claimReadinessRun,
  failReadinessRun,
  finalizeReadinessRun,
  getReadinessRunSubmission,
  heartbeatReadinessRun,
  joinReviewerAttempt,
  ReadinessSubmissionUnreadableError,
  recordReviewerAttempt,
  requestManagedObservations,
  requestReadinessDecisions,
  type ReadinessClaimRefusal,
  type ReadinessFinalizeSummary,
  type ReadinessLease,
  type ReadinessRunSubmission,
} from "./backend-client.js";
import type {
  ReviewerAttemptView,
  ReviewerAttemptWrite,
  ReviewerSignInOutcome,
} from "./reviewer-sign-in.js";
import {
  ReadinessLeaseLostError,
  ReadinessRunCancelledError,
  runDirectoryReadiness,
  type DirectoryReadinessResult,
  type ReadinessPublisher,
} from "./runner.js";
import { requestTestArgumentDrafts } from "./test-argument-drafts.js";
import { saveRehearsalMedia } from "./rehearsal-media.js";
import type { RehearsalCollection } from "./emulator-rehearsal.js";
import { observeCheckoutLinks } from "./checkout-links.js";
import { runDirectoryTestPlan, type DirectoryToolTestReport } from "./test-plan-run.js";
import {
  ReadinessPackageUnreadableError,
  readRunPackage,
} from "./run-package.js";
import type { ReadinessReviewerAccount } from "./reviewer-path.js";
import {
  MUSE_READINESS_STAGES,
  MUSE_STAGE_LANES,
  OPENAI_SUBMISSION_MODE_SHAPES,
  directoryDeclaresNoSignIn,
  getDirectoryFlow,
  isMuseReadinessResult,
  redactConformanceReportForSharing,
  type DirectoryFeatureClaim,
  type DirectoryReviewerIdentityEvidence,
  type DirectoryReviewerPathEvidence,
  type DirectoryFlow,
  type DirectoryLazyAuthProbeConfig,
  type OpenAISubmissionMode,
} from "@mcpjam/sdk";

/**
 * How often this node proves it is alive.
 *
 * Comfortably inside the backend's 10-minute lease so an ordinary GC pause or
 * a slow dial cannot look like death, and frequent enough that a cancellation
 * stops the run in seconds rather than minutes — the heartbeat is also the
 * channel a cancellation arrives on.
 */
const HEARTBEAT_INTERVAL_MS = 30_000;

/** A run that has not finished by here is not going to. */
const RUN_DEADLINE_MS = 15 * 60 * 1000;

export interface ExecuteHostedReadinessOptions {
  lease: ReadinessLease;
  /**
   * The lease is already `running`: a resume took it on a new job id, and a
   * second claim would be refused. A start leaves this unset, and the worker
   * claims the run before anything else.
   */
  leaseClaimed?: boolean;
  publisher: ReadinessPublisher;
  /** From the SAVED project server, never from a worker-supplied URL. */
  target: string;
  submissionMode?: OpenAISubmissionMode;
  /** Sent only on MCP requests to the target, never on discovery. */
  mcpHeaders?: Record<string, string>;
  /** The DNS-pinned transport. */
  fetchFn: typeof fetch;
  /** The requester's opt-in, read off the run row at start. */
  includeLlmObservations: boolean;
  /** The requester's lazy-auth probe opt-in. Credential-free by construction. */
  lazyAuthProbe?: DirectoryLazyAuthProbeConfig;
  /** Features the submitter claims. */
  claimedFeatures?: DirectoryFeatureClaim[];
  /** The directory submission the run grades: its answers are read at the start. */
  submissionId?: string;
  /**
   * The submission's reviewer sign-in attempt, held in memory: the backend run
   * takes no attempt, so the run joins it before anything dials.
   */
  reviewerAttemptId?: string;
  saveRehearsalMedia?: typeof saveRehearsalMedia;
  /**
   * Rehearses the reviewer's sign-in on the attempt the run joined, before
   * grading. The routes inject the live rehearsal, so a run without one, and
   * a test, never reserves a desktop.
   */
  reviewerSignIn?: (input: {
    lease: ReadinessLease;
    attemptId: string;
    attempt: ReviewerAttemptView;
    signal: AbortSignal;
  }) => Promise<ReviewerSignInOutcome>;
  /**
   * The reviewer account the start authorized as itself: the only credential
   * reviewer checks and the test plan use. A submission run without one
   * blocks them with why.
   */
  reviewer?: ReadinessReviewerAccount;
  /**
   * Authorizes the account this run's sign-in connects, which the start could
   * not know. Without it, the run grades without that account.
   */
  authorizeReviewer?: (accountId: string) => Promise<ReadinessReviewerAccount>;
  /** The SDK build, stamped onto the row for replay and drift triage. */
  sdkVersion?: string;
  /**
   * Who the terminal event belongs to, resolved before the request that
   * started this run went away. Absent means the run is not instrumented,
   * which is the honest outcome for a caller with no resolvable identity.
   */
  analyticsActor?: ServerAnalyticsActor;
}

function summarizeLanes(
  result: DirectoryReadinessResult,
): ReadinessFinalizeSummary["lanes"] {
  return result.lanes.map((lane) => ({
    lane: lane.lane,
    status: lane.status,
    evaluated: lane.coverage.evaluated,
    notEvaluated: lane.coverage.notEvaluated,
    notApplicable: lane.coverage.notApplicable,
    missingInputs: lane.coverage.missingInputs,
  }));
}

/** Project the SDK result onto the small summary the run row carries. */
export function summarizeReadinessResult(
  result: DirectoryReadinessResult,
  sdkVersion?: string,
): ReadinessFinalizeSummary {
  if (isMuseReadinessResult(result)) {
    return {
      overallStatus: result.status,
      lanes: summarizeLanes(result),
      // Muse reports its two rollups as fields rather than a stage list; the
      // row stores them the way it stores OpenAI's, so one renderer reads both.
      stages: MUSE_READINESS_STAGES.map((stage) => ({
        stage,
        status:
          stage === "technical-preflight"
            ? result.technicalStatus
            : result.status,
        lanes: [...MUSE_STAGE_LANES[stage]],
      })),
      // Muse grades without auth discovery, so there is no auth mode to
      // report; `headless` is the honest one, as for a Claude run given none.
      authMode: "headless",
      capabilities: result.context.capabilities,
      policySnapshotDate: result.policySnapshotDate,
      engineVersion: result.engineVersion,
      sdkVersion,
    };
  }
  const observations = result.llmObservations;
  return {
    overallStatus: result.status,
    lanes: summarizeLanes(result),
    // Present only for a publisher that HAS staged rollups. Claude has one and
    // already reports it as `overallStatus`; sending an empty array would make
    // the row claim a stage inventory it does not have.
    ...("stages" in result && Array.isArray(result.stages)
      ? {
          stages: result.stages.map((stage) => ({
            stage: stage.stage,
            status: stage.status,
            lanes: stage.lanes,
          })),
        }
      : {}),
    authMode: result.context.authMode,
    capabilities: result.context.capabilities,
    policySnapshotDate: result.policySnapshotDate,
    engineVersion: result.engineVersion,
    sdkVersion,
    llmObservationStatus: observations?.status,
    llmObservationReason: observations?.reason,
    llmObservationDetail: observations?.detail,
  };
}

/**
 * The frozen answers a submission run grades, checked against the run.
 *
 * Read before anything dials: a run that cannot see the answers it names
 * fails with that reason instead of grading an empty form.
 */
async function readSubmissionAnswers(
  options: ExecuteHostedReadinessOptions,
): Promise<{
  flow: DirectoryFlow;
  answers: ReadinessRunSubmission["answers"];
}> {
  const submission = await getReadinessRunSubmission(options.lease);
  const flow = getDirectoryFlow(submission.flowId);
  if (flow?.directory !== options.publisher) {
    throw new ReadinessSubmissionUnreadableError(
      `This run's answers follow the ${submission.flowId} form, which this server cannot grade as a ${options.publisher} run. Start the run again after MCPJam updates.`,
    );
  }
  // Answers saved against another version of the form may name fields this
  // build reads differently, so they are refused rather than graded.
  if (submission.flowVersion !== flow.version) {
    throw new ReadinessSubmissionUnreadableError(
      `This run's answers follow version ${submission.flowVersion} of the ${submission.flowId} form, and this server grades version ${flow.version}. Start the run again after MCPJam updates.`,
    );
  }
  return { flow, answers: submission.answers };
}

const NO_REVIEWER_ACCOUNT: ReadinessReviewerAccount = {
  missing:
    "This run was started without the reviewer account. Start a new run from the submission.",
};

const NO_SIGN_IN = { noSignIn: true } as const;

/**
 * Whether the run's declared shape includes an uploaded package. A hosted
 * run has one only as a stored plugin version, frozen with its answers, and
 * fails with the reason when that version cannot be read.
 */
function gradesPackage(options: ExecuteHostedReadinessOptions): boolean {
  const mode = options.submissionMode;
  return (
    options.publisher === "openai" &&
    mode !== undefined &&
    OPENAI_SUBMISSION_MODE_SHAPES[mode].hasUploadedPackage
  );
}

/**
 * Join the reviewer attempt the run carries, and rehearse its sign-in. An
 * attempt it cannot join (ended, held by another run) leaves the run grading
 * the submission without it.
 */
async function joinAndRehearse(
  options: ExecuteHostedReadinessOptions,
  signal: AbortSignal,
): Promise<ReviewerSignInOutcome | undefined> {
  const attemptId = options.reviewerAttemptId;
  if (!attemptId) return undefined;
  const join = await joinReviewerAttempt(options.lease, attemptId);
  if (!join.joined) {
    logger.warn("[readiness] the run did not join its reviewer attempt", {
      runId: options.lease.runId,
      attemptId,
      reason: join.reason,
    });
    return undefined;
  }
  if (!join.attempt) return undefined;
  const { humanSignInCompletedAt, reviewerAccountId } = join.attempt;
  // A person finished the sign-in through the handoff link: resume with that
  // account, never a second sign-in or code exchange. Its identity is
  // checked like any other before the attempt passes.
  if (humanSignInCompletedAt && reviewerAccountId) {
    return { kind: "connected", reviewerAccountId, signedInBy: "person" };
  }
  if (!options.reviewerSignIn) return undefined;
  return options.reviewerSignIn({
    lease: options.lease,
    attemptId,
    attempt: join.attempt,
    signal,
  });
}

/** A run that stops for a person ends with this; the attempt says what to do. */
const WAITING_FOR_PERSON =
  "The reviewer sign-in reached a step only a person can finish, so this run stopped. Finish that step, then resume the reviewer attempt.";

/** The account this run grades with: the one its sign-in connected, if any. */
async function reviewerFor(
  options: ExecuteHostedReadinessOptions,
  signIn: ReviewerSignInOutcome | undefined,
): Promise<ReadinessReviewerAccount> {
  if (signIn?.kind !== "connected")
    return options.reviewer ?? NO_REVIEWER_ACCOUNT;
  const known = options.reviewer;
  if (
    known &&
    "accountId" in known &&
    known.accountId === signIn.reviewerAccountId
  ) {
    return known;
  }
  return options.authorizeReviewer
    ? options.authorizeReviewer(signIn.reviewerAccountId)
    : {
        missing:
          "MCPJam could not use the reviewer account this run connected. Run again.",
      };
}

/**
 * How a connected attempt ends once the run graded with it, saying who signed
 * in and what the identity check found.
 *
 * FAILS CLOSED. It passes when the check confirmed the reviewer, or when the
 * submission named no identity tool to check with. A check that was asked
 * for and could not be made (the tool erred, its result lacked the field, the
 * reviewer's session failed, or its settings are unusable) fails, like one
 * that named another account or tenant: neither shows who MCPJam signed in as.
 */
export function attemptEnding(
  signIn: Extract<ReviewerSignInOutcome, { kind: "connected" }>,
  identity: DirectoryReviewerIdentityEvidence | undefined,
): ReviewerAttemptWrite {
  const who =
    signIn.signedInBy === "person"
      ? "A person signed in as the reviewer through the handoff link"
      : "MCPJam signed in as the reviewer from a clean browser";
  const why = (identity?.reason ?? "").replace(/[.\s]*$/, "");
  if (
    identity?.outcome === "wrong-account" ||
    identity?.outcome === "wrong-tenant"
  ) {
    const what =
      identity.outcome === "wrong-account" ? "account" : "organization";
    return {
      outcome: "failed",
      detail: `${who}, but the identity check found a different ${what} than the submission names${why ? `: ${why}` : ""}. Check the reviewer credentials and tenant, then start a new attempt.`,
    };
  }
  if (identity?.outcome !== "verified" && !identity?.notAsked) {
    if (signIn.signedInBy === "person") {
      const reason = `The reviewer signed in, but the identity check could not run${why ? `: ${why}` : ""}.`;
      return {
        stage: { stage: "identity", status: "blocked", detail: reason },
        waitingFor: {
          reason,
          action: "Check the server and the identity tool settings, then resume to retry verification with the connected reviewer account.",
        },
      };
    }
    return {
      outcome: "failed",
      detail: `${who}, but MCPJam could not confirm who it signed in as${why ? `: ${why}` : ""}. Fix the identity tool settings under Reviewer check, then start a new attempt.`,
    };
  }
  const checked =
    identity?.outcome === "verified"
      ? identity.expected?.identity
        ? "the identity check confirmed the reviewer"
        : "the organization check passed; account identity was not checked"
      : "the submission names no identity tool, so the identity was not checked";
  return {
    outcome: "passed",
    detail: `${who}, connected the reviewer account and graded the submission; ${checked}.`,
  };
}

/**
 * End a connected attempt once the run has graded with it, and before the
 * finalize releases the lease the write needs.
 */
async function endAttempt(
  lease: ReadinessLease,
  attemptId: string,
  ending: ReviewerAttemptWrite,
) {
  try {
    await recordReviewerAttempt(lease, attemptId, ending);
  } catch (error) {
    if (error instanceof ReadinessLeaseLostError) throw error;
    // The attempt was cancelled or taken over meanwhile; the grade stands.
    logger.warn("[readiness] the reviewer attempt was not ended", {
      runId: lease.runId,
      attemptId,
      reason: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * Claim the run this node started. Returns why it must not execute, or
 * nothing when it may.
 */
async function claimRun(
  lease: ReadinessLease,
): Promise<ReadinessClaimRefusal | undefined> {
  const claim = await claimReadinessRun(lease);
  if (claim.status === "refused") {
    logger.info("[readiness] claim refused; the run was not executed", {
      runId: lease.runId,
      reason: claim.reason,
    });
    return claim.reason;
  }
  if (claim.status === "unanswered") {
    logger.warn("[readiness] claim unanswered; executing the run unclaimed", {
      runId: lease.runId,
      detail: claim.detail,
    });
  }
  return undefined;
}

/**
 * Execute one leased run to a terminal state.
 *
 * NEVER THROWS. Every exit lands the run somewhere terminal — completed,
 * failed, or (when the lease is already gone) deliberately nowhere, because a
 * run this node no longer owns has already been decided by somebody else. A
 * throw that escaped here would strand a `running` row until the recovery
 * cron reclaimed it, which is a ten-minute concurrency slot spent on nothing.
 */
export async function executeHostedReadinessRun(
  options: ExecuteHostedReadinessOptions,
): Promise<void> {
  const { lease } = options;
  const controller = new AbortController();
  const startedAtMs = Date.now();

  // SET ON EVERY PATH, EMITTED IN `finally` — including the abandoned-lease
  // path, which is a real outcome worth counting rather than a gap in the
  // data. Recording it at each exit and reporting it in one place is what
  // keeps "this run ended somehow but we have no event for it" impossible.
  let terminal: {
    outcome: string;
    overallStatus?: string;
    observationStatus?: string;
    observationReason?: string;
    terminalReason?: string;
  } = { outcome: "abandoned" };

  // TRACKED SEPARATELY FROM THE ABORT ITSELF. The runner reports every abort
  // as `ReadinessRunCancelledError` — it has no way to inspect a reason — and
  // the catch below treats that as "the lease moved on" and writes nothing.
  // For a genuine cancellation that is right; for a deadline it would strand
  // the row `running` until the recovery cron reclaimed a ten-minute
  // concurrency slot spent on nothing, which is the outcome this function's
  // docblock promises to avoid.
  let deadlineExpired = false;
  const deadline = setTimeout(() => {
    deadlineExpired = true;
    controller.abort(new Error("The readiness run exceeded its deadline."));
  }, RUN_DEADLINE_MS);

  const heartbeat = setInterval(() => {
    void heartbeatReadinessRun(lease).then(({ alive }) => {
      if (alive) return;
      // The lease is gone — cancelled, or swept and re-queued. Aborting stops
      // traffic to somebody else's server for a result nothing will accept.
      logger.info("[readiness] lease lost; aborting run", {
        runId: lease.runId,
      });
      controller.abort(new ReadinessRunCancelledError());
    });
  }, HEARTBEAT_INTERVAL_MS);

  try {
    const refusal = options.leaseClaimed ? undefined : await claimRun(lease);
    if (refusal) {
      // Decided elsewhere, as for a lost lease: nothing is written.
      terminal = { outcome: "abandoned", terminalReason: refusal };
      return;
    }
    const signIn = await joinAndRehearse(options, controller.signal);
    if (signIn?.kind === "waiting-for-person") {
      // The attempt now waits for a person, who resumes it with a new run, so
      // this one ends here and frees its slot.
      await failReadinessRun(lease, "waiting_for_person", WAITING_FOR_PERSON);
      terminal = { outcome: "blocked", terminalReason: "waiting_for_person" };
      return;
    }
    const submission = options.submissionId
      ? await readSubmissionAnswers(options)
      : undefined;
    const runPackage = gradesPackage(options)
      ? await readRunPackage(lease)
      : undefined;
    const reviewer = await reviewerFor(options, signIn);
    const saveMedia = options.saveRehearsalMedia ?? saveRehearsalMedia;
    const emulator: RehearsalCollection = { ...(signIn?.kind === "connected" && options.reviewerAttemptId && { reviewerAttemptId: options.reviewerAttemptId }), marketplace: options.publisher === "claude" ? "claude" : "openai", widgets: [], saveMedia: (caseId, media) => saveMedia(lease, caseId, media, controller.signal) };
    let toolTests: DirectoryToolTestReport | undefined;
    const checkoutLinks = { inspectedResponses: 0, responsesWithCandidate: 0 };
    const runTests = async (reviewerPath?: DirectoryReviewerPathEvidence) => {
      toolTests = options.submissionId
      ? await runDirectoryTestPlan({
          lease,
          ...(options.publisher !== "muse" && { emulator }),
          ...(options.publisher === "openai" && {
            observeToolResult: (result) => observeCheckoutLinks(checkoutLinks, result),
          }),
          target: options.target,
          fetchFn: options.fetchFn,
          // As the reviewer checks: the reviewer account, never `mcpHeaders`,
          // and not at all once its identity check names someone else.
          // With no sign-in, as a directory's reviewer: with no credential,
          // and with no reviewer account's fixtures or identity either.
          ...(directoryDeclaresNoSignIn(submission?.answers ?? [])
            ? { reviewer: NO_SIGN_IN }
            : {
                reviewer,
                fixtures: reviewerPath?.fixtures,
                identity: reviewerPath?.identity,
              }),
          signal: controller.signal,
          deadlineAt: startedAtMs + RUN_DEADLINE_MS,
          // The same opt-in: drafting sends the tools' text to a model.
          requestDrafts: options.includeLlmObservations
            ? (request) => requestTestArgumentDrafts(lease, request)
            : undefined,
        })
      : undefined;

      return { widgets: emulator.widgets, checkoutLinks };
    };
    const { result, reviewerPath } = await runDirectoryReadiness({
      publisher: options.publisher,
      observeTestPlan: runTests,
      target: options.target,
      submissionMode: options.submissionMode,
      mcpHeaders: options.mcpHeaders,
      fetchFn: options.fetchFn,
      signal: controller.signal,
      ...(options.lazyAuthProbe !== undefined
        ? { lazyAuthProbe: options.lazyAuthProbe }
        : {}),
      ...(options.claimedFeatures !== undefined
        ? { claimedFeatures: options.claimedFeatures }
        : {}),
      // As stored: the grader merges the flow's defaults itself.
      ...(submission
        ? {
            submissionAnswers: submission.answers,
            reviewer: { ...submission, account: reviewer },
          }
        : {}),
      ...(runPackage ? { pluginPackage: runPackage } : {}),
      // The requester's opt-in decides whether a requester exists AT ALL. A
      // runner with no requester structurally cannot spend, which is a
      // stronger guarantee than one that checks a flag before asking.
      requestObservations: options.includeLlmObservations
        ? async ({ evidence }) => requestManagedObservations(lease, evidence)
        : undefined,
      // The same opt-in: the decision model reads the server's text too.
      requestDecisions: options.includeLlmObservations
        ? async ({ items, signal }) =>
            requestReadinessDecisions(lease, items, signal)
        : undefined,
    });

    if (options.publisher !== "openai") await runTests(reviewerPath);

    if (signIn?.kind === "connected" && options.reviewerAttemptId) {
      await endAttempt(
        lease,
        options.reviewerAttemptId,
        attemptEnding(signIn, reviewerPath?.identity),
      );
    }
    await finalizeReadinessRun(
      lease,
      summarizeReadinessResult(result, options.sdkVersion),
      // REDACTED ON THE WAY IN, not on the way out.
      //
      // A readiness report is a debugging artifact: findings carry the raw
      // observation behind the verdict, which is how a submitter learns WHY a
      // lane failed. That is the right default while the result lives in the
      // process that produced it, and the wrong one the moment it is persisted
      // — a stored blob outlives the run, is read back by surfaces that did
      // not exist when it was written, and `DirectoryReadinessFinding.details`
      // already documents itself as redacted before it travels.
      //
      // Both layers, deliberately: the key-name pass alone is a blocklist, and
      // a blocklist eventually misses a shape a future check introduces. The
      // structural pass is what makes the blocklist acceptable, by dropping
      // the containers where unknown-shaped secrets actually accumulate before
      // it runs.
      //
      // Defense in depth rather than a breach fix: this route is
      // project-authorized and was never public, and today's evidence is
      // mostly challenges and metadata documents anyone can fetch. The point
      // is that neither of those facts is guaranteed to hold for the next
      // check somebody adds.
      //
      // A graded package adds which stored version the findings are about:
      // its ids and the hash its bytes were checked against.
      {
        ...redactConformanceReportForSharing({
          ...result,
          findings: submission
            ? result.findings.map((finding) => ({
                ...finding,
                inputs: submissionFindingInputs(finding, {
                  ...submission,
                  pluginVersionId: runPackage?.version.pluginVersionId,
                }),
              }))
            : result.findings,
        }),
        ...(runPackage ? { gradedPluginVersion: runPackage.version } : {}),
        // Redacted where it is built, so the plan issues' codes stay readable.
        ...(toolTests ? { toolTests } : {}),
        ...(emulator.selected ? { publishingRehearsal: emulator.selected } : {}),
      },
    );

    terminal = {
      outcome: "completed",
      // The grade, kept separate from the outcome above on purpose: a
      // completed run that graded `not-ready` is a finished run and a failed
      // grade, and one field cannot say both.
      overallStatus: result.status,
      observationStatus: result.llmObservations?.status,
      observationReason: result.llmObservations?.reason,
    };
  } catch (error) {
    if (deadlineExpired) {
      // A run that ran out of time is a FAILED run, and saying so is the whole
      // point: the reason is what tells a reader why they have no report.
      await failReadinessRun(
        lease,
        "deadline_exceeded",
        "The readiness run exceeded its deadline.",
      ).catch(() => undefined);
      terminal = { outcome: "failed", terminalReason: "deadline_exceeded" };
      return;
    }

    if (
      error instanceof ReadinessRunCancelledError ||
      error instanceof ReadinessLeaseLostError
    ) {
      // Deliberately terminal-elsewhere. The row was already moved by whoever
      // took the lease away, and writing here would either be rejected on the
      // job-id guard or overwrite a verdict that replaced this one.
      logger.info("[readiness] run abandoned; the lease had moved on", {
        runId: lease.runId,
      });
      terminal = { outcome: "abandoned", terminalReason: "lease_lost" };
      return;
    }

    const message =
      error instanceof Error ? error.message : String(error ?? "unknown error");
    const terminalReason =
      error instanceof ReadinessSubmissionUnreadableError
        ? "submission_unreadable"
        : error instanceof ReadinessPackageUnreadableError
          ? error.reason
          : "runner_error";
    if (terminalReason === "submission_unreadable") {
      // The submission's state, not a fault in MCPJam: recorded, not captured.
      logger.warn("[readiness] hosted run could not read its submission", {
        runId: lease.runId,
        terminalReason,
        error: message,
      });
    } else {
      logger.error("[readiness] hosted run failed", error, {
        runId: lease.runId,
        terminalReason,
      });
    }
    await failReadinessRun(lease, terminalReason, message.slice(0, 2000)).catch(
      () => undefined,
    );
    terminal = { outcome: "failed", terminalReason };
  } finally {
    clearInterval(heartbeat);
    clearTimeout(deadline);

    // NO REPORT CONTENTS AND NO TARGET URL. What a run found belongs to the
    // person who ran it; what an analytics pipeline needs is whether it
    // finished, what it decided, and whether the paid pass ran.
    if (options.analyticsActor) {
      captureServerEventForActor(
        options.analyticsActor,
        "directory_readiness_run_finished_server",
        {
          readiness_kind: options.publisher,
          submission_mode: options.submissionMode ?? null,
          include_llm_observations: options.includeLlmObservations,
          outcome: terminal.outcome,
          overall_status: terminal.overallStatus ?? null,
          llm_observation_status: terminal.observationStatus ?? null,
          llm_observation_reason: terminal.observationReason ?? null,
          terminal_reason: terminal.terminalReason ?? null,
          duration_ms: Date.now() - startedAtMs,
        },
      );
    }
  }
}
