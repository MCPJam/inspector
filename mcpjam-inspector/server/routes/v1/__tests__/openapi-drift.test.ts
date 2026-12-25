import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import {
  MAX_SWARM_ENVIRONMENTS,
  MAX_SWARM_ITERATIONS,
  MAX_SWARM_MAX_TURNS,
  MIN_SWARM_ENVIRONMENTS,
  MIN_SWARM_ITERATIONS,
  MIN_SWARM_MAX_TURNS,
} from "@mcpjam/sdk/contract";
import {
  PLATFORM_FEATURE_KEYS,
  type PlatformFeatureKey,
} from "@mcpjam/sdk/platform";
import v1Routes from "../index.js";

// Guards docs/reference/openapi.json against drift from the actual Hono router.
// The spec is hand-authored, so nothing otherwise stops a route from being
// added/removed/renamed without a matching spec edit (the removed `force`
// delete param is the cautionary tale). This builds a route inventory from the
// mounted app and diffs it against the spec's paths+methods in BOTH directions.

const here = dirname(fileURLToPath(import.meta.url));
const spec = JSON.parse(
  readFileSync(
    resolve(here, "../../../../../docs/reference/openapi.json"),
    "utf8",
  ),
) as {
  security?: unknown[];
  components?: {
    parameters?: Record<string, { name?: string; in?: string }>;
    schemas?: Record<string, { properties?: Record<string, unknown> }>;
  };
  paths: Record<
    string,
    Record<
      string,
      {
        operationId?: string;
        requestBody?: unknown;
        security?: unknown[];
        parameters?: Array<{ $ref?: string; name?: string; in?: string }>;
      }
    >
  >;
};

const HTTP_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);

// POST actions that intentionally carry no request body (so the requestBody
// assertion below doesn't flag them). Keep this list tiny and explicit.
const BODYLESS_WRITES = new Set([
  "post /projects/{projectId}/tunnels/{serverId}/close",
  // Cancel is addressed entirely by the path runId; the body is empty.
  "post /projects/{projectId}/eval-runs/{runId}/cancel",
  // Same shape on the swarm side, for the same reason.
  "post /projects/{projectId}/goal-runs/{runId}/cancel",
  // A whole swarm run: the path names it, and a resume takes its goals'
  // values from the launch record rather than from a body that could change
  // them.
  "post /projects/{projectId}/swarm-runs/{swarmRunId}/stop",
  "post /projects/{projectId}/swarm-runs/{swarmRunId}/resume",
  // And the same on readiness. There is nothing to say about a cancellation
  // beyond which run — the executing node learns about it on its next
  // heartbeat, and a body could only be a place to pass options a cancellation
  // does not have.
  "post /projects/{projectId}/readiness-runs/{runId}/cancel",
  // Resuming takes the run's own inputs from the run itself: a body could only
  // be a place to change them, which a resume must not do.
  "post /projects/{projectId}/readiness-runs/{runId}/resume",
  // Dismissal is addressed entirely by the path findingId — there is nothing
  // to say about it beyond which finding.
  "post /projects/{projectId}/goal-findings/{findingId}/dismiss",
  "post /projects/{projectId}/goal-findings/{findingId}/undismiss",
  // Rotating a share link takes no options: the path studyId names what to
  // rotate, and the new secret is minted server-side by definition. A body
  // here could only be a place to pass the next secret in, which is exactly
  // what a rotation must not accept.
  "post /projects/{projectId}/studies/{studyId}/rotate-link",
  // Study-side dismissal, same shape as the swarm-side pair above.
  "post /projects/{projectId}/studies/{studyId}/findings/{findingId}/dismiss",
  "post /projects/{projectId}/studies/{studyId}/findings/{findingId}/undismiss",
  // Test, pause and resume are addressed entirely by the path destinationId.
  // A body here could only carry options none of the three has: a test span is
  // synthetic and fixed, and a pause has nothing to configure.
  "post /organizations/{organizationId}/trace-destinations/{destinationId}/test",
  "post /organizations/{organizationId}/trace-destinations/{destinationId}/pause",
  "post /organizations/{organizationId}/trace-destinations/{destinationId}/resume",
]);

// Routes the v1 router serves that openapi.json deliberately does NOT describe.
//
// This started as a backlog — fifteen eval-suite/case and eval-ingest routes
// the hand-authored spec had not caught up with, then the whole swarms and
// user-testing surface behind the `sandboxes-enabled` beta. All of those are
// documented now, with the gate's behaviour stated on the page rather than the
// routes hidden: a caller who cannot use a route yet is better served by a
// documented refusal than by an endpoint that appears not to exist.
//
// What remains is the real thing this list is for: endpoints that exist but
// are not part of the public contract, each with the reason written down. An
// entry without a reason is a backlog item wearing a decision's clothes.
//
// The test enforces both directions — a new undocumented route fails, and a
// baselined route that gets documented (or deleted) must lose its entry here.
// Each group names the beta it waits on, or the reason it stays out.
/**
 * A set of undocumented routes and why. A beta's routes name its feature keys
 * (`PLATFORM_FEATURE_KEYS` in the SDK), so when a beta ships and its key is
 * deleted, the test below fails until someone documents its routes. Anything
 * else gives its reason.
 */
type UndocumentedGroup = { routes: readonly string[] } & (
  { features: readonly PlatformFeatureKey[] } | { reason: string }
);

