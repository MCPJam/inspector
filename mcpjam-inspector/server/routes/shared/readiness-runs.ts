/**
 * Starting a hosted directory-readiness run, once, for every surface.
 *
 * Three callers create these runs — the public `/api/v1` endpoints, the
 * `/api/web` endpoints the conformance panel uses, and (through the platform
 * client) the CLI. What they legitimately differ on is how a caller proves who
 * it is and what an answer looks like on the wire. What they must NOT differ
 * on is the part in here: which transports may be graded, which submission
 * shapes a hosted run can grade at all, where the target comes from, and
 * whether a replayed start executes anything.
 *
 * The last one is why this is shared rather than copied. A surface that got
 * the replay rule slightly wrong would dial a third party's server twice for
 * one logical request — and it would do it only on retries, which is exactly
 * the traffic nobody is watching when the feature is demoed.
 *
 * AUTHORIZATION IS THE CALLER'S JOB, deliberately. Each surface already has
 * its own exchange for turning a request into an authorized server row, and a
 * helper that tried to do that too would need to understand three auth
 * schemes. This function takes the RESULT of that exchange and refuses to
 * take a URL any other way.
 */

import type { ConvexHttpClient } from "convex/browser";
import type {
  DirectoryFeatureClaim,
  DirectoryLazyAuthProbeConfig,
  OpenAISubmissionMode,
} from "@mcpjam/sdk";
import { ErrorCode, WebRouteError } from "../web/errors.js";
import { createStreamingPinnedFetch } from "../../utils/pinned-fetch.js";
import {
  executeHostedReadinessRun,
  type ExecuteHostedReadinessOptions,
} from "../../services/readiness/worker.js";
import { rehearseReviewerSignInLive } from "../../services/readiness/reviewer-sign-in-live.js";
import type { ReadinessReviewerAccount } from "../../services/readiness/reviewer-path.js";
import { reportRouteFailure } from "../../utils/route-error-report.js";
import { releaseRunBearer } from "../../services/run-tokens.js";
import type { ServerAnalyticsActor } from "../../utils/analytics.js";

/** The words the public vocabulary uses. Never `anthropic`/`chatgpt`/`meta`. */
export const READINESS_PUBLISHERS = ["claude", "openai", "muse"] as const;
export type ReadinessPublisher = (typeof READINESS_PUBLISHERS)[number];

/**
 * The submission shapes a HOSTED run may grade.
 *
 * The package shapes need an uploaded archive, and no hosted surface has a way
 * to receive one — the CLI reads it off the local disk. Listing them here and
 * refusing them at the edge means the refusal can name the CLI, rather than
 * surfacing later as a lane that mysteriously never evaluates. The one
 * exception is a ChatGPT plugin submission's run, which grades a plugin
 * version already stored in the project (`pluginVersionId`).
 */
export const HOSTED_SUBMISSION_MODES = [
  "mcp-only",
  "mcp-imported-skills",
] as const;

export type HostedSubmissionMode = (typeof HOSTED_SUBMISSION_MODES)[number];

/** The shape `authorizeServer` hands back, narrowed to what a start needs. */
export interface AuthorizedReadinessServer {
  serverConfig: {
    transportType?: string;
    url?: string;
    headers?: Record<string, string>;
    useOAuth?: boolean;
  };
  // `null` as well as absent: the authorize response distinguishes "this
  // server does not use OAuth" from "it does and we hold no token", and both
  // arrive here as a falsy value that must not become the string "null" in an
  // Authorization header.
  oauthAccessToken?: string | null;
}

