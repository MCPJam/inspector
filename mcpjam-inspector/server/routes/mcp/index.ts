import turnAuthorization from "../web/turn-authorization.js";
import chatPersistence from "../web/chat-persistence.js";
import { Hono } from "hono";
import connect from "./connect";
import servers from "./servers";
import tools from "./tools";
import resources from "./resources";
import resourceTemplates from "./resource-templates";
import prompts from "./prompts";
import chatV2 from "./chat-v2";
import computers from "./computers";
import localHarness from "./local-harness";
import oauth from "./oauth";
import exporter from "./export";
import evals from "./evals";
import { adapterHttp, managerHttp } from "./http-adapters";
import elicitation from "./elicitation";
import mrtr from "./mrtr";
import models from "./models";
import byokModels from "./byok-models";
import modelRateOverrides from "./model-rate-overrides";
import listTools from "./list-tools";
import tokenizer from "./tokenizer";
import tunnelsRoute from "./tunnels";
import logLevel from "./log-level";
import tasks from "./tasks";
import events from "./events";
import skills from "./skills";
import serverSkills from "./server-skills";
import { autofillRoutes } from "../shared/conformance-autofill.js";
import conformance from "./conformance";
import xaa from "./xaa";
import command from "./command";
import launcher from "./launcher";
import subscribe from "./subscribe";
import subscriptions from "./subscriptions";
import widgetRender from "./widget-render";
import widgetSession from "./widget-session";
import webmcpInspector from "./webmcp-inspector";
import audioTranscriptions from "./audio-transcriptions";
import plugins from "./plugins";
import { buildHealthMeta } from "../../utils/health-payload.js";
import { onboardingTurnTraceMiddleware } from "../../services/plugin-host/onboarding-trace.js";
import { localObservationFlushMiddleware } from "../../services/server-canvas/observation-recorders.js";
import { rememberLocalBearerMiddleware } from "../../utils/latest-local-bearer.js";
import { localServerFeatureRoutes } from "../shared/server-feature-observations.js";

const mcp = new Hono();

// Local connections outlive a request's token, so its newest is kept for them.
mcp.use("*", rememberLocalBearerMiddleware);

// Observed server features flush with a local request's own bearer.
mcp.use("*", localObservationFlushMiddleware);

// Health check
mcp.get("/health", (c) => {
  return c.json({
    service: "MCP API",
    status: "ready",
    timestamp: new Date().toISOString(),
    ...buildHealthMeta(),
  });
});

// Chat v2 endpoint
mcp.use("/chat-v2", onboardingTurnTraceMiddleware);
mcp.route("/chat-v2", chatV2);
mcp.route("/chat-persistence", chatPersistence);
mcp.route("/turn-authorization", turnAuthorization);

// Local computer engine — consent capability (grant/verify/revoke)
mcp.route("/computers", computers);
mcp.route("/local-harness", localHarness);

// Speech-to-text endpoint
mcp.route("/audio", audioTranscriptions);

// Elicitation endpoints
mcp.route("/elicitation", elicitation);
// Modern multi-round-trip (`input_required` / MRTR) input bridge — MCP
// 2026-07-28 §12. Local surfaces collect the driver's per-round elicitation
// input over this SSE channel.
mcp.route("/mrtr", mrtr);

// Local plugin bundle cache (materialize / GC) — desktop runtime only
mcp.route("/plugins", plugins);

// Connect endpoint - REAL IMPLEMENTATION
mcp.route("/connect", connect);

// Inspector command bus endpoints
mcp.route("/command", command);
mcp.route("/subscribe", subscribe);

// Dev commands attaching their server to an open tab (launchInspector, Vite)
mcp.route("/launcher", launcher);

// Subscription bridge - observe the local manager's `subscriptions/listen`
// stream lifecycle (2026-07-28 §13.2) and state desired interests
mcp.route("/subscriptions", subscriptions);

// Servers management endpoints - REAL IMPLEMENTATION
mcp.route("/servers", servers);

// Tools endpoint - REAL IMPLEMENTATION
mcp.route("/tools", tools);

// List tools endpoint - list all tools from selected servers
mcp.route("/list-tools", listTools);

// Evals endpoint - run evaluations
mcp.route("/evals", evals);

// Resources endpoints - REAL IMPLEMENTATION
mcp.route("/resources", resources);

// Resource Templates endpoints - REAL IMPLEMENTATION
mcp.route("/resource-templates", resourceTemplates);

// Prompts endpoints - REAL IMPLEMENTATION
mcp.route("/prompts", prompts);

// OAuth proxy endpoints
mcp.route("/oauth", oauth);

// XAA synthetic issuer + debugger endpoints
mcp.route("/xaa", xaa);

// Export endpoints - REAL IMPLEMENTATION
mcp.route("/export", exporter);

// Unified HTTP bridges (SSE + POST) for connected servers
mcp.route("/adapter-http", adapterHttp);
mcp.route("/manager-http", managerHttp);

// Models endpoints - fetch model metadata from Convex backend
mcp.route("/models", models);

// BYOK model discovery through the provider adapters (local mode only)
mcp.route("/byok-models", byokModels);

// Rates for personal-key models, stored on this machine (local mode only)
mcp.route("/model-rate-overrides", modelRateOverrides);

// Tokenizer endpoints - count tokens for MCP tools
mcp.route("/tokenizer", tokenizer);

// Tunnel management endpoints - create relay tunnels for servers
mcp.route("/tunnels", tunnelsRoute);

// Logging level endpoint - configure per-server logging verbosity
mcp.route("/log-level", logLevel);

// Tasks endpoints - MCP Tasks experimental feature (spec 2025-11-25)
mcp.route("/tasks", tasks);

// MCP Events (triggers, draft@28ec35e) - discovery, one-off poll, the local
// subscription runtime, its feed/stream, and the plain-http development
// webhook receiver (`/events/hooks/*`, session-exempt, signature-verified).
mcp.route("/events", events);

// Skills endpoints - Agent skills from .mcpjam/skills/
mcp.route("/skills", skills);
// Skills served BY a connected MCP server (SEP-2640). A DISTINCT path from
// `/skills` above, which scans the local filesystem — same word, different
// thing, and the routes must not blur that.
mcp.route("/server-skills", serverSkills);

// Conformance endpoints - Protocol, Apps, OAuth checks
mcp.route("/conformance/autofill", autofillRoutes(true));
mcp.route("/conformance", conformance);

// Server canvas: MCP Apps bridge observations from the browser
mcp.route("/server-features", localServerFeatureRoutes);

// Headless widget render - one-shot MCP App tool-result render (screenshot +
// verdict) via the eval browser harness. Local-mode only (mounted under
// /api/mcp/*); backs the CLI's `mcpjam apps render`.
mcp.route("/widget-render", widgetRender);

// Interactive headless widget sessions (keepMounted) - start/action/close with
// strict browser lifecycle. Local-mode only; backs `mcpjam apps session`.
mcp.route("/widget-session", widgetSession);
mcp.route("/webmcp", webmcpInspector);

export default mcp;
