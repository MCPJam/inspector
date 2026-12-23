import type { ConvexHttpClient } from "convex/browser";
import { makeFunctionReference } from "convex/server";
import { parseResumeSelection } from "@mcpjam/sdk";
import { translateConvexReadError } from "../../routes/v1/convex-read-errors.js";
import { ErrorCode, WebRouteError } from "../../routes/web/errors.js";
import { logger } from "../../utils/logger.js";
import {
  resumeSourceNotFoundError,
  resumeSourceTooLargeError,
} from "./resume-refusal.js";

/**
 * What an earlier attempt with the same key started, for a keyed launch that
 * failed the server preflight, or null.
 *
 * The backend dedupes a keyed launch inside the start mutation, which the
 * preflight runs before. Without this a retry of a started launch — a
 * redelivered scheduled trigger, say — is refused as SERVER_UNREACHABLE
 * instead of being handed its run, and the caller reads the refusal as "no run
 * was created". When this is true the preflight gives way and the start
 * mutation returns the existing run.
 *
 * A failed lookup, including against a backend that predates these queries,
 * keeps the refusal: that was the behaviour before the lookup existed, and a
 * refusal never creates or charges anything.
 */
export async function keyedLaunchLookup(
  convexClient: ConvexHttpClient,
  query:
    | "testSuites:findSuiteRunByIdempotencyKey"
    | "testSuites:findQuickRunByIdempotencyKey",
  args: { idempotencyKey: string; suiteId?: string },
): Promise<unknown> {
  try {
    return await convexClient.query(query as any, args);
  } catch (error) {
    logger.warn(
      "[evals] Idempotent launch lookup failed; keeping the refusal",
      {
        query,
        error: error instanceof Error ? error.message : String(error),
      },
    );
    return null;
  }
}

/** The part of a run read that a resume's source check needs. */
export type SourceRun = {
  suiteId?: unknown;
  status?: unknown;
  manualSkills?: unknown;
  accountsAtRun?: Array<{
    serverId: string;
    connectionId?: string;
    cases?: Array<{ source: string }>;
  }>;
  configSnapshot?: { tests?: unknown };
};

type ResumeSettings = {
  caseIds?: string[];
  iterationOverride?: number;
  runAccounts?: Array<{ serverId: string; connectionId: string }>;
};

const sourceRunSuiteQuery = makeFunctionReference<
  "query",
  { runId: string },
  SourceRun | null
>("testSuites:getTestSuiteRun");

/** The statuses the backend's `isTerminalRunStatus` lets a resume start from. */
const FINISHED_RUN_STATUSES: readonly unknown[] = [
  "completed",
  "failed",
  "cancelled",
  "timed_out",
];

/**
 * True when a run with no resume selection is one the backend could not list.
 * A source still running, or one with live skills, has no selection either,
 * and the launch is left to refuse those with the backend's own reason.
 */
export function isTooLargeToResume(run: SourceRun): boolean {
  return !run.manualSkills && FINISHED_RUN_STATUSES.includes(run.status);
}

const sourceRunResumeSelectionQuery = makeFunctionReference<
  "query",
  { runId: string },
  unknown
>("testSuites:getTestSuiteRunResumeSelection");

/**
 * The run an idempotency key already started on this suite, if any. The
 * backend returns that run before it reads a resume's source, so a retry whose
 * source has since been deleted still gets the run its first request started.
 */
export async function resumeKeyStartedRunId(
  client: ConvexHttpClient,
  idempotencyKey: string | undefined,
  suiteId: string,
): Promise<string | undefined> {
  if (!idempotencyKey) return undefined;
  const started = await keyedLaunchLookup(
    client,
    "testSuites:findSuiteRunByIdempotencyKey",
    { idempotencyKey, suiteId },
  );
  const runId = (started as { runId?: unknown } | null | undefined)?.runId;
  return typeof runId === "string" ? runId : undefined;
}

