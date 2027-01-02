/**
 * Public v1 goal surface — the API for what the product calls **Swarms**.
 *
 * NAMING. "Swarm" is not a resource noun here. A swarm is a *container* users
 * author in the UI; what actually executes is a GOAL (a persona pursuing a
 * task against one or more environments) and what it produces is a GOAL
 * RUN. Those are the nouns the API exposes, so a caller who has never seen
 * the UI can read the routes and know what they do. "Swarms" survives in help
 * text as the product name it is.
 *
 * The naming trap this avoids is real and lives one repo over: `kind:"swarm"`,
 * `swarm_grant`, and `swarmId: v.id('scenarios')` in the backend all refer to
 * scenario GUEST EXECUTION — the user-testing product — and have nothing to do
 * with the Swarms product. A public `/swarms` route would have inherited that
 * ambiguity permanently.
 *
 * `swarmRunGroupId` — the id linking sibling runs of one co-launched batch —
 * is exposed as `swarmRunId`, which says what it is rather than what table it
 * came from.
 *
 * TWO SURFACES, ONE SET OF HANDLERS. `/goals` and `/goal-runs` are the public
 * paths. `/journeys` and `/journey-runs` are the pre-rename paths, kept
 * working for callers holding references to them: same handler, same
 * authorization, but their responses keep the old field spellings
 * (`journeyId`, `sessionsPerTarget`, `waveId`) and carry `Deprecation: true`.
 * Deleted at GA. `Surface` below is what tells the two apart; nothing else in
 * this file branches on the caller's path.
 *
 * These routes are thin proxies over the same Convex `journeys:*` /
 * `journeyRuns:*` functions the hosted UI calls, with the request's Convex
 * bearer, following `./environments.ts`. Reads require project membership,
 * enforced inside Convex. The Convex names are storage's and do not move.
 *
 * AUTHORING (`POST`/`PATCH`/`DELETE` on goals) lives here alongside the
 * launch it feeds. Before it existed the API could run a goal and read its
 * results but could not make one, so the loop an agent needs — author, run,
 * read — was open at the start. Personas, the other half of authoring, are in
 * `./personas.ts`; swarm containers in `./swarms.ts`.
 *
 * CROSS-PROJECT SCOPING is enforced HERE, not by Convex, and that is the one
 * thing to be careful about when extending this file. `journeyRuns:listJourneyRuns`
 * takes a `journeyRefId` alone and `journeyRuns:getJourneyRun` takes a `runId`
 * alone — both check membership, neither checks that the resource is in the
 * project named in the path. Without the preflights below, `GET
 * /projects/A/goals/{a-goal-in-B}/runs` would happily serve project B's
 * runs to a caller who is a member of both. Every route here that takes a
 * resource id resolves it and asserts the project matches, then 404s — never
 * 403, so the route is not an existence oracle for a project the caller cannot
 * see.
 *
 * Reads are deliberately open: an empty list leaks nothing. Writes refuse
 * anonymous guests server-side.
 */
import {
  MAX_SWARM_ENVIRONMENTS,
  MAX_SWARM_ITERATIONS,
  MAX_SWARM_MAX_TURNS,
  MIN_SWARM_ENVIRONMENTS,
  MIN_SWARM_ITERATIONS,
  MIN_SWARM_MAX_TURNS,
  SWARM_ENVIRONMENTS_RANGE_ERROR,
  SWARM_MAX_TURNS_RANGE_ERROR,
  swarmIterationsRangeError,
  type SwarmSessionVerdict,
  type JourneyRunVerdictSummary,
  type SwarmReport,
} from "@mcpjam/sdk/contract";
import { Hono } from "hono";
import type { Context } from "hono";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { ConvexHttpClient } from "convex/browser";
import { createConvexClient } from "./convex-client.js";
import { loadInsightsEnvelope } from "./insights-envelope-load.js";
import { ErrorCode, WebRouteError } from "../web/errors.js";
import { getConvexBearerForRequest } from "../../utils/v1-convex-token.js";
import { v1PageJson, v1Resource } from "./envelope.js";
import { translateConvexWriteError } from "./convex-errors.js";
import { translateConvexReadError } from "./convex-read-errors.js";
import { markDeprecated } from "./deprecation.js";
import { launchJourneyRun } from "../../services/sessionSimulation/launch-journey-run.js";
import { getBackgroundRunBearerForRequest } from "../../utils/v1-convex-token.js";
import { resolveXaaIssuer } from "../../services/xaa-mint.js";
import { callerContextFromHono } from "../web/auth.js";
import { HOSTED_MODE } from "../../config.js";
// The two authoring preflights this file's create route needs. Imported rather
// than re-implemented: a second copy of a scope rule is how the two spellings
// drift, which is the failure this whole layer exists to prevent.
import { requirePersonaInProject } from "./personas.js";
import { requireSwarmInProject } from "./swarms.js";
import { requireProjectIdArg } from "./convex-id-param.js";
import { routeParam } from "./route-param.js";
import { toGoalJudgeResultProjection } from "./goal-judge-result-projection.js";
import {
  goalJudgeWriteSchema,
  judgeConfigForWrite,
  judgeOf,
  toGoalJudgeDto,
  type GoalJudgeRowFields,
} from "./goal-judge.js";
import {
  frozenGoalDto,
  goalLineageArgs,
  goalLineageCreateShape,
  goalLineageFields,
  goalLineageUpdateShape,
  type FrozenGoalCriterion,
  type GoalLineage,
} from "./goal-lineage.js";

const goals = new Hono();

/**
 * Which spelling of the surface the request arrived on.
 *
 * The canonical paths answer with `goalId`, `iterations` and `swarmRunId`; the
 * deprecated `/journeys` paths answer with `journeyId`, `sessionsPerTarget`
 * and `waveId`, because a caller parsing for those is exactly who the alias
 * exists for. The authorization, the Convex calls and the scoping preflights
 * are identical — only the wire vocabulary differs.
 */
type Surface = { legacy: boolean };
const CANONICAL: Surface = { legacy: false };
const LEGACY: Surface = { legacy: true };

/** Register one route on both spellings, deprecating the old one. */
function both(
  method: "get" | "post" | "patch" | "delete",
  canonicalPath: string,
  legacyPath: string,
  handler: (c: Context, surface: Surface) => Promise<Response>,
): void {
  goals[method](canonicalPath, (c) => handler(c, CANONICAL));
  goals[method](legacyPath, (c) => {
    markDeprecated(c, `/api/v1${canonicalPath.replace(/:(\w+)/g, "{$1}")}`);
    return handler(c, LEGACY);
  });
}

