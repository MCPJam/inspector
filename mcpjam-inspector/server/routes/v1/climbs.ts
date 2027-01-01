/**
 * Public `/api/v1` climbs: start one from a finished eval run, read, list and
 * stop it, and register a round whose eval run has been started. The backend
 * holds the flag, the membership checks and the rule that keeps or reverts a
 * round. A climb of another project is not found here, whatever the path says.
 */
import { Hono, type Context } from "hono";
import { z } from "zod";
import { ErrorCode, WebRouteError, parseWithSchema } from "../web/errors.js";
import { readJsonObjectBody } from "./adapter.js";
import { requireProjectIdArg } from "./convex-id-param.js";
import { v1Resource } from "./envelope.js";
import {
  gatedReadError,
  gatedWriteError,
  publicDoc,
} from "./gated-feature-errors.js";
import {
  listClimbs,
  readClimb,
  startClimb,
  stopClimb,
  submitRound,
} from "./climb-io.js";
import { readClimbChanges } from "./climb-changes.js";
import { reportRouteFailure } from "../../utils/route-error-report.js";

const climbs = new Hono();

const text = z.string().trim().min(1);
const startBody = z.strictObject({
  objective: z.enum(["pass_rate", "tokens"]).optional(),
  findingId: text.optional(),
  runId: text,
  serverId: text,
  targets: z
    .array(
      z.strictObject({
        kind: z.enum(["pass_rate", "goal", "finding", "tokens", "tool_calls"]),
        findingId: text.optional(),
      }),
    )
    .optional(),
});
const roundBody = z.strictObject({
  mockServerId: text,
  mockVersion: z.number().int().min(1),
  runId: text,
  kind: z.enum(["baseline", "change"]),
  aimKey: text.optional(),
  summary: z.string().trim().min(1).max(500),
});

const changesQuery = z.object({
  round: z.coerce.number().int().min(0).optional(),
});
const readQuery = z.object({ mock: text.optional() });

function projectIdOf(c: Context): string {
  const projectId = c.req.param("projectId") ?? "";
  requireProjectIdArg(projectId, "v1.climbs");
  return projectId;
}

/** The climb the path names, or a 404 when it is another project's. */
async function climbOf(c: Context, projectId: string, mockId?: string, includeReference = false) {
  let read;
  try {
    read = await readClimb(c, c.req.param("climbId") ?? "", mockId, includeReference ? projectId : undefined);
  } catch (error) {
    throw gatedReadError(error, "Climb", "v1.climbs");
  }
  if (read.climb.projectId !== projectId)
    throw new WebRouteError(404, ErrorCode.NOT_FOUND, "Climb not found");
  return read;
}

// POST /v1/projects/:projectId/climbs
climbs.post("/projects/:projectId/climbs", async (c) => {
  const projectId = projectIdOf(c);
  const body = parseWithSchema(startBody, await readJsonObjectBody(c));
  try {
    const id = await startClimb(c, {
      baselineRunId: body.runId,
      projectId,
      serverId: body.serverId,
      targets: body.targets,
      objective: body.objective,
      findingId: body.findingId,
    });
    return v1Resource(
      c,
      { id: String(id), ...(await startedRunContext(c, String(id))) },
      201,
    );
  } catch (error) {
    throw gatedWriteError(error, "Climb");
  }
});

/**
 * The client and models a climb just started will run every round with, so
 * `climbs start` can warn when that client sends every tool. The climb has
 * started either way: a failed read leaves this out rather than failing.
 */
async function startedRunContext(c: Context, climbId: string) {
  try {
    const { runContext } = (await readClimb(c, climbId)).climb;
    return runContext ? { runContext } : {};
  } catch (error) {
    reportRouteFailure("[v1.climbs] couldn't read a started climb's run context", error, {
      source: "v1.climbs.startedRunContext",
      hop: "mcpjam_internal",
      context: { climbId },
    });
    return {};
  }
}

// GET /v1/projects/:projectId/climbs
climbs.get("/projects/:projectId/climbs", async (c) => {
  const projectId = projectIdOf(c);
  try {
    const { climbs, previewTargets } = await listClimbs(c, projectId);
    return v1Resource(c, {
      climbs: climbs.map(publicDoc),
      ...(previewTargets.length && { previewTargets }),
    });
  } catch (error) {
    throw gatedReadError(error, "Climb", "v1.climbs");
  }
});

// GET /v1/projects/:projectId/climbs/:climbId?mock=<mockId>
climbs.get("/projects/:projectId/climbs/:climbId", async (c) => {
  const { mock } = parseWithSchema(readQuery, { mock: c.req.query("mock") });
  // Older clients launch an ordinary, billable run after this read.
  // Refusing at registration would leave that run in suite history.
  if (mock && c.req.query("launchVersion") !== "1") {
    throw new WebRouteError(
      422,
      ErrorCode.FEATURE_NOT_SUPPORTED,
      "Upgrade your MCPJam client to check a mock or start a round. Omit the mock to read climb history.",
    );
  }
  const read = await climbOf(c, projectIdOf(c), mock, true);
  return v1Resource(c, {
    ...read,
    climb: publicDoc(read.climb),
    rounds: read.rounds.map(publicRound),
  });
});

// GET /v1/projects/:projectId/climbs/:climbId/changes
// The hand-over, or with ?round= what that round changed on the mock.
climbs.get("/projects/:projectId/climbs/:climbId/changes", async (c) => {
  const projectId = projectIdOf(c);
  const { round } = parseWithSchema(changesQuery, c.req.query());
  const read = await climbOf(c, projectId);
  try {
    return v1Resource(c, await readClimbChanges(c, projectId, read, round));
  } catch (error) {
    if (error instanceof WebRouteError) throw error;
    throw gatedReadError(error, "Climb", "v1.climbs");
  }
});

// Only the comparison result belongs in a read. Keep the launch plan internal.
const publicRound = ({
  pollAttempts: _polls,
  measurementPlan: _plan,
  ...round
}: Record<string, unknown>) => publicDoc(round);

// POST /v1/projects/:projectId/climbs/:climbId/stop
climbs.post("/projects/:projectId/climbs/:climbId/stop", async (c) => {
  const { climb } = await climbOf(c, projectIdOf(c));
  try {
    await stopClimb(c, String(climb._id));
  } catch (error) {
    throw gatedWriteError(error, "Climb");
  }
  return v1Resource(c, { stopped: true });
});

// POST /v1/projects/:projectId/climbs/:climbId/rounds
climbs.post("/projects/:projectId/climbs/:climbId/rounds", async (c) => {
  const projectId = projectIdOf(c);
  const body = parseWithSchema(roundBody, await readJsonObjectBody(c));
  const { climb } = await climbOf(c, projectId);
  try {
    const round = await submitRound(c, { climbId: String(climb._id), ...body });
    return v1Resource(c, { number: round.number }, 201);
  } catch (error) {
    throw gatedWriteError(error, "Climb round");
  }
});

export default climbs;
