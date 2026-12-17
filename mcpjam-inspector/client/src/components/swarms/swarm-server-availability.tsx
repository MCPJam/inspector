/**
 * Option D server availability warning surfaces for Swarms:
 *   - Run-level warning banner (Overview report & Findings) when a server
 *     stopped answering (`warn: true`), with affected/total session counts and
 *     error-matched wording.
 *   - Compact row tag on Overview history rows.
 *   - Non-destructive per-session tag beside the session's existing ERF-1
 *     grade (never replaces or alters grades/completion).
 *
 * Honesty rule: old runs and sessions with no `serverAvailabilitySummary` /
 * `serverAvailability` render nothing at all (never claim a server was fine).
 */
import { AlertTriangle } from "lucide-react";
import { cn } from "@mcpjam/design-system/cn";
import type {
  RunServerAvailabilityEntry,
  RunServerAvailabilitySummary,
  SessionServerAvailabilityEntry,
} from "@/lib/swarm-api";

function plural(n: number, singular: string): string {
  return n === 1 ? singular : `${singular}s`;
}

function isSingleSlowToolTimeout(entry: {
  slowToolName?: string;
  primaryErrorReason?: string;
}): boolean {
  return Boolean(
    entry.slowToolName && entry.primaryErrorReason === "timed out",
  );
}

/**
 * One warned server's sentence for Overview / Findings.
 * Example:
 *   "orders-server unreachable in 1 of 1 session (2 unanswered calls)."
 *   "check_inventory on orders-server timed out in 2 of 2 sessions (12 unanswered calls)."
 */
export function formatRunServerAvailabilityLine(
  entry: RunServerAvailabilityEntry,
  analyzedSessions?: number,
): string {
  const partialAnalysis =
    analyzedSessions !== undefined &&
    analyzedSessions > 0 &&
    analyzedSessions < entry.totalSessions;
  const denom = partialAnalysis ? analyzedSessions : entry.totalSessions;
  const sessions = partialAnalysis
    ? `${entry.affectedSessions} of ${denom} analyzed ${plural(denom, "session")}`
    : `${entry.affectedSessions} of ${denom} ${plural(denom, "session")}`;
  const calls = `${entry.unansweredCalls} unanswered ${plural(
    entry.unansweredCalls,
    "call",
  )}`;
  if (isSingleSlowToolTimeout(entry)) {
    return `${entry.slowToolName} on ${entry.serverName} timed out in ${sessions} (${calls}).`;
  }
  const reason = entry.primaryErrorReason?.trim() || "stopped answering";
  return `${entry.serverName} ${reason} in ${sessions} (${calls}).`;
}

/** Compact label for an Overview history row pill. */
export function formatRunServerAvailabilityChip(
  entry: RunServerAvailabilityEntry,
  analyzedSessions?: number,
): string {
  const partialAnalysis =
    analyzedSessions !== undefined &&
    analyzedSessions > 0 &&
    analyzedSessions < entry.totalSessions;
  const counts = partialAnalysis
    ? `${entry.affectedSessions}/${analyzedSessions} analyzed`
    : `${entry.affectedSessions}/${entry.totalSessions}`;
  if (isSingleSlowToolTimeout(entry)) {
    return `${entry.slowToolName} timed out (${counts})`;
  }
  const reason = entry.primaryErrorReason?.trim() || "stopped answering";
  return `${entry.serverName} ${reason} (${counts})`;
}

/**
 * Per-session non-destructive pill label, or `null` when the server stayed
 * healthy or recovered before the session ended.
 */
export function formatSessionServerAvailabilityLabel(
  entry: SessionServerAvailabilityEntry,
): string | null {
  if (entry.status === "healthy" || entry.status === "transient_recovered") {
    return null;
  }
  if (entry.status === "slow_tool_timeout" || isSingleSlowToolTimeout(entry)) {
    return entry.slowToolName
      ? `${entry.slowToolName} timed out`
      : `${entry.serverName} timed out`;
  }
  const reason = entry.primaryErrorReason?.trim() || "stopped answering";
  return `${entry.serverName} ${reason}`;
}

export function warnedAvailabilityServers(
  summary: RunServerAvailabilitySummary | undefined,
): RunServerAvailabilityEntry[] {
  if (!summary) return [];
  return summary.servers.filter((server) => server.warn);
}

/**
 * Run-level server availability warning card (Overview report & Findings tab).
 * Renders nothing for old runs (`summary === undefined`) and nothing when no
 * server crossed the warning rule (e.g. Case 4 recovered outages).
 */
