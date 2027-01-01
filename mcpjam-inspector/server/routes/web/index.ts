import turnAuthorization from "./turn-authorization.js";
import chatPersistence from "./chat-persistence.js";
import pluginFormAnswers from "./plugin-form-answers.js";
import pluginInstances from "./plugin-instances.js";
import oauthConnections from "./oauth-connections.js";
import { Hono } from "hono";
import { mapWebBoundaryError } from "./boundary-error.js";
import {
  agentRouteCapture,
  isAgentRequestPath,
} from "../../utils/agent-failure-capture.js";
import { webError, webErrorFromRoute } from "./errors.js";
import { bearerAuthMiddleware } from "../../middleware/bearer-auth.js";
import { requireVerifiedAuth } from "../../middleware/require-verified-auth.js";
import { denyGuests } from "../../middleware/deny-guests.js";
import { guestRateLimitMiddleware } from "../../middleware/guest-rate-limit.js";
import { audioDailyLimitMiddleware } from "../../middleware/audio-daily-limit.js";
import { conformanceRunRateLimitMiddleware, eventsRequestRateLimitMiddleware, taskRequestRateLimitMiddleware } from "../../middleware/conformance-run-rate-limit.js";
import {
  mcpEgressRateLimitMiddleware,
  promoteServerCheck,
} from "../../middleware/mcp-egress-rate-limit.js";
import { passthroughRateLimitMiddleware } from "../../middleware/passthrough-rate-limit.js";
import { mcpOperationRateLimit } from "../../middleware/mcp-operation-rate-limit.js";
import { serverConnectionPollRateLimitMiddleware } from "../../middleware/server-connection-poll-rate-limit.js";
import servers from "./servers.js";
import tools from "./tools.js";
import resources from "./resources.js";
import tasksWeb from "./tasks.js";
import eventsWeb from "./events.js";
import eventsRelay from "./events-relay.js";
import prompts from "./prompts.js";
import chatV2 from "./chat-v2.js";
import chatPrepare from "./chat-prepare.js";
import { onboardingTurnTraceMiddleware } from "../../services/plugin-host/onboarding-trace.js";
import mcpjamAgent from "./mcpjam-agent.js";
import { platformAgentGate } from "../../middleware/platform-agent-gate.js";
import audioTranscriptions from "../mcp/audio-transcriptions.js";
import scenarios from "./scenarios.js";
import swarmRuns from "./swarm-runs.js";
import swarmGenerate from "./swarm-generate.js";
import { harnessForwardingApprovals } from "./harness-forwarding.js";
import { harnessWidgets } from "./harness-widget.js";
import { harnessMcp } from "./harness-mcp.js";
import sharedSignInProxy from "./shared-sign-in-proxy.js";
import mockMcp, { mockDoorMiddleware } from "./mock-mcp.js";
import { registerMockInProcessHandler } from "../../services/mock/registry.js";
import { inProcessMockHandler } from "../../services/mock/route.js";
import apps from "./apps.js";
import evals from "./evals.js";
import environments from "./environments.js";
import oauthWeb from "./oauth.js";
import serverSecretsWeb from "./server-secrets.js";
import exporter from "./export.js";
import guestSession from "./guest-session.js";
import serverConnectionsWeb from "./server-connections.js";
import guestToken from "./guest-token.js";
import chatHistory from "./chat-history.js";
import { autofillRoutes } from "../shared/conformance-autofill.js";
import conformanceWeb from "./conformance.js";
import conformanceShared from "./conformance-shared.js";
import sharedResources from "./shared-resources.js";
import conformanceShareCard from "./conformance-share-card.js";
import { hostedServerFeatureRoutes } from "../shared/server-feature-observations.js";
import score from "./score.js";
import bench from "./bench.js";
import apiKeys from "./api-keys.js";
import authSession from "./auth-session.js";
import computers from "./computers.js";
import skills from "./skills.js";
import serverSkills from "./server-skills.js";
import caniuse from "./caniuse.js";
import capabilitiesRoute from "./capabilities.js";
import mrtrContinuation from "./mrtr-continuation.js";
import registryWeb from "./registry.js";
import browserProfiles from "./browser-profiles.js";
import clientFlags from "./flags.js";
import orgGatewayTest from "./org-gateway-test.js";
import webmcpInspector from "../mcp/webmcp-inspector.js";
import { HOSTED_MODE } from "../../config.js";
import { requireServiceCredentialRoute } from "../../middleware/require-service-credential.js";
import { fetchGuestJwks } from "../../utils/guest-session-source.js";

