/**
 * MCPJam Public API — v1 live-MCP surface (Inspector Node).
 *
 * Mounted at `/api/v1`. Resource-oriented, project-scoped routes that wrap the
 * same core helpers as `/api/web/*` (no forked handler logic) and emit the
 * canonical v1 envelope. Covers read diagnostics (validate/doctor/lists),
 * write operations (tools/call, prompts/get, resources/read, OAuth token
 * import, async eval runs — POST creates + detaches; agents poll the GET
 * routes for status, iteration results, and traces), and the catalog reads
 * (me/projects/servers/eval-suites/chat-sessions) proxied over the Convex
 * `/v1/*` surface so this is the ONE public host for the whole API.
 */
import { Hono } from "hono";
import { bearerAuthMiddleware } from "../../middleware/bearer-auth.js";
import { guestRateLimitMiddleware } from "../../middleware/guest-rate-limit.js";
import { passthroughRateLimitMiddleware } from "../../middleware/passthrough-rate-limit.js";
import { mcpEgressRateLimitMiddleware } from "../../middleware/mcp-egress-rate-limit.js";
import { mcpOperationRateLimit } from "../../middleware/mcp-operation-rate-limit.js";
import { provisionSignedInAccount } from "../../middleware/provision-signed-in-account.js";
import { refuseWhileDraining } from "../../services/lifecycle/admission.js";
// The guest allowlist lives in its own module so `requireVerifiedAuth` can
// ask the same question without importing this router (a cycle).
import { isGuestAllowedV1Request } from "./guest-allowed-paths.js";
import servers from "./servers.js";
import serverGroups from "./server-groups.js";
import mockServers from "./mock-servers.js";
import mockRuns from "./mock-runs.js";
import mockSignIns from "./mock-sign-ins.js";
import review from "./review.js";
import climbs from "./climbs.js";
import serverConnections from "./server-connections.js";
import tools from "./tools.js";
import prompts from "./prompts.js";
import resources from "./resources.js";
import serverSkills from "./server-skills.js";
import exporter from "./export.js";
import evals from "./evals.js";
import goalDiscovery from "./goal-discovery.js";
import evalPersonaAccounts from "./eval-persona-accounts.js";
import evalCoverage from "./eval-coverage.js";
import evalJourneys from "./eval-journeys.js";
import clients from "./clients.js";
import harness from "./harness.js";
import builtInTools from "./built-in-tools.js";
import environments from "./environments.js";
import plugins from "./plugins.js";
import skills from "./skills.js";
import goals from "./goals.js";
import personas from "./personas.js";
import secrets from "./secrets.js";
import traceDestinations from "./trace-destinations.js";
import exportDestinations from "./export-destinations.js";
import feedback from "./feedback.js";
import swarms from "./swarms.js";
import swarmInsights from "./swarm-insights.js";
import swarmRunReads from "./swarm-run-reads.js";
import toolErrors from "./tool-errors.js";
import swarmRunLaunch from "./swarm-run-launch.js";
import swarmRunJudge from "./swarm-run-judge.js";
import reports from "./reports.js";
import reportEvents from "./report-events.js";
import swarmGenerateV1 from "./swarm-generate.js";
import scenarios from "./scenarios.js";
import studies from "./studies.js";
import shares from "./shares.js";
import sandboxImages from "./images.js";
import evalBacktest from "./eval-backtest.js";
import evalRunInsights from "./eval-run-insights.js";
import evalIngest from "./eval-ingest.js";
import modelLeases from "./model-leases.js";
import conformanceIngest from "./conformance-ingest.js";
import agent from "./agent.js";
import proposedActionsRoutes from "./proposed-actions.js";
import oauth from "./oauth.js";
import heldConnectors from "./held-connectors.js";
import serverAccounts from "./server-accounts.js";
import catalog from "./catalog.js";
import chatSessions from "./chat-sessions.js";
import sessionExports from "./session-exports.js";
import widgets from "./widgets.js";
import widgetSessions from "./widget-sessions.js";
import registry from "./registry.js";
import organizations from "./organizations.js";
import meFeatures from "./me-features.js";
import reportPreferences from "./report-preferences.js";
import evalChecks from "./eval-checks.js";
import spendBudget from "./spend-budget.js";
import projects from "./projects.js";
import capabilities from "./capabilities.js";
import evalDisclosure from "./eval-disclosure.js";
import publicModels from "./public-models.js";
import hostCatalog from "./host-catalog.js";
import browserSessions from "./browser-sessions.js";
import tunnels from "./tunnels.js";
import readiness from "./readiness.js";
import reportExport from "./report-export.js";
import directoryReviewerAttempts from "./directory-reviewer-attempts.js";
import directorySubmissions from "./directory-submissions.js";
import publishingPacks from "./publishing-packs.js";
import directorySubmissionHandoff from "./directory-submission-handoff.js";
import directoryTestPlans from "./directory-test-plans.js";
import directorySubmissionEvals from "./directory-submission-evals.js";
import conformanceRuns from "./conformance-runs.js";
import productionTrafficOtlp from "./production-traffic-otlp.js";
import productionTrafficReads from "./production-traffic-reads.js";
import productionTrafficAdmin from "./production-traffic-admin.js";
import { v1Error, v1OnError } from "./envelope.js";