const UNDOCUMENTED_GROUPS: ReadonlyArray<UndocumentedGroup> = [
  {
    features: ["web-clients"],
    routes: [
      "get /projects/{projectId}/held-connectors",
      "post /projects/{projectId}/held-connectors/settle",
    ],
  },
  // Plumbing: the MCP server, the CLI and the chat tools read it to decide
  // what to list. Its values are the names of per-organization betas, which
  // `docs/README.md` keeps out of the reference until each flag comes off.
  {
    reason:
      "Plumbing for the MCP server, CLI and chat tools; its values name betas.",
    routes: ["get /me/features"],
  },
  // Mock servers answer to the `mock-servers-enabled` flag, which the backend
  // checks on every call. The SDK client carries the surface in the meantime.
  // Document these routes when the flag comes off.
  {
    features: ["mock-servers"],
    routes: [
      "post /projects/{projectId}/mock-servers",
      "post /projects/{projectId}/mock-servers/{mockId}/versions",
      "get /projects/{projectId}/mock-servers/{mockId}",
      "patch /projects/{projectId}/mock-servers/{mockId}",
      "post /projects/{projectId}/mock-servers/{mockId}/refresh",
      "post /projects/{projectId}/mock-servers/{mockId}/runs",
      "post /projects/{projectId}/mock-servers/{mockId}/runs/{runId}/reset",
      "post /projects/{projectId}/mock-servers/{mockId}/runs/{runId}/close",
      "get /projects/{projectId}/mock-servers/{mockId}/sign-ins",
      "post /projects/{projectId}/mock-servers/{mockId}/sign-ins/{signInId}/expire",
      "post /projects/{projectId}/mock-servers/{mockId}/sign-ins/{signInId}/end",
      "get /projects/{projectId}/mock-servers/{mockId}/forwarding-policy",
      "get /projects/{projectId}/mock-forwarding-policy",
      "put /projects/{projectId}/mock-forwarding-policy",
    ],
  },
  {
    features: ["evals-preview"],
    routes: [
      "get /projects/{projectId}/eval-approval-status",
      "post /projects/{projectId}/benchmark-approvals",
      "get /projects/{projectId}/benchmark-approvals/{requestId}",
    ],
  },
  {
    features: ["session-review", "evals-preview"],
    routes: [
      "get /projects/{projectId}/eval-runs/{runId}/review-evidence",
      "get /projects/{projectId}/eval-runs/{runId}/review-status",
    ],
  },
  // Review and climb routes answer to feature flags the backend checks on
  // every call: document each group when its flag comes off.
  {
    features: ["session-review"],
    routes: [
      "get /projects/{projectId}/eval-runs/{runId}/review-queue",
      "get /projects/{projectId}/session-notes",
      "post /projects/{projectId}/session-notes",
      "patch /projects/{projectId}/session-notes/{noteId}",
      "delete /projects/{projectId}/session-notes/{noteId}",
      "post /projects/{projectId}/eval-runs/{runId}/review-findings",
      "get /projects/{projectId}/review-findings",
    ],
  },
  {
    features: ["climbs"],
    routes: [
      "post /projects/{projectId}/climbs",
      "get /projects/{projectId}/climbs",
      "get /projects/{projectId}/climbs/{climbId}",
      "get /projects/{projectId}/climbs/{climbId}/changes",
      "post /projects/{projectId}/climbs/{climbId}/stop",
      "post /projects/{projectId}/climbs/{climbId}/launch",
      "post /projects/{projectId}/climbs/{climbId}/rounds",
    ],
  },
  // Deliberately internal: executing an action a human approved in Slack. The
  // route is reachable ONLY with the bot's `slk_` service credential (see
  // SLACK_ALLOWED_PATHS), its `actionId` is minted server-side per proposal,
  // and it has no meaning to a public API caller — documenting it would
  // advertise an endpoint nobody outside the Slack surface can use.
  {
    reason: "Reachable only with the Slack bot's service credential.",
    routes: ["post /projects/{projectId}/proposed-actions/{actionId}/execute"],
  },
  // Deliberately internal: the agent's own operation registry, serialized for
  // the org-settings Capabilities page so that UI cannot drift from the
  // registry. It describes the tools THIS build offers its agent, which is an
  // implementation detail of the Slack/agent surface rather than a public API
  // contract — documenting it would invite external callers to depend on the
  // shape of an internal list that changes with every tool we add.
  {
    reason: "An internal registry the org settings page renders.",
    routes: ["get /agent-ops"],
  },
  // The harness capability probe. Served unconditionally, but everything it
  // reports that a caller could not already infer is a property of a transport
  // that is still enforced per organization — so publishing its shape would
  // publish the gated feature, which `docs/README.md` forbids ("a feature that
  // is enforced per organization must not be documented until the flag comes
  // off", and its routes are "kept out of reference/openapi.json and listed in
  // the Inspector's KNOWN_UNDOCUMENTED baseline"). Document it there when the
  // flag comes off.
  {
    features: [
      "claude-code-harness",
      "codex-harness",
      "cursor-harness",
      "copilot-cli-harness",
      "opencode-harness",
      "client-agent-loop",
    ],
    routes: ["get /harness/{harnessId}/capabilities"],
  },
  // The `browser_*` definitions the Tools pane and the Raw preview render. The
  // hosted browser itself is still enforced per deployment (the
  // `hosted-browser` flag plus the backend's exposure verdict), and
  // `docs/README.md` is explicit that a feature enforced that way must not be
  // documented until the flag comes off — publishing the schemas would publish
  // the gated capability. Same posture as the harness capability probe above.
  // Document it when the browser exposure gate opens.
  {
    features: ["hosted-browser"],
    routes: ["get /built-in-tools/{builtInToolId}/definitions"],
  },
  // Unified share control plane — REST ships in I2; OpenAPI + SDK in I5.
  {
    reason:
      "Backlog: the share control plane is documented with its SDK release.",
    routes: [
      "get /projects/{projectId}/shares/{resourceType}/{resourceId}",
      "patch /projects/{projectId}/shares/{resourceType}/{resourceId}",
      "post /projects/{projectId}/shares/{resourceType}/{resourceId}/rotate-link",
      "put /projects/{projectId}/shares/{resourceType}/{resourceId}/members",
      "delete /projects/{projectId}/shares/{resourceType}/{resourceId}/members/{memberIdOrEmail}",
    ],
  },
  // Trace destinations — continuous OTLP export to an observability vendor.
  // Availability is decided per organization, and `docs/README.md` is explicit
  // that such a feature is not documented until the flag comes off ("a feature
  // that is enforced per organization must not be documented until the flag
  // comes off", and its routes are "kept out of reference/openapi.json and
  // listed in the Inspector's KNOWN_UNDOCUMENTED baseline"). Same posture the
  // harness capability probe above takes, for the same reason. Document the
  // whole surface — ten routes and six schemas — when the flag comes off; the
  // SDK and CLI carry it in the meantime, because a caller who HAS been
  // flagged in needs a client.
  {
    features: ["trace-destinations"],
    routes: [
      "get /organizations/{organizationId}/trace-destinations",
      "post /organizations/{organizationId}/trace-destinations",
      "get /organizations/{organizationId}/trace-destinations/{destinationId}",
      "patch /organizations/{organizationId}/trace-destinations/{destinationId}",
      "delete /organizations/{organizationId}/trace-destinations/{destinationId}",
      "post /organizations/{organizationId}/trace-destinations/{destinationId}/test",
      "post /organizations/{organizationId}/trace-destinations/{destinationId}/pause",
      "post /organizations/{organizationId}/trace-destinations/{destinationId}/resume",
      "post /organizations/{organizationId}/trace-destinations/{destinationId}/backfills",
      "get /organizations/{organizationId}/trace-destinations/{destinationId}/backfills",
    ],
  },
  // Export destinations: an organization's own bucket for session exports,
  // behind the per-organization `export-destinations` flag, so undocumented
  // on the trace destinations' terms. Document the six routes, and the
  // destination fields of a session export, when the flag comes off.
  {
    features: ["export-destinations"],
    routes: [
      "get /organizations/{organizationId}/export-destinations",
      "post /organizations/{organizationId}/export-destinations",
      "get /organizations/{organizationId}/export-destinations/{destinationId}",
      "patch /organizations/{organizationId}/export-destinations/{destinationId}",
      "delete /organizations/{organizationId}/export-destinations/{destinationId}",
      "post /organizations/{organizationId}/export-destinations/{destinationId}/test",
    ],
  },
  // The DEPRECATED `/scenarios` and `/user-testing/scenarios` aliases of the
  // `/studies` surface. Same handlers as their documented twins, with the
  // pre-rename response spelling (`scenarioId`, and the metadata-only detail
  // read), and every response carries `Deprecation: true`. Not documented on
  // purpose, for the reason the `/hosts` aliases above are not: the spec is what
  // a NEW integration reads, and publishing both spellings would present a
  // choice where there is none. The tag's description says so in prose, which is
  // where a compatibility note belongs.
  {
    reason: "Deprecated aliases of a documented surface.",
    routes: [
      "get /projects/{projectId}/scenarios",
      "get /projects/{projectId}/scenarios/{scenarioId}",
      "put /projects/{projectId}/environments/{environmentId}/scenario",
      "delete /projects/{projectId}/environments/{environmentId}/scenario",
      "get /projects/{projectId}/user-testing/scenarios/{scenarioId}",
      "patch /projects/{projectId}/user-testing/scenarios/{scenarioId}",
      "get /projects/{projectId}/user-testing/scenarios/{scenarioId}/sessions",
      "get /projects/{projectId}/user-testing/scenarios/{scenarioId}/sessions/{sessionId}",
      "get /projects/{projectId}/user-testing/scenarios/{scenarioId}/metrics",
      "get /projects/{projectId}/user-testing/scenarios/{scenarioId}/usage",
      "get /projects/{projectId}/user-testing/scenarios/{scenarioId}/findings",
      "get /projects/{projectId}/user-testing/scenarios/{scenarioId}/signals",
      "get /projects/{projectId}/user-testing/scenarios/{scenarioId}/windows/{windowId}/insights",
      "post /projects/{projectId}/user-testing/scenarios/{scenarioId}/insights",
      "delete /projects/{projectId}/user-testing/scenarios/{scenarioId}/insights",
      "post /projects/{projectId}/user-testing/scenarios/{scenarioId}/findings/{findingId}/dismiss",
      "post /projects/{projectId}/user-testing/scenarios/{scenarioId}/findings/{findingId}/undismiss",
      "put /projects/{projectId}/user-testing/scenarios/{scenarioId}/guest-execution",
      "post /projects/{projectId}/user-testing/scenarios/{scenarioId}/rotate-link",
      "put /projects/{projectId}/user-testing/scenarios/{scenarioId}/members",
      "delete /projects/{projectId}/user-testing/scenarios/{scenarioId}/members/{memberIdOrEmail}",
      "post /projects/{projectId}/user-testing/scenarios/{scenarioId}/rebind",
    ],
  },
  // The DEPRECATED `/journeys`, `/journey-runs` and `/journey-findings`
  // aliases of the `/goals` surface. Same handlers as their documented twins,
  // with the pre-rename response spelling (`journeyId`, `sessionsPerTarget`,
  // `waveId`) and the pre-rename request spelling to match, and every response
  // carries `Deprecation: true`. Undocumented for the reason the `/scenarios`
  // and `/hosts` aliases above are: the spec is what a NEW integration reads,
  // and publishing both spellings would present a choice where there is none.
  {
    reason: "Deprecated aliases of a documented surface.",
    routes: [
      "get /projects/{projectId}/journeys",
      "post /projects/{projectId}/journeys",
      "post /projects/{projectId}/journeys/generate",
      "get /projects/{projectId}/journeys/{journeyId}",
      "patch /projects/{projectId}/journeys/{journeyId}",
      "delete /projects/{projectId}/journeys/{journeyId}",
      "get /projects/{projectId}/journeys/{journeyId}/runs",
      "post /projects/{projectId}/journeys/{journeyId}/runs",
      "get /projects/{projectId}/journeys-overview",
      "get /projects/{projectId}/journey-runs/{runId}",
      "get /projects/{projectId}/journey-runs/{runId}/sessions",
      "get /projects/{projectId}/journey-runs/{runId}/scorecard",
      "post /projects/{projectId}/journey-runs/{runId}/cancel",
      "get /projects/{projectId}/journey-findings",
      "post /projects/{projectId}/journey-findings/{findingId}/dismiss",
      "post /projects/{projectId}/journey-findings/{findingId}/undismiss",
    ],
  },
  // The DEPRECATED `/waves` aliases of the `/swarm-runs` insights surface.
  // Same handlers, the pre-rename `waveId` response spelling, and
  // `Deprecation: true` on every response. Undocumented for the same reason
  // as the aliases above.
  {
    reason: "Deprecated aliases of a documented surface.",
    routes: [
      "get /projects/{projectId}/waves/{waveId}/insights",
      "post /projects/{projectId}/waves/{waveId}/insights",
      "delete /projects/{projectId}/waves/{waveId}/insights",
    ],
  },
  // The DEPRECATED `/hosts` aliases of the `/clients` surface. Every one is
  // the same handler as its documented `/clients` twin with the pre-rename DTO
  // and the pre-rename (tokenless) write contract, and every response carries
  // `Deprecation: true`. Not documented on purpose: the spec is what a NEW
  // integration reads, and publishing both spellings would present a choice
  // where there is none. Existing callers keep working; the tag's description
  // says so in prose, which is where a compatibility note belongs.
  {
    reason: "Deprecated aliases of a documented surface.",
    routes: [
      "get /projects/{projectId}/hosts",
      "post /projects/{projectId}/hosts",
      "get /projects/{projectId}/hosts/{hostId}",
      "patch /projects/{projectId}/hosts/{hostId}",
      "delete /projects/{projectId}/hosts/{hostId}",
      "post /projects/{projectId}/hosts/{hostId}/servers",
      "post /projects/{projectId}/hosts/{hostId}/duplicate",
    ],
  },
  // Description-experiment HTTP (PR-E3). The SDK client, CLI, and MCP
  // catalog advertise these; the hand-authored OpenAPI page follows so a
  // spec edit does not block the inspector landing. Document them with
  // the public evals reference update.
  {
    features: ["description-experiments"],
    routes: [
      "post /projects/{projectId}/eval-runs/{runId}/description-experiments",
      "get /projects/{projectId}/eval-runs/{runId}/description-experiments",
      "post /projects/{projectId}/eval-description-experiments/{experimentId}/start",
      "get /projects/{projectId}/eval-description-experiments/{experimentId}",
    ],
  },
  // Route-facts GET landed with the contract; the hand-authored spec
  // has not caught up. Same follow-up as the description-experiment trio.
  {
    reason: "Backlog: the hand-authored spec has not caught up.",
    routes: ["get /projects/{projectId}/eval-runs/{runId}/route-facts"],
  },
  // Server-facts GET landed with the contract; same follow-up.
  {
    reason: "Backlog: the hand-authored spec has not caught up.",
    routes: ["get /projects/{projectId}/eval-runs/{runId}/server-facts"],
  },
  // Durable agent turns. The pair is inert unless DURABLE_AGENT_TURNS_ENABLED
  // is set — both answer FEATURE_NOT_SUPPORTED otherwise — so this is a
  // feature enforced per deployment, which `docs/README.md` says must stay out
  // of openapi.json until the flag comes off. Same posture as the harness
  // capability probe above. Document them when durable turns ship on.
  {
    reason: "Enforced per deployment, not per organization.",
    routes: [
      "get /projects/{projectId}/agent/jobs/{jobId}",
      "post /projects/{projectId}/agent/jobs/{jobId}/cancel",
    ],
  },
  // Directory submissions and the flows they rehearse. Creating, editing and
  // running a submission is decided per organization (the directory-readiness
  // beta), and `docs/README.md` is explicit that such a feature is not
  // documented until the flag comes off ("a feature that is enforced per
  // organization must not be documented until the flag comes off", and its
  // routes are "kept out of reference/openapi.json and listed in the
  // Inspector's KNOWN_UNDOCUMENTED baseline"). The flow reads go with them:
  // they describe the gated forms. The SDK client carries the surface in the
  // meantime, for organizations in the beta. Document them all when the flag
  // comes off.
  {
    features: ["directory-readiness"],
    routes: [
      "get /directory-flows",
      "get /directory-flows/{flowId}",
      "get /projects/{projectId}/directory-submissions",
      "get /projects/{projectId}/directory-submissions/{submissionId}",
      "get /projects/{projectId}/directory-submissions/{submissionId}/results",
      "post /projects/{projectId}/directory-submissions",
      "patch /projects/{projectId}/directory-submissions/{submissionId}",
      "delete /projects/{projectId}/directory-submissions/{submissionId}",
      "post /projects/{projectId}/directory-submissions/{submissionId}/runs",
      "get /projects/{projectId}/directory-submissions/{submissionId}/handoff",
      "get /projects/{projectId}/directory-submissions/{submissionId}/findings",
      "get /projects/{projectId}/directory-submissions/{submissionId}/findings/{checkId}",
      "get /projects/{projectId}/directory-submissions/{submissionId}/export",
      "get /projects/{projectId}/directory-submissions/{submissionId}/events",
      "post /projects/{projectId}/directory-submissions/{submissionId}/events",
      "get /projects/{projectId}/directory-submissions/{submissionId}/snapshots",
    ],
  },
  // A submission's reviewer sign-in attempts, gated with it.
  {
    features: ["directory-readiness"],
    routes: [
      "post /projects/{projectId}/directory-submissions/{submissionId}/reviewer-attempts",
      "get /projects/{projectId}/directory-submissions/{submissionId}/reviewer-attempts",
      "get /projects/{projectId}/directory-submissions/{submissionId}/reviewer-attempts/{attemptId}",
      "post /projects/{projectId}/directory-submissions/{submissionId}/reviewer-attempts/{attemptId}/resume",
      "post /projects/{projectId}/directory-submissions/{submissionId}/reviewer-attempts/{attemptId}/handoff",
      "post /projects/{projectId}/directory-submissions/{submissionId}/reviewer-attempts/{attemptId}/cancel",
      "get /projects/{projectId}/directory-submissions/{submissionId}/test-plan",
      "put /projects/{projectId}/directory-submissions/{submissionId}/test-plan",
      "get /projects/{projectId}/directory-submissions/{submissionId}/test-plan/draft",
      "get /projects/{projectId}/directory-submissions/{submissionId}/tool-tests",
      "get /projects/{projectId}/directory-submissions/{submissionId}/evals",
      "patch /projects/{projectId}/directory-submissions/{submissionId}/evals",
      "post /projects/{projectId}/directory-submissions/{submissionId}/evals/import",
      "get /projects/{projectId}/directory-submissions/{submissionId}/evals/export",
      "get /projects/{projectId}/directory-submissions/{submissionId}/packs",
      "post /projects/{projectId}/directory-submissions/{submissionId}/packs/generate",
      "patch /projects/{projectId}/directory-submissions/{submissionId}/packs",
      "post /projects/{projectId}/directory-submissions/{submissionId}/packs/verify-video",
      "post /projects/{projectId}/directory-submissions/{submissionId}/packs/revisions",
      "get /projects/{projectId}/directory-submissions/{submissionId}/packs/revisions",
      "get /projects/{projectId}/directory-submissions/{submissionId}/packs/compare",
      "get /projects/{projectId}/directory-submissions/{submissionId}/packs/revisions/{number}/download",
    ],
  },
  // Features that are not yet on for everyone. docs/README.md keeps a feature
  // off the public docs until its flag is on for everyone the page is for.
  // Document each group when its rollout finishes.
  // Production traffic (PT-1 pilot, production-traffic-enabled): the OTLP
  // receiver an MCP server's exporter sends to, the members' review reads and
  // the admins' credential and ingest routes.
  {
    features: ["production-traffic"],
    routes: [
      "post /projects/{projectId}/otlp/v1/traces",
      "get /projects/{projectId}/production/counts",
      "get /projects/{projectId}/production/calls",
      "get /projects/{projectId}/production/credentials",
      "post /projects/{projectId}/production/credentials",
      "post /projects/{projectId}/production/credentials/{credentialId}/rotate",
      "delete /projects/{projectId}/production/credentials/{credentialId}",
      "put /projects/{projectId}/production/ingest",
    ],
  },
  // Agent browsers and the API session browser (hosted-browser rollout).
  {
    features: ["hosted-browser"],
    routes: [
      "post /browser-sessions/session",
      "post /browser-sessions/sessions",
      "post /browser-sessions/command",
      "post /browser-sessions/note",
      "post /browser-sessions/trace",
      "post /browser-sessions/artifact",
      "post /browser-sessions/close",
      "post /chat-sessions/{sessionId}/browser/open",
      "post /chat-sessions/{sessionId}/browser/command",
      "post /chat-sessions/{sessionId}/browser/note",
      "post /chat-sessions/{sessionId}/browser/trace",
      "post /chat-sessions/{sessionId}/browser/artifact",
      "post /chat-sessions/{sessionId}/browser/close",
      "post /chat-sessions/browser",
    ],
  },
  // Sandbox images and resetting a computer to its image.
  {
    features: ["sandbox-images"],
    routes: [
      "get /projects/{projectId}/images",
      "post /projects/{projectId}/images",
      "get /projects/{projectId}/images/{imageId}",
      "patch /projects/{projectId}/images/{imageId}",
      "delete /projects/{projectId}/images/{imageId}",
      "get /projects/{projectId}/images/{imageId}/builds",
      "post /projects/{projectId}/images/{imageId}/build",
      "post /projects/{projectId}/images/{imageId}/promote",
      "post /projects/{projectId}/images/{imageId}/use",
      "post /projects/{projectId}/computer/reset",
      "post /projects/{projectId}/images/validate",
    ],
  },
  // GitHub Checks repositories (the Integrations tab beta).
  {
    features: ["github-checks"],
    routes: [
      "get /organizations/{organizationId}/eval-check-repos",
      "post /organizations/{organizationId}/eval-check-repos",
    ],
  },
  // The MCP registry.
  {
    features: ["org-registry"],
    routes: [
      "get /registry/directory-servers",
      "get /registry/directory-servers/{idOrName}",
      "get /registry/directory-sources",
      "get /projects/{projectId}/registry/servers",
      "get /projects/{projectId}/registry/connections",
      "post /projects/{projectId}/registry/directory-installs",
      "post /projects/{projectId}/registry/installs",
      "delete /projects/{projectId}/registry/installs/{registryServerId}",
    ],
  },
  // Agent plugins.
  {
    features: ["plugins"],
    routes: [
      "get /projects/{projectId}/plugins",
      "get /plugin-versions/{pluginVersionId}",
    ],
  },
  // Cloud project skills. Server skills (skills over MCP) stay documented.
  {
    features: ["skills"],
    routes: [
      "get /projects/{projectId}/skills",
      "get /projects/{projectId}/skills/{skillId}",
    ],
  },
  // Named-environment writes. Listing, resolving, archiving and ad hoc
  // environments stay documented.
  {
    features: ["environments"],
    routes: [
      "post /projects/{projectId}/environments",
      "patch /projects/{projectId}/environments/{environmentId}",
      "post /projects/{projectId}/environments/{environmentId}/name",
      "post /projects/{projectId}/environments/{environmentId}/restore",
    ],
  },
  // The pre-run disclosure for a suite launch plan.
  {
    reason: "Not shown to everyone yet, and it has no per-organization gate.",
    routes: ["get /projects/{projectId}/eval-suites/{suiteId}/run-disclosure"],
  },
  {
    features: ["evals-preview", "session-review"],
    routes: [
      "get /projects/{projectId}/review-findings/resolution",
      "post /projects/{projectId}/review-findings/evaluator-draft",
    ],
  },
  {
    features: ["evals-preview"],
    routes: [
      "get /projects/{projectId}/eval-runs/{runId}/iterations/{iterationId}/origin",
      "post /projects/{projectId}/eval-benchmarks/plan",
      "post /projects/{projectId}/eval-benchmarks/pin",
      "post /projects/{projectId}/eval-benchmarks/run",
      "get /projects/{projectId}/eval-suites/{suiteId}/environments/{environmentId}/personas/{personaId}/accounts",
      "put /projects/{projectId}/eval-suites/{suiteId}/environments/{environmentId}/personas/{personaId}/accounts",
      "get /projects/{projectId}/eval-coverage",
      "post /projects/{projectId}/eval-goals/decide",
      "post /projects/{projectId}/eval-goals/review",
      "post /projects/{projectId}/eval-goals/explore",
      "get /projects/{projectId}/eval-journeys",
      "post /projects/{projectId}/eval-journeys/estimate",
      "post /projects/{projectId}/eval-journeys/run",
      "post /projects/{projectId}/eval-journeys",
      "get /projects/{projectId}/eval-journeys/revisions/{revisionId}",
      "get /projects/{projectId}/eval-suites/{suiteId}/cases/{caseId}/journey",
      "put /projects/{projectId}/eval-suites/{suiteId}/cases/{caseId}/journey",
    ],
  },
  // Evaluation reports.
  {
    features: ["evaluation-reports"],
    routes: [
      "get /report-preferences",
      "patch /report-preferences",
      "post /projects/{projectId}/reports",
      "get /projects/{projectId}/reports",
      "get /projects/{projectId}/reports/{reportId}",
      "post /projects/{projectId}/reports/{reportId}/continue",
      "post /projects/{projectId}/reports/{reportId}/export",
      "get /report-event-status",
      "post /projects/{projectId}/reports/{reportId}/event-subscriptions",
      "post /projects/{projectId}/reports/{reportId}/event-subscriptions/unsubscribe",
    ],
  },
  // The unified sessions feed.
  {
    features: ["unified-sessions"],
    routes: ["get /projects/{projectId}/sessions"],
  },
  // A harness client's native built-in tools.
  {
    features: [
      "claude-code-harness",
      "codex-harness",
      "cursor-harness",
      "copilot-cli-harness",
      "opencode-harness",
      "client-agent-loop",
    ],
    routes: ["get /harness/{harnessId}/builtin-tools"],
  },
];