const web = new Hono();

// Require bearer auth + guest rate limiting on MCP operation routes
web.use(
  "/apps/plugin-instances/*",
  bearerAuthMiddleware,
  guestRateLimitMiddleware,
);
web.use("/plugin-forms/*", bearerAuthMiddleware, guestRateLimitMiddleware);
web.use("/servers/*", bearerAuthMiddleware, guestRateLimitMiddleware);
web.use("/tools/*", bearerAuthMiddleware, guestRateLimitMiddleware);
web.use("/resources/*", bearerAuthMiddleware, guestRateLimitMiddleware);
web.use("/tasks/*", bearerAuthMiddleware, guestRateLimitMiddleware);
// MCP Events (hosted): discovery/poll dial the caller's server; viewer-token,
// simulate and slot-state re-check project Events access with the caller's
// bearer before touching the inbox with the admin token.
web.use("/events/*", bearerAuthMiddleware, guestRateLimitMiddleware);
// The local app's way to an MCPJam webhook URL. Outside `/events/*`, whose
// per-server budget meters calls to the caller's MCP server. A conformance run
// polls, so a guest gets the polling budget, not the shared 60 a minute.
web.use("/events-relay/*", bearerAuthMiddleware, serverConnectionPollRateLimitMiddleware);
web.use("/prompts/*", bearerAuthMiddleware, guestRateLimitMiddleware);
web.use("/scenarios/*", bearerAuthMiddleware, guestRateLimitMiddleware);
// Swarm (journey-execution) launch route — member-gated. The runner-control
// API it fronts is LAUNCHER-gated + project-member-gated server-side.
web.use("/swarm/*", bearerAuthMiddleware, guestRateLimitMiddleware);
web.use("/evals/*", bearerAuthMiddleware, guestRateLimitMiddleware);
// Project Environment reads — member-gated server-side by the Convex query the
// route fronts; client exposure is gated by the `project-environments-enabled`
// flag. Read-only and narrowly projected (never the full runtime spec).
web.use("/environments/*", bearerAuthMiddleware, guestRateLimitMiddleware);
// Export opens an ephemeral MCP connection per call. It had no bearer
// middleware of its own, so no limiter below could see who was calling.
web.use("/export/*", bearerAuthMiddleware, guestRateLimitMiddleware);
web.use(
  "/chat-v2",
  bearerAuthMiddleware,
  guestRateLimitMiddleware,
  // A plugin onboarding turn records its phases; any other passes through.
  onboardingTurnTraceMiddleware,
);
// Setting up a chat's computer before its first message is for members only.
web.use(
  "/chat/*",
  bearerAuthMiddleware,
  guestRateLimitMiddleware,
  denyGuests("Setting up a computer"),
);
// MCPJAM_PLATFORM_AGENT=off answers every agent route here, ahead of auth.
web.use("/mcpjam-agent", platformAgentGate);
web.use("/mcpjam-agent/*", platformAgentGate);
web.use("/mcpjam-agent", bearerAuthMiddleware, guestRateLimitMiddleware);
web.use(
  "/mcpjam-agent/widget-content",
  bearerAuthMiddleware,
  guestRateLimitMiddleware,
);
web.use("/chat-history/*", bearerAuthMiddleware, guestRateLimitMiddleware);
web.use("/conformance/*", bearerAuthMiddleware, guestRateLimitMiddleware);
web.use("/shared/*", bearerAuthMiddleware, guestRateLimitMiddleware);
// Conformance runs dial a caller-named third party, so they carry a per-IP
// ceiling on top of the per-guest one — guest identities are free to mint, and
// only the IP bounds how much of our egress a single actor can spend.
//
// Scoped to the routes that START work. `/oauth/authorize` and
// `/oauth/complete` are the continuation of a run already paid for: charging
// them would let `/oauth/start` spend the last slot and then 429 the callback,
// stranding a session that can never finish. One run, one debit.
for (const startsWork of [
  "/conformance/protocol",
  "/conformance/apps",
  "/conformance/oauth/start",
]) {
  web.use(startsWork, conformanceRunRateLimitMiddleware);
}
// Bound all requests. Charge a start only after checking the launch or claim.
web.use("/conformance/events", eventsRequestRateLimitMiddleware);
web.use("/conformance/tasks", taskRequestRateLimitMiddleware);
web.post("/servers/checks/promote", promoteServerCheck);
// All hosted checks share ten active slots per verified user across replicas.
// A canvas refresh connects, captures and probes, so it takes a slot too.
for (const spendsEgress of [
  "/servers/doctor",
  "/servers/validate",
  "/servers/canvas/refresh",
]) {
  web.use(spendsEgress, mcpEgressRateLimitMiddleware);
}
// Connector Bench. Listed path-by-path rather than as `/bench/*` because
// `/bench/results/:secret` must stay reachable with no session at all — the
// secret in the URL is the credential, exactly as on `/score`. The per-IP
// ceiling on the two routes that START work lives inside the router, next to
// the egress it bounds.
for (const memberGated of [
  "/bench/preflight",
  "/bench/quotes",
  "/bench/runs",
  "/bench/runs/*",
]) {
  web.use(memberGated, bearerAuthMiddleware, guestRateLimitMiddleware);
}
// Org-registry derivation carries a per-IP ceiling on top of the per-guest
// one. The route consumes that bucket only after it asks the backend whether
// this caller may add to the project's organization and before any egress.
web.use("/registry/*", bearerAuthMiddleware, guestRateLimitMiddleware);
// Hosted MRTR continuation resume/cancel (MCP 2026-07-28 §12.5). Bearer +
// guest rate limit like every MCP-operation route; the resume path re-drives a
// tool/prompt/resource leg against a freshly-authorized manager.
web.use("/mrtr/*", bearerAuthMiddleware, guestRateLimitMiddleware);
web.use("/server/*", bearerAuthMiddleware, guestRateLimitMiddleware);
// A mock server's HTTP door. Its own chain (bearer auth, guest refusal) answers
// in JSON-RPC, so it does not take the guest limiter above.
web.use("/mock-mcp/*", ...mockDoorMiddleware);
// `/computers/exec` runs commands — bearer required. `/computers/config` is
// deliberately open: it returns only a boolean and a public URL, and the
// client needs it before any authed flow to know where the terminal lives.
web.use("/computers/exec", bearerAuthMiddleware, guestRateLimitMiddleware);
// Voice transcription is billed per audio-minute against MCPJam's own provider
// balance, so it is metered on TWO keys. The per-guest limiter above bounds one
// identity; `audioDailyLimitMiddleware` bounds the IP, because a guest identity
// is free to mint (10/min per IP) and a per-identity budget alone therefore
// bounds a polite caller and nothing else.
web.use(
  "/audio/*",
  bearerAuthMiddleware,
  guestRateLimitMiddleware,
  audioDailyLimitMiddleware,
);

