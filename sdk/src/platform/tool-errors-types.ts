/**
 * Tool error shapes: a run's failed tool calls, grouped by client, server,
 * tool, where the call stopped and its cause, read one page of sessions at a
 * time.
 *
 * One response reads up to 200 sessions or 20 seconds. Its groups and counts
 * cover only the sessions that response read; `nextCursor` is present while
 * sessions remain. `mergeToolErrorPages` adds pages together.
 */

/** Who produced the failure. */
export type PlatformToolErrorStoppedAt =
  | "client"
  | "transport"
  | "server"
  | "tool"
  | "unknown";

/** What caused the failure. */
export type PlatformToolErrorCause =
  | "agent_arguments"
  | "rate_limit"
  | "validation"
  | "auth"
  | "state"
  | "runtime"
  | "unknown";

/** How the cause was decided. */
export type PlatformToolErrorBasis =
  | "recorded_check"
  | "stored_schema"
  | "error_code"
  | "error_text"
  | "none";

/** The client that made the calls: a swarm run's host or an eval run's client. */
export interface PlatformToolErrorClient {
  id: string;
  name: string;
  model: string | null;
  /** The harness id when the client runs one, such as `codex`. */
  harness: string | null;
}

/** One argument path the calls got wrong. */
export interface PlatformToolErrorArgument {
  path: string;
  /** The tool's schema for this path, without its description. */
  advertised?: unknown;
  /** Set when that schema was over 500 characters of JSON and left out. */
  advertisedTruncated?: true;
}

/** The first call of a group. */
export interface PlatformToolErrorExample {
  /** The session that holds the call: `mcpjam cloud sessions trace --session <id>`. */
  sessionId: string;
  /** The eval iteration, on an eval run. */
  iterationId?: string;
  toolCallId: string;
  /** The turn of the session, from 0, when known. */
  turn: number | null;
  /** The call's arguments as JSON, redacted and cut at 1,600 characters. */
  arguments: string;
  /** The error the call returned, redacted and cut at 1,600 characters. */
  error: string;
  /** Machine-readable transport/client/tool error code from the trace span, when recorded. */
  errorType?: string;
  /** Plain-English transport/timeout reason (omitted for normal tool/server errors). */
  errorReason?: string;
  /** False for a call MCPJam's client refused; null when not known. */
  reachedServer: boolean | null;
}

export interface PlatformToolErrorGroup {
  client: PlatformToolErrorClient;
  /** The server id, or null when no server could be named. */
  server: string | null;
  /** Saved project server name, else MCP serverInfo.name, else raw server id. */
  serverName?: string | null;
  tool: string;
  stoppedAt: PlatformToolErrorStoppedAt;
  cause: PlatformToolErrorCause;
  basis: PlatformToolErrorBasis;
  calls: number;
  sessions: number;
  /** Calls after which the same session called the same tool successfully. */
  recovered: number;
  arguments: PlatformToolErrorArgument[];
  example: PlatformToolErrorExample;
}

export interface PlatformToolErrorCoverage {
  /** Sessions the run planned, when known. */
  sessionsTotal: number | null;
  /** Sessions this response read, the unreadable ones included. */
  sessionsRead: number;
  /** Sessions whose trace could not be read. */
  sessionsUnreadable: number;
  /** Failed calls in the groups. */
  failedCalls: number;
  /** Calls to a tool no server has, which join no group. */
  unknownToolCalls: number;
  /** True when no sessions remain after this response. */
  complete: boolean;
}

export interface PlatformToolErrors {
  run: { kind: "swarm" | "eval"; id: string };
  /** Most calls first, at most 200. */
  groups: PlatformToolErrorGroup[];
  /** Groups past the 200 returned. */
  groupsOmitted: number;
  coverage: PlatformToolErrorCoverage;
  nextCursor?: string;
}

/** `/projects/{p}/tool-errors`. */
export const toolErrorsPath = (projectId: string) =>
  `/projects/${encodeURIComponent(projectId)}/tool-errors`;

const groupKey = (group: PlatformToolErrorGroup) =>
  JSON.stringify([
    group.client.id,
    group.client.model,
    group.client.harness,
    group.server,
    group.tool,
    group.stoppedAt,
    group.cause,
  ]);

/** Pages of one run added together; see {@link mergeToolErrorPages}. */
export interface MergedPlatformToolErrors extends PlatformToolErrors {
  /**
   * False when the counts may be lower bounds: a page left groups out past its
   * 200 (`groupsOmitted`), and a group it left out can appear on another page
   * without that page's calls.
   */
  countsExact: boolean;
}

/**
 * Pages of one run added together. Groups with the same client (id, model and
 * harness), server, tool, `stoppedAt` and cause add their `calls`, `sessions`
 * and `recovered`, keep the first example and gain the argument paths they
 * lack. A session is on one page only, so the sums are exact unless a page of
 * several left groups out (`countsExact` is then false and every count is a
 * lower bound). Coverage counts add; `complete` and `nextCursor` come from the
 * last page.
 */
export function mergeToolErrorPages(
  pages: readonly PlatformToolErrors[]
): MergedPlatformToolErrors {
  if (pages.length === 0) {
    throw new Error("mergeToolErrorPages needs at least one page.");
  }
  const byKey = new Map<string, PlatformToolErrorGroup>();
  let groupsOmitted = 0;
  const coverage = { ...pages[0].coverage };
  pages.forEach((page, index) => {
    groupsOmitted += page.groupsOmitted;
    if (index > 0) {
      coverage.sessionsRead += page.coverage.sessionsRead;
      coverage.sessionsUnreadable += page.coverage.sessionsUnreadable;
      coverage.failedCalls += page.coverage.failedCalls;
      coverage.unknownToolCalls += page.coverage.unknownToolCalls;
    }
    for (const group of page.groups) {
      const key = groupKey(group);
      const merged = byKey.get(key);
      if (!merged) {
        byKey.set(key, { ...group, arguments: [...group.arguments] });
        continue;
      }
      merged.calls += group.calls;
      merged.sessions += group.sessions;
      merged.recovered += group.recovered;
      if (!merged.serverName && group.serverName) {
        merged.serverName = group.serverName;
      }
      for (const argument of group.arguments) {
        if (!merged.arguments.some(({ path }) => path === argument.path)) {
          merged.arguments.push(argument);
        }
      }
    }
  });
  const last = pages[pages.length - 1];
  coverage.complete = last.coverage.complete;
  return {
    run: pages[0].run,
    groups: [...byKey.values()].sort((a, b) => b.calls - a.calls),
    groupsOmitted,
    countsExact:
      pages.length === 1 || pages.every((page) => page.groupsOmitted === 0),
    coverage,
    ...(last.nextCursor !== undefined ? { nextCursor: last.nextCursor } : {}),
  };
}