/** The route parameter the surface addresses a goal by. */
function goalIdParam(c: Context, surface: Surface): string {
  return routeParam(c, surface.legacy ? "journeyId" : "goalId");
}

/** Default page size for the paginated reads. Matches the Convex UI's. */
const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 200;

/**
 * Convex read failures for this surface. The classification lives in
 * `convex-read-errors.ts` so the scenario routes cannot drift from it — the
 * decision between "you cannot see this", "your credential is bad" and "we are
 * broken" is not a thing to maintain twice.
 */
function translateReadError(error: unknown): WebRouteError {
  return translateConvexReadError(error, { scope: "v1.journeys" });
}

/**
 * For the SCOPING reads — the ones that authorize a caller-supplied id
 * (`getJourney`, `getJourneyRun`, the by-project list). Their refusals are
 * plain errors production Convex masks to "Server Error", so without
 * `redactedIsRefusal` a cross-tenant probe answered 502 instead of the 404
 * the scope check exists to guarantee (MJ-021). Reads AFTER one of these keep
 * `translateReadError`: there a redacted error is a genuine incident.
 */
function translatePreflightReadError(error: unknown): WebRouteError {
  return translateConvexReadError(error, {
    scope: "v1.journeys",
    redactedIsRefusal: true,
  });
}

/**
 * `paginationOpts` from the public `cursor` + `limit` query params.
 *
 * Convex's cursor is `null` for the first page (not absent, not `""`), and
 * `numItems` is required. The public contract is the one the rest of `/api/v1`
 * uses: pass the previous response's `nextCursor` back as `cursor`.
 */
function paginationOptsFrom(c: {
  req: { query: (k: string) => string | undefined };
}): { cursor: string | null; numItems: number } {
  const cursor = c.req.query("cursor");
  const rawLimit = Number(c.req.query("limit"));
  const numItems =
    Number.isFinite(rawLimit) && rawLimit > 0
      ? Math.min(Math.floor(rawLimit), MAX_PAGE_SIZE)
      : DEFAULT_PAGE_SIZE;
  return { cursor: cursor && cursor.length > 0 ? cursor : null, numItems };
}

/**
 * Convex `isDone` is authoritative; `continueCursor` is a non-empty string
 * even on the last page, so returning it unconditionally would make a client
 * loop forever fetching empty pages.
 */
function nextCursorFrom(result: {
  isDone: boolean;
  continueCursor: string;
}): string | undefined {
  return result.isDone ? undefined : result.continueCursor || undefined;
}

// ── Convex row shapes (hand-mirrored from convex/journeys.ts + journeyRuns.ts) ──

type GoalRowExtras = GoalJudgeRowFields & GoalLineage;

type JourneyRow = GoalRowExtras & {
  _id: string;
  projectId: string;
  personaRefId: string;
  swarmRefId: string | null;
  name: string;
  goal: string;
  hostIds?: string[];
  serverAttachmentId: string | null;
  environmentIds: string[] | null;
  config:
    | { sessionsPerTarget?: number; maxTurns?: number; setupWrites?: boolean }
    | undefined;
  rubric?: unknown;
  createdAt: number;
  updatedAt: number;
};

type JourneyRunRow = {
  cancelRequested?: boolean;
  cleanupPending?: boolean;
  verdictSummary?: JourneyRunVerdictSummary;
  report?: SwarmReport;
  _id: string;
  projectId: string;
  journeyRefId: string;
  swarmRefId?: string;
  swarmRunGroupId?: string;
  launchKey?: string;
  status: "running" | "completed" | "partial" | "failed" | "rate_limited";
  summary: {
    total: number;
    succeeded: number;
    failed: number;
    rateLimited: number;
  };
  hostSummaries?: Array<{
    hostId: string;
    targetId?: string;
    total: number;
    succeeded: number;
    failed: number;
    rateLimited: number;
  }>;
  error?: string;
  snapshot?: GoalLineage & {
    goal?: string;
    rubric?: FrozenGoalCriterion[];
    hosts?: Array<{
      hostId: string;
      hostName?: string;
      targetId?: string;
      modelId?: string;
    }>;
    personaSnapshot?: { personaId?: string; name?: string; role?: string };
    sessionsPerTarget?: number;
    maxTurns?: number;
    setupWrites?: boolean;
  };
  attempts?: Array<{
    chatSessionId: string | null;
    hostId: string;
    targetId: string | null;
    sessionIdx: number;
    status: string;
    errorCode: string | null;
    errorMessage: string | null;
  }>;
  lastHeartbeatAt?: number;
  createdAt: number;
};

export type JourneySessionRow = {
  criteria?: {
    status: "pending" | "completed" | "failed";
    generation: number;
    criterionIds?: string[];
    results?: {
      criterionId: string;
      passed: boolean;
      status?: "scored" | "error";
    }[];
  };
  verdict?: SwarmSessionVerdict;
  observations?: Array<{
    evaluatorId: string;
    predicateType: string;
    role: "advisory" | "required";
    status: "passed" | "failed" | "pending" | "unavailable";
  }>;
  id: string;
  chatSessionId: string;
  projectId: string;
  hostId?: string;
  personaRefId?: string;
  journeyRunId?: string;
  journeyRefId?: string;
  status?: string;
  readiness?: unknown;
  goalScore?: unknown;
  judges?: unknown;
  startedAt?: number;
  lastActivityAt?: number;
  modelId?: string;
  messageCount?: number;
  /** Stored tool results, from every server and the client's own tools. */
  toolCallCount?: number;
  firstMessagePreview?: string;
  personaLabel?: string;
  synthetic?: boolean;
};

// ── Public DTOs ─────────────────────────────────────────────────────────────