export interface StartHostedReadinessRunInput {
  convex: ConvexHttpClient;
  /** Allocated by the same transaction that created or resumed the reviewer attempt. */
  runLease?: HostedReadinessLease;
  projectId: string;
  serverId: string;
  publisher: ReadinessPublisher;
  /** Required for OpenAI, absent for Claude. Never inferred from the inputs. */
  submissionMode?: OpenAISubmissionMode;
  idempotencyKey?: string;
  /** The one field that can SPEND. Defaults off at every call site. */
  includeLlmObservations: boolean;
  /**
   * Arm the lazy-auth probe: at most two calls to read-only tools, made with
   * NO credentials. Separate from intrusive probes, which hosted runs refuse:
   * this one holds no credential and spends nothing. Absent means no tool is
   * called at all.
   */
  lazyAuthProbe?: DirectoryLazyAuthProbeConfig;
  /** Features the submitter claims. Reported as claimed, never as verified. */
  claimedFeatures?: DirectoryFeatureClaim[];
  /**
   * The directory submission this run grades. The backend checks it belongs
   * to this project, server and directory, and freezes its answers with the
   * run; the worker grades that frozen copy.
   */
  submissionId?: string;
  /**
   * A ChatGPT plugin submission's package: a plugin version stored in the
   * project. The backend checks it and freezes it with the answers, and the
   * worker downloads that version (`run-package.ts`).
   */
  pluginVersionId?: string;
  /**
   * The submission's reviewer sign-in attempt the run works on. Handed to the
   * worker only: the backend run takes no attempt, and the run joins it.
   */
  reviewerAttemptId?: string;
  /**
   * The submission's saved test plan revision the run executes. The backend
   * refuses one that is not the current revision, then freezes it.
   */
  testPlanRevision?: number;
  /** The submission's reviewer account, authorized as itself (`reviewerAccountForRun`). */
  reviewer?: ReadinessReviewerAccount;
  /** Authorizes the account the run's sign-in connects (`reviewerAuthorizerFor`). */
  authorizeReviewer?: (accountId: string) => Promise<ReadinessReviewerAccount>;
  /** The output of the surface's own authorize exchange. */
  authorized: AuthorizedReadinessServer;
  /**
   * Who to attribute the run's TERMINAL event to.
   *
   * Resolved by the surface while its request still exists, because the run
   * outlives it. Optional: a surface with no resolvable actor passes nothing
   * and the terminal event is dropped rather than attributed to a stranger.
   */
  analyticsActor?: ServerAnalyticsActor;
  /** Maps a Convex error onto the surface's own error vocabulary. */
  translateError: (error: unknown) => Error;
}

export interface HostedReadinessLease {
  runId: string;
  jobId: string;
  reused: boolean;
}

export type HostedReadinessRunStatus =
  | "pending"
  | "running"
  | "completed"
  | "failed"
  | "cancelled";

export interface HostedReadinessReceipt {
  runId: string;
  projectId: string;
  serverId: string;
  readinessKind: ReadinessPublisher;
  /**
   * The run's status at the moment this start returned.
   *
   * `pending` for a fresh start, and for a DEDUPED start whatever the existing
   * run is already at. An idempotency key replayed hours later names a run
   * that finished long ago; answering `pending` for it would send the caller
   * into a poll loop for a result it could already read.
   */
  status: HostedReadinessRunStatus;
  /** True when an idempotency key replayed an existing run. */
  deduped: boolean;
  includeLlmObservations: boolean;
}

export function hostedReadinessTarget(authorized: AuthorizedReadinessServer) {
  const config = authorized.serverConfig;
  if (config.transportType !== "http" || !config.url) {
    // Readiness grades what a HOST would see, and every host in question
    // reaches a server over HTTP. A stdio server is not a connector these
    // directories can list, so this is a wrong-shape refusal rather than a gap
    // in the run's coverage.
    throw new WebRouteError(
      400,
      ErrorCode.VALIDATION_ERROR,
      "Directory readiness grades HTTP connectors; this server uses a different transport.",
    );
  }
  return { serverUrl: config.url, useOAuth: config.useOAuth === true };
}

/**
 * Create the leased row and detach the execution.
 *
 * The TARGET comes from the saved server the caller already authorized, never
 * from a request body. That is what makes "a caller cannot point this at an
 * arbitrary URL" true by construction rather than by validation — a body field
 * that could name a host would turn every one of these surfaces into an
 * authenticated fetch primitive.
 *
 * Execution runs in THIS process, detached, holding the lease the mutation
 * handed back. The backend's recovery cron is what makes that safe: a node
 * that dies stops heartbeating and the run is re-queued with a FRESH job id,
 * so a node returning from the dead cannot write into the attempt that
 * replaced it.
 */
export async function startHostedReadinessRun(
  input: StartHostedReadinessRunInput,
): Promise<HostedReadinessReceipt> {
  // A reviewer authorizer may hold a background grant: a start that hands it
  // to no execution (a refusal, a replay) ends it now; an execution ends it
  // when it settles.
  try {
    const receipt = await startAndDetach(input);
    if (receipt.deduped) void releaseRunBearer(input.authorizeReviewer);
    return receipt;
  } catch (error) {
    void releaseRunBearer(input.authorizeReviewer);
    throw error;
  }
}

