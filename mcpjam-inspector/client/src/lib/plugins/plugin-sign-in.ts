import type { OAuthRegistrationMode } from "@mcpjam/sdk/browser";
import { captureCurrentReturnPath } from "@/lib/app-navigation";
import {
  clearHostedOAuthPendingState,
  readHostedOAuthPendingMarker,
  writeHostedOAuthPendingMarker,
} from "@/lib/hosted-oauth-callback";
import {
  OAUTH_PENDING_STORAGE_KEY,
  initiateOAuth,
  type OAuthFlowControl,
  type OAuthResult,
} from "@/lib/oauth/mcp-oauth";
import { buildOAuthRequest } from "@/lib/oauth/oauth-request";
import { withSignIn } from "@/lib/oauth/sign-in-claims";
import { notifySignInPending } from "@/lib/oauth/sign-in-pending-notice";
import { toast } from "@/lib/toast";
import type { PluginSignInBinding } from "@/lib/hosted-oauth-callback";
import type { PluginServerScopeChallenge } from "@/shared/plugin-server-unavailable";
import {
  resetPluginScopeStepUp,
  startPluginScopeStepUp,
} from "./plugin-scope-step-up";

export interface PluginServerSignInRequest extends PluginSignInBinding {
  scopeChallenge?: PluginServerScopeChallenge;
}

/**
 * Signing a member in to one plugin server, through the same hosted OAuth
 * flow, callback and backend session as a project server.
 *
 * A plugin's server is not a project server: no server list shows it, and the
 * callback must not add it to one. The pending marker therefore carries
 * `pluginSignIn`, which makes the callback store the credential and stop
 * (`onlyStoresCredential`). The backend still keys the session by the server
 * id and checks the member's project access, as for any server.
 */

/** What `pluginSignIn:resolvePluginServerSignIn` answers. */
export interface PluginServerSignInTarget {
  pluginId: string;
  pluginVersionId: string;
  componentKey: string;
  serverId: string;
  serverName: string;
  serverUrl: string;
  scopes: string[];
  registrationMode?: OAuthRegistrationMode;
}

/**
 * The name this sign-in's OAuth state is stored under in the browser. Not the
 * server's own name: a project server can share it, and the flow's stored
 * client, discovery state and trace are all keyed by name.
 */
export function pluginSignInFlowName(serverName: string): string {
  return `${serverName} (plugin)`;
}

/**
 * Pin where the member started (project, organization, page, plugin
 * version and component), then leave for the authorization server.
 * Resolves as soon as the redirect starts, with `success` and no
 * `serverConfig`. It also resolves on an error, or with a `serverConfig`
 * when the flow finished without leaving the page.
 */
export async function startPluginServerSignIn(args: {
  target: PluginServerSignInTarget;
  scopeChallenge?: PluginServerScopeChallenge;
  projectId: string;
  organizationId: string | null;
  initiatingUserId: string | null;
  /** Where the member lands after the callback. Default: where they are. */
  returnPath?: string;
}): Promise<OAuthResult> {
  const { target } = args;
  const serverName = pluginSignInFlowName(target.serverName);
  const returnPath = args.returnPath ?? captureCurrentReturnPath();
  const server = {
    serverName,
    serverId: target.serverId,
    projectId: args.projectId,
  };
  return withSignIn<OAuthResult>(
    {
      ...server,
      keepsConnection: true,
      restart: () => {
        // The canceled attempt must not count against the retry budget.
        if (args.scopeChallenge) resetPluginScopeStepUp(target, serverName);
        void startPluginServerSignIn({
          ...args,
          returnPath: returnPath ?? undefined,
        }).then((result) => {
          if (!result.success)
            toast.error(
              result.error ??
                `Could not sign in to ${target.serverName}. Try again.`,
            );
        });
      },
    },
    () => {
      notifySignInPending(server);
      // The one already open is this same sign-in.
      return { success: true };
    },
    ({ control }) => openPluginSignIn(args, serverName, returnPath, control),
  );
}

async function openPluginSignIn(
  args: Parameters<typeof startPluginServerSignIn>[0],
  serverName: string,
  returnPath: string | null,
  control: OAuthFlowControl,
): Promise<OAuthResult> {
  const { target } = args;
  let started = false;
  let attemptStartedAt: number | undefined;
  const beforeRedirect = () => {
    started = true;
    clearHostedOAuthPendingState(serverName);
    writeHostedOAuthPendingMarker({
      surface: "project",
      initiatingUserId: args.initiatingUserId,
      organizationId: args.organizationId,
      projectId: args.projectId,
      serverId: target.serverId,
      serverName,
      serverUrl: target.serverUrl,
      accessScope: "project_member",
      returnPath,
      pluginSignIn: {
        pluginVersionId: target.pluginVersionId,
        componentKey: target.componentKey,
      },
    });
    attemptStartedAt = readHostedOAuthPendingMarker()?.startedAt;
    if (returnPath) localStorage.setItem("mcp-oauth-return-hash", returnPath);
  };
  const request = buildOAuthRequest(
    {
      serverName,
      serverUrl: target.serverUrl,
      scopes: target.scopes,
      registrationMode: target.registrationMode,
    },
    { intent: "hosted-connect" },
  );
  if (!args.scopeChallenge) beforeRedirect();
  const result = args.scopeChallenge
    ? await startPluginScopeStepUp(
        target,
        serverName,
        args.scopeChallenge,
        beforeRedirect,
        control,
      )
    : await initiateOAuth(request, control);
  if (!result.success && started && control.shouldContinue?.() !== false) {
    // Nothing is in flight, so nothing may be left for a later callback to
    // pair with: the cleanup every hosted flow does when it fails to start.
    clearHostedOAuthPendingState(serverName, attemptStartedAt);
    if (localStorage.getItem(OAUTH_PENDING_STORAGE_KEY) === serverName) {
      localStorage.removeItem(OAUTH_PENDING_STORAGE_KEY);
    }
    if (!readHostedOAuthPendingMarker()) {
      localStorage.removeItem("mcp-oauth-return-hash");
    }
  }
  return result;
}