function toGoalDto(row: JourneyRow, surface: Surface) {
  return {
    id: row._id,
    projectId: row.projectId,
    name: row.name,
    goal: row.goal,
    ...(surface.legacy ? {} : goalLineageFields(row)),
    personaId: row.personaRefId,
    // The swarm CONTAINER this goal was authored under, if any. Exposed as
    // an opaque id, not as a nested resource — see the header on why "swarm"
    // is not a noun in this API.
    swarmId: row.swarmRefId,
    environmentIds: row.environmentIds ?? [],
    ...(row.serverAttachmentId !== null
      ? { serverAttachmentId: row.serverAttachmentId }
      : {}),
    [surface.legacy ? "sessionsPerTarget" : "iterations"]:
      row.config?.sessionsPerTarget ?? null,
    maxTurns: row.config?.maxTurns ?? null,
    setupWrites: row.config?.setupWrites ?? false,
    judge: toGoalJudgeDto(row),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toGoalRunDto(row: JourneyRunRow, surface: Surface) {
  return {
    id: row._id,
    projectId: row.projectId,
    [surface.legacy ? "journeyId" : "goalId"]: row.journeyRefId,
    ...(row.verdictSummary ? { verdictSummary: row.verdictSummary } : {}),
    ...(row.report ? { report: row.report } : {}),
    // `swarmRunGroupId` upstream. Renamed because the public meaning is "the
    // batch this run was launched with", and every run of a solo relaunch is
    // a swarm run of one.
    ...(row.swarmRunGroupId !== undefined
      ? { [surface.legacy ? "waveId" : "swarmRunId"]: row.swarmRunGroupId }
      : {}),
    status: row.status,
    // A run that was CANCELED is `failed` with this marker — the backend
    // deliberately did not add a status literal for it (see
    // `journeyRuns.CANCELED_RUN_ERROR`). Surfaced as a first-class boolean so
    // a client does not have to know that, and does not render a deliberate
    // stop as a failure.
    canceled: row.error === "canceled",
    cancelRequested: row.cancelRequested ?? row.error === "canceled",
    cleanupPending: row.cleanupPending ?? false,
    // Likewise for the stale-runner sweep: the run did not fail on its merits,
    // its runner went silent.
    stale: row.error === "stale_runner",
    ...(row.error !== undefined ? { error: row.error } : {}),
    summary: row.summary,
    targets: (row.snapshot?.hosts ?? []).map((h) => ({
      hostId: h.hostId,
      ...(h.hostName !== undefined ? { hostName: h.hostName } : {}),
      ...(h.targetId !== undefined ? { targetId: h.targetId } : {}),
      ...(h.modelId !== undefined ? { modelId: h.modelId } : {}),
    })),
    ...(row.snapshot?.personaSnapshot
      ? {
          persona: {
            personaId: row.snapshot.personaSnapshot.personaId ?? null,
            name: row.snapshot.personaSnapshot.name ?? null,
            role: row.snapshot.personaSnapshot.role ?? null,
          },
        }
      : {}),
    ...(row.attempts
      ? {
          attempts: row.attempts.map((a) => ({
            chatSessionId: a.chatSessionId,
            hostId: a.hostId,
            targetId: a.targetId,
            sessionIndex: a.sessionIdx,
            status: a.status,
            errorCode: a.errorCode,
            errorMessage: a.errorMessage,
          })),
        }
      : {}),
    ...(row.hostSummaries ? { targetSummaries: row.hostSummaries } : {}),
    createdAt: row.createdAt,
    ...(row.lastHeartbeatAt !== undefined
      ? { lastHeartbeatAt: row.lastHeartbeatAt }
      : {}),
  };
}

export function toGoalSessionDto(
  row: JourneySessionRow,
  surface: Surface,
  outcome?: string | null,
) {
  return {
    /**
     * The `chatSessions` DOCUMENT id — the same value `GET /v1/chat-sessions`
     * calls `id`. A session row carries two identifiers and they are not
     * interchangeable: `chatSessionId` is the runtime's own key for the live
     * conversation, and returning it here would mean two endpoints answering
     * "the id of a chat session" with different strings for the same session.
     * A caller that listed a run's sessions could not then look one of them up.
     */
    id: row.id,
    ...(row.verdict ? { verdict: row.verdict } : {}),
    ...(row.observations ? { observations: row.observations } : {}),
    ...(row.criteria ? { criteria: row.criteria } : {}),
    /**
     * The runtime key, kept but named for what it is. It is what the chat
     * transport and the app's own deep links use, so dropping it would strand
     * anyone who needs to correlate a goal session with a live conversation.
     */
    chatSessionId: row.chatSessionId,
    projectId: row.projectId,
    ...(row.hostId !== undefined ? { hostId: row.hostId } : {}),
    ...(row.journeyRunId !== undefined ? { runId: row.journeyRunId } : {}),
    ...(row.journeyRefId !== undefined
      ? { [surface.legacy ? "journeyId" : "goalId"]: row.journeyRefId }
      : {}),
    ...(row.personaRefId !== undefined ? { personaId: row.personaRefId } : {}),
    ...(row.personaLabel !== undefined
      ? { personaLabel: row.personaLabel }
      : {}),
    /**
     * ARCHIVAL state (`active` | `archived`), not a completion state — a
     * run session stays `active` forever unless someone archives it, so this
     * says nothing about how the conversation went. The per-session verdict
     * is `outcome` below; the run-level verdict is the run's own status.
     */
    status: row.status ?? null,
    /**
     * How this session's ATTEMPT ended, joined from the run row
     * (`succeeded` | `failed` | `rate_limited` | `running` | `pending`), or
     * null when the attempt cannot be matched (historical runs whose attempts
     * predate `chatSessionId` stamping). This is the field a caller should
     * read to rank or judge sessions — `status` above cannot answer it.
     */
    outcome: outcome ?? null,
    readiness: row.readiness ?? null,
    goalScore: row.goalScore ?? null,
    // The session's grade as the platform decides it; `goalScore` above is
    // the judge's stored record. OMITTED when the platform sends none.
    ...toGoalJudgeResultProjection(row.judges),
    messageCount: row.messageCount ?? 0,
    /**
     * Tool results the session stored, from every server and from the
     * client's own tools. Absent on rows that predate the counter.
     */
    ...(row.toolCallCount !== undefined
      ? { toolCallCount: row.toolCallCount }
      : {}),
    ...(row.firstMessagePreview !== undefined
      ? { preview: row.firstMessagePreview }
      : {}),
    ...(row.modelId !== undefined ? { modelId: row.modelId } : {}),
    startedAt: row.startedAt ?? null,
    lastActivityAt: row.lastActivityAt ?? null,
  };
}

/**
 * The launch body, which is entirely OPTIONAL — `POST .../runs` with no body
 * runs the journey as authored, and that is the common case.
 *
 * The idempotency key is deliberately NOT in here: it belongs in the
 * `idempotency-key` header, where the rest of the platform's writes put it, so
 * a retry is a header change rather than a body edit.
 */
// ── Authoring bodies ────────────────────────────────────────────────────────
//
// The public field names are the API's, and the mapper below is where they
// become Convex's: `personaId` → `personaRefId`, `swarmId` → `swarmRefId`, and
// the loose `iterations`/`maxTurns` pair → the nested `config` object.
// Doing the rename HERE rather than exposing the upstream names keeps the two
// vocabularies from leaking into each other — `personaRefId` means nothing to
// someone who has never read the schema.
//
// Each surface takes only its OWN spelling of the per-target count: a body
// carrying `iterations` on `/journeys`, or `sessionsPerTarget` on `/goals`,
// is a caller mixing two vocabularies and is refused by `strictObject`. That
// is deliberate — an alias exists so old code keeps working unchanged, not so
// new field names leak onto it.

/** Cap on assistant turns per session. Same on both surfaces. */
const maxTurnsField = z
  .number()
  .int(SWARM_MAX_TURNS_RANGE_ERROR)
  .min(MIN_SWARM_MAX_TURNS, SWARM_MAX_TURNS_RANGE_ERROR)
  .max(MAX_SWARM_MAX_TURNS, SWARM_MAX_TURNS_RANGE_ERROR);
/**
 * Sessions run against EACH target. Total sessions = targets x this, which
 * is what actually spends — a caller raising this from 1 to 5 on a goal
 * with 4 environments has asked for 20 conversations.
 */
function iterationsFieldFor(field: "iterations" | "sessionsPerTarget") {
  const message = swarmIterationsRangeError(field);
  return z
    .number()
    .int(message)
    .min(MIN_SWARM_ITERATIONS, message)
    .max(MAX_SWARM_ITERATIONS, message);
}
const environmentIdsField = z
  .array(z.string().min(1))
  .min(MIN_SWARM_ENVIRONMENTS, SWARM_ENVIRONMENTS_RANGE_ERROR)
  .max(MAX_SWARM_ENVIRONMENTS, SWARM_ENVIRONMENTS_RANGE_ERROR);

const GOAL_NAME_MAX_CHARS = 120;
const GOAL_TEXT_MAX_CHARS = 1000;
const goalNameField = z
  .string()
  .trim()
  .min(1)
  .max(
    GOAL_NAME_MAX_CHARS,
    `name: must be at most ${GOAL_NAME_MAX_CHARS} characters`,
  );
const goalTextField = z
  .string()
  .trim()
  .min(1)
  .max(
    GOAL_TEXT_MAX_CHARS,
    `goal: must be at most ${GOAL_TEXT_MAX_CHARS} characters`,
  );

function createSchemaFor(surface: Surface) {
  const countField = surface.legacy ? "sessionsPerTarget" : "iterations";
  return z
    .strictObject({
      name: goalNameField.optional(),
      goal: goalTextField,
      personaId: z.string().trim().min(1),
      /** Authoring provenance only — which swarm container this was made in. */
      swarmId: z.string().trim().min(1).optional(),
      /**
       * The environments to fan out across. Non-empty when present, for the same
       * reason it is on launch: `[]` reads as "these, naming none", and the route
       * would silently fall back to something else.
       */
      environmentIds: environmentIdsField.optional(),
      serverAttachmentId: z.string().trim().min(1).optional(),
      hostIds: z.array(z.string().min(1)).optional(),
      [countField]: iterationsFieldFor(countField),
      maxTurns: maxTurnsField,
      setupWrites: z.boolean().optional(),
      /** The goal-completion judge; omitted means the managed defaults. */
      judge: goalJudgeWriteSchema.optional(),
      ...(surface.legacy ? {} : goalLineageCreateShape),
    })
    .refine(
      (value) =>
        (value.environmentIds?.length ?? 0) > 0 ||
        (value.hostIds?.length ?? 0) > 0,
      {
        message:
          "Provide at least one target in environmentIds (or legacy hostIds).",
      },
    );
}

/** The per-target count off a parsed body, whichever surface parsed it. */
function iterationsOf(body: object): number | undefined {
  // Each surface keys the count by its own name, so the parsed type names
  // neither; read whichever is there.
  if ("iterations" in body && typeof body.iterations === "number") {
    return body.iterations;
  }
  if (
    "sessionsPerTarget" in body &&
    typeof body.sessionsPerTarget === "number"
  ) {
    return body.sessionsPerTarget;
  }
  return undefined;
}

const CREATE_SCHEMAS = {
  canonical: createSchemaFor(CANONICAL),
  legacy: createSchemaFor(LEGACY),
};

/**
 * PATCH semantics, and the tri-state is the whole point:
 *   - field absent  → leave it alone
 *   - field present → set it
 *   - field `null`  → CLEAR it
 *
 * `null` is a real value here rather than a rejected one because there is no
 * other way to say "stop fanning this goal out across environments and go
 * back to its host targets". Convex models the same tri-state upstream, so
 * this is a passthrough rather than an invention.
 */
function updateSchemaFor(surface: Surface) {
  const countField = surface.legacy ? "sessionsPerTarget" : "iterations";
  const noun = surface.legacy ? "journey" : "goal";
  return z
    .strictObject({
      name: goalNameField.optional(),
      goal: goalTextField.optional(),
      environmentIds: environmentIdsField.nullable().optional(),
      serverAttachmentId: z
        .union([z.string().trim().min(1), z.null()])
        .optional(),
      hostIds: z.array(z.string().min(1)).optional(),
      [countField]: iterationsFieldFor(countField).optional(),
      maxTurns: maxTurnsField.optional(),
      setupWrites: z.boolean().optional(),
      judge: goalJudgeWriteSchema.nullable().optional(),
      ...(surface.legacy ? {} : goalLineageUpdateShape),
    })
    .refine((value) => Object.keys(value).length > 0, {
      message: `Provide at least one ${noun} field to update.`,
    })
    .refine(
      (value) => {
        const iterations = iterationsOf(value);
        return (
          (iterations === undefined) === (value.maxTurns === undefined) &&
          (value.setupWrites === undefined || iterations !== undefined)
        );
      },
      {
        // Convex takes `config` as one object, so a partial update would have
        // to read-modify-write it — and a concurrent edit between the read and
        // the write would be silently clobbered. Requiring both is a 400 the
        // caller can fix, rather than a lost update they never see.
        message: `${countField} and maxTurns must be updated together; setupWrites requires that pair.`,
      },
    );
}

const UPDATE_SCHEMAS = {
  canonical: updateSchemaFor(CANONICAL),
  legacy: updateSchemaFor(LEGACY),
};

function launchSchemaFor(surface: Surface) {
  const schema = z.object({
    /** Opaque id linking the sibling runs of one co-launched batch. */
    [surface.legacy ? "waveId" : "swarmRunId"]: z
      .string()
      .min(1)
      .max(64)
      .optional(),
    /**
     * Fan the goal out across these project environments instead of its
     * authored targets. Shape-checked here; the backend does the real
     * validation (live, in-project, duplicate-free, capped) inside the launch
     * transaction, because only it can see the project's environments.
     */
    environmentIds: z
      .array(z.string().min(1))
      // NON-EMPTY when present. `[]` is a caller saying "fan out across
      // these", naming none — and the route would have dropped it and
      // launched the goal's AUTHORED targets instead. Silently running
      // something other than what was asked for is bad anywhere; on an
      // operation that spends, it is worse. Omit the field to mean "as
      // authored".
      .min(1, "environmentIds must name at least one environment")
      .optional(),
    /**
     * How many of this run's conversations the caller expects to be sponsored
     * (paid from MCPJam's allowance rather than the organization's credits). A
     * mismatch is a 409 `swarm_funding_changed` before anything is created.
     * Omit to accept whatever split applies.
     */
    expectedSponsored: z.number().int().min(0).optional(),
  });
  // STRICT on the canonical surface: a caller that moved to `/goals/:id/runs`
  // but still sends `waveId` would otherwise have it stripped and get an
  // ungrouped run without a word. The legacy surface keeps its lenient,
  // byte-for-byte contract.
  return surface.legacy ? schema : schema.strict();
}

const LAUNCH_SCHEMAS = {
  canonical: launchSchemaFor(CANONICAL),
  legacy: launchSchemaFor(LEGACY),
};

/**
 * The body if there is one, `undefined` if there is not.
 *
 * A launch with no options is a bodyless POST, and `c.req.json()` throws on an
 * empty payload — which would turn the simplest possible call into a 400.
 */
async function readOptionalJsonBody(c: {
  req: { text: () => Promise<string> };
}): Promise<unknown> {
  const raw = (await c.req.text()).trim();
  if (raw.length === 0) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    throw new WebRouteError(
      400,
      ErrorCode.VALIDATION_ERROR,
      "Request body must be JSON",
    );
  }
}

/**
 * A REQUIRED JSON body, parsed and validated.
 *
 * Distinct from `readOptionalJsonBody` above, which exists because a launch
 * with no options is a bodyless POST. An authoring write with no body is
 * simply malformed.
 */
async function parseJsonBody<T>(
  c: { req: { json: () => Promise<unknown> } },
  schema: z.ZodType<T>,
): Promise<T> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new WebRouteError(
      400,
      ErrorCode.VALIDATION_ERROR,
      "Request body must be JSON",
    );
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new WebRouteError(
      400,
      ErrorCode.VALIDATION_ERROR,
      parsed.error.issues[0]?.message ?? "Invalid request body",
    );
  }
  return parsed.data;
}