const v1 = new Hono();

// Host-compat catalog mounts BEFORE the auth middleware: it serves static
// public host metadata (the same document Convex exposes unauthenticated at
// /public/host-catalog) and must work for zero-credential consumers — the
// OSS CLI (`mcpjam compat`), the SDK's fetchHostCompatCatalog default, and
// share-link previews. GET-only router; no project/user data.
v1.route("/", hostCatalog);
v1.route("/", publicModels);
// The production traffic OTLP receiver also mounts BEFORE the bearer
// middleware: its caller is an OpenTelemetry exporter holding a producer
// credential, which is not a user, and the route verifies that credential
// against Convex itself on every batch. POST-only, one exact path; the
// production traffic reads and admin routes mount below with the user routes.
v1.route("/", productionTrafficOtlp);

// Every v1 live-op route requires bearer auth + guest rate limiting, matching
// the /api/web/* MCP operation routes.
//
// `passthroughRateLimitMiddleware` meters the one credential class the gateway
// does not CHECK. An `sk_` key is validated against WorkOS and metered per key
// id, a guest token is validated and metered per guest id — but an AuthKit JWT
// is deliberately NOT verified here (every route it fronts forwards the bearer
// to Convex, which verifies it against JWKS), and so reached the handlers with
// nothing attached to it at all. Anyone can present one. It runs AFTER the auth
// middleware because the label that middleware sets is the only thing that
// distinguishes an asserted identity from a verified one.
//
// The `slk_`/`dsc_` SERVICE credentials are unmetered here too, and stay that
// way deliberately: each is a single shared secret compared against a
// server-side hash (`surface-service-auth.ts`), so a caller cannot mint one,
// and the surface it fronts is our own bot rather than the public. Their real
// ceiling is the backend's org-keyed budgets, which no gateway limiter can
// substitute for. If a first-party surface ever needs braking, it wants its own
// per-surface budget — not this one, which is keyed on a bearer that costs
// nothing to rotate.
v1.use(
  "*",
  bearerAuthMiddleware,
  passthroughRateLimitMiddleware,
  guestRateLimitMiddleware,
);

// All hosted checks share ten active slots per verified user across replicas.
for (const spendsEgress of [
  "/projects/:projectId/servers/:serverId/doctor",
  "/projects/:projectId/servers/:serverId/validate",
]) {
  v1.use(spendsEgress, mcpEgressRateLimitMiddleware);
}

v1.use("*", async (c, next) => {
  // Authed (non-guest) callers are unaffected. Guests are admitted only on the
  // allowlisted platform-tool routes; everything else is rejected at the
  // boundary so a regression in a deeper layer can't silently expose it.
  if (c.get("guestId") && !isGuestAllowedV1Request(c.req.method, c.req.path)) {
    return v1Error(c, "UNAUTHORIZED", "Guests cannot access this endpoint");
  }
  return next();
});

// Someone who signs in through the hosted MCP server or the CLI never opens the
// web app, which is what creates an MCPJam account. Create it before any route
// resolves them, once per user per replica. Never refuses a request.
v1.use("*", provisionSignedInAccount);

// MJ-012, per server: the same budget `/api/web` puts on its tools, resources
// and prompts routes, keyed on (verified principal, `:serverId`, family) and
// shared with them — a caller does not get a second budget by switching
// surfaces. See `mcp-operation-rate-limit.ts`. `/*` also matches the bare
// listing path (`.../tools`). Registered after the guest gate so a request it
// turns away never spends a budget.
for (const family of ["tools", "resources", "prompts"] as const) {
  v1.use(
    `/projects/:projectId/servers/:serverId/${family}/*`,
    mcpOperationRateLimit(family),
  );
}

