import { useCallback, useEffect, useRef, useState } from "react";
import { useAction, useConvex } from "convex/react";
import { makeFunctionReference } from "convex/server";
import type { SharedChatThread } from "@/hooks/useSharedChatThreads";
import type { NormalizedError } from "@mcpjam/sdk/browser";
import { describeAsSlug } from "@mcpjam/sdk/browser";

type AutomaticJudgePolicy = "enabled" | "disabled" | "unknown";

type JudgeEligibility = {
  eligible: boolean;
  automaticPolicy: AutomaticJudgePolicy;
};

const getSwarmSessionJudgeEligibility = makeFunctionReference<
  "query",
  { sessionId: string },
  JudgeEligibility
>("swarmJudge:getSwarmSessionJudgeEligibility");

const requestSwarmSessionJudge = makeFunctionReference<
  "action",
  { sessionId: string },
  unknown
>("swarmJudge:requestSwarmSessionJudge");

const requestSwarmSessionAutomaticJudge = makeFunctionReference<
  "action",
  { sessionId: string },
  unknown
>("swarmJudge:requestSwarmSessionAutomaticJudge");

function isJudgeEligibility(value: unknown): value is JudgeEligibility {
  if (typeof value !== "object" || value === null) return false;
  if (!("eligible" in value) || typeof value.eligible !== "boolean") {
    return false;
  }
  if (!("automaticPolicy" in value)) return false;
  return (
    value.automaticPolicy === "enabled" ||
    value.automaticPolicy === "disabled" ||
    value.automaticPolicy === "unknown"
  );
}