/**
 * The iteration count a resume inherits when it names none, read the way the
 * backend's `resumeSettingsOf` reads it: the source stored its override as
 * every snapshot case's `runs`, so one shared count is that override.
 */
function snapshotIterationOverride(snapshot: { tests?: unknown } | undefined) {
  const tests = Array.isArray(snapshot?.tests) ? snapshot.tests : [];
  const runs = new Set(tests.map((test: { runs?: unknown }) => test?.runs));
  const [onlyRuns] = runs;
  return runs.size === 1 && typeof onlyRuns === "number" ? onlyRuns : undefined;
}

/**
 * What a resume runs, read off the run it names with the caller's token: its
 * unfinished case ids (undefined when the backend will refuse the source) and
 * the iteration override it inherits. A finished source too large for the
 * backend to list its cases answers `RESUME_SOURCE_TOO_LARGE`. A source the
 * caller cannot read, or one from another suite, answers
 * `RESUME_SOURCE_NOT_FOUND` here: the backend's own check for that case throws
 * an untyped error that every route would answer as a 500. Undefined when the
 * source is gone or too large but the request's key already started a run,
 * which the backend then returns.
 */
export async function readResumeSource(
  client: ConvexHttpClient,
  args: { runId: string; suiteId: string; idempotencyKey?: string },
): Promise<ResumeSettings | undefined> {
  try {
    return await readResumeSourceUnkeyed(client, args.runId, args.suiteId);
  } catch (error) {
    if (
      error instanceof WebRouteError &&
      (error.details?.reason === "RESUME_SOURCE_NOT_FOUND" ||
        error.details?.reason === "RESUME_SOURCE_TOO_LARGE") &&
      (await resumeKeyStartedRunId(client, args.idempotencyKey, args.suiteId))
    ) {
      return undefined;
    }
    throw error;
  }
}

async function readResumeSourceUnkeyed(
  client: ConvexHttpClient,
  runId: string,
  suiteId: string,
): Promise<ResumeSettings> {
  let sourceRun: SourceRun | null;
  try {
    sourceRun = await client.query(sourceRunSuiteQuery, { runId });
  } catch (error) {
    const translated = translateConvexReadError(error, {
      scope: "evals.resume",
      redactedIsRefusal: true,
    });
    throw translated.status === 404 ? resumeSourceNotFoundError() : translated;
  }
  if (!sourceRun || String(sourceRun.suiteId) !== suiteId) {
    throw resumeSourceNotFoundError();
  }
  let selection: unknown;
  try {
    selection = await client.query(sourceRunResumeSelectionQuery, { runId });
  } catch (error) {
    // The launch fails rather than going ahead uncapped: without the
    // selection the cap cannot count the resume's cases. On a huge run this
    // read can exceed Convex's read limit and fail on every retry, so the
    // message names a way to launch that does not need it.
    const translated = translateConvexReadError(error, {
      scope: "evals.resume",
    });
    throw translated.status === 502
      ? new WebRouteError(
          502,
          ErrorCode.SERVER_UNREACHABLE,
          "Could not read which cases this resume would run, so it was not started. Try again; if it keeps failing, start a run with caseIds for the cases you need.",
        )
      : translated;
  }
  const caseIds = parseResumeSelection(selection)?.caseIds;
  if (!caseIds && isTooLargeToResume(sourceRun)) {
    throw resumeSourceTooLargeError();
  }
  // Match resumeSettingsOf: reauthorize one-off choices, not saved case or suite defaults.
  const runAccounts = sourceRun.accountsAtRun?.flatMap(
    ({ serverId, connectionId, cases }) =>
      connectionId && cases?.some(({ source }) => source === "run")
        ? [{ serverId, connectionId }]
        : [],
  );
  return {
    caseIds,
    ...(runAccounts?.length ? { runAccounts } : {}),
    iterationOverride: snapshotIterationOverride(sourceRun.configSnapshot),
  };
}
