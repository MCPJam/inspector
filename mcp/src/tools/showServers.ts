/**
 * The widget-backed `show_servers` tool: same catalog operation as the plain
 * tools, plus the shared MCP Apps bundle as its UI resource. Registered
 * separately from the catalog loop because the operation lives outside
 * `PLATFORM_CATALOG_OPERATIONS` (it supersedes list_project_servers for
 * widget-capable hosts).
 */
import { showServersOperation } from "@mcpjam/sdk/platform";
import {
  PLATFORM_WIDGETS_ENABLED,
  PLATFORM_WIDGET_RESOURCE_URIS,
} from "../shared/platform-widgets.js";
import type { PlatformToolContext } from "../server.js";
import { operationAnnotations } from "@mcpjam/sdk/internal/mcp-surface";
import { platformWidgetUi, runPlatformOperation } from "./platformTools.js";
import type { SessionToolRegistrar } from "./sessionToolRegistrar.js";

export const SHOW_SERVERS_RESOURCE_URI = PLATFORM_WIDGET_RESOURCE_URIS.servers;

export function registerShowServersTool(
  registrar: SessionToolRegistrar,
  context: PlatformToolContext
): void {
  registrar.registerTool(
    showServersOperation.name,
    {
      title: showServersOperation.title,
      description: showServersOperation.description,
      inputSchema: showServersOperation.inputSchema,
      annotations: operationAnnotations(showServersOperation),
    },
    async (input, ctx) =>
      runPlatformOperation(
        context,
        showServersOperation,
        input,
        undefined,
        ctx?.mcpReq.id
      ),
    // Widgets off (`PLATFORM_WIDGETS_ENABLED`): the tool still registers, as a
    // plain tool returning the same payload. Dropping it outright would remove
    // a name hosts and agents already call, which is a bigger change than the
    // pause asks for.
    PLATFORM_WIDGETS_ENABLED
      ? platformWidgetUi(context, showServersOperation, "servers")
      : undefined
  );
}
