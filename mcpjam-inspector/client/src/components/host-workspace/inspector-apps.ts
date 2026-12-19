import { authFetch } from "@/lib/session-token";
import { driveOwnedPluginMrtr } from "@/lib/apis/owned-plugin-mrtr";
import { logPluginExtensionIssue } from "@/lib/plugin-extension-logs";
import type { ExtensionLaunchProfile } from "@/lib/extension-launch-health";
import type { PluginMessageIntent } from "@/shared/plugin-message";
import * as appMessage from "./app-message";
import * as threadAppApi from "./thread-app-api";

/**
 * The Inspector's own requests, for the thread App API and App messages of
 * the Playground's panels outside a client page. The parts of a client page
 * pass their surface's services instead.
 */
const INSPECTOR_REQUESTS: threadAppApi.ThreadAppRequests = {
  authFetch,
  driveOwnedPluginMrtr,
  telemetry: { logIssue: logPluginExtensionIssue },
};

export function createThreadAppApi(
  scope: threadAppApi.ThreadAppScope,
  routePrefix?: string,
  canInvoke?: () => boolean,
  hostProfile?: () => ExtensionLaunchProfile | undefined,
) {
  return threadAppApi.createThreadAppApi(
    INSPECTOR_REQUESTS,
    scope,
    routePrefix,
    canInvoke,
    hostProfile,
  );
}

export function prepareNewAppMessage(
  scope: threadAppApi.ThreadAppScope,
  serverId: string,
  intent: PluginMessageIntent,
  isCurrent: () => boolean,
) {
  return appMessage.prepareNewAppMessage(
    authFetch,
    scope,
    serverId,
    intent,
    isCurrent,
  );
}