async function startAndDetach(
  input: StartHostedReadinessRunInput,
): Promise<HostedReadinessReceipt> {
  const { serverUrl: target, useOAuth } = hostedReadinessTarget(input.authorized);

  let created: HostedReadinessLease;
  try {
    created = input.runLease ?? (await input.convex.mutation(
      "claudeReadinessRuns:requestReadinessRun" as any,
      {
        projectId: input.projectId,
        serverId: input.serverId,
        serverUrl: target,
        readinessKind: input.publisher,
        ...(input.submissionMode
          ? { submissionMode: input.submissionMode }
          : {}),
        ...(input.idempotencyKey
          ? { idempotencyKey: input.idempotencyKey }
          : {}),
        includeLlmObservations: input.includeLlmObservations,
        authMode: useOAuth ? "provided-token" : "headless",
        // ONLY WHEN PROVIDED. The mutation validates its args strictly, so a
        // start that asked for neither sends exactly the args it always has,
        // and a version-skewed deployment never sees a key it cannot accept.
        ...(input.lazyAuthProbe !== undefined
          ? { lazyAuthProbe: input.lazyAuthProbe }
          : {}),
        ...(input.claimedFeatures !== undefined &&
        input.claimedFeatures.length > 0
          ? { claimedFeatures: input.claimedFeatures }
          : {}),
        ...(input.submissionId ? { submissionId: input.submissionId } : {}),
        ...(input.pluginVersionId
          ? { pluginVersionId: input.pluginVersionId }
          : {}),
        ...(input.testPlanRevision !== undefined
          ? { testPlanRevision: input.testPlanRevision }
          : {}),
      },
    ));
  } catch (error) {
    throw input.translateError(error);
  }

  // A REPLAY EXECUTES NOTHING. The run it names is already in flight or
  // already finished; starting a second execution against the same lease would
  // dial a third party's server twice for one logical request, which is the
  // exact thing the idempotency key was sent to prevent.
  //
  // It costs one extra read, though, because the caller needs the status the
  // run ACTUALLY has rather than the `pending` a fresh start would report. A
  // failure to read it is not a failure to start: fall back to `pending` and
  // let the caller poll, which is what it would have done anyway.
  let status: HostedReadinessRunStatus = "pending";
  if (created.reused) {
    try {
      const existing = (await input.convex.query(
        "claudeReadinessRuns:getReadinessRun" as any,
        { runId: created.runId },
      )) as { status?: HostedReadinessRunStatus } | null;
      if (existing?.status) status = existing.status;
    } catch {
      // Deliberately swallowed — see above.
    }
  } else {
    executeHostedReadinessRunDetached(
      {
        lease: { runId: created.runId, jobId: created.jobId },
        publisher: input.publisher,
        target,
        submissionMode: input.submissionMode,
        includeLlmObservations: input.includeLlmObservations,
        // The probe is built from the target and the pinned transport alone;
        // it never receives `mcpHeaders`, so the saved credential stays on the
        // authenticated dial.
        ...(input.lazyAuthProbe !== undefined
          ? { lazyAuthProbe: input.lazyAuthProbe }
          : {}),
        ...(input.claimedFeatures !== undefined
          ? { claimedFeatures: input.claimedFeatures }
          : {}),
        ...(input.submissionId ? { submissionId: input.submissionId } : {}),
        ...(input.reviewerAttemptId
          ? { reviewerAttemptId: input.reviewerAttemptId }
          : {}),
        ...(input.reviewer ? { reviewer: input.reviewer } : {}),
        ...(input.authorizeReviewer
          ? { authorizeReviewer: input.authorizeReviewer }
          : {}),
        analyticsActor: input.analyticsActor,
      },
      input.authorized,
    );
  }

  return {
    runId: created.runId,
    projectId: input.projectId,
    serverId: input.serverId,
    readinessKind: input.publisher,
    status,
    deduped: created.reused,
    includeLlmObservations: input.includeLlmObservations,
  };
}

/** The headers an authorize exchange's account sends on MCP requests. */
export function readinessMcpHeaders(
  authorized: AuthorizedReadinessServer,
): Record<string, string> {
  return {
    ...(authorized.serverConfig.headers ?? {}),
    ...(authorized.oauthAccessToken
      ? { authorization: `Bearer ${authorized.oauthAccessToken}` }
      : {}),
  };
}