export function SwarmServerAvailabilityBanner({
  summary,
  launchFailureServerIds,
  hasUnknownLaunchFailures = false,
  className,
}: {
  summary?: RunServerAvailabilitySummary;
  launchFailureServerIds?: ReadonlySet<string>;
  hasUnknownLaunchFailures?: boolean;
  className?: string;
}) {
  const warned = warnedAvailabilityServers(summary);
  if (warned.length === 0 || !summary) return null;

  const healthyServers = hasUnknownLaunchFailures
    ? []
    : summary.servers
        .filter(
          (server) =>
            !server.warn &&
            server.affectedSessions === 0 &&
            server.unansweredCalls === 0 &&
            !launchFailureServerIds?.has(server.serverId),
        )
        .map((server) => server.serverName);

  return (
    <section
      role="status"
      aria-label="Server availability warning"
      data-testid="swarm-server-availability-warning"
      className={cn(
        "rounded-xl border border-warning/40 bg-warning/15 px-4 py-3 text-sm text-foreground",
        className,
      )}
    >
      <div className="flex items-start gap-2.5">
        <AlertTriangle
          className="mt-0.5 size-4 shrink-0 text-warning-foreground"
          aria-hidden
        />
        <div className="min-w-0 flex-1 space-y-1">
          <p className="text-xs font-semibold uppercase tracking-wide text-warning-foreground">
            Server availability
          </p>
          <ul className="space-y-1 text-sm leading-snug text-foreground">
            {warned.map((entry) => (
              <li
                key={entry.serverId}
                data-testid="swarm-server-availability-item"
              >
                {formatRunServerAvailabilityLine(
                  entry,
                  summary.analyzedSessions,
                )}
              </li>
            ))}
          </ul>
          {healthyServers.length > 0 ? (
            <p
              className="text-xs text-muted-foreground"
              data-testid="swarm-server-availability-healthy"
            >
              Still answering: {healthyServers.join(", ")}.
            </p>
          ) : null}
        </div>
      </div>
    </section>
  );
}

/** Compact warning chip for a single Overview run-history row. */
export function SwarmOverviewRowAvailabilityTag({
  summary,
}: {
  summary?: RunServerAvailabilitySummary;
}) {
  const warned = warnedAvailabilityServers(summary);
  if (warned.length === 0) return null;
  const first = warned[0]!;
  const extra = warned.length - 1;
  return (
    <span
      data-testid="swarm-overview-row-server-warning"
      className="inline-flex max-w-full items-center gap-1 rounded-md border border-warning/40 bg-warning/15 px-1.5 py-0.5 text-[11px] font-medium text-warning-foreground"
      title={warned
        .map((entry) =>
          formatRunServerAvailabilityLine(entry, summary?.analyzedSessions),
        )
        .join(" ")}
    >
      <AlertTriangle className="size-3 shrink-0" aria-hidden />
      <span className="truncate">
        {formatRunServerAvailabilityChip(first, summary?.analyzedSessions)}
        {extra > 0 ? ` +${extra} more` : ""}
      </span>
    </span>
  );
}

/**
 * Non-destructive per-session server availability tags rendered beside the
 * session's existing grade. Renders nothing for old sessions (`undefined`),
 * healthy sessions, or recovered transient outages.
 */
export function SessionServerAvailabilityBadges({
  entries,
  compact = false,
  className,
}: {
  entries?: readonly SessionServerAvailabilityEntry[];
  compact?: boolean;
  className?: string;
}) {
  if (!entries || entries.length === 0) return null;
  const items = entries
    .map((entry) => ({
      entry,
      label: formatSessionServerAvailabilityLabel(entry),
    }))
    .filter(
      (
        item,
      ): item is { entry: SessionServerAvailabilityEntry; label: string } =>
        item.label !== null,
    );
  if (items.length === 0) return null;

  return (
    <div
      className={cn("flex flex-wrap items-center gap-1", className)}
      data-testid="session-server-availability-badges"
    >
      {items.map(({ entry, label }) => (
        <span
          key={entry.serverId}
          data-testid="session-server-availability-badge"
          title={`${label} (${entry.unansweredCalls} unanswered ${plural(
            entry.unansweredCalls,
            "call",
          )})`}
          className={cn(
            "inline-flex max-w-full items-center gap-1 rounded-md border border-warning/40 bg-warning/15 font-medium text-warning-foreground",
            compact ? "px-1.5 py-0.5 text-[10px] leading-none" : "px-2 py-0.5 text-xs",
          )}
        >
          <AlertTriangle
            className={cn("shrink-0", compact ? "size-2.5" : "size-3")}
            aria-hidden
          />
          <span className="truncate">{label}</span>
        </span>
      ))}
    </div>
  );
}