const KNOWN_UNDOCUMENTED = new Set(
  UNDOCUMENTED_GROUPS.flatMap((group) => group.routes),
);

/**
 * The complete set of operations the spec advertises as needing NO credential.
 *
 * Written out rather than derived, because "this endpoint is public" is the
 * single highest-consequence claim the spec makes and it must not be reachable
 * by accident. The spec sets `security: [{ bearerAuth: [] }]` globally, and an
 * operation opts out with `security: []` — a two-character edit, in a file
 * nobody diffs line by line, that turns an authenticated endpoint into an open
 * one. Before this list existed the drift test read the GLOBAL requirement,
 * found it, and passed every operation regardless of what it declared for
 * itself.
 *
 * Both directions are checked: a new `security: []` that is not listed here
 * fails, and an entry here that no longer declares it fails too.
 *
 * Adding to this list is a security decision. The two that are on it serve
 * static, project-agnostic host/model metadata that Convex also exposes
 * unauthenticated, and they mount BEFORE the v1 bearer middleware so that
 * zero-credential consumers — the OSS CLI's `mcpjam compat`, the SDK's
 * catalog default, share-link previews — work at all.
 */
const PUBLIC_OPERATIONS = new Set(["get /host-catalog", "get /models"]);
// Registry directory reads are guest-allowed (minted guest bearer) but stay
// OUT of this set: they declare bearerAuth. Anonymous MCP callers arrive
// with a guest token, not with no token. Do not add them here.