// The WebMCP Inspector, hosted. The SAME router the local inspector mounts at
// `/api/mcp/webmcp`, which is unreachable here — `/api/mcp/*` is 410'd in
// hosted mode — so it moves to the family that hosted actually serves.
//
// `requireVerifiedAuth` is the load-bearing part and is NOT redundant with the
// bearer middleware beside it. That one validates `sk_` keys and guest tokens
// but lets an unrecognized WorkOS JWT through unverified, on the stated
// understanding that routes forward the bearer to Convex and let Convex judge
// it. This router does that only when it establishes a session; afterwards it
// serves commands from an in-process map, and nothing downstream re-checks the
// caller. Without verification here, a bearer of any shape plus a session id
// would drive somebody else's browser.
//
// Gated on HOSTED_MODE together with the router it guards, and it has to be:
// LOCALLY this prefix already has an occupant. `/api/web/webmcp/sessions/:id/
// frames` is the viewport frame socket, registered on the root app (a WS
// upgrade cannot come from a sub-router) but AFTER `app.route("/api/web", ...)`
// — so a `/webmcp/*` middleware registered here runs in front of it. It
// authenticates with a token on `Sec-WebSocket-Protocol` and carries no
// `Authorization` header, so `requireVerifiedAuth` refuses the upgrade and the
// stream dies at 1006 before it opens.
if (HOSTED_MODE) {
  web.use(
    "/webmcp/*",
    bearerAuthMiddleware,
    requireVerifiedAuth(),
    guestRateLimitMiddleware,
  );
}
// Cloud Skills are a project-MEMBERSHIP resource in Convex
// (`convex/projectSkills.ts`); every op needs a bearer (forwarded to Convex for
// authz). Guests are closed out HERE and not left to the backend: every
// endpoint on this router resolves a `signedIn*` function, so a guest bearer
// could only ever be refused — the guest-reachable `*ForRuntimeExecution`
// variants are used by the harness path, never by these routes. Verify the
// caller here because skill creation parses a document before calling Convex.
web.use(
  "/skills/*",
  bearerAuthMiddleware,
  guestRateLimitMiddleware,
  denyGuests("Cloud Skills"),
  requireVerifiedAuth(),
);
web.use(
  "/browser-profiles/*",
  bearerAuthMiddleware,
  guestRateLimitMiddleware,
  denyGuests("Browser profiles"),
);
web.use("/server-skills/*", bearerAuthMiddleware, guestRateLimitMiddleware);
// Dials an admin-typed gateway URL once Convex confirms the caller's admin
// role, so the bearer is verified here before anything else runs.
web.use(
  "/org-gateway-test",
  bearerAuthMiddleware,
  guestRateLimitMiddleware,
  denyGuests("Gateway tests"),
  requireVerifiedAuth(),
);
web.use(
  "/apps/mcp-apps/widget-content",
  bearerAuthMiddleware,
  guestRateLimitMiddleware,
);
web.use("/apps/mcp-apps/view-admissions", bearerAuthMiddleware, guestRateLimitMiddleware);
web.use("/apps/mcp-apps/view-admissions/*", bearerAuthMiddleware, guestRateLimitMiddleware);