// ── Scoping preflights ──────────────────────────────────────────────────────

/**
 * Assert `journeyId` belongs to `projectId`, and return it.
 *
 * `journeys:getJourney` takes BOTH ids and asserts the scope itself, next to
 * the membership check. This used to list the project's journeys and scan for
 * the id — the list-and-scan gateway preflight the v1 README calls out, which
 * costs a full read per request and, worse, puts the scope rule in the gateway
 * where it has to be re-derived for every resource. It belongs in one place,
 * and that place is Convex.
 *
 * Convex answers `null` for a journey in ANOTHER project, identical to one
 * that does not exist — so this 404s without ever being an existence oracle
 * for a project the caller cannot see.
 */
async function requireGoalInProject(
  client: ConvexHttpClient,
  projectId: string,
  goalId: string,
  surface: Surface,
): Promise<JourneyRow> {
  let row: JourneyRow | null;
  try {
    row = (await client.query(
      "journeys:getJourney" as never,
      {
        projectId,
        journeyRefId: goalId,
      } as never,
    )) as JourneyRow | null;
  } catch (error) {
    throw translatePreflightReadError(error);
  }
  if (!row) {
    // The 404 names the noun the caller asked for. A script grepping the
    // alias's message keeps working; one reading the canonical surface is not
    // told about a resource it has no name for.
    throw new WebRouteError(
      404,
      ErrorCode.NOT_FOUND,
      surface.legacy ? "Journey not found" : "Goal not found",
    );
  }
  return row;
}

