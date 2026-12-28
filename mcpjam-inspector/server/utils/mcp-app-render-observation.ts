/**
 * mcp-app-render-observation.ts — read an MCP App tool result's UI resource and
 * render it in the browser harness, producing a WidgetRenderObservation.
 *
 * Browser-rendered MCP App eval PR 5. Shared helper used by the eval runner's
 * render-check path: it reads the widget HTML the same way
 * `captureMcpAppWidgetSnapshots` does (resource read + OpenAI-compat shim +
 * `_meta.ui` policy), then hands it to the harness (PR 3). Keeping this in one
 * place means render observations and the legacy HTML snapshots agree on what
 * a widget tool result resolves to.
 */

import { resolveToolUiResourceUri } from "@mcpjam/sdk/widget-runtime";
import {
  describeError,
  isMcpAppTool,
  originOf,
  type MCPClientManager,
} from "@mcpjam/sdk";
import { injectOpenAICompat, normalizeWidgetCspMeta } from "./widget-helpers";
import type { WidgetCspMeta } from "./widget-helpers";
import { HOSTED_MODE } from "../config.js";
import { getSystemLogger } from "./request-logger.js";
import {
  extractHtmlFromResourceContent,
  isRecord,
  normalizeWidgetPermissions,
} from "./mcp-app-widget-capture";
import type {
  McpAppBrowserHarness,
  WidgetRenderObservation,
} from "./mcp-app-browser-harness";

const renderLog = getSystemLogger("mcp-app-render");

export interface RenderMcpAppToolResultParams {
  toolCallId: string;
  toolName: string;
  serverId: string;
  /** Tool metadata (from `mcpClientManager.getAllToolsMetadata`). */
  toolMetadata: Record<string, unknown>;
  /** The tool result output (delivered to the widget as toolOutput). */
  output?: unknown;
  /** The tool-call input (delivered to the widget as toolInput), if known. */
  toolInput?: Record<string, unknown>;
  mcpClientManager: Pick<MCPClientManager, "readResource">;
  /** Inject the OpenAI Apps SDK `window.openai` shim (host-config resolved). */
  injectOpenAiCompat?: boolean;
  harness: McpAppBrowserHarness;
  /** Keep the widget mounted for subsequent Computer Use actions. */
  keepMounted?: boolean;
  /** Opened from the client's App sidebar or conversation panel. */
  entrypoint?: "global" | "thread";
}

/**
 * Returns `true` when the tool's metadata marks it as an MCP App (SEP-1865) and
 * declares a UI resource — i.e. a tool result worth render-checking.
 */
export function isRenderableMcpAppTool(
  toolMetadata: unknown
): toolMetadata is Record<string, unknown> {
  if (!isRecord(toolMetadata) || !isMcpAppTool(toolMetadata)) return false;
  return Boolean(resolveToolUiResourceUri(toolMetadata));
}

/**
 * Read the widget HTML for an MCP App tool result and render it in the harness.
 * Returns a WidgetRenderObservation; on resource problems it short-circuits
 * with `no_ui_resource` / `resource_read_failed` without launching the browser.
 */
export async function renderMcpAppToolResult(
  params: RenderMcpAppToolResultParams
): Promise<WidgetRenderObservation> {
  const { toolCallId, toolName, serverId, toolMetadata, mcpClientManager } =
    params;
  const ts = Date.now();
  const base = { toolCallId, toolName, serverId, ts };

  const resourceUri = resolveToolUiResourceUri(toolMetadata);
  if (!resourceUri) {
    return { ...base, status: "no_ui_resource", elapsedMs: 0 };
  }

  let html: string | undefined;
  let permissions: Record<string, unknown> | undefined;
  let cspMeta: WidgetCspMeta | undefined;
  try {
    const resourceResult = await mcpClientManager.readResource(serverId, {
      uri: resourceUri,
    });
    const contents = Array.isArray(
      (resourceResult as { contents?: unknown[] })?.contents
    )
      ? ((resourceResult as { contents: unknown[] }).contents as unknown[])
      : [];
    const content = contents[0];
    if (isRecord(content)) {
      const contentMeta = isRecord(content._meta) ? content._meta : undefined;
      const uiMeta =
        contentMeta && isRecord(contentMeta.ui)
          ? (contentMeta.ui as Record<string, unknown>)
          : undefined;
      permissions =
        normalizeWidgetPermissions(uiMeta?.permissions) ?? undefined;
      // Widget-declared network policy (`_meta.ui.csp`, legacy
      // `openai/widgetCSP`) — the harness network gate honors it per-widget,
      // matching the sandbox proxy's `widget-declared` CSP mode.
      cspMeta = normalizeWidgetCspMeta(contentMeta);
      html = extractHtmlFromResourceContent(content);
    }
  } catch (error) {
    const elapsedMs = Date.now() - ts;
    const origin = originOf(describeError(error, { surface: "mcpServer" }));
    // The row keeps the error class, never its text, which can carry details
    // from the user's own server. Sentry follows `error-origin-capture.ts`:
    // only an error of ours, and only on our hosted server, since a local
    // install (npx, desktop) runs its user's own servers. A slow or down user
    // server reads as `ambiguous` and stays in Axiom.
    renderLog.event(
      "mcp_app.resource_read.failed",
      { durationMs: elapsedMs, origin },
      { error, sentry: HOSTED_MODE && origin === "mcpjam" },
    );
    return {
      ...base,
      status: "resource_read_failed",
      resourceUri,
      elapsedMs,
    };
  }

  if (!html) {
    return {
      ...base,
      status: "no_ui_resource",
      resourceUri,
      elapsedMs: Date.now() - ts,
    };
  }

  const widgetHtml = params.injectOpenAiCompat
    ? injectOpenAICompat(html, {
        toolId: toolCallId,
        toolName,
        toolInput: params.toolInput ?? {},
        toolOutput: params.output,
      })
    : html;

  return params.harness.renderWidget({
    toolCallId,
    toolName,
    serverId,
    html: widgetHtml,
    resourceUri,
    toolInput: params.toolInput,
    toolOutput: params.output,
    permissions,
    cspMeta,
    keepMounted: params.keepMounted,
    ...(params.entrypoint ? { entrypoint: params.entrypoint } : {}),
  });
}
