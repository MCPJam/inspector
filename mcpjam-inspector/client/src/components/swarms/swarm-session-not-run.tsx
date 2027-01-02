/**
 * A swarm session that never ran (#5188): its attempt ended without recording
 * a single message, so nothing about the server under test was exercised.
 *
 * Every surface used to infer something from that absence instead. The detail
 * pane hedged "May not have run" under a judge that tried to grade it, and the
 * lists showed an ordinary row with no preview. These say the one true thing
 * and, when the attempt recorded it, why, in the words the Run tab uses for
 * the same attempt.
 */
import {
  swarmAttemptLifecycle,
  swarmSessionNeverRan,
  type CreditRecovery,
} from "@mcpjam/sdk/contract";
import { ErrorCard } from "@/components/ui/error-card";
import {
  describeSwarmAttemptFailure,
  providerLabelForModelId,
} from "@/components/swarms/session-rate-limit";
import type { SharedChatThread } from "@/hooks/useSharedChatThreads";
import type { RunLaunchFailures } from "@/lib/swarm-api";
import { cn } from "@/lib/utils";
import { humanizeSwarmAttemptError } from "@/shared/swarm-attempt-error";

type AttemptStatus = NonNullable<SharedChatThread["runAttemptStatus"]>;

/**
 * Whether a session never ran, by the shared rule (`swarmSessionNeverRan`).
 *
 * A Sessions list row carries the answer already resolved from its verdict;
 * the detail read and the Findings drilldown carry the attempt status instead.
 * An unknown outcome is never "never ran": without a status there is nothing
 * to say, and the surfaces keep what they showed before.
 */
export function threadNeverRan(
  thread: Pick<
    SharedChatThread,
    | "sourceType"
    | "messageCount"
    | "neverRan"
    | "runAttemptStatus"
    | "runAttemptErrorCode"
  >,
): boolean {
  if (thread.sourceType !== "swarm") return false;
  if (thread.neverRan !== undefined) return thread.neverRan;
  if (!thread.runAttemptStatus) return false;
  const messageCount = thread.messageCount ?? 0;
  return swarmSessionNeverRan(
    swarmAttemptLifecycle(
      {
        status: thread.runAttemptStatus,
        errorCode: thread.runAttemptErrorCode ?? null,
      },
      messageCount > 0,
    ),
    messageCount,
  );
}

/** Said when the attempt recorded no reason (or a backend predates the field). */
const STATUS_REASON: Partial<Record<AttemptStatus, string>> = {
  failed:
    "Its attempt failed before the conversation started. No reason was recorded.",
  rate_limited:
    "A rate limit stopped its attempt before the conversation started.",
};

/**
 * Use the recorded message or a code with its own diagnosis. A bare unknown
 * code adds nothing to the attempt's status.
 */
function describeRecordedReason(
  errorCode: string | null | undefined,
  errorMessage: string | null | undefined,
  modelId?: string,
  recovery?: CreditRecovery,
) {
  if (!errorCode && !errorMessage?.trim()) return undefined;
  const error = describeSwarmAttemptFailure(
    errorMessage,
    errorCode,
    providerLabelForModelId(modelId),
    0,
    "session",
    recovery,
  );
  if (
    errorMessage?.trim() ||
    error.slug !== "swarm/attempt_failed" ||
    humanizeSwarmAttemptError(null, errorCode).code !== undefined
  ) {
    return error;
  }
  return undefined;
}

/**
 * The Sessions detail for a session that never ran. It replaces the empty
 * transcript, and with it the judge and the promote affordance: there is no
 * conversation to grade or to turn into a test case.
 */
export function SwarmSessionNotRun({
  status,
  errorCode,
  errorMessage,
  recovery,
  modelId,
}: {
  status: AttemptStatus;
  errorCode?: string | null;
  errorMessage?: string | null;
  recovery?: CreditRecovery;
  modelId?: string;
}) {
  const error = describeRecordedReason(
    errorCode,
    errorMessage,
    modelId,
    recovery,
  );
  return (
    <div
      role="status"
      className="flex w-full max-w-md flex-col items-center gap-3 text-center"
      data-testid="swarm-session-not-run"
    >
      <div className="space-y-1">
        <p className="text-sm font-medium text-foreground">
          This session didn't run
        </p>
        <p className="text-xs text-muted-foreground">
          It ended before recording a single message, so nothing about the
          server was tested.
        </p>
      </div>
      {error ? (
        <div
          className="w-full text-left"
          data-testid="swarm-session-not-run-reason"
        >
          <ErrorCard error={error} />
        </div>
      ) : (
        <p
          className="text-xs text-muted-foreground"
          data-testid="swarm-session-not-run-reason"
        >
          {STATUS_REASON[status] ?? "No reason was recorded."}
        </p>
      )}
    </div>
  );
}

export function SwarmSessionAttemptFailure({
  errorCode,
  errorMessage,
  recovery,
  modelId,
}: {
  errorCode?: string | null;
  errorMessage?: string | null;
  recovery?: CreditRecovery;
  modelId?: string;
}) {
  return (
    <div
      className="shrink-0 px-4 pt-2"
      data-testid="swarm-session-attempt-failure"
    >
      <ErrorCard
        error={describeSwarmAttemptFailure(
          errorMessage,
          errorCode,
          providerLabelForModelId(modelId),
          undefined,
          undefined,
          recovery,
        )}
      />
    </div>
  );
}

/**
 * Why a wave's sessions never ran, in one sentence, for the Findings summary.
 *
 * Reasons merge across runs by the sentence they render, so a refusal that hit
 * every goal reads once, and the most common one is named. When it does not cover
 * every session that never ran, the sentence says how many it does. `null`
 * when nothing was refused, or when no attempt recorded a usable reason: the
 * summary above already counts those sessions, and "unknown" adds nothing.
 */
export function describeLaunchFailures(
  failures: readonly RunLaunchFailures[] | null | undefined,
): string | null {
  if (!failures?.length) return null;
  let notRun = 0;
  const merged = new Map<string, number>();
  for (const run of failures) {
    notRun += run.sessionsNotRun;
    for (const reason of run.reasons) {
      const error = describeRecordedReason(
        reason.errorCode,
        reason.errorMessage,
      );
      if (!error) continue;
      const sentence = error.oneLine;
      merged.set(sentence, (merged.get(sentence) ?? 0) + reason.count);
    }
  }
  const top = [...merged].sort((a, b) => b[1] - a[1])[0];
  if (!top || notRun === 0) return null;
  const [sentence, count] = top;
  return count >= notRun
    ? sentence
    : `${sentence} (${count} of the ${notRun} sessions that didn't run)`;
}

/** The list-row mark for a session that never ran, in place of a preview. */
export function NeverRanTag({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "rounded-sm bg-muted px-1 py-0.5 text-[10px] font-medium text-muted-foreground",
        className,
      )}
      data-testid="swarm-session-never-ran-tag"
    >
      Didn't run
    </span>
  );
}
