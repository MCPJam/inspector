/**
 * Public v1 SESSION EXPORTS: the full, uncut transcripts of a swarm run, an
 * eval run or listed sessions, as JSON Lines files the caller downloads.
 *
 * Two routes over the backend's `sessionExports` pair. The POST asks for an
 * export, or gets back the caller's earlier one of the same selection
 * (`reused`), and the GET reads it. Both can wait up to 25 seconds for the
 * export to finish, so a small swarm run is one call: 202 while it is still
 * running, 200 once it is ready or failed. Every read of a ready export mints
 * fresh signed part links that work without credentials for an hour or so.
 * An export requested with `destinationId` is written into that organization
 * bucket instead, and its reads list object keys and a manifest key, no links.
 *
 * An export is private to its requester: someone else's export answers the
 * same 404 as one that never existed. Guests are denied by default (no
 * GUEST_ALLOWED_V1_RULES entry).
 */
import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";
import type { ConvexHttpClient } from "convex/browser";
import { createConvexClient } from "./convex-client.js";
import { ErrorCode, WebRouteError, parseWithSchema } from "../web/errors.js";
import {
  getConvexBearerForRequest,
  getDelegatedOrganizationId,
} from "../../utils/v1-convex-token.js";
import { v1Resource } from "./envelope.js";
import { readJsonObjectBody } from "./adapter.js";
import { convexErrorData, translateConvexWriteError } from "./convex-errors.js";
import { translateConvexReadError } from "./convex-read-errors.js";
import { requireProjectIdArg } from "./convex-id-param.js";

const sessionExports = new Hono();

const SCOPE = "v1.session-exports";
const MAX_WAIT_SECONDS = 25;
const POLL_INTERVAL_MS = 1_000;
const WAIT_SECONDS_MESSAGE = `Use a whole number of seconds from 0 to ${MAX_WAIT_SECONDS}.`;
const SESSION_IDS_MESSAGE =
  "List between 1 and 500 session ids. For more, export a swarm run or an eval run.";

// ── Convex row shape (hand-mirrored from `sessionExports:get`) ──────────────

type LinkPart = {
  index: number;
  url: string | null;
  bytes: number;
  sessionCount: number;
  expiresAt: number;
};
type ObjectPart = {
  index: number;
  objectKey?: string;
  bytes: number;
  sessionCount: number;
};

type SessionExportRow = {
  exportId: string;
  status: "running" | "ready" | "failed";
  selection:
    | { kind: "swarmRun"; swarmRunId: string }
    | { kind: "evalRun"; evalRunId: string }
    | { kind: "sessions"; sessionIds: string[] };
  sessionCount: number | null;
  exportedCount: number;
  skippedCount: number;
  skipped: Array<{ sessionId?: string; iterationId?: string; reason: string }>;
  totalBytes: number;
  /** Links, or object keys for an export written to a destination. */
  parts?: Array<LinkPart | ObjectPart>;
  destinationId?: string;
  manifestKey?: string | null;
  error: { code: string; message: string } | null;
  createdAt: number;
  readyAt: number | null;
  expiresAt: number | null;
};

/**
 * Copied field by field rather than passed through, so a field the backend
 * gains later is published only when someone decides to. The two lists that
 * can run to 500 entries go last, so a reader that keeps only the start of
 * the JSON (the MCP text rendering does) still gets the status and links.
 */