// MJ-012. The rate limit for signed-in callers on this family.
//
// `guestRateLimitMiddleware` meters guest bearers, keyed on `guestId`; a
// signed-in AuthKit JWT carries none, so this middleware meters that class
// instead, the same way `/api/v1/*` does.
//
// Registered here, after the per-family `bearerAuthMiddleware` lines rather
// than inside each of them: the middleware reads the `authMethod` label auth
// sets, so it has to run behind it. On a path with no bearer middleware the
// label is absent and this is a no-op. Order against the guest limiter is
// immaterial — the two meter disjoint credential classes.
//
// It covers exactly the families labelled ABOVE. A sub-router that brings its
// own `bearerAuthMiddleware` sets the label only after this mount has already
// run, so it is NOT metered from here and has to mount the limiter alongside
// its own bearer middleware. Labelling at the `web` level instead would double
// charge every family above — nothing in this chain is idempotent.
//
// The routers that do that today: `/api-keys`, `/oauth`, `/oauth/connections`.
// `/xaa` is mounted on the root app beside this router, so it carries the
// limiter in its own protected chain as well.
//
// PER-REPLICA and in memory, like every limiter in this directory: the fleet
// ceiling is 120/min times the replica count. A spike brake, not a budget; the
// real cap stays the backend's org-keyed limits.
web.use("*", passthroughRateLimitMiddleware);

// MJ-012, per server. The limits above budget a caller across everything it
// does; this one budgets how often a caller reaches ONE of its servers on the
// MCP operation routes, keyed on (principal, serverId, route family). See
// `mcp-operation-rate-limit.ts`.
//
// Registered after the per-family `bearerAuthMiddleware` lines, whose verified
// identity it keys on, and after the passthrough limiter, so a request that
// limiter refuses is turned away before this one reads the body.
for (const family of [
  "tools",
  "resources",
  "prompts",
  "tasks",
  "events",
  "apps/plugin-instances",
] as const) {
  web.use(`/${family}/*`, mcpOperationRateLimit(family));
}

