import { serveSandboxViewDocument } from "./view-document.js";
import { sandboxSourceReceipt } from "../../../services/sandbox-view-source.js";
import { sandboxViewAdmissionRoutes } from "./view-admissions.js";
import { readResourceDisplayHints } from "@mcpjam/sdk/widget-runtime";
/**
 * MCP Apps (SEP-1865) Server Routes
 *
 * Provides an endpoint for serving widget HTML.
 * Widgets are expected to use the official SDK (@modelcontextprotocol/ext-apps)
 * which handles JSON-RPC communication with the host.
 */

import { Hono, type MiddlewareHandler } from "hono";
import { bearerAuthMiddleware } from "../../../middleware/bearer-auth.js";
import { sandboxProjectId } from "../../../services/sandbox-view-owner.js";
import "../../../types/hono";
import { logger } from "../../../utils/logger";
import { getRequestLogger } from "../../../utils/request-logger";
import { reportRouteFailure } from "../../../utils/route-error-report.js";
import { classifyWidgetError } from "../../../utils/error-classify";
import { ErrorCode, WebRouteError } from "../../web/errors.js";
import { RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/app-bridge";
import { injectOpenAICompat } from "../../../utils/widget-helpers";
import {
  canSkipListingLookup,
  findListingMetaForUri,
  resolveUiResourceMeta,
  uiDisplayHintFields,
} from "../../../utils/ui-resource-meta";

const apps = new Hono();
const localAppIdentity: MiddlewareHandler = (c, next) =>
  c.req.header("Authorization") ? bearerAuthMiddleware(c, next) : next();
apps.use("/widget-content", localAppIdentity);
apps.use("/view-admissions", localAppIdentity);
apps.use("/view-admissions/:admissionId", localAppIdentity);
apps.route("/", sandboxViewAdmissionRoutes());

/**
 * SEP-1865 mandated mimetype for MCP Apps
 * @see https://github.com/anthropics/anthropic-cookbook/blob/main/misc/sep-1865-mcp-apps.md
 */
const MCP_APPS_MIMETYPE = RESOURCE_MIME_TYPE;

/**
 * Mimetypes accepted by the unified widget-content route.
 *
 * - `text/html;profile=mcp-app` — SEP-1865 canonical.
 * - `text/html+skybridge` — legacy Apps SDK mimetype shipped by ChatGPT
 *   apps (see examples/chatgpt-apps/CoffeeShop/server.ts). Accepted for
 *   backward compatibility ONLY; strict SEP-1865 conformance reports
 *   this as a warning via `mimeTypeWarning`.
 * - `text/html` — older Apps SDK / hand-rolled widgets that just declare
 *   plain HTML. Accepted for backward compatibility ONLY; strict
 *   conformance reports this as a warning via `mimeTypeWarning`.
 *
 * Anything else triggers a hard load error so a misconfigured resource
 * doesn't silently render the wrong content type. `LEGACY_*` constants
 * are tagged so the conformance suite can distinguish "accepted with
 * warning" from "canonical".
 */
const LEGACY_SKYBRIDGE_MIMETYPE = "text/html+skybridge";
const LEGACY_PLAIN_HTML_MIMETYPE = "text/html";
const LEGACY_WIDGET_MIMETYPES: ReadonlySet<string> = new Set<string>([
  LEGACY_SKYBRIDGE_MIMETYPE,
  LEGACY_PLAIN_HTML_MIMETYPE,
]);
const ACCEPTED_WIDGET_MIMETYPES = new Set<string>([
  MCP_APPS_MIMETYPE,
  ...LEGACY_WIDGET_MIMETYPES,
]);

function isPolicyValidationError(error: unknown): error is WebRouteError {
  return (
    error instanceof WebRouteError &&
    error.status === 400 &&
    error.code === ErrorCode.VALIDATION_ERROR
  );
}

/**
 * CSP mode types - matches client-side CspMode type
 */
type CspMode = "permissive" | "widget-declared";

interface WidgetContentRequest {
  projectId?: string;
  serverId: string;
  resourceUri: string;
  toolInput: Record<string, unknown>;
  toolOutput: unknown;
  /**
   * Tool response `_meta` (Apps SDK contract). When present, the compat
   * runtime exposes it as `window.openai.toolResponseMetadata` so widgets
   * can read timestamps / source IDs without digging into toolOutput.
   */
  toolResponseMetadata?: Record<string, unknown> | null;
  /**
   * Persisted widget state from a saved view or fork. Seeds
   * `window.openai.widgetState` in the compat runtime so widgets boot
   * in the previously-saved state rather than fresh defaults.
   */
  initialWidgetState?: unknown;
  toolId: string;
  toolName: string;
  theme?: "light" | "dark";
  cspMode?: CspMode;
  /**
   * When true, injects the OpenAI Apps SDK `window.openai` shim into
   * the widget HTML before returning it. Default `false` — only hosts
   * that emulate ChatGPT/Copilot or MCPJam's dev surface should opt in.
   * The flag is resolved client-side from the active host config's
   * `mcpProfile.apps.compatRuntime` (with host style preset fallback)
   * so absent / non-boolean payloads here mean "no shim".
   */
  injectOpenAiCompat?: boolean;
  /**
   * Resolved per-method `window.openai.*` capability surface. Caller
   * (client renderer) computes this from the active host config's
   * preset + override stack and forwards it verbatim. The local server
   * route does NOT resolve from a hostConfig — it doesn't own one —
   * so missing payloads here mean "use the SDK runtime's default full
   * surface", preserving legacy behavior.
   *
   * When present, methods whose capability resolves false will be
   * absent on `window.openai` in the widget (feature-detection truth).
   */
  openAiCompatCapabilities?: Record<string, unknown>;
  template?: string;
  viewMode?: string;
  viewParams?: Record<string, unknown>;
}

// Serve widget content with CSP metadata (SEP-1865)
apps.post("/widget-content", async (c) => {
  let failureHop: "user_server_hop" | "mcpjam_internal" = "mcpjam_internal";
  try {
    const body = (await c.req.json()) as Partial<WidgetContentRequest>;
    const {
      serverId,
      resourceUri,
      toolInput,
      toolOutput,
      toolResponseMetadata,
      initialWidgetState,
      toolId,
      toolName,
      theme,
      cspMode,
      template: templateUri,
      viewMode,
      viewParams,
      injectOpenAiCompat,
      openAiCompatCapabilities,
    } = body;

    if (!serverId || !resourceUri || !toolId || !toolName) {
      return c.json({ error: "Missing required fields" }, 400);
    }
    if (templateUri && !templateUri.startsWith("ui://")) {
      return c.json({ error: "Template must use ui:// protocol" }, 400);
    }

    // SEP-1865 hardening: cspMode MUST be passed explicitly by the
    // renderer — the previous implicit `"permissive"` default
    // accidentally widened the policy when a caller forgot to set it.
    // Spec-mode hosts that don't declare CSP fall through to the
    // sandbox-proxy's restrictive defaults; permissive mode remains
    // available for debugging but must be opt-in.
    if (cspMode !== "permissive" && cspMode !== "widget-declared") {
      return c.json(
        {
          error:
            "cspMode is required and must be 'permissive' or 'widget-declared'",
        },
        400,
      );
    }

    const project = sandboxProjectId.optional().safeParse(body.projectId);
    if (!project.success) return c.json({ error: "Invalid project" }, 400);
    if (project.data && !c.get("workosUserId") && !c.get("guestId"))
      return c.json({ error: "Sign in to open this App." }, 401);
    const resolvedResourceUri = templateUri || resourceUri;

    const effectiveCspMode = cspMode;
    const mcpClientManager = c.mcpClientManager;

    // REUSE existing mcpClientManager.readResource (same as resources.ts)
    failureHop = "user_server_hop";
    const resourceResult = await mcpClientManager.readResource(serverId, {
      uri: resolvedResourceUri,
    });
    failureHop = "mcpjam_internal";

    // Extract HTML from resource contents
    const contents = resourceResult?.contents || [];
    const content = contents[0];

    if (!content) {
      getRequestLogger(c, "routes.apps.mcp-apps").event(
        "widget.resource.failed",
        {
          widgetType: "mcp_apps",
          resourceUri: resolvedResourceUri,
          cspMode: effectiveCspMode,
          errorCode: classifyWidgetError(null, "resource_missing"),
        },
      );
      return c.json({ error: "No content in resource" }, 404);
    }

    // Accept the SEP-1865 canonical mimetype plus the two legacy Apps SDK
    // forms (`text/html+skybridge` and plain `text/html`) so widgets that
    // worked on the old ChatGPTAppRenderer path keep rendering through
    // the consolidated MCP path. Anything else is a hard error.
    const contentMimeType = (content as { mimeType?: string }).mimeType;
    const mimeTypeValid =
      typeof contentMimeType === "string" &&
      ACCEPTED_WIDGET_MIMETYPES.has(contentMimeType);
    const mimeTypeWarning = !mimeTypeValid
      ? contentMimeType
        ? `Invalid mimetype "${contentMimeType}" - expected one of: ${[
            ...ACCEPTED_WIDGET_MIMETYPES,
          ].join(", ")}`
        : `Missing mimetype - expected one of: ${[
            ...ACCEPTED_WIDGET_MIMETYPES,
          ].join(", ")}`
      : contentMimeType !== MCP_APPS_MIMETYPE
      ? `Legacy Apps SDK mimetype "${contentMimeType}" — SEP-1865 prefers "${MCP_APPS_MIMETYPE}"`
      : null;

    if (mimeTypeWarning) {
      logger.warn("[MCP Apps] Mimetype validation: " + mimeTypeWarning, {
        resourceUri: resolvedResourceUri,
      });
    }
    if (!mimeTypeValid) {
      return c.json({ error: mimeTypeWarning }, 415);
    }

    let html: string;
    if ("text" in content && typeof content.text === "string") {
      html = content.text;
    } else if ("blob" in content && typeof content.blob === "string") {
      html = Buffer.from(content.blob, "base64").toString("utf-8");
    } else {
      getRequestLogger(c, "routes.apps.mcp-apps").event(
        "widget.resource.failed",
        {
          widgetType: "mcp_apps",
          resourceUri: resolvedResourceUri,
          cspMode: effectiveCspMode,
          errorCode: classifyWidgetError(null, "html_missing"),
        },
      );
      return c.json({ error: "No HTML content in resource" }, 404);
    }

    // SEP-1865 effective UI metadata resolution — see
    // utils/ui-resource-meta.ts for the per-field precedence chain
    // (content `_meta.ui` → listing `_meta.ui` → legacy `openai/widget*`).
    // Listing lookup is best-effort: older servers that don't implement
    // `resources/list` (or that fail to return the URI) just leave the
    // listing source undefined and the content source wins.
    const resourceMeta = content._meta as Record<string, unknown> | undefined;

    // A content item that already declares every field can't be improved by
    // a lower-precedence source, so skip the round-trip entirely.
    const listingMeta = canSkipListingLookup(resourceMeta)
      ? undefined
      : await findListingMetaForUri(
          mcpClientManager,
          serverId,
          resolvedResourceUri,
          (reason) =>
            logger.debug("[MCP Apps] resources/list fallback skipped", {
              resourceUri: resolvedResourceUri,
              reason,
            }),
        );

    const {
      csp,
      permissions,
      prefersBorder,
      domain: declaredDomain,
      metadataSources,
      metadataSource,
      ...uiDisplayHints
    } = resolveUiResourceMeta({ contentMeta: resourceMeta, listingMeta });

    // Log CSP and permissions configuration for security review (SEP-1865)
    logger.debug("[MCP Apps] Security configuration", {
      resourceUri: resolvedResourceUri,
      effectiveCspMode,
      metadataSource,
      metadataSources,
      widgetDeclaredCsp: csp
        ? {
            connectDomains: csp.connectDomains || [],
            resourceDomains: csp.resourceDomains || [],
            frameDomains: csp.frameDomains || [],
            baseUriDomains: csp.baseUriDomains || [],
          }
        : null,
      widgetDeclaredPermissions: permissions
        ? {
            camera: permissions.camera !== undefined,
            microphone: permissions.microphone !== undefined,
            geolocation: permissions.geolocation !== undefined,
            clipboardWrite: permissions.clipboardWrite !== undefined,
          }
        : null,
    });

    // `permissive` tells the sandbox proxy to skip CSP injection entirely.
    // It does NOT change what the resource declared, so the response always
    // reports `csp` verbatim (see the `csp` field below).
    const isPermissive = effectiveCspMode === "permissive";

    // Optionally inject the OpenAI Apps SDK `window.openai` shim.
    // Claude/Cursor/Codex-style hosts leave this surface off; ChatGPT/
    // Copilot and MCPJam's dev surface opt in. The renderer resolves
    // the flag from the active host config and forwards it here, so the
    // injection decision travels with the request rather than living on
    // the server.
    const shouldInjectOpenAiCompat = injectOpenAiCompat === true;
    if (shouldInjectOpenAiCompat) {
      html = injectOpenAICompat(html, {
        toolId,
        toolName,
        toolInput: toolInput ?? {},
        toolOutput,
        toolResponseMetadata: toolResponseMetadata ?? null,
        initialWidgetState: initialWidgetState ?? null,
        theme,
        viewMode,
        viewParams,
        // Cast: the wire body declares `Record<string, unknown>` for
        // forward compatibility (server doesn't structurally validate
        // the matrix here — the SDK runtime accepts a sparse partial
        // and fills in defaults). Type-checking happens client-side.
        capabilities: openAiCompatCapabilities as
          | Parameters<typeof injectOpenAICompat>[1]["capabilities"]
          | undefined,
      });
    }

    // Return JSON with HTML and metadata for CSP enforcement
    getRequestLogger(c, "routes.apps.mcp-apps").event(
      "widget.resource.served",
      {
        widgetType: "mcp_apps",
        resourceUri: resolvedResourceUri,
        cspMode: effectiveCspMode,
        injectedOpenAiCompat: shouldInjectOpenAiCompat,
        mimeTypeValid,
      },
    );
    c.header("Cache-Control", "no-cache, no-store, must-revalidate");
    return c.json({
      sourceReceipt: await sandboxSourceReceipt(c, { serverId, resourceUri: resolvedResourceUri, toolCallId: toolId }, html, csp, project.data),
      html,
      // Always report what the resource declared. The request's `cspMode`
      // decides whether a CSP is *injected* (`permissive` below), never what
      // the resource *declared* — withholding the declaration here made the
      // client's `resolveSandboxCsp` fall back to the empty secure default
      // under a `mode: "declared"` host profile, producing the strictest
      // possible CSP on exactly the surfaces that asked for permissive
      // (scenario / minimal). Returning it cannot loosen anything:
      // `permissive: true` already means "no CSP injected at all".
      csp,
      permissions, // Include permissions metadata
      permissive: isPermissive, // Tell sandbox-proxy to skip CSP injection entirely
      cspMode: effectiveCspMode,
      prefersBorder,
      resourceDisplayHints: readResourceDisplayHints(resourceMeta, listingMeta),
      ...uiDisplayHintFields(uiDisplayHints),
      declaredDomain,
      // Echoed for trace clarity. The renderer's reload-key already
      // uses the flag it sent (not this echoed value), but persisting
      // the server-confirmed value alongside cached HTML makes saved
      // views unambiguous about their contents.
      injectedOpenAiCompat: shouldInjectOpenAiCompat,
      // Per plan §6.5: replay/debug needs to know *which* surface was
      // injected, not just yes/no. Echo the capability record alongside
      // the boolean so saved views are self-describing. Absent when
      // injection was off or when no capabilities were passed (legacy
      // call sites — defaults to full surface, which is implied).
      injectedOpenAiCompatCapabilities:
        shouldInjectOpenAiCompat && openAiCompatCapabilities !== undefined
          ? openAiCompatCapabilities
          : undefined,
      // SEP-1865 mimetype validation
      mimeType: contentMimeType,
      mimeTypeValid,
      mimeTypeWarning,
      // SEP-1865 metadata precedence. `metadataSource` is a summary
      // ("mixed" when per-field fallbacks used different sources);
      // `metadataSources` reports the actual source for each field.
      metadataSource,
      metadataSources,
    });
  } catch (error) {
    const policyValidationError = isPolicyValidationError(error);
    getRequestLogger(c, "routes.apps.mcp-apps").event(
      "widget.resource.failed",
      {
        widgetType: "mcp_apps",
        errorCode: policyValidationError
          ? "validation_error"
          : classifyWidgetError(error),
      },
    );
    reportRouteFailure("[MCP Apps] Error fetching resource", error, {
      source: "apps.mcp-apps.widget-content",
      hop: policyValidationError ? "user_server_hop" : failureHop,
    });
    if (policyValidationError) {
      return c.json({ error: error.message, code: error.code }, 400);
    }
    return c.json(
      { error: error instanceof Error ? error.message : "Unknown error" },
      500,
    );
  }
});

apps.get("/sandbox-proxy", serveSandboxViewDocument);

export default apps;