/** Assert `runId` belongs to `projectId`, and return it. */
async function requireRunInProject(
  client: ConvexHttpClient,
  projectId: string,
  runId: string,
  surface: Surface,
): Promise<JourneyRunRow> {
  let run: JourneyRunRow | null;
  try {
    run = (await client.query(
      "journeyRuns:getJourneyRun" as never,
      {
        runId,
      } as never,
    )) as JourneyRunRow | null;
  } catch (error) {
    throw translatePreflightReadError(error);
  }
  if (!run || String(run.projectId) !== projectId) {
    throw new WebRouteError(
      404,
      ErrorCode.NOT_FOUND,
      surface.legacy ? "Journey run not found" : "Goal run not found",
    );
  }
  return run;
}

// ── Routes ──────────────────────────────────────────────────────────────────

// GET /v1/projects/:projectId/goals   (alias: /journeys)
both(
  "get",
  "/projects/:projectId/goals",
  "/projects/:projectId/journeys",
  async (c, surface) => {
    const projectId = requireProjectIdArg(c.req.param("projectId"), "v1.goals");
    const client = createConvexClient(await getConvexBearerForRequest(c));
    let rows: JourneyRow[] | null;
    try {
      rows = (await client.query(
        "journeys:listJourneysByProject" as never,
        {
          projectId,
        } as never,
      )) as JourneyRow[] | null;
    } catch (error) {
      throw translatePreflightReadError(error);
    }
    // Archived goals are filtered backend-side; this list is live ones only.
    return v1PageJson(
      c,
      (rows ?? []).map((row) => toGoalDto(row, surface)),
    );
  },
);