function toSessionExportDto(row: SessionExportRow, reused?: boolean) {
  const { selection } = row;
  return {
    exportId: row.exportId,
    status: row.status,
    ...(reused === undefined ? {} : { reused }),
    ...(row.destinationId === undefined
      ? {}
      : {
          destinationId: row.destinationId,
          manifestKey: row.manifestKey ?? null,
        }),
    sessionCount: row.sessionCount,
    exportedCount: row.exportedCount,
    skippedCount: row.skippedCount,
    totalBytes: row.totalBytes,
    ...(row.parts ? { parts: row.parts.map(toPartDto) } : {}),
    error: row.error
      ? { code: row.error.code, message: row.error.message }
      : null,
    createdAt: row.createdAt,
    readyAt: row.readyAt,
    expiresAt: row.expiresAt,
    selection:
      selection.kind === "swarmRun"
        ? { kind: selection.kind, swarmRunId: selection.swarmRunId }
        : selection.kind === "evalRun"
          ? { kind: selection.kind, evalRunId: selection.evalRunId }
          : { kind: selection.kind, sessionIds: selection.sessionIds },
    skipped: row.skipped.map((skip) => ({
      ...(skip.sessionId !== undefined ? { sessionId: skip.sessionId } : {}),
      ...(skip.iterationId !== undefined
        ? { iterationId: skip.iterationId }
        : {}),
      reason: skip.reason,
    })),
  };
}

/** A link part, or an object part with no link: a destination's bucket holds it. */
function toPartDto(part: LinkPart | ObjectPart) {
  const { index, bytes, sessionCount } = part;
  if ("url" in part) {
    return {
      index,
      url: part.url,
      bytes,
      sessionCount,
      expiresAt: part.expiresAt,
    };
  }
  return {
    index,
    ...(part.objectKey !== undefined ? { objectKey: part.objectKey } : {}),
    bytes,
    sessionCount,
  };
}

// ── Refusals ────────────────────────────────────────────────────────────────

/**
 * A refusal from either mutation. The shared translator maps the codes, but
 * it answers NOT_FOUND in its own words and drops what a CONFLICT carries, so
 * those two are read here first: the backend's message says what was not
 * found, `sessionIds` lists the listed ids it could not find (missing and
 * hidden alike), and `reason: "run_not_finished"` tells a caller to wait for
 * the run rather than retry. `rate_limited` goes through the shared
 * translator, which answers 429 with `Retry-After`.
 */
function exportRefusal(error: unknown): WebRouteError {
  const data = convexErrorData(error) as Record<string, unknown> | null;
  const message =
    typeof data?.message === "string" && data.message.trim()
      ? data.message
      : undefined;
  if (data?.code === "NOT_FOUND") {
    const sessionIds = Array.isArray(data.sessionIds)
      ? data.sessionIds.filter((id): id is string => typeof id === "string")
      : [];
    return new WebRouteError(
      404,
      ErrorCode.NOT_FOUND,
      message ?? "Not found",
      sessionIds.length > 0 ? { sessionIds } : undefined,
    );
  }
  if (data?.code === "CONFLICT" && message) {
    return new WebRouteError(
      409,
      ErrorCode.CONFLICT,
      message,
      typeof data.reason === "string" ? { reason: data.reason } : undefined,
    );
  }
  return translateConvexWriteError(error, { resource: "Session export" });
}

// ── Preflight and polling ───────────────────────────────────────────────────

/**
 * The project in the path, checked before anything is asked of it: one the
 * caller is a member of and, for an organization-scoped API key, one in the
 * key's organization. Both mutations check access again themselves.
 */
async function projectScope(
  c: Context,
): Promise<{ client: ConvexHttpClient; projectId: string }> {
  const projectId = requireProjectIdArg(c.req.param("projectId"), SCOPE);
  const client = createConvexClient(await getConvexBearerForRequest(c));
  let row: { organizationId?: string | null } | null;
  try {
    row = (await client.query(
      "projects:getProjectCapabilities" as never,
      { projectId } as never,
    )) as { organizationId?: string | null } | null;
  } catch (error) {
    throw translateConvexReadError(error, {
      scope: SCOPE,
      notFoundMessage: "Project not found",
      redactedIsRefusal: true,
    });
  }
  const confinedTo = getDelegatedOrganizationId(c);
  if (!row || (confinedTo !== undefined && row.organizationId !== confinedTo)) {
    throw new WebRouteError(404, ErrorCode.NOT_FOUND, "Project not found");
  }
  return { client, projectId };
}

