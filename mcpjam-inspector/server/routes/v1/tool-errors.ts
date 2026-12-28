/**
 * Public v1 read of a run's tool errors:
 *
 *   GET /projects/:projectId/tool-errors?swarmRunId|evalRunId&cursor&sessionLimit
 *     `toolErrors:getToolErrors`: the failed tool calls of one swarm run or
 *     eval run, grouped by client, server, tool, where the call stopped and
 *     its cause. One response reads up to `sessionLimit` sessions (default
 *     200) or 20 seconds; `nextCursor` is present while sessions remain.
 *
 * The project is checked first (`projects:getProjectCapabilities`), so the
 * action's refusals and failures are told apart: production redacts both to
 * "Server Error", and a 20-second read that broke must not answer 404. The
 * action checks access again. Each backend function name is spelled out here
 * because the agent parity scan reads route files.
 *
 * Guest-DENIED by default: no GUEST_ALLOWED_V1_RULES entry matches this.
 */
import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";
import { createConvexClient } from "./convex-client.js";
import { convexErrorData } from "./convex-errors.js";
import { translateConvexReadError } from "./convex-read-errors.js";
import { requireProjectIdArg } from "./convex-id-param.js";
import { v1Resource } from "./envelope.js";
import { ErrorCode, WebRouteError, parseWithSchema } from "../web/errors.js";
import {
  getConvexBearerForRequest,
  getDelegatedOrganizationId,
} from "../../utils/v1-convex-token.js";

const SCOPE = "v1.tool-errors";
const NOT_FOUND = "Run not found";

const toolErrors = new Hono();

const toolErrorsQuery = z
  .object({
    swarmRunId: z.string().trim().min(1).optional(),
    evalRunId: z.string().trim().min(1).optional(),
    cursor: z.string().optional(),
    sessionLimit: z.coerce.number().int().min(1).max(200).optional(),
  })
  .refine(
    (query) =>
      (query.swarmRunId === undefined) !== (query.evalRunId === undefined),
    {
      message:
        "Name exactly one run: swarmRunId for a swarm run, or evalRunId for an eval run.",
    },
  );

type ArgumentRow = {
  path: string;
  advertisedJson?: string;
  advertisedTruncated?: true;
};
type GroupRow = { arguments: ArgumentRow[] } & Record<string, unknown>;
type ToolErrorsRow = { groups: GroupRow[] } & Record<string, unknown>;

/** The backend returns each schema fragment as JSON text; the API, as JSON. */
function toArgumentDto({
  path,
  advertisedJson,
  advertisedTruncated,
}: ArgumentRow) {
  let advertised: unknown;
  try {
    advertised =
      advertisedJson === undefined ? undefined : JSON.parse(advertisedJson);
  } catch {
    advertised = undefined;
  }
  return {
    path,
    ...(advertised !== undefined ? { advertised } : {}),
    ...(advertisedTruncated ? { advertisedTruncated } : {}),
  };
}

export function toToolErrorsDto(row: ToolErrorsRow) {
  return {
    ...row,
    groups: row.groups.map((group) => ({
      ...group,
      arguments: group.arguments.map(toArgumentDto),
    })),
  };
}

/** The project in the path: one the caller is a member of, in the key's organization. */
async function checkProject(c: Context, projectId: string) {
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
  return client;
}

/** The action's refusals of a cursor or limit it did not accept. */
const CALLER_CODES = new Set(["INVALID_CURSOR", "INVALID_ARGUMENT"]);

const CURSOR_FIX =
  "cursor: Send the nextCursor of the page before, unchanged, or leave it out to start again.";

// GET /v1/projects/:projectId/tool-errors
toolErrors.get("/projects/:projectId/tool-errors", async (c) => {
  const projectId = requireProjectIdArg(c.req.param("projectId"), SCOPE);
  const query = parseWithSchema(toolErrorsQuery, c.req.query());
  // An empty cursor is no page's nextCursor; read as absent it would restart
  // the run at page 1 and repeat sessions the caller already counted.
  if (query.cursor === "") {
    throw new WebRouteError(400, ErrorCode.VALIDATION_ERROR, CURSOR_FIX, {
      code: "INVALID_CURSOR",
    });
  }
  const client = await checkProject(c, projectId);

  let row: ToolErrorsRow | null;
  try {
    row = (await client.action(
      "toolErrors:getToolErrors" as never,
      {
        projectId,
        ...(query.swarmRunId !== undefined
          ? { swarmRunId: query.swarmRunId }
          : {}),
        ...(query.evalRunId !== undefined
          ? { evalRunId: query.evalRunId }
          : {}),
        ...(query.cursor !== undefined ? { cursor: query.cursor } : {}),
        ...(query.sessionLimit !== undefined
          ? { sessionLimit: query.sessionLimit }
          : {}),
      } as never,
    )) as ToolErrorsRow | null;
  } catch (error) {
    const data = convexErrorData(error);
    if (typeof data?.code === "string" && CALLER_CODES.has(data.code)) {
      throw new WebRouteError(
        400,
        ErrorCode.VALIDATION_ERROR,
        typeof data.message === "string" && data.message.trim()
          ? data.message
          : data.code === "INVALID_CURSOR"
            ? CURSOR_FIX
            : "sessionLimit: Send a whole number from 1 to 200, or leave it out to read 200 sessions.",
        { code: data.code },
      );
    }
    throw translateConvexReadError(error, {
      scope: SCOPE,
      notFoundMessage: NOT_FOUND,
    });
  }
  if (!row) {
    throw new WebRouteError(404, ErrorCode.NOT_FOUND, NOT_FOUND);
  }
  return v1Resource(c, toToolErrorsDto(row));
});

export default toolErrors;
