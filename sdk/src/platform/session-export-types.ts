/**
 * Session export shapes: one file of full transcripts for a swarm run, an
 * eval run or a list of sessions, built in the background and downloaded in
 * parts.
 *
 * Each line of a part is one session as JSON: `formatVersion`, the session's
 * own fields, where it came from (`source`), its messages as OpenTelemetry
 * GenAI messages, and a `toolCalls` index. A tool result is kept whole, with
 * `isError` as a field of the result. Lines never span parts, so the parts
 * concatenated in `index` order are one JSON Lines file.
 */

/** What an export holds, as the request named it. */
export type PlatformSessionExportSelection =
  | { kind: "swarmRun"; swarmRunId: string }
  | { kind: "evalRun"; evalRunId: string }
  | { kind: "sessions"; sessionIds: string[] };

/** A session the export left out, and why. */
export interface PlatformSessionExportSkip {
  sessionId?: string;
  /** Set instead of `sessionId` for an eval iteration that has no session. */
  iterationId?: string;
  reason:
    | "transcript_unavailable"
    | "no_session"
    | "session_too_large"
    /** A private Playground chat, kept out of a destination export. */
    | "private_session";
}

/** One part of the file. */
export interface PlatformSessionExportPart {
  /** Position from 0: concatenate parts in this order. */
  index: number;
  /**
   * A signed link that needs no credentials, or null when this part cannot be
   * served. Anyone holding it can read the part until `expiresAt`.
   */
  url: string | null;
  bytes: number;
  sessionCount: number;
  /** Epoch ms. Read the export again for fresh links. */
  expiresAt: number;
}

/** A part written to an export destination, at `objectKey` in its bucket. */
export interface PlatformSessionExportObjectPart {
  index: number;
  objectKey?: string;
  bytes: number;
  sessionCount: number;
}

export interface PlatformSessionExportError {
  code: string;
  message: string;
}

/**
 * An export and its progress. Private to the person who requested it, and
 * deleted 24 hours after it finishes.
 */
export interface PlatformSessionExport {
  exportId: string;
  /** Poll while `running`; `ready` carries `parts`. */
  status: "running" | "ready" | "failed";
  selection: PlatformSessionExportSelection;
  /** Sessions selected; null until a run's sessions are counted. */
  sessionCount: number | null;
  exportedCount: number;
  /** All skipped sessions; `skipped` lists the first 500. */
  skippedCount: number;
  skipped: PlatformSessionExportSkip[];
  totalBytes: number;
  /** Present only when `status` is `ready`. */
  parts?: Array<PlatformSessionExportPart | PlatformSessionExportObjectPart>;
  /** Set when the export is written to an export destination. */
  destinationId?: string;
  /** The destination export's manifest object; null until it is ready. */
  manifestKey?: string | null;
  error: PlatformSessionExportError | null;
  createdAt: number;
  readyAt: number | null;
  /** When the export is deleted, epoch ms; null while it builds. */
  expiresAt: number | null;
}

/** The request route's answer: the export, and whether it was reused. */
export interface PlatformSessionExportRequested extends PlatformSessionExport {
  /** True when this is your earlier export of the same selection. */
  reused: boolean;
}

/** The base path of a project's session exports. */
export function sessionExportsPath(
  projectId: string,
  exportId?: string
): string {
  const base = `/projects/${encodeURIComponent(projectId)}/session-exports`;
  return exportId === undefined
    ? base
    : `${base}/${encodeURIComponent(exportId)}`;
}