// GET /v1/projects/:projectId/goals/:goalId   (alias: /journeys/:journeyId)
//
// The scoping preflight every other by-id route already runs, exposed as the
// route it always was. `requireGoalInProject` asks Convex for exactly this,
// so there is no extra read.
both(
  "get",
  "/projects/:projectId/goals/:goalId",
  "/projects/:projectId/journeys/:journeyId",
  async (c, surface) => {
    const projectId = routeParam(c, "projectId");
    const client = createConvexClient(await getConvexBearerForRequest(c));
    return v1Resource(
      c,
      toGoalDto(
        await requireGoalInProject(
          client,
          projectId,
          goalIdParam(c, surface),
          surface,
        ),
        surface,
      ),
    );
  },
);

// POST /v1/projects/:projectId/goals   (alias: /journeys)
//
// IDEMPOTENT on the `idempotency-key` header, and the key is forwarded to
// Convex UNTRANSFORMED — the backend fingerprints a replay as sha256 of the
// mutation args minus the key, so a field this layer injected or defaulted
// differently between the original and the retry would make the retry look
// like key REUSE and be rejected. Every optional below is forwarded only when
// the caller sent it, for that reason. The surface a caller used is NOT part
// of the fingerprint: the same create through either path dedupes against the
// other, which is the point of the alias.
//
// Behind the beta gate: an unflagged organization gets FEATURE_UNAVAILABLE
// through as a 403 with a real message rather than a 404.
both(
  "post",
  "/projects/:projectId/goals",
  "/projects/:projectId/journeys",
  async (c, surface) => {
    const projectId = routeParam(c, "projectId");
    const body = await parseJsonBody(
      c,
      surface.legacy ? CREATE_SCHEMAS.legacy : CREATE_SCHEMAS.canonical,
    );
    const client = createConvexClient(await getConvexBearerForRequest(c));
    const idempotencyKey = c.req.header("idempotency-key")?.trim();
    const judge = judgeOf(body);

    // SCOPE THE REFERENCES, not just the path. `journeys:createJourney`
    // resolves `personaRefId` and `swarmRefId` on its own and checks
    // membership of whatever project they turn out to live in — so without
    // this a member of two projects could create a goal in A that runs B's
    // persona, and the header of this file promises the gateway does exactly
    // this check.
    await requirePersonaInProject(client, projectId, body.personaId);
    if (body.swarmId !== undefined) {
      await requireSwarmInProject(client, projectId, body.swarmId);
    }

    let row: JourneyRow;
    try {
      row = (await client.mutation(
        "journeys:createJourney" as never,
        {
          projectId,
          personaRefId: body.personaId,
          goal: body.goal,
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.swarmId !== undefined ? { swarmRefId: body.swarmId } : {}),
          // `hostIds` is REQUIRED upstream (legacy compatibility data, unread
          // by environment-based resolution) and an empty array is the honest
          // value for an environment-based goal, which is how everything
          // authored through this API is expected to run.
          hostIds: body.hostIds ?? [],
          ...(body.serverAttachmentId !== undefined
            ? { serverAttachmentId: body.serverAttachmentId }
            : {}),
          ...(body.environmentIds !== undefined
            ? { environmentIds: body.environmentIds }
            : {}),
          // Stored under its stored name; only the public spelling moved.
          config: {
            sessionsPerTarget: iterationsOf(body),
            maxTurns: body.maxTurns,
            ...(body.setupWrites !== undefined
              ? { setupWrites: body.setupWrites }
              : {}),
          },
          ...(judge !== undefined
            ? { judgeConfig: judgeConfigForWrite(judge) }
            : {}),
          ...goalLineageArgs(body),
          ...(idempotencyKey ? { idempotencyKey } : {}),
        } as never,
      )) as JourneyRow;
    } catch (error) {
      throw translateConvexWriteError(error, {
        resource: surface.legacy ? "Journey" : "Goal",
        preserveNotFoundMessage: true,
      });
    }

    return v1Resource(c, toGoalDto(row, surface), 201);
  },
);

// PATCH /v1/projects/:projectId/goals/:goalId   (alias: /journeys/:journeyId)
//
// `null` CLEARS a field (see `updateSchemaFor`); an absent field is left
// alone. Editing a goal does not touch runs already in flight — the launch
// pins its config onto the run snapshot, so a mid-run edit cannot re-key
// results.
both(
  "patch",
  "/projects/:projectId/goals/:goalId",
  "/projects/:projectId/journeys/:journeyId",
  async (c, surface) => {
    const projectId = routeParam(c, "projectId");
    const goalId = goalIdParam(c, surface);
    const body = await parseJsonBody(
      c,
      surface.legacy ? UPDATE_SCHEMAS.legacy : UPDATE_SCHEMAS.canonical,
    );
    const client = createConvexClient(await getConvexBearerForRequest(c));
    const current = await requireGoalInProject(
      client,
      projectId,
      goalId,
      surface,
    );

    const resultingHostIds = body.hostIds ?? current.hostIds;
    if (
      body.environmentIds === null &&
      resultingHostIds !== undefined &&
      resultingHostIds.length === 0
    ) {
      throw new WebRouteError(
        400,
        ErrorCode.VALIDATION_ERROR,
        "Cannot clear environmentIds without at least one host; pass hostIds in the same update or pass at least one ID in environmentIds.",
      );
    }

    const iterations = iterationsOf(body);
    const judge = judgeOf(body);
    let row: JourneyRow;
    try {
      row = (await client.mutation(
        "journeys:updateJourney" as never,
        {
          journeyRefId: goalId,
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.goal !== undefined ? { goal: body.goal } : {}),
          ...goalLineageArgs(body),
          ...(body.hostIds !== undefined ? { hostIds: body.hostIds } : {}),
          // `null` is forwarded VERBATIM — it is the clear signal upstream
          // too, so collapsing it to `undefined` here would turn "stop using
          // environments" into "change nothing".
          ...(body.serverAttachmentId !== undefined
            ? { serverAttachmentId: body.serverAttachmentId }
            : {}),
          ...(body.environmentIds !== undefined
            ? { environmentIds: body.environmentIds }
            : {}),
          ...(iterations !== undefined && body.maxTurns !== undefined
            ? {
                config: {
                  sessionsPerTarget: iterations,
                  maxTurns: body.maxTurns,
                  ...(body.setupWrites !== undefined
                    ? { setupWrites: body.setupWrites }
                    : {}),
                },
              }
            : {}),
          // `null` clears, as above; a partial judge is merged onto the
          // stored slot because the backend replaces it wholesale. The merge
          // reads the preflight's snapshot, so two concurrent partial judge
          // PATCHes can lose one caller's field, the same exposure the suite
          // judge PATCH has. Closing it means merging inside
          // `journeys:updateJourney`, which is the backend's change to make.
          ...(judge !== undefined
            ? {
                judgeConfig: judgeConfigForWrite(
                  judge,
                  current.judgeConfig?.goalCompletion,
                ),
              }
            : {}),
        } as never,
      )) as JourneyRow;
    } catch (error) {
      throw translateConvexWriteError(error, {
        resource: surface.legacy ? "Journey" : "Goal",
        preserveNotFoundMessage: true,
      });
    }

    return v1Resource(c, toGoalDto(row, surface));
  },
);

