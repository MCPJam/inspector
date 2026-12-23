import type { ConvexHttpClient } from "convex/browser";
import { makeFunctionReference } from "convex/server";
import { parseResumeSelection, RESUME_SOURCE_TOO_LARGE } from "@mcpjam/sdk";
import { isTooLargeToResume } from "../../services/evals/resume-source.js";
import { logger } from "../../utils/logger.js";
import { ErrorCode, WebRouteError } from "../web/errors.js";
import { looksLikeConvexId } from "./convex-id-param.js";
import type { RunDoc, SuiteDoc } from "./evals.js";
import { redactForLog } from "./redact-log-message.js";

const runResumeSelectionQuery = makeFunctionReference<
  "query",
  { runId: string },
  unknown
>("testSuites:getTestSuiteRunResumeSelection");

/**
 * What a run read says about resuming a run the caller has already read: the
 * cases, or the refusal when a finished run has too many to list. Empty when
 * the run cannot be resumed yet or the read fails, since a failure does not
 * prove the launch would be refused. The selection has its own query because it reads
 * every selected case and can exceed Convex's read limit on a huge run, and
 * that failure should omit this field while the run still returns.
 */
export async function readRunResumeFields(
  convex: ConvexHttpClient,
  run: RunDoc,
): Promise<{
  resumeSelection?: NonNullable<ReturnType<typeof parseResumeSelection>>;
  resumeRefusal?: { reason: typeof RESUME_SOURCE_TOO_LARGE };
}> {
  try {
    const answer = await convex.query(runResumeSelectionQuery, {
      runId: String(run._id),
    });
    if (answer === null && isTooLargeToResume(run)) {
      return { resumeRefusal: { reason: RESUME_SOURCE_TOO_LARGE } };
    }
    const resumeSelection = parseResumeSelection(answer);
    return resumeSelection ? { resumeSelection } : {};
  } catch (error) {
    logger.warn("[v1.evals] run resume selection unavailable", {
      scope: "v1.evals",
      detail: redactForLog(error),
    });
    return {};
  }
}

/**
 * The servers a run connected, read from its frozen snapshot, or none when the
 * snapshot names no server ids. A launch that sent `serverIds` without
 * `serverNames` leaves the suite, and so the snapshot, with those ids in
 * `servers` and no bindings; they are taken as they are.
 */
function snapshotServerSelection(run: RunDoc): {
  serverIds?: string[];
  serverNames?: string[];
} {
  const environment = run.configSnapshot?.environment;
  const bindings = environment?.serverBindings;
  const resolved = (Array.isArray(bindings) ? bindings : []).flatMap(
    (binding: {
      serverName?: unknown;
      projectServerId?: unknown;
      workspaceServerId?: unknown;
    }) => {
      const id = binding?.projectServerId ?? binding?.workspaceServerId;
      return typeof id === "string" && typeof binding.serverName === "string"
        ? [{ id, name: binding.serverName }]
        : [];
    },
  );
  if (resolved.length > 0) {
    return {
      serverIds: resolved.map(({ id }) => id),
      serverNames: resolved.map(({ name }) => name),
    };
  }
  const refs: unknown[] = Array.isArray(environment?.servers)
    ? environment.servers
    : [];
  return refs.length > 0 &&
    refs.every((ref) => typeof ref === "string" && looksLikeConvexId(ref))
    ? { serverIds: refs as string[] }
    : {};
}

/**
 * The 202 receipt for the run a resume's idempotency key already started, in
 * the shape a launch's replay echoes. A rerun authors no cases, so its
 * `caseUpsert` is empty.
 */
export function keyedResumeReceipt(run: RunDoc) {
  const { serverIds = [], serverNames } = snapshotServerSelection(run);
  const environmentRef = run.configSnapshot?.environmentRef;
  return {
    runId: String(run._id),
    suiteId: String(run.suiteId),
    status: String(run.status),
    deduped: true,
    caseUpsert: { committed: [], failed: [] },
    servers: serverIds.map((id, index) => ({
      id,
      ...(serverNames?.[index] ? { name: serverNames[index] } : {}),
    })),
    environment: environmentRef?.environmentId
      ? {
          id: String(environmentRef.environmentId),
          name: environmentRef.name,
          revision: environmentRef.revision,
        }
      : null,
  };
}

/**
 * The target a resume that names none runs on, picked the way the backend's
 * `resumeTargetOf` picks it: the source run's environment, launched like an
 * ephemeral one when the suite no longer lists it, or the source run's host
 * while it is one of several still attached or the source launch named it.
 * A host run whose host the suite no longer runs on is refused. The eval-runs route
 * connects the run's servers before the backend sees the launch, so it has to
 * agree. A default-host resume connects the servers the source run connected,
 * which the suite's saved selection may no longer name.
 */
export function resumeTargetFor(
  suite: SuiteDoc,
  sourceRun: RunDoc,
  environmentIds: string[],
): {
  environmentId?: string;
  ephemeralEnvironment?: true;
  namedHostId?: string;
  serverIds?: string[];
  serverNames?: string[];
} {
  const environmentId = sourceRun.configSnapshot?.environmentRef?.environmentId;
  if (environmentId) {
    return environmentIds.includes(String(environmentId))
      ? { environmentId: String(environmentId) }
      : { environmentId: String(environmentId), ephemeralEnvironment: true };
  }
  const hostId = sourceRun.namedHostId;
  if (!hostId) {
    // A legacy or default-host run. Ordinary selection would pick an
    // environment attached since the stop, the same move the host branch
    // below refuses.
    if (environmentIds.length > 0) {
      throw new WebRouteError(
        400,
        ErrorCode.VALIDATION_ERROR,
        `Run ${sourceRun._id} ran on the suite's default host, and this suite now runs on its environments. Detach the suite's environments to resume there, or name environmentId or namedHostId to resume on another target.`,
        { reason: "RESUME_HOST_UNAVAILABLE", environmentIds },
      );
    }
    return snapshotServerSelection(sourceRun);
  }
  const hostIds: string[] = Array.isArray(suite.hostAttachments)
    ? suite.hostAttachments.map((host: { namedHostId: unknown }) =>
        String(host.namedHostId),
      )
    : [];
  // With its host detached, or an environment attached since the stop, the
  // fallback below would launch on another host's or environment's servers.
  // Refuse before anything is prepared rather than continue the run elsewhere.
  if (!hostIds.includes(String(hostId)) || environmentIds.length > 0) {
    throw new WebRouteError(
      400,
      ErrorCode.VALIDATION_ERROR,
      `Run ${sourceRun._id} ran on host ${hostId}, which this suite no longer runs on. Reattach that host (and detach the suite's environments) to resume there, or name environmentId or namedHostId to resume on another target.`,
      {
        reason: "RESUME_HOST_UNAVAILABLE",
        namedHostId: String(hostId),
        hostIds,
        environmentIds,
      },
    );
  }
  return hostIds.length > 1 || sourceRun.namedHostRequested === true
    ? { namedHostId: String(hostId) }
    : {};
}