async function readExport(
  client: ConvexHttpClient,
  projectId: string,
  exportId: string,
): Promise<SessionExportRow> {
  try {
    return (await client.mutation(
      "sessionExports:get" as never,
      { projectId, exportId } as never,
    )) as SessionExportRow;
  } catch (error) {
    throw exportRefusal(error);
  }
}

/**
 * Read the export about once a second until it stops running, the caller
 * hangs up, or `waitSeconds` pass. A ready export is read exactly once, since
 * each read of one mints and audits a new set of links.
 */
async function waitForExport(
  c: Context,
  client: ConvexHttpClient,
  projectId: string,
  exportId: string,
  waitSeconds: number,
): Promise<SessionExportRow> {
  const waitUntil = Date.now() + waitSeconds * 1_000;
  for (;;) {
    const row = await readExport(client, projectId, exportId);
    if (
      row.status !== "running" ||
      c.req.raw.signal.aborted ||
      Date.now() + POLL_INTERVAL_MS > waitUntil
    ) {
      return row;
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
}

function statusOf(row: SessionExportRow): 200 | 202 {
  return row.status === "running" ? 202 : 200;
}

// ── Routes ──────────────────────────────────────────────────────────────────

const waitSecondsSchema = z
  .number(WAIT_SECONDS_MESSAGE)
  .int(WAIT_SECONDS_MESSAGE)
  .min(0, WAIT_SECONDS_MESSAGE)
  .max(MAX_WAIT_SECONDS, WAIT_SECONDS_MESSAGE);

const requestSchema = z
  .strictObject({
    swarmRunId: z.string().trim().min(1).optional(),
    evalRunId: z.string().trim().min(1).optional(),
    sessionIds: z
      .array(z.string().trim().min(1))
      .min(1, SESSION_IDS_MESSAGE)
      .max(500, SESSION_IDS_MESSAGE)
      .optional(),
    destinationId: z.string().trim().min(1).optional(),
    waitSeconds: waitSecondsSchema.optional(),
  })
  .refine(
    (body) =>
      [body.swarmRunId, body.evalRunId, body.sessionIds].filter(
        (value) => value !== undefined,
      ).length === 1,
    { message: "Name exactly one of swarmRunId, evalRunId or sessionIds." },
  );

// POST /v1/projects/:projectId/session-exports
sessionExports.post("/projects/:projectId/session-exports", async (c) => {
  const { waitSeconds = 0, ...selection } = parseWithSchema(
    requestSchema,
    await readJsonObjectBody(c),
  );
  const { client, projectId } = await projectScope(c);
  let requested: { exportId: string; reused: boolean };
  try {
    requested = (await client.mutation(
      "sessionExports:request" as never,
      { projectId, ...selection } as never,
    )) as { exportId: string; reused: boolean };
  } catch (error) {
    throw exportRefusal(error);
  }
  const row = await waitForExport(
    c,
    client,
    projectId,
    requested.exportId,
    waitSeconds,
  );
  return v1Resource(
    c,
    toSessionExportDto(row, requested.reused),
    statusOf(row),
  );
});

// GET /v1/projects/:projectId/session-exports/:exportId?waitSeconds=
sessionExports.get(
  "/projects/:projectId/session-exports/:exportId",
  async (c) => {
    const raw = c.req.query("waitSeconds") ?? "0";
    const waitSeconds = Number(raw);
    if (!/^\d{1,2}$/.test(raw) || waitSeconds > MAX_WAIT_SECONDS) {
      throw new WebRouteError(
        400,
        ErrorCode.VALIDATION_ERROR,
        `waitSeconds: ${WAIT_SECONDS_MESSAGE}`,
      );
    }
    const { client, projectId } = await projectScope(c);
    const row = await waitForExport(
      c,
      client,
      projectId,
      c.req.param("exportId"),
      waitSeconds,
    );
    return v1Resource(c, toSessionExportDto(row), statusOf(row));
  },
);

export default sessionExports;