/**
 * Execute a run in this process, detached, on a lease this node holds, with
 * the credentials of the authorize exchange that let it start or resume.
 */
export function executeHostedReadinessRunDetached(
  run: Omit<
    ExecuteHostedReadinessOptions,
    "mcpHeaders" | "fetchFn" | "reviewerSignIn"
  >,
  authorized: AuthorizedReadinessServer,
): void {
  const headers = readinessMcpHeaders(authorized);

  const execution = executeHostedReadinessRun({
    ...run,
    // Run only on a reviewer attempt the worker joined.
    reviewerSignIn: rehearseReviewerSignInLive,
    // The saved credential goes only on MCP requests to the endpoint. The
    // SDK keeps it off discovery, including authorization-server metadata
    // on an origin the server chooses.
    mcpHeaders: Object.keys(headers).length > 0 ? headers : undefined,
    // The DNS-pinned transport: resolve once, refuse the disallowed answers,
    // pin the surviving addresses into the socket, re-run it on every hop.
    // A readiness run follows redirects by design, so a check performed only
    // on the first URL would be a check on the least interesting hop.
    fetchFn: createStreamingPinnedFetch({
      targetLabel: "MCP server",
      chainTimeoutMs: 30_000,
      bodyIdleTimeoutMs: 120_000,
      maxResponseBytes: 32 * 1024 * 1024,
    }),
  }).catch((error) => {
    // `executeHostedReadinessRun` never throws — every exit lands the run
    // somewhere terminal. This catch exists for the impossible case, so an
    // unhandled rejection cannot take the process with it.
    reportRouteFailure(
      "[readiness] detached hosted run escaped its own handler",
      error,
      {
        source: "readiness.hosted_run",
        // OUR bug, not the graded server's: the worker contracts never to
        // throw, so reaching this means the contract broke rather than that
        // somebody's MCP server misbehaved.
        hop: "mcpjam_internal",
        context: { runId: run.lease.runId },
      },
    );
  });
  void execution.finally(() => releaseRunBearer(run.authorizeReviewer));
}

/**
 * The run row as every surface renders it.
 *
 * Shared for the same reason the start is: two renderers would eventually
 * disagree about whether a run whose observations were refused for credit is
 * `completed`. It is — the lanes graded fine — and `llmObservations.status`
 * carries the refusal on its own axis. A DTO that folded the two together
 * would make a billing outage look like a grading failure.
 */
export function toReadinessRunDto(
  run: Record<string, any>,
  options: { projectId: string; reportUrl?: (runId: string) => string },
) {
  const hasReport = run.hasReport === true;
  return {
    id: run.id,
    readinessKind: run.readinessKind ?? "claude",
    serverId: run.serverId ?? null,
    serverUrl: run.serverUrl,
    submissionMode: run.submissionMode ?? null,
    status: run.status,
    overallStatus: run.overallStatus ?? null,
    lanes: run.lanes ?? [],
    stages: run.stages ?? [],
    authMode: run.authMode ?? null,
    capabilities: run.capabilities ?? [],
    attemptCount: run.attemptCount,
    // Re-queued after its node stopped, and waiting for its requester: only a
    // request with their credentials can run it again (`.../resume`). A
    // backend that does not report it reads as false.
    resumable: run.status === "pending" && run.resumable === true,
    terminalReason: run.terminalReason ?? null,
    errorMessage: run.errorMessage ?? null,
    policySnapshotDate: run.policySnapshotDate ?? null,
    engineVersion: run.engineVersion ?? null,
    sdkVersion: run.sdkVersion ?? null,
    // The AI axis, ALWAYS present and independent of `status`. A run whose
    // lanes graded cleanly is `completed` even when the observation call was
    // refused for credit, and a reader has to be able to see both.
    includeLlmObservations: run.includeLlmObservations ?? false,
    llmObservations: run.llmObservations ?? {
      status: "not-requested",
      reason: "not_requested",
    },
    hasReport,
    reportUrl:
      hasReport && options.reportUrl ? options.reportUrl(run.id) : null,
    submissionId: run.submissionId ?? null,
    submissionRevision: run.submissionRevision ?? null,
    // The stored plugin version a ChatGPT plugin submission's run grades.
    pluginVersionId: run.pluginVersionId ?? null,
    // The test plan revision whose calls the run makes.
    testPlanRevision: run.testPlanRevision ?? null,
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
  };
}