/**
 * The v1 routes that start eval runs: every route in `evals.ts` that calls
 * `launchEvalRun`. Refused while this process drains, and registered ahead of
 * the mounts, so a refused launch reaches no router.
 */
export const V1_EVAL_LAUNCH_ROUTES = [
  "/projects/:projectId/climbs/:climbId/launch",
  "/projects/:projectId/eval-runs",
  "/projects/:projectId/eval-run-groups",
  "/projects/:projectId/eval-runs/:runId/rerun",
  "/projects/:projectId/eval-description-experiments/:experimentId/start",
] as const;
v1.on("POST", [...V1_EVAL_LAUNCH_ROUTES], refuseWhileDraining("eval_run"));

/**
 * The conformance start route, refused while draining like eval launches. Its
 * per-user limit is spent inside the start (`startHostedConformanceRun`), so a
 * refused request or a retry of an existing run costs nothing.
 */
export const V1_CONFORMANCE_START_ROUTE =
  "/projects/:projectId/servers/:serverId/conformance-runs";
v1.on(
  "POST",
  V1_CONFORMANCE_START_ROUTE,
  refuseWhileDraining("conformance_run"),
);

// Each sub-router declares full resource paths; mount them all at the root.
v1.route("/", servers);
// Server groups (immutable standalone server snapshots). Guest-DENIED: the
// Convex reads are membership-gated and creating one is a member write, so
// there is no share-link flow that needs them.
v1.route("/", serverGroups);
// Mock servers (guest-DENIED by default).
v1.route("/", mockServers);
v1.route("/", mockRuns);
v1.route("/", mockSignIns);
// Session review and climbs (guest-DENIED by default; the backend holds the flags).
v1.route("/", review);
v1.route("/", climbs);
v1.route("/", serverConnections);
v1.route("/", tools);
v1.route("/", prompts);
v1.route("/", resources);
v1.route("/", serverSkills);
v1.route("/", exporter);
v1.route("/", evals);
v1.route("/", evalPersonaAccounts);
v1.route("/", evalCoverage);
v1.route("/", goalDiscovery);
v1.route("/", evalJourneys);
v1.route("/", readiness);
// Evaluation report PDFs (guest-DENIED: a report belongs to a project member).
v1.route("/", reportExport);
// Reviewer sign-in attempts, under their submission: guest-DENIED like it.
v1.route("/", directoryReviewerAttempts);
// Directory submissions and the directory flows they rehearse. Guest-DENIED
// by default (no GUEST_ALLOWED_V1_RULES entry): writes need a project member,
// and a run started here dials the submission's server.
v1.route("/", directorySubmissions);
v1.route("/", directorySubmissionHandoff);
v1.route("/", publishingPacks);
v1.route("/", directoryTestPlans);
v1.route("/", directorySubmissionEvals);
v1.route("/", conformanceRuns);
v1.route("/", clients);
v1.route("/", harness);
// MCPJam's own built-in tool definitions — static, and the same text for every
// caller. Guest-DENIED by default (they are not on the allowlist): the browser
// capability is never advertised to a guest turn, so a guest reading its
// schemas would be reading about something they cannot be given.
v1.route("/", builtInTools);
// Project Environments (named execution bundles for suites and journeys) stay
// OFF the guest allowlist — reads need project membership and every write needs
// project admin. Distinct from the Computer sandbox images below.
v1.route("/", environments);
// Agent Plugins — READ-ONLY (list + version detail). Guest-DENIED by default
// (no GUEST_ALLOWED_V1_RULES entry): the Convex reads are member-gated
// anyway, and there is no share-link flow that needs plugin inventory.
v1.route("/", plugins);
// Cloud Skills — READ-ONLY (list + detail). Authoring stays on `/api/web` and
// stays behind the backend's `skills-enabled` gate; these reads are ungated,
// matching the backend where reads and deletes are never gated. Guest-DENIED
// by default (no GUEST_ALLOWED_V1_RULES entry): the Convex reads are
// member-gated, and a share-link visitor has no business enumerating skills.
v1.route("/", skills);
// Goals + goal runs — the public API for Swarms, with the pre-rename
// `/journeys` paths kept alongside as deprecated aliases.
// Guest-DENIED by default: no GUEST_ALLOWED_V1_RULES entry matches them, and
// none should — a goal run spends hosted-model credits.
// GENERATION MOUNTS FIRST, and the order is load-bearing rather than
// stylistic: `/personas/generate` and `/goals/generate` are static segments
// that would otherwise be matched by the `:personaId` / `:goalId` params in
// the routers below, turning both endpoints into 404s for a resource called
// "generate". Registering them ahead of the parameterised routes is the fix;
// keeping them in their own module is what makes the requirement visible.
v1.route("/", swarmGenerateV1);
v1.route("/", goals);
// Personas and swarm containers — the authoring half of Swarms. Same beta
// gate, same guest denial: authoring is a member-only surface end to end.
v1.route("/", personas);
// PROJECT SECRETS — the credential a real workflow needs, as a first-class
// resource. WRITE-ONLY: nothing here returns a value, ever. Guest-DENIED by
// default (`guest-allowed-paths.ts` is default-deny and there is deliberately
// NO entry for `/secrets` — adding one would be the single change that breaks
// the guarantee).
v1.route("/", secrets);
// TRACE DESTINATIONS — where an organization's traces are STREAMED. Header
// values are WRITE-ONLY: nothing here returns one, ever. Guest-DENIED on the
// same terms as secrets (`guest-allowed-paths.ts` is default-deny and there is
// deliberately NO entry for `/trace-destinations`).
v1.route("/", traceDestinations);
// EXPORT DESTINATIONS: an organization's own bucket for session exports.
// Credentials are write-only; guest-DENIED like trace destinations.
v1.route("/", exportDestinations);
// PLATFORM FEEDBACK (`send_feedback`) — a signed-in caller's report about
// MCPJam itself, stored in MCPJam's own database and sent to the MCPJam team.
// Guest-DENIED: `guest-allowed-paths.ts` is default-deny and there is
// deliberately NO entry for `/feedback`. Anonymous reports would need their
// own IP-keyed brake first; until then a guest gets the 401 and is asked to
// sign in.
v1.route("/", feedback);
v1.route("/", swarms);
// The insights layer over runs: scorecards, findings, wave insights. Reads are
// ungated (an empty result leaks nothing); REQUESTING wave insights spends
// against the org's shared daily ledger.
v1.route("/", swarmInsights);
// One swarm run and its sessions. Reads; Convex checks project membership.
v1.route("/", swarmRunReads);
// A run's failed tool calls, grouped. A read of up to 20 seconds; Convex
// checks project membership.
v1.route("/", toolErrors);
// Launching, planning, stopping and resuming a swarm run. Launching SPENDS;
// launch and resume are refused while this process drains.
v1.route("/", swarmRunLaunch);
v1.route("/", swarmRunJudge);
// Evaluation reports, in beta behind the backend's `evaluation-reports` gate.
// Approving checkpoint 2 launches paid runs and is refused while this process
// drains. Guest-DENIED: no GUEST_ALLOWED_V1_RULES entry matches these.
v1.route("/", reports);
v1.route("/", reportEvents);
// Scenarios — publishing a project environment for user testing. WRITES, so
// they live here rather than in the read-proxy catalog. Guest-DENIED by
// default: no GUEST_ALLOWED_V1_RULES entry matches these, and the existing
// scenario guest GETs (which share-link flows depend on) stay exactly as they
// are until a guest security review says otherwise.
v1.route("/", scenarios);
// Studies — the list, one study's merged read, and everything you do with a
// study ONCE IT EXISTS: read what it produced, and control who can reach it.
// `scenarios.ts` above owns publishing (keyed by environment, because the study
// does not exist yet); this is keyed by the study.
//
// The deprecated `/user-testing/scenarios` paths are registered here too, from
// the same handlers, and carry `Deprecation: true`. Guest reach is unchanged by
// the rename: the two `/studies` GETs are allowlisted because their
// `/scenarios` predecessors were, GET-ONLY because a write now shares the
// detail path; everything else stays guest-DENIED.
v1.route("/", studies);
// Unified share control plane. Guest-DENIED (no GUEST_ALLOWED_V1_RULES
// entry). Existing user-testing share endpoints stay as wrappers.
v1.route("/", shares);
// Computer sandbox images stay OFF the guest allowlist (no
// GUEST_ALLOWED_V1_RULES entry) — every operation requires an authenticated,
// project-scoped caller.
v1.route("/", sandboxImages);
v1.route("/", evalBacktest);
v1.route("/", evalRunInsights);
v1.route("/", evalIngest);
// Model leases for SDK evals running outside the platform. Guest-DENIED by
// default (no GUEST_ALLOWED_V1_RULES entry) — every lease this mints can
// spend hosted-model credits. Mounted beside eval-ingest because the two are
// the same CI caller: one asks for inference, the other reports the results.
v1.route("/", modelLeases);
v1.route("/", conformanceIngest);
// Headless agent turn (Slack bot terminal). Guest-DENIED by default (no
// GUEST_ALLOWED_V1_RULES entry) — every turn spends hosted-model credits.
v1.route("/", agent);
// Executing an action a human approved in Slack. Guest-DENIED by default (no
// GUEST_ALLOWED_V1_RULES entry) — every approved action spends.
v1.route("/", proposedActionsRoutes);
v1.route("/", oauth);
v1.route("/", heldConnectors);
// SERVER ACCOUNTS — the accounts a saved server signs in with. Tokens are
// WRITE-ONLY: nothing here returns one. Guest-DENIED: `guest-allowed-paths.ts`
// is default-deny and there is deliberately NO entry for `/accounts`.
v1.route("/", serverAccounts);
// Agent Playground — the conversational turn plus the trace/detail reads.
// MOUNTED BEFORE `catalog`, and the order is load-bearing rather than
// stylistic: `catalog` owns the `GET /chat-sessions` LISTING, and these are
// its subpaths. Registering the listing first would not shadow them today
// (Hono matches the full path), but the proxy is the module that grows
// catch-alls, and a `/chat-sessions/*` forward added there would silently
// turn the turn route into a Convex 404. Guest-DENIED by default: the
// allowlist entry is the exact-match `/^\/chat-sessions$/`, so no subpath
// here matches it, and a turn spends hosted-model credits.
v1.route("/", chatSessions);
// Session exports: full transcripts as files to download, private to the
// requester. Guest-DENIED by default (no GUEST_ALLOWED_V1_RULES entry).
v1.route("/", sessionExports);
// Headless MCP App widget render. Guest-DENIED by default (no
// GUEST_ALLOWED_V1_RULES entry) — it launches a browser and executes the
// caller's tool. Its own per-replica Chromium cap lives in the module.
v1.route("/", widgets);
v1.route("/", widgetSessions);
v1.route("/", catalog);
// Registry — directory search/detail/sources (guest-allowed reads) plus
// project-scoped card/connection reads and install/uninstall writes. Mounted
// after auth middleware. Directory reads stay OUT of PUBLIC_OPERATIONS:
// bearer is always required; anonymous MCP callers arrive with minted guest
// tokens.
v1.route("/", registry);
// Organizations — READ ONLY, and the only organization route there is. It
// exists so a caller can discover the `organizationId` that `/v1/projects`
// filters by; org/member/role/billing writes stay off every machine surface.
// Guest-DENIED by default (no GUEST_ALLOWED_V1_RULES entry), like `/me`.
v1.route("/", organizations);
// Which gated features are on for the caller, so a surface can hide a beta
// they don't have. Guest-DENIED by default, like `/me`.
v1.route("/", meFeatures);
v1.route("/", reportPreferences);
v1.route("/", evalChecks);
v1.route("/", spendBudget);
v1.route("/", projects);
// What the caller may do here, asked before they try. A planning read for
// agents on the static surfaces (MCP catalog, CLI tree, agent registry), which
// cannot advertise a per-org beta. Guest-DENIED by default like every other
// project read.
v1.route("/", capabilities);
// The pre-run disclosure for an eval suite launch plan — G4b, the inspector
// half of Evals v2 Lane G. Guest-allowed (see guest-allowed-paths.ts): a
// guest can already launch a run at POST /eval-suites/:id/runs, so denying
// them the disclosure that describes what that run does is the one gap that
// would actually matter.
v1.route("/", evalDisclosure);
v1.route("/", tunnels);
v1.route("/", browserSessions);
// Production traffic (PT-1): members read counts and calls, metadata only;
// admins manage producer credentials and the ingest switch. Convex checks
// both with the caller's own bearer. Guest-DENIED by default (no
// GUEST_ALLOWED_V1_RULES entry).
v1.route("/", productionTrafficReads);
v1.route("/", productionTrafficAdmin);

v1.onError((error, c) => v1OnError(error, c));

export default v1;