// DELETE /v1/projects/:projectId/goals/:goalId   (alias: /journeys/:journeyId)
//
// ARCHIVES the goal. It leaves the roster and cannot be launched again, but
// its runs, sessions and transcripts stay readable — deleting the results of
// work that already happened is not what anyone means by "remove this goal
// from my list", and a scorecard that vanished with its goal would take the
// evidence for a decision with it.
//
// A second call succeeds again: the scoping preflight reads the goal by id,
// archived or not, and `archiveJourney` is a no-op on an archived row
// (observed on production 2026-10-06).
//
// NOT flag-gated — archiving reduces exposure.
both(
  "delete",
  "/projects/:projectId/goals/:goalId",
  "/projects/:projectId/journeys/:journeyId",
  async (c, surface) => {
    const projectId = routeParam(c, "projectId");
    const goalId = goalIdParam(c, surface);
    const client = createConvexClient(await getConvexBearerForRequest(c));
    await requireGoalInProject(client, projectId, goalId, surface);

    try {
      await client.mutation(
        "journeys:archiveJourney" as never,
        { journeyRefId: goalId } as never,
      );
    } catch (error) {
      throw translateConvexWriteError(error, {
        resource: surface.legacy ? "Journey" : "Goal",
      });
    }

    return v1Resource(c, { id: goalId, projectId, archived: true });
  },
);

// GET /v1/projects/:projectId/goals/:goalId/runs
//   (alias: /journeys/:journeyId/runs)
both(
  "get",
  "/projects/:projectId/goals/:goalId/runs",
  "/projects/:projectId/journeys/:journeyId/runs",
  async (c, surface) => {
    const projectId = routeParam(c, "projectId");
    const goalId = goalIdParam(c, surface);
    const client = createConvexClient(await getConvexBearerForRequest(c));
    // Preflight, not decoration: `listJourneyRuns` takes a journeyRefId alone
    // and would serve another project's runs to a caller in both.
    await requireGoalInProject(client, projectId, goalId, surface);

    let result: {
      page: JourneyRunRow[];
      isDone: boolean;
      continueCursor: string;
    };
    try {
      result = (await client.query(
        "journeyRuns:listJourneyRuns" as never,
        {
          journeyRefId: goalId,
          paginationOpts: paginationOptsFrom(c),
        } as never,
      )) as typeof result;
    } catch (error) {
      throw translateReadError(error);
    }
    return v1PageJson(
      c,
      result.page.map((row) => toGoalRunDto(row, surface)),
      nextCursorFrom(result),
    );
  },
);

// GET /v1/projects/:projectId/goal-runs/:runId   (alias: /journey-runs/:runId)
both(
  "get",
  "/projects/:projectId/goal-runs/:runId",
  "/projects/:projectId/journey-runs/:runId",
  async (c, surface) => {
    const projectId = routeParam(c, "projectId");
    const runId = routeParam(c, "runId");
    const client = createConvexClient(await getConvexBearerForRequest(c));
    const run = await requireRunInProject(client, projectId, runId, surface);

    // The common insights envelope, DETAIL only (lists stay compact) —
    // resolved through the run's swarm run; runHealth rides beside findings,
    // never inside them. Load failure omits the field rather than failing the
    // read.
    const insights = await loadInsightsEnvelope("v1.journeys", () =>
      client.query(
        "swarmWaveInsights:getJourneyRunInsightsEnvelope" as never,
        {
          projectId,
          runId,
        } as never,
      ),
    );

    const frozenGoal = surface.legacy ? undefined : frozenGoalDto(run.snapshot);
    return v1Resource(c, {
      ...toGoalRunDto(run, surface),
      ...(frozenGoal ? { frozenGoal } : {}),
      ...(insights ? { insights } : {}),
    });
  },
);

// GET /v1/projects/:projectId/goal-runs/:runId/sessions
//   (alias: /journey-runs/:runId/sessions)
both(
  "get",
  "/projects/:projectId/goal-runs/:runId/sessions",
  "/projects/:projectId/journey-runs/:runId/sessions",
  async (c, surface) => {
    const projectId = routeParam(c, "projectId");
    const runId = routeParam(c, "runId");
    const client = createConvexClient(await getConvexBearerForRequest(c));
    const run = await requireRunInProject(client, projectId, runId, surface);
    // Per-session verdicts live on the RUN row (`attempts[].status`), keyed by
    // `chatSessionId` — the session row's own `status` is only active/archived.
    // Joined here so the sessions a caller ranks or judges carry how their
    // attempt actually ended.
    const outcomeByChatSessionId = new Map<string, string>();
    for (const attempt of run.attempts ?? []) {
      if (attempt.chatSessionId) {
        outcomeByChatSessionId.set(attempt.chatSessionId, attempt.status);
      }
    }

    let result: {
      page: JourneySessionRow[];
      isDone: boolean;
      continueCursor: string;
    };
    try {
      result = (await client.query(
        "journeyRuns:listSessionsByJourneyRun" as never,
        {
          journeyRunId: runId,
          paginationOpts: paginationOptsFrom(c),
        } as never,
      )) as typeof result;
    } catch (error) {
      throw translateReadError(error);
    }
    return v1PageJson(
      c,
      result.page.map((row) =>
        toGoalSessionDto(
          row,
          surface,
          outcomeByChatSessionId.get(row.chatSessionId),
        ),
      ),
      nextCursorFrom(result),
    );
  },
);