web.route("/servers", servers);
web.route("/tools", tools);
web.route("/resources", resources);
web.route("/tasks", tasksWeb);
web.route("/events", eventsWeb);
web.route("/events-relay", eventsRelay);
web.route("/prompts", prompts);
web.route("/scenarios", scenarios);
web.route("/swarm", swarmRuns);
web.route("/swarm", swarmGenerate);
web.route("/evals", evals);
web.route("/environments", environments);
web.route("/export", exporter);
web.route("/org-gateway-test", orgGatewayTest);
// Voice transcription forwards the CALLER's bearer and has no credential of its
// own to fall back on. Every surface supplies one: the client attaches a guest
// or WorkOS bearer to `/api/web/*` on hosted and local alike (see
// `HOSTED_AUTH_PATH_PREFIXES` in client/src/lib/session-token.ts), and local
// runtimes mint their own guest via POST /api/web/guest-session.
web.route("/audio", audioTranscriptions);
web.route("/chat-v2", chatV2);
web.route("/chat", chatPrepare);
web.route("/chat-persistence", chatPersistence);
web.route("/turn-authorization", turnAuthorization);
// Token-only (signed proxy token IS the auth) — NO bearerAuthMiddleware, like
// /guest-token. `sessionAuthMiddleware` already bypasses /api/web/*. The Claude
// Code harness (in a cloud sandbox) connects its MCP through here.
web.use("/harness-forwarding/*", bearerAuthMiddleware, denyGuests("Forwarding approval"));
web.route("/harness-forwarding", harnessWidgets);
web.route("/harness-forwarding", harnessForwardingApprovals);
web.route("/harness-mcp", harnessMcp);
// Brings its own bearer middleware and limit; see the note in the router.
web.route("/shared-mcp", sharedSignInProxy);
web.route("/mock-mcp", mockMcp);
// MCPJam's own dialers call a mock in process through this handler (hosted,
// `npx` and the desktop app all mount this router).
registerMockInProcessHandler(inProcessMockHandler());
web.route("/mcpjam-agent", mcpjamAgent);
web.route("/plugin-forms", pluginFormAnswers);
web.route("/apps/plugin-instances", pluginInstances);
web.route("/apps", apps);
web.route("/oauth/connections", oauthConnections);
web.route("/oauth", oauthWeb);
web.route("/server", serverSecretsWeb);
web.route("/guest-session", guestSession);
// The handoff page's back end. Deliberately NOT behind bearerAuthMiddleware:
// after the claim, every step authenticates with the HttpOnly continuation
// cookie, and the claim itself is reachable by a signed-out guest who is about
// to authorize a server. The signed-in user's id is read opportunistically when
// the session middleware already resolved one.
web.use(
  "/server-connections/*",
  requireServiceCredentialRoute("Server connection handoff"),
);
web.route("/server-connections", serverConnectionsWeb);
// Service-token-gated guest minting for the platform MCP worker (anonymous
// /mcp sessions). Gated inside the router by `x-inspector-service-token`;
// `sessionAuthMiddleware` bypasses `/api/web/*` entirely.
web.route("/guest-token", guestToken);
web.route("/chat-history", chatHistory);
web.route("/conformance/autofill", autofillRoutes(false));
web.route("/conformance", conformanceWeb);
web.route("/server-features", hostedServerFeatureRoutes);
web.route("/mrtr", mrtrContinuation);
web.route("/registry", registryWeb);
// `/computers/terminal` (the WS) is registered on the root app in
// server/index.ts — only /config and /exec live on this sub-router.
web.route("/computers", computers);
// Hosted only. Locally the same router is mounted under `/api/mcp`, and
// mounting it twice would give one session two URLs.
if (HOSTED_MODE) {
  web.route("/webmcp", webmcpInspector);
}
web.route("/skills", skills);
web.route("/browser-profiles", browserProfiles);
// Skills served BY a connected MCP server (SEP-2640). A DISTINCT path from
// `/skills` above, which serves the project's durable Convex skills.
web.route("/server-skills", serverSkills);
// PostHog flag values for the client's bootstrap (MJ-015). No bearer
// middleware: anonymous visitors need flags too. The router verifies a bearer
// itself when one is sent and evaluates only the checked-in allowlist.
web.route("/flags", clientFlags);
// Which credential-backed features this server has (names only). No bearer
// middleware: the client reads it before sign-in to decide what to offer.
web.route("/capabilities", capabilitiesRoute);
// Public caniuse.dev correction reports. No bearer auth: the vanity compare
// surface is intentionally anonymous.
// The public-site relays below store through the backend's service-token
// routes, so a self-hosted server (no credential) answers hosted-only.
web.use("/caniuse/*", requireServiceCredentialRoute("caniuse reports"));
web.route("/caniuse", caniuse);
// score.mcpjam.com run storage. Deliberately NOT under `bearerAuthMiddleware`:
// a result link has to open for a visitor with no session at all, and the
// secret token in the URL is the credential. Submission is per-IP rate
// limited inside the router.
web.use("/score/*", requireServiceCredentialRoute("Score result storage"));
web.route("/score", score);
// Connector Bench relay for the same chrome-less site. Everything durable is
// the backend's; this fronts `/internal/v1/bench/*` and degrades cleanly while
// those routes are still behind `BENCHMARK_RUNS_ENABLED`.
web.use("/bench/*", requireServiceCredentialRoute("Connector Bench runs"));
web.route("/bench", bench);
// Shared conformance run (HMAC token in the path). Same no-session contract
// as `/score`: the token is the credential, and the backend only returns the
// redacted public artifact.
web.route("/conformance-shared", conformanceShared);
// The og:image of a shared run's link. Same no-session contract: crawlers
// carry no bearer, and the backend answers only for links anyone may open.
web.route("/conformance-share-card", conformanceShareCard);
web.route("/shared", sharedResources);
// `/api-keys` carries its own bearer-auth `.use()` because
// `sessionAuthMiddleware` bypasses `/api/web/*` entirely. Nothing on this
// sub-router is reachable without a session JWT (WorkOS `sk_…` keys are
// explicitly rejected with 403 inside the router).
web.route("/api-keys", apiKeys);
// Sign-out's session revocation (MJ-011). Brings its own bearer middleware for
// the same reason `/api-keys` does.
web.route("/auth-session", authSession);

