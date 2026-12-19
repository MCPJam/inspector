import { useCallback, useRef, useState } from "react";
import { useMutation } from "convex/react";
import type { SwarmJourneyFindingsJob } from "@mcpjam/sdk/contract";

import { SWARM_MUTATIONS } from "@/lib/swarm-api";
import { useIsMemberActor } from "@/hooks/use-is-member-actor";
import { shouldQueryProjectId } from "@/hooks/useProjects";
import { signInRequiredMessage } from "@/lib/sign-in-required";
import {
  notAnalyzedLine,
  orgKeysRefusalCodeFromError,
  orgKeysRefusalSentence,
} from "@/lib/org-keys-refusal";

export type JourneyFindingsRetryState = {
  canRetry: boolean;
  pending: boolean;
  error: string | null;
  onRetry: () => void;
};

function errorText(err: unknown): string {
  const parts: string[] = [];
  if (err instanceof Error && err.message) parts.push(err.message);
  if (err && typeof err === "object") {
    const data = (err as { data?: unknown }).data;
    if (typeof data === "string") {
      parts.push(data);
    } else if (data && typeof data === "object") {
      try {
        parts.push(JSON.stringify(data));
      } catch {
        parts.push(String(data));
      }
    }
  }
  if (parts.length === 0) parts.push(String(err));
  return parts.join(" ");
}

/**
 * Plain-language message for every refusal `swarmJourneyFindings:requestJourneyFindings`
 * can return. Never exposes raw Convex error strings.
 */
export function classifyJourneyFindingsRetryError(err: unknown): string {
  const signInMessage = signInRequiredMessage(err);
  if (signInMessage) return signInMessage;

  const raw = errorText(err);

  if (
    raw.includes("billing_limit_reached") ||
    raw.includes("insightsPerDay")
  ) {
    return "Couldn't start session analysis because this organization has used all of its daily analysis runs. Try again tomorrow.";
  }

  if (raw.includes("grading_pending")) {
    return "Couldn't start session analysis while session grading is still running. Wait for grading to finish, then try again.";
  }

  if (raw.includes("wave_not_terminal")) {
    return "Couldn't start session analysis because this swarm run hasn't finished yet. Wait for it to finish, then try again.";
  }

  const refusalCode = orgKeysRefusalCodeFromError(err);
  const refusalCopy =
    notAnalyzedLine(refusalCode) ?? orgKeysRefusalSentence(raw);
  if (refusalCopy) return refusalCopy;

  if (
    raw.includes("Insufficient workspace permissions") ||
    raw.includes("Not a member of this workspace") ||
    raw.includes("Insufficient project permissions") ||
    raw.includes("Not a member of this project")
  ) {
    return "Ask a project member to run session analysis.";
  }

  if (raw.includes("already_requested")) {
    return "Session analysis is already running or finished.";
  }

  if (raw.includes("rate_limited") || raw.includes("Too many requests")) {
    return "Couldn't start session analysis because too many requests were sent. Wait a moment and try again.";
  }

  return "Couldn't start session analysis. Try again in a moment.";
}

type RetryRequestState = {
  scopeKey: string;
  pending: boolean;
  requestedFromUpdatedAt: number | null;
  error: string | null;
};

export function useRetryJourneyFindings({
  projectId,
  swarmRunGroupId,
  job,
}: {
  projectId?: string;
  swarmRunGroupId?: string;
  job?: SwarmJourneyFindingsJob | null;
}): JourneyFindingsRetryState {
  const isMember = useIsMemberActor();
  const requestJourneyFindings = useMutation(
    SWARM_MUTATIONS.requestJourneyFindings as never,
  );
  const queryableProjectId = shouldQueryProjectId(projectId)
    ? projectId
    : undefined;
  const scopeKey = `${queryableProjectId ?? ""}\0${swarmRunGroupId ?? ""}`;
  const canRetry =
    isMember === true &&
    Boolean(queryableProjectId) &&
    Boolean(swarmRunGroupId);

  const [state, setState] = useState<RetryRequestState>({
    scopeKey,
    pending: false,
    requestedFromUpdatedAt: null,
    error: null,
  });
  const inFlightRef = useRef<{
    scopeKey: string;
    startingUpdatedAt: number | null;
  } | null>(null);
  const scopeKeyRef = useRef(scopeKey);
  scopeKeyRef.current = scopeKey;

  const activeState =
    state.scopeKey === scopeKey
      ? state
      : {
          scopeKey,
          pending: false,
          requestedFromUpdatedAt: null,
          error: null,
        };

  // Keep the optimistic pending state until the server confirms a new job
  // state (pending, completed, or a newer failed/skipped attempt), so there
  // is no flash back to the failed line between mutation resolve and query sync.
  const serverAdvanced =
    job !== undefined &&
    job !== null &&
    (job.status === "pending" ||
      job.status === "completed" ||
      (activeState.requestedFromUpdatedAt !== null &&
        job.updatedAt !== activeState.requestedFromUpdatedAt));

  const onRetry = useCallback(() => {
    if (!canRetry || !queryableProjectId || !swarmRunGroupId) return;
    const startingUpdatedAt = job?.updatedAt ?? null;
    if (
      inFlightRef.current !== null &&
      inFlightRef.current.scopeKey === scopeKey &&
      inFlightRef.current.startingUpdatedAt === startingUpdatedAt
    ) {
      return;
    }
    inFlightRef.current = { scopeKey, startingUpdatedAt };
    setState({
      scopeKey,
      pending: true,
      requestedFromUpdatedAt: startingUpdatedAt,
      error: null,
    });

    void (
      requestJourneyFindings({
        projectId: queryableProjectId,
        swarmRunGroupId,
      } as never) as Promise<unknown>
    ).catch((err: unknown) => {
      if (
        inFlightRef.current?.scopeKey === scopeKey &&
        inFlightRef.current?.startingUpdatedAt === startingUpdatedAt
      ) {
        inFlightRef.current = null;
      }
      if (scopeKeyRef.current !== scopeKey) return;
      setState({
        scopeKey,
        pending: false,
        requestedFromUpdatedAt: null,
        error: classifyJourneyFindingsRetryError(err),
      });
    });
  }, [
    canRetry,
    job?.updatedAt,
    queryableProjectId,
    requestJourneyFindings,
    scopeKey,
    swarmRunGroupId,
  ]);

  return {
    canRetry,
    pending: activeState.pending && !serverAdvanced,
    error: serverAdvanced ? null : activeState.error,
    onRetry,
  };
}