/** Hono `:param` + the `/api/v1` mount prefix -> OpenAPI `{param}`, unprefixed. */
function normalizePath(path: string): string {
  return path.replace(/^\/api\/v1/, "").replace(/:([A-Za-z0-9_]+)/g, "{$1}");
}

/** `{ method, path }` keys for every real HTTP route the v1 router serves. */
function appInventory(): Set<string> {
  const inventory = new Set<string>();
  for (const route of v1Routes.routes) {
    const method = route.method.toUpperCase();
    // Skip middleware (registered as `ALL` via `.use("*")`) and non-HTTP verbs.
    if (!HTTP_METHODS.has(method)) continue;
    inventory.add(`${method.toLowerCase()} ${normalizePath(route.path)}`);
  }
  return inventory;
}

/** `{ method, path }` keys for every operation the spec documents. */
function specInventory(): Set<string> {
  const inventory = new Set<string>();
  for (const [path, item] of Object.entries(spec.paths)) {
    for (const method of Object.keys(item)) {
      if (!HTTP_METHODS.has(method.toUpperCase())) continue;
      inventory.add(`${method.toLowerCase()} ${path}`);
    }
  }
  return inventory;
}

describe("openapi.json ↔ /api/v1 route parity", () => {
  const appRoutes = appInventory();
  const specRoutes = specInventory();

  it("documents every route the router serves (modulo the baselined backlog)", () => {
    const undocumented = [...appRoutes].filter((r) => !specRoutes.has(r));

    const newlyUndocumented = undocumented
      .filter((r) => !KNOWN_UNDOCUMENTED.has(r))
      .sort();
    expect(
      newlyUndocumented,
      `New /api/v1 routes missing from openapi.json — document them (or, if intentionally internal, add to UNDOCUMENTED_GROUPS with its beta or a reason):\n  ${newlyUndocumented.join(
        "\n  ",
      )}`,
    ).toEqual([]);

    // Keep the baseline honest: a baselined route that is now documented or
    // removed should be dropped from KNOWN_UNDOCUMENTED.
    const staleBaseline = [...KNOWN_UNDOCUMENTED]
      .filter((r) => !undocumented.includes(r))
      .sort();
    expect(
      staleBaseline,
      `Stale UNDOCUMENTED_GROUPS entries (now documented or gone) — remove them:\n  ${staleBaseline.join(
        "\n  ",
      )}`,
    ).toEqual([]);
  });

  it("names a beta the SDK still knows for every route held back for one", () => {
    // A beta that ships loses its key, so its routes must be documented (or
    // given another reason) before this passes again.
    const known = new Set<string>(PLATFORM_FEATURE_KEYS);
    const unknown = UNDOCUMENTED_GROUPS.flatMap((group) =>
      "features" in group
        ? group.features.filter((feature) => !known.has(feature))
        : [],
    );
    expect(unknown).toEqual([]);
    for (const group of UNDOCUMENTED_GROUPS) {
      expect(
        "features" in group ? group.features.length : group.reason.length,
      ).toBeGreaterThan(0);
    }
  });

  it("documents only routes that exist (no phantom spec entries)", () => {
    const phantom = [...specRoutes].filter((r) => !appRoutes.has(r)).sort();
    expect(
      phantom,
      `openapi.json documents paths/methods with no matching route:\n  ${phantom.join(
        "\n  ",
      )}`,
    ).toEqual([]);
  });

  it("requires bearerAuth on every operation except the declared public ones", () => {
    const hasBearer = (entries: unknown): boolean =>
      Array.isArray(entries) &&
      entries.some(
        (entry) =>
          !!entry &&
          typeof entry === "object" &&
          "bearerAuth" in (entry as Record<string, unknown>),
      );
    const globalBearer = hasBearer(spec.security);
    const missing: string[] = [];
    const undeclaredPublic: string[] = [];
    const notActuallyPublic: string[] = [];
    // Every operation the spec still describes, so a PUBLIC_OPERATIONS entry
    // whose operation was DELETED can be caught. The loop below only reaches
    // keys that exist in the spec, so a removed endpoint left its entry sitting
    // in the list with nothing to contradict it — a security list silently
    // drifting from the actual set of open endpoints is the one failure mode a
    // security list must not have.
    const specKeys = new Set<string>();

    for (const [path, item] of Object.entries(spec.paths)) {
      for (const [method, op] of Object.entries(item)) {
        if (!HTTP_METHODS.has(method.toUpperCase())) continue;
        const key = `${method} ${path}`;
        specKeys.add(key);

        // `security: []` is OpenAPI's explicit "this one needs no auth". It
        // OVERRIDES the global requirement, which is exactly why checking
        // `globalBearer` alone was not enough: with a global rule in place,
        // every operation passed, and an operation opting itself out passed
        // silently. That is the shape a public endpoint has, so nothing about
        // the diff would have looked wrong.
        const declaresPublic =
          Array.isArray(op.security) && op.security.length === 0;

        if (declaresPublic) {
          if (!PUBLIC_OPERATIONS.has(key)) undeclaredPublic.push(key);
          continue;
        }
        if (PUBLIC_OPERATIONS.has(key)) notActuallyPublic.push(key);
        if (!globalBearer && !hasBearer(op.security)) missing.push(key);
      }
    }

    expect(
      missing.sort(),
      `Operations without a bearerAuth security requirement:\n  ${missing.join(
        "\n  ",
      )}`,
    ).toEqual([]);
    expect(
      undeclaredPublic.sort(),
      `Operations declaring \`security: []\` (NO AUTH) that are not in PUBLIC_OPERATIONS. Every unauthenticated endpoint is a deliberate decision — add it there with a reason, or give it bearerAuth:\n  ${undeclaredPublic.join(
        "\n  ",
      )}`,
    ).toEqual([]);
    expect(
      notActuallyPublic.sort(),
      `PUBLIC_OPERATIONS entries that no longer declare \`security: []\` — remove them from the list:\n  ${notActuallyPublic.join(
        "\n  ",
      )}`,
    ).toEqual([]);
    const goneFromSpec = [...PUBLIC_OPERATIONS]
      .filter((key) => !specKeys.has(key))
      .sort();
    expect(
      goneFromSpec,
      `PUBLIC_OPERATIONS entries for operations the spec no longer describes — remove them, or the list stops meaning "the unauthenticated endpoints":\n  ${goneFromSpec.join(
        "\n  ",
      )}`,
    ).toEqual([]);
  });

  it("gives every operation an operationId", () => {
    const missing: string[] = [];
    for (const [path, item] of Object.entries(spec.paths)) {
      for (const [method, op] of Object.entries(item)) {
        if (!HTTP_METHODS.has(method.toUpperCase())) continue;
        if (!op.operationId) missing.push(`${method} ${path}`);
      }
    }
    expect(
      missing,
      `Operations missing operationId:\n  ${missing.join("\n  ")}`,
    ).toEqual([]);
  });

  it("declares a requestBody for create/update writes", () => {
    const missing: string[] = [];
    for (const [path, item] of Object.entries(spec.paths)) {
      for (const [method, op] of Object.entries(item)) {
        if (method !== "post" && method !== "patch" && method !== "put") {
          continue;
        }
        const key = `${method} ${path}`;
        if (!op.requestBody && !BODYLESS_WRITES.has(key)) missing.push(key);
      }
    }
    expect(
      missing,
      `Write operations missing a requestBody (add one, or allowlist a genuinely bodyless action):\n  ${missing.join(
        "\n  ",
      )}`,
    ).toEqual([]);
  });

  it("declares a path parameter for every placeholder, and no phantoms", () => {
    // A path item can name a parameter its URL does not contain, or contain one
    // it never names, and nothing else notices: the route still serves, the
    // drift check above still matches on path+method, and the playground just
    // renders the wrong field. `requestEvalRunInsights` shipped with a phantom
    // `scenarioId` and no `runId` — a copy-paste from the surrounding
    // user-testing operations — and was found by a person reading, which is not
    // a mechanism.
    //
    // Both directions, because they are different bugs: a MISSING parameter
    // makes the operation uncallable from a generated client, and a PHANTOM one
    // asks the caller for an id the route will never read.
    const shared = spec.components?.parameters ?? {};
    const resolve = (p: { $ref?: string; name?: string; in?: string }) =>
      p.$ref ? (shared[p.$ref.split("/").pop() ?? ""] ?? {}) : p;

    const problems: string[] = [];
    for (const [path, item] of Object.entries(spec.paths)) {
      const placeholders = new Set(
        [...path.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]!),
      );
      const itemLevel = (
        (item as { parameters?: Array<{ $ref?: string }> }).parameters ?? []
      ).map(resolve);

      for (const [method, op] of Object.entries(item)) {
        if (!HTTP_METHODS.has(method.toUpperCase())) continue;
        const declared = [...itemLevel, ...(op.parameters ?? []).map(resolve)];
        const named = new Set(
          declared.filter((p) => p.in === "path").map((p) => p.name),
        );
        for (const placeholder of placeholders) {
          if (!named.has(placeholder)) {
            problems.push(
              `${method} ${path}: no parameter for {${placeholder}}`,
            );
          }
        }
        for (const name of named) {
          if (name && !placeholders.has(name)) {
            problems.push(
              `${method} ${path}: declares {${name}}, not in the path`,
            );
          }
        }
      }
    }

    expect(problems.sort(), problems.sort().join("\n")).toEqual([]);
  });

  it("matches @mcpjam/sdk/contract swarm goal and swarm authoring limits", () => {
    const schemas = spec.components?.schemas ?? {};
    const arraySchemaOf = (prop: Record<string, unknown> | undefined) => {
      if (!prop) return undefined;
      if (prop.type === "array") return prop;
      const oneOf = prop.oneOf as Array<Record<string, unknown>> | undefined;
      return oneOf?.find((branch) => branch.type === "array");
    };

    for (const schemaName of [
      "GoalCreateRequest",
      "GoalUpdateRequest",
      "SwarmCreateRequest",
      "SwarmUpdateRequest",
    ]) {
      const props = schemas[schemaName]?.properties as
        | Record<string, Record<string, unknown>>
        | undefined;
      expect(props, `Missing schema ${schemaName}`).toBeDefined();

      expect(props!.iterations).toMatchObject({
        minimum: MIN_SWARM_ITERATIONS,
        maximum: MAX_SWARM_ITERATIONS,
      });
      if (props!.sessionsPerTarget) {
        expect(props!.sessionsPerTarget).toMatchObject({
          minimum: MIN_SWARM_ITERATIONS,
          maximum: MAX_SWARM_ITERATIONS,
        });
      }
      expect(props!.maxTurns).toMatchObject({
        minimum: MIN_SWARM_MAX_TURNS,
        maximum: MAX_SWARM_MAX_TURNS,
      });
      expect(arraySchemaOf(props!.environmentIds)).toMatchObject({
        minItems: MIN_SWARM_ENVIRONMENTS,
        maxItems: MAX_SWARM_ENVIRONMENTS,
      });
    }
  });
});