// Public guest JWKS compatibility endpoint: the selected guest authority's
// keys, read-only (it never provisions anything).
web.get("/guest-jwks", async (c) => {
  const response = await fetchGuestJwks();
  if (!response) {
    return webError(c, 503, "INTERNAL_ERROR", "Guest JWKS unavailable");
  }

  return new Response(await response.text(), {
    status: response.status,
    headers: {
      "Cache-Control":
        response.headers.get("cache-control") || "public, max-age=300",
      "Content-Type":
        response.headers.get("content-type") || "application/json",
    },
  });
});

web.onError((error, c) => {
  // `webErrorFromRoute`, not a hand-rolled `webError` call: the mapped error
  // carries the EFFECTIVE origin (post internal-boundary promotion), and
  // passing only `normalized` here discarded it at the very last step — for
  // every handler on /api/web/* that throws rather than returns. That drop
  // was the single largest reason `origin=mcpjam` never appeared in Axiom.
  //
  // An Ask MCPJam path keeps the agent's rule even here (a throw that escaped
  // its route, or a middleware in front of it): without it the capture would
  // carry no `surface`/`page_class` tags, match no Ask MCPJam alert, and
  // record `captured: true` so the request-log backstop skipped it too.
  const routeError = mapWebBoundaryError(
    error,
    isAgentRequestPath(c.req.path)
      ? { capture: agentRouteCapture("web.onError", c.req.raw) }
      : undefined,
  );
  return webErrorFromRoute(c, routeError);
});

export default web;
