/**
 * Browser-facing Project Environment routes (Phase 1.3).
 *
 * ONE route today: a read-only PREVIEW of what an environment currently
 * resolves to, so a surface can show "this is what would run" before anyone
 * spends a turn on it.
 *
 * Two boundaries this file exists to hold:
 *
 *  1. The browser must never call `/api/v1` (the session-token allowlist only
 *     admits `/api/v1/harness/`), so the preview lives on `/api/web/*` beside
 *     every other browser-reachable launch surface.
 *  2. The preview is a NARROW projection, not the runtime spec. Skill bodies,
 *     signed supporting-file URLs, server secrets and raw computer/mcpProfile
 *     configuration never cross this line — see `toEnvironmentPreview`, which
 *     projects field by field precisely so that a field added to the runtime
 *     spec cannot arrive here by accident.
 *
 * Authorization is the backend's: `resolveEnvironmentForRuntime` is a
 * member-read. Client EXPOSURE is gated by the `project-environments-enabled`
 * PostHog flag (`useProjectEnvironmentsEnabled`, fail-closed); the server
 * accepts the contract unconditionally because the query is member-gated and a
 * server-side flag would only add a second, drifting gate.
 */
import { Hono } from "hono";
import { isEventsBackendConfigured } from "../../services/events/backend-client.js";
import { getEventsInboxViewerKey } from "../../services/events/config.js";
import { MIN_VIEWER_KEY_LENGTH } from "../../services/events/viewer-token.js";
import { parseEnvironmentOverrides } from "../../../shared/execution-target.js";
import { applyPluginVersionOverride } from "../../services/environments/plugin-override.js";
import { fetchPluginRuntimeAttribution } from "../../services/environments/plugin-attribution.js";
import { HOSTED_MODE, WEB_CALL_TIMEOUT_MS } from "../../config.js";
import { createConvexClient } from "../../services/evals/route-helpers.js";
import {
  resolveEnvironmentForRuntime,
  runtimeServerIds,
  runtimeServerNames,
} from "../../services/environments/runtime.js";
import {
  paneSkillsRequest,
  suiteSkillsPreviewRequest,
} from "../../../shared/pane-skills-preview.js";
import {
  previewPaneSkills,
  previewSuiteSkills,
} from "../../services/environments/pane-skills.js";
import { resolveXaaIssuer } from "../../services/xaa-mint.js";
import { xaaPolicyFromMcpProfile } from "../../utils/effective-auth.js";
import { toPlaygroundEnvironmentPreview } from "../../services/environments/playground-preview.js";
import { reportRouteFailure } from "../../utils/route-error-report.js";
import { logger } from "../../utils/logger.js";
import { readEventCatalog } from "./event-catalog.js";
import { listTools } from "../../utils/route-handlers.js";
import { getConvexBearerForRequest } from "../../utils/v1-convex-token.js";
import {
  callerContextFromHono,
  createAuthorizedManager,
  handleRoute,
  parseWithSchema,
  readJsonBody,
} from "./auth.js";
import { ErrorCode, WebRouteError } from "./errors.js";

const environments = new Hono();

environments.post("/skills-preview", async (c) =>
  handleRoute(c, async () => {
    if (c.get("guestId")) {
      throw new WebRouteError(403, ErrorCode.FORBIDDEN, "Project membership is required.");
    }
    const input = parseWithSchema(paneSkillsRequest, await readJsonBody(c));
    const bearer = await getConvexBearerForRequest(c);
    return previewPaneSkills(createConvexClient(bearer), bearer, input, c.req.raw.signal);
  })
);

// The Evaluate page's read: every environment of a suite in one request, each
// as an eval run of it would deliver.
environments.post("/skills-preview/suite", async (c) =>
  handleRoute(c, async () => {
    if (c.get("guestId")) {
      throw new WebRouteError(
        403,
        ErrorCode.FORBIDDEN,
        "Project membership is required.",
      );
    }
    const input = parseWithSchema(
      suiteSkillsPreviewRequest,
      await readJsonBody(c),
    );
    const bearer = await getConvexBearerForRequest(c);
    return previewSuiteSkills(
      createConvexClient(bearer, c.req.raw.signal),
      input,
    );
  }),
);

// GET /api/web/environments/:environmentId/preview?projectId=...
//
// Read-only. Never applies a per-turn server override: a preview describes the
// environment itself, and letting a caller shape it would show a configuration
// nobody saved.
environments.get("/:environmentId/preview", async (c) =>
  handleRoute(c, async () => {
    const environmentId = c.req.param("environmentId");
    const projectId = c.req.query("projectId");
    if (!projectId) {
      throw new WebRouteError(
        400,
        ErrorCode.VALIDATION_ERROR,
        "projectId is required"
      );
    }
    const spec = await resolveEnvironmentForRuntime(
      // `sk_…` API-key bearers can't query Convex directly; this resolves the
      // delegated JWT and passes real JWTs through untouched.
      createConvexClient(await getConvexBearerForRequest(c)),
      { projectId, environmentId }
    );
    return toPlaygroundEnvironmentPreview(spec);
  })
);

