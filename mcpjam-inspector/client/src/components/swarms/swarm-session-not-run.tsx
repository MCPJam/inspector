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

const LAUNCH_FAILURE_SERVER_RE = /\bMCP server\s+"([^"]+)"/i;
const LAUNCH_FAILURE_AUTH_RE = /^\s*Authentication failed\b/i;
const LAUNCH_FAILURE_HTTP_4XX_RE = /\b(?:HTTP\s+|status(?:\s+code)?\s*\(?)(4\d{2})\b/i;
const LAUNCH_FAILURE_HTTP_5XX_RE = /\b(?:HTTP\s+|status(?:\s+code)?\s*\(?)(5\d{2})\b/i;

function extractServerFromLaunchMessage(
  errorMessage: string | null | undefined,
): string | null {
  if (!errorMessage) return null;
  const match = LAUNCH_FAILURE_SERVER_RE.exec(errorMessage);
  const value = match?.[1]?.trim();
  return value ? value : null;
}

function conciseServerLaunchReason(
  errorMessage: string | null | undefined,
  fallbackOneLine: string,
): string {
  let msg = errorMessage ?? "";
  if (/Streamable HTTP error:/i.test(msg)) {
    const sseIndex = msg.search(/\bSSE error:/i);
    if (sseIndex >= 0) {
      msg = msg.slice(0, sseIndex);
    }
  }
  if (LAUNCH_FAILURE_AUTH_RE.test(msg)) {
    return fallbackOneLine.replace(/\.$/, "");
  }
  const http5xxMatch = LAUNCH_FAILURE_HTTP_5XX_RE.exec(msg);
  if (http5xxMatch?.[1]) {
    return `returned HTTP ${http5xxMatch[1]}`;
  }
  const http4xxMatch = LAUNCH_FAILURE_HTTP_4XX_RE.exec(msg);
  if (http4xxMatch?.[1]) {
    return `returned HTTP ${http4xxMatch[1]}`;
  }
  if (/\bECONNREFUSED\b|connection refused/i.test(msg)) {
    return "connection refused";
  }
  if (/\bETIMEDOUT\b|timed?\s*out/i.test(msg)) {
    return "timed out";
  }
  if (/\bECONNRESET\b|connection reset/i.test(msg)) {
    return "connection reset";
  }
  if (/\bENOTFOUND\b|host not found/i.test(msg)) {
    return "server address not found";
  }
  return fallbackOneLine.replace(/\.$/, "");
}

function joinServerNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(", ")}, and ${names[names.length - 1]}`;
}

/**
 * Why a wave's sessions never ran, in one sentence, for the Findings summary.
 *
 * When failure reasons name one or more MCP servers, every affected server is
 * named alongside what happened (e.g. `orders-server: connection refused.`),
 * falling back to the catalog's one-line summary when no server was named.
 * `null` when nothing was refused, or when no attempt recorded a usable reason.
 */
export function describeLaunchFailures(
  failures: readonly RunLaunchFailures[] | null | undefined,
): string | null {
  if (!failures?.length) return null;
  let notRun = 0;
  const merged = new Map<string, number>();
  const serverEntries = new Map<
    string,
    { server: string; phrase: string; count: number }
  >();
  for (const run of failures) {
    notRun += run.sessionsNotRun;
    for (const reason of run.reasons) {
      const error = describeRecordedReason(
        reason.errorCode,
        reason.errorMessage,
      );
      if (!error) continue;
      const serverLabel =
        reason.serverName?.trim() ||
        reason.serverId?.trim() ||
        extractServerFromLaunchMessage(reason.errorMessage);
      if (serverLabel) {
        const phrase = conciseServerLaunchReason(
          reason.errorMessage,
          error.oneLine,
        );
        const key = `${serverLabel}\0${phrase}`;
        const existing = serverEntries.get(key);
        if (existing) existing.count += reason.count;
        else
          serverEntries.set(key, {
            server: serverLabel,
            phrase,
            count: reason.count,
          });
      } else {
        const sentence = error.oneLine;
        merged.set(sentence, (merged.get(sentence) ?? 0) + reason.count);
      }
    }
  }
  if (notRun === 0) return null;

  const topNonServer = [...merged].sort((a, b) => b[1] - a[1])[0];

  if (serverEntries.size > 0) {
    const ordered = [...serverEntries.values()].sort(
      (a, b) => b.count - a.count || a.server.localeCompare(b.server),
    );
    const covered = ordered.reduce((sum, entry) => sum + entry.count, 0);
    if (!topNonServer || covered >= topNonServer[1]) {
      const byPhrase = new Map<string, string[]>();
      for (const entry of ordered) {
        const list = byPhrase.get(entry.phrase) ?? [];
        if (!list.includes(entry.server)) list.push(entry.server);
        byPhrase.set(entry.phrase, list);
      }
      const clauses = [...byPhrase.entries()].map(
        ([phrase, servers]) => `${joinServerNames(servers)}: ${phrase}`,
      );
      const sentence = `${clauses.join("; ")}.`;
      return covered >= notRun
        ? sentence
        : `${sentence} (${covered} of the ${notRun} sessions that didn't run)`;
    }
  }

  if (!topNonServer) return null;
  const [sentence, count] = topNonServer;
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