// POST /v1/projects/:projectId/journey-runs/:runId/cancel
//
// The only WRITE on this surface today, and deliberately the first: until the
// backend's `cancelJourneyRun` landed there was no way to stop a run at all —
// a launch made by mistake could only be waited out while it spent model
// credits.
both(
  "post",
  "/projects/:projectId/goal-runs/:runId/cancel",
  "/projects/:projectId/journey-runs/:runId/cancel",
  async (c, surface) => {
    const projectId = routeParam(c, "projectId");
    const runId = routeParam(c, "runId");
    const client = createConvexClient(await getConvexBearerForRequest(c));
    // Same preflight as the reads: `cancelJourneyRun` checks membership but
    // not the project in the path, so without this a member of two projects
    // could cancel B's run through A's URL.
    await requireRunInProject(client, projectId, runId, surface);

    let result: {
      runId: string;
      status: JourneyRunRow["status"];
      canceled: true;
      alreadyCanceled: boolean;
      finalized: number;
      cleanupPending?: boolean;
    };
    try {
      result = (await client.mutation(
        "journeyRuns:cancelJourneyRun" as never,
        {
          journeyRunId: runId,
        } as never,
      )) as typeof result;
    } catch (error) {
      // CONFLICT (the run already settled on its own) becomes 409 here rather
      // than being flattened — "you cannot stop something that finished" is a
      // different answer from "that failed", and a script retrying blindly
      // should be able to tell them apart.
      throw translateConvexWriteError(error, {
        resource: surface.legacy ? "Journey run" : "Goal run",
      });
    }

    return v1Resource(c, {
      id: result.runId,
      status: result.status,
      canceled: true,
      // True when this call found the run already canceled and did nothing. A
      // retry of a dropped response lands here rather than on a 409.
      alreadyCanceled: result.alreadyCanceled,
      /** Attempts this call moved to terminal. Zero on an idempotent replay. */
      finalized: result.finalized,
      ...(result.cleanupPending !== undefined
        ? { cleanupPending: result.cleanupPending }
        : {}),
    });
  },
);

// POST /v1/projects/:projectId/goals/:goalId/runs
//   (alias: /journeys/:journeyId/runs)
//
// Launch a goal. Answers **202** with the run id and returns immediately —
// a fan-out can run for hours, so there is nothing useful to wait for. Poll
// `GET /goal-runs/:runId` or stop it with `POST .../cancel`.
//
// IDEMPOTENT, and it has to be: a launch spends model credits, so a retried
// request that got a dropped response must not run the goal twice. The key
// comes from the `idempotency-key` header — the one the SDK client already
// sends for every write, rather than a second spelling invented here — and is
// otherwise a server-minted UUID. A caller who does NOT send the header
// therefore gets a fresh run every time, which is the honest reading of a
// request that declined to identify itself. Replaying a key returns the
// ORIGINAL run with `deduped: true` and starts no second runner.
//
// Launching creates exposure and spend, so the backend refuses anonymous
// guests on the create.
both(
  "post",
  "/projects/:projectId/goals/:goalId/runs",
  "/projects/:projectId/journeys/:journeyId/runs",
  async (c, surface) => {
    const projectId = routeParam(c, "projectId");
    const goalId = goalIdParam(c, surface);
    const client = createConvexClient(await getConvexBearerForRequest(c));
    // Same scoping preflight as the reads, and it matters MORE here: the
    // launch resolves the project from the goal itself, so without this a
    // member of two projects could launch B's goal through A's URL and be
    // billed under a project the URL never named.
    await requireGoalInProject(client, projectId, goalId, surface);

    const body = await readOptionalJsonBody(c);
    // `body === undefined` is "no body at all", which is the common case and
    // means "as authored". An explicit `null` is NOT that — it is a malformed
    // client, and `?? {}` would have quietly turned it into a launch with
    // every option discarded. Let the schema reject it.
    const parsed = (
      surface.legacy ? LAUNCH_SCHEMAS.legacy : LAUNCH_SCHEMAS.canonical
    ).safeParse(body === undefined ? {} : body);
    if (!parsed.success) {
      throw new WebRouteError(
        400,
        ErrorCode.VALIDATION_ERROR,
        parsed.error.issues[0]?.message ?? "Invalid request body",
      );
    }
    const swarmRunId = parsed.data.swarmRunId ?? parsed.data.waveId;

    let result: Awaited<ReturnType<typeof launchJourneyRun>>;
    try {
      result = await launchJourneyRun(
        {
          bearerToken: await getConvexBearerForRequest(c),
          // A THUNK for the detached runner. The launch outlives the delegated
          // JWT that authorized it; see `launch-journey-run.ts`.
          getRunBearer: await getBackgroundRunBearerForRequest(c, projectId),
          // Both read the LIVE request and must be resolved before the 202.
          xaaIssuer: resolveXaaIssuer(c, HOSTED_MODE),
          callerContext: callerContextFromHono(c),
        },
        {
          projectId,
          journeyRefId: goalId,
          launchKey: c.req.header("idempotency-key")?.trim() || randomUUID(),
          ...(swarmRunId ? { waveId: swarmRunId } : {}),
          ...(parsed.data.environmentIds?.length
            ? { environmentIds: parsed.data.environmentIds }
            : {}),
          ...(parsed.data.expectedSponsored !== undefined
            ? { expectedSponsored: parsed.data.expectedSponsored }
            : {}),
        },
      );
    } catch (error) {
      // `launchJourneyRun` already throws `WebRouteError` for the
      // caller-facing cases; this catches the Convex-shaped ones underneath —
      // above all the beta gate's FEATURE_UNAVAILABLE, which must not collapse
      // into the generic 404 (that would tell a flagged-off customer their
      // goal does not exist).
      if (error instanceof WebRouteError) throw error;
      throw translateConvexWriteError(error, {
        resource: surface.legacy ? "Journey" : "Goal",
      });
    }

    return v1Resource(
      c,
      {
        id: result.runId,
        [surface.legacy ? "journeyId" : "goalId"]: goalId,
        projectId,
        status: "running",
        /**
         * True when an idempotency key replayed onto a run that already
         * exists. The response is otherwise identical, so a caller retrying a
         * dropped request can tell "I launched it" from "it was already going"
         * without a second read.
         */
        deduped: result.deduped === true,
        /**
         * How the run's conversations were funded: `sponsored` come from
         * MCPJam's allowance, `credits` from the organization's. Absent when
         * the backend does not report it.
         */
        ...(result.funding ? { funding: result.funding } : {}),
      },
      202,
    );
  },
);

export default goals;