// GET lists the saved setup. POST accepts the same temporary narrowing as a turn.
//
// The environment's live tool surface: resolve the environment atomically
// (same read as the preview), open the SAME ephemeral per-turn connections a
// chat turn would (`createAuthorizedManager` over the resolved server ids —
// the only path that can reach plugin-contributed servers, which the ordinary
// name-keyed project-server routes cannot represent), list each server's
// tools, and disconnect. Nothing persists past the request.
//
// Per-server failures are per-server ROWS, not a route failure: an
// environment with one unreachable server still shows every other server's
// tools, and the error string doubles as a pre-turn health check.
environments.on(["GET", "POST"], "/:environmentId/:surface{(?:tools|events)}", async (c) =>
  handleRoute(c, async () => {
    const environmentId = c.req.param("environmentId");
    const projectId = c.req.query("projectId");
    if (!projectId) {
      throw new WebRouteError(
        400,
        ErrorCode.VALIDATION_ERROR,
        "projectId is required"
      );
    }
    const bearerToken = await getConvexBearerForRequest(c);
    const parsed = parseEnvironmentOverrides(
      c.req.method === "POST" ? await readJsonBody(c) : undefined,
    );
    if (!parsed.ok) {
      throw new WebRouteError(400, ErrorCode.VALIDATION_ERROR, parsed.error);
    }
    const client = createConvexClient(bearerToken);
    let spec = await resolveEnvironmentForRuntime(client, {
      projectId,
      environmentId,
      overrides: parsed.overrides,
    });
    const retainedVersionIds = parsed.overrides?.pluginVersionIds;
    if (retainedVersionIds !== undefined) {
      const attribution = await fetchPluginRuntimeAttribution(client, {
        projectId,
        pluginVersionIds: (spec.pluginVersions ?? []).map((p) => p.pluginVersionId),
      });
      spec = applyPluginVersionOverride({ spec, attribution, retainedVersionIds }).spec;
    }
    const serverIds = runtimeServerIds(spec);
    const serverNames = runtimeServerNames(spec);
    const sources = Array.isArray(spec.servers.connectable)
      ? spec.servers.connectable.map((entry) => entry.source ?? null)
      : serverIds.map(() => null);
    const events = c.req.param("surface") === "events";
    const requestedServer = c.req.query("serverId");
    if (events && (spec.host.hostId !== c.req.query("hostId") ||
      !requestedServer || !serverIds.includes(requestedServer))) {
      throw new WebRouteError(400, ErrorCode.VALIDATION_ERROR,
        "The environment changed. Check the client and servers, then try again.");
    }
    if (serverIds.length === 0) return { servers: [] };

    // Same enterprise-policy posture as an environment chat turn (chat-v2):
    // the policy comes from the environment's own resolved host config —
    // the caller can only narrow the saved setup. Resolved ONCE and
    // fail-closed for the whole route (a malformed policy is an environment
    // problem, not one server's).
    const xaaPolicy = xaaPolicyFromMcpProfile(
      (spec.host.runtimeConfig as { mcpProfile?: unknown } | null)?.mcpProfile
    );
    const xaaIssuer = resolveXaaIssuer(c, HOSTED_MODE);
    const caller = callerContextFromHono(c);

    // ONE manager per server, not one batch: `createAuthorizedManager`
    // validates the whole batch before connecting (correct for a turn, which
    // runs all-or-nothing), so a single server's authorization/XAA failure
    // would blank the entire panel. Here per-server isolation is the point —
    // every failure, including an authorization one, degrades to that
    // server's row.
    const servers = await Promise.all(
      serverIds.map(async (serverId, index) => {
        const name = serverNames[index] ?? serverId;
        const source = sources[index] ?? null;
        if (events && serverId !== requestedServer) return null;
        if (events && source === "plugin") {
          return { serverId, name, error: "Plugin servers don’t support event subscriptions. Choose a project server." };
        }
        try {
          const { manager } = await createAuthorizedManager(
            caller,
            bearerToken,
            projectId,
            [serverId],
            WEB_CALL_TIMEOUT_MS,
            undefined,
            undefined,
            {
              pluginComputerRuntime: !!spec.host.runtimeConfig?.computer,
              ...(serverNames.length > 0 ? { serverNames: [name] } : {}),
              xaaPolicy,
              xaaIssuer,
            }
          );
          try {
            if (events) {
              const catalog = await readEventCatalog(manager, serverId, c.req.query("cursor"));
              return {
                serverId, name, catalog,
                liveDeliveryConfigured: isEventsBackendConfigured() &&
                  (getEventsInboxViewerKey()?.length ?? 0) >= MIN_VIEWER_KEY_LENGTH,
              };
            }
            // Bypass the response cache like every hosted direct-op: this
            // read is the user's "is my environment healthy" signal.
            const result = await listTools(manager, {
              serverId,
              cacheMode: "bypass",
            });
            return { serverId, name, source, tools: result.tools ?? [] };
          } finally {
            // Teardown failures are NOT listing failures. A rejecting
            // disconnect thrown from `finally` would replace the successful
            // return value and land in the catch below, reporting a healthy
            // server as unreachable and discarding tools already in hand.
            // Swallowed to one warn: the connection is ephemeral and the
            // request is over either way.
            await manager.disconnectAllServers().catch((error: unknown) => {
              logger.warn("[web/environments] tools listing teardown failed", {
                serverId,
                error: error instanceof Error ? error.message : String(error),
              });
            });
          }
        } catch (error) {
          if (events) {
            reportRouteFailure("[web/environments] event catalog failed", error, {
              source: "web.environments.events",
              hop: "user_server_hop",
              context: { serverId },
            });
          }
          return {
            serverId,
            name,
            source,
            tools: [],
            error: events
              ? "Couldn’t load events. Check the server connection and try again."
              : error instanceof Error ? error.message : "Failed to list tools",
          };
        }
      })
    );
    if (events) return servers.find((server) => server?.serverId === requestedServer);
    return { servers };
  })
);

export default environments;
