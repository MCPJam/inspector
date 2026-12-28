import {
  applyToolCallStepUp,
  resetToolCallStepUp,
  type ToolCallStepUpOperation,
} from "@/state/oauth-orchestrator";
import type { ServerWithName } from "@/state/app-types";
import type { OAuthFlowControl, OAuthResult } from "@/lib/oauth/mcp-oauth";
import type { PluginServerScopeChallenge } from "@/shared/plugin-server-unavailable";
import type { PluginServerSignInTarget } from "./plugin-sign-in";

const PLUGIN_DISCOVERY: ToolCallStepUpOperation = {
  method: "tools/list",
  operation: "plugin-discovery",
};

function pluginServer(
  target: PluginServerSignInTarget,
  serverName: string,
): ServerWithName {
  return {
    name: serverName,
    config: { url: target.serverUrl },
    useOAuth: true,
    registrationMode: target.registrationMode,
    lastConnectionTime: new Date(),
    connectionStatus: "disconnected",
    retryCount: 0,
  };
}

export function resetPluginScopeStepUp(
  target: PluginServerSignInTarget,
  serverName: string,
): void {
  resetToolCallStepUp(pluginServer(target, serverName), PLUGIN_DISCOVERY);
}

/** Use the same scope union, discovery guards and redirect budget as other MCP requests. */
export async function startPluginScopeStepUp(
  target: PluginServerSignInTarget,
  serverName: string,
  challenge: PluginServerScopeChallenge,
  beforeRedirect: () => void,
  control: OAuthFlowControl,
): Promise<OAuthResult> {
  const result = await applyToolCallStepUp(
    pluginServer(target, serverName),
    challenge,
    {
      originalScopes: target.scopes,
      operation: PLUGIN_DISCOVERY,
      beforeRedirect,
      control,
    },
  );
  if (result.reauthorization?.kind === "redirect") return { success: true };
  return {
    success: false,
    error:
      (result.reauthorization?.kind === "error"
        ? result.reauthorization.error
        : undefined) ??
      "This server still needs permissions. Check its access settings and try again later.",
  };
}