export function useSwarmJudgeAutomaticPolicy(
  sessionId: string | null | undefined,
): AutomaticJudgePolicy {
  const convex = useConvex();
  const [answered, setAnswered] = useState<{
    convex: typeof convex;
    sessionId: string | null | undefined;
    policy: AutomaticJudgePolicy;
  }>({ convex, sessionId, policy: "unknown" });

  useEffect(() => {
    if (!sessionId) {
      setAnswered({ convex, sessionId, policy: "unknown" });
      return;
    }
    let cancelled = false;
    setAnswered({ convex, sessionId, policy: "unknown" });
    void (async () => {
      try {
        const result = await convex.query(getSwarmSessionJudgeEligibility, {
          sessionId,
        });
        if (cancelled) return;
        if (!isJudgeEligibility(result)) {
          setAnswered({ convex, sessionId, policy: "unknown" });
          return;
        }
        setAnswered({
          convex,
          sessionId,
          policy:
            result.automaticPolicy === "enabled" && !result.eligible
              ? "unknown"
              : result.automaticPolicy,
        });
      } catch {
        if (!cancelled) setAnswered({ convex, sessionId, policy: "unknown" });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [convex, sessionId]);

  return answered.convex === convex && answered.sessionId === sessionId
    ? answered.policy
    : "unknown";
}

export function isNotGradeableSwarmSessionError(err: unknown): boolean {
  const data =
    err && typeof err === "object" && "data" in err
      ? (err as { data?: unknown }).data
      : undefined;
  const fromData = typeof data === "string" ? data : "";
  const fromMessage = err instanceof Error ? err.message : "";
  return (
    fromData.includes("not a gradeable swarm session") ||
    fromMessage.includes("not a gradeable swarm session")
  );
}

type JudgeRequestMode = "manual" | "automatic";

type JudgeRequestResult = {
  ok: boolean;
  reason?: unknown;
  score?: unknown;
};

function isJudgeRequestResult(value: unknown): value is JudgeRequestResult {
  return (
    typeof value === "object" &&
    value !== null &&
    "ok" in value &&
    typeof value.ok === "boolean"
  );
}

function gradingError({
  title,
  oneLine,
  nextStep,
  severity = "error",
}: {
  title: string;
  oneLine: string;
  nextStep: string;
  severity?: NormalizedError["severity"];
}): NormalizedError {
  return {
    ...describeAsSlug("internal/unknown"),
    title,
    oneLine,
    likelyCauses: [],
    nextSteps: [nextStep],
    severity,
    origin: "mcpjam",
    docsAnchor: "/troubleshooting/error-codes",
  };
}

function automaticError(reason: unknown): NormalizedError {
  if (reason === "policy_unknown") {
    return gradingError({
      title: "Automatic grading is unavailable",
      oneLine: "Couldn't confirm automatic grading is enabled for this session.",
      nextStep: "Retry after confirming this session's grading policy.",
    });
  }
  if (reason === "disabled") {
    return gradingError({
      title: "Automatic grading is disabled",
      oneLine: "Automatic grading is disabled for this session.",
      nextStep: "Retry when automatic grading is enabled for this session.",
      severity: "warning",
    });
  }
  return gradingError({
    title: "Automatic grading couldn't start",
    oneLine: "Couldn't start automatic grading for this session.",
    nextStep: "Retry to check whether automatic grading is available.",
  });
}

function manualError(reason: unknown): NormalizedError | null {
  if (reason === "not_gradeable") return null;
  if (reason === "disabled") {
    return gradingError({
      title: "Manual grading is disabled",
      oneLine: "Manual grading is disabled for all sessions.",
      nextStep: "Contact your administrator to enable manual grading.",
      severity: "warning",
    });
  }
  if (reason === "already_running") {
    return gradingError({
      title: "Grading is already running",
      oneLine: "Grading is already running for this session.",
      nextStep: "Wait for it to finish, then Retry.",
      severity: "warning",
    });
  }
  return gradingError({
    title: "Couldn't finish grading this session. Retry.",
    oneLine: "Couldn't grade this session. Try grading it again.",
    nextStep: "Retry to run grading again.",
  });
}

export function useSwarmJudgeRequest({
  threadId,
  goalScore,
  automatic,
}: {
  threadId: string;
  goalScore?: SharedChatThread["goalScore"];
  automatic?: boolean;
}) {
  const requestJudge = useAction(requestSwarmSessionJudge);
  const requestAutomaticJudge = useAction(requestSwarmSessionAutomaticJudge);
  const [requesting, setRequesting] = useState(false);
  const [manualPendingSessions, setManualPendingSessions] = useState<
    ReadonlySet<string>
  >(() => new Set());
  const [notGradeable, setNotGradeable] = useState(false);
  const [requestError, setRequestError] = useState<NormalizedError | null>(null);
  const manualPendingSessionsRef = useRef(new Set<string>());
  const autoAttemptedRef = useRef(false);
  const activeThreadRef = useRef(threadId);
  activeThreadRef.current = threadId;
  const lastThreadIdRef = useRef(threadId);
  const requestSerialRef = useRef(0);
  const lastRequestModeRef = useRef<JudgeRequestMode>("manual");

  const rerun = useCallback(
    async ({
      mode = "manual",
    }: { mode?: JudgeRequestMode } = {}) => {
      const requestedFor = threadId;
      if (activeThreadRef.current !== requestedFor) return;
      if (
        mode === "manual" &&
        manualPendingSessionsRef.current.has(requestedFor)
      ) {
        return;
      }
      if (mode === "manual") {
        manualPendingSessionsRef.current.add(requestedFor);
        setManualPendingSessions(new Set(manualPendingSessionsRef.current));
      }
      const serial = ++requestSerialRef.current;
      lastRequestModeRef.current = mode;
      autoAttemptedRef.current = true;
      const isStale = () =>
        activeThreadRef.current !== requestedFor ||
        requestSerialRef.current !== serial;
      setRequesting(true);
      setRequestError(null);
      setNotGradeable(false);
      try {
        const result = await (mode === "automatic"
          ? requestAutomaticJudge({ sessionId: requestedFor })
          : requestJudge({ sessionId: requestedFor }));
        if (isStale()) return;
        if (mode === "automatic") {
          if (!isJudgeRequestResult(result) || !result.ok) {
            const reason = isJudgeRequestResult(result)
              ? result.reason
              : undefined;
            if (reason === "not_gradeable") {
              setNotGradeable(true);
              return;
            }
            if (reason === "already_running") return;
            setRequestError(automaticError(reason));
            return;
          }
          return;
        }
        if (result === null) {
          setNotGradeable(true);
          return;
        }
        if (!isJudgeRequestResult(result)) {
          setRequestError(manualError(undefined));
          return;
        }
        if (result.ok) {
          if (!("score" in result)) {
            setRequestError(manualError(undefined));
          }
          return;
        }
        if (result.reason === "not_gradeable") {
          setNotGradeable(true);
          return;
        }
        setRequestError(manualError(result.reason));
      } catch (err) {
        if (isStale()) return;
        if (isNotGradeableSwarmSessionError(err)) {
          setNotGradeable(true);
          return;
        }
        setRequestError(
          mode === "automatic" ? automaticError(undefined) : manualError(undefined),
        );
      } finally {
        if (mode === "manual") {
          manualPendingSessionsRef.current.delete(requestedFor);
          setManualPendingSessions(new Set(manualPendingSessionsRef.current));
        }
        if (!isStale()) setRequesting(false);
      }
    },
    [requestAutomaticJudge, requestJudge, threadId],
  );

  const retry = useCallback(
    () => rerun({ mode: lastRequestModeRef.current }),
    [rerun],
  );

  useEffect(() => {
    if (lastThreadIdRef.current !== threadId) {
      lastThreadIdRef.current = threadId;
      requestSerialRef.current += 1;
      autoAttemptedRef.current = false;
      lastRequestModeRef.current = "manual";
      setNotGradeable(false);
      setRequestError(null);
      setRequesting(false);
    }
    if (automatic !== true || goalScore || autoAttemptedRef.current) return;
    autoAttemptedRef.current = true;
    void rerun({ mode: "automatic" });
  }, [automatic, goalScore, rerun, threadId]);

  return {
    requesting,
    manualRequestPending: manualPendingSessions.has(threadId),
    notGradeable,
    requestError,
    rerun,
    retry,
  };
}
