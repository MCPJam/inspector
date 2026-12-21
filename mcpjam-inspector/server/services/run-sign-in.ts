import {
  authChallengePolicyFrom,
  decideAuthChallengeAction,
  describeAuthChallengeDecision,
  resolveToolSecuritySchemes,
  type MCPClientManager,
  type ToolSecuritySchemeResolution,
} from "@mcpjam/sdk";
import type { SignInCard } from "../../shared/client-session/types";
import { SCOPE_STEP_UP_LIVE_TTL_MS } from "../../shared/scope-step-up";
import { findCurrentTool } from "../utils/browser-harness/current-tool";
import { logger } from "../utils/logger";
import { readToolAuthChallenge } from "./evals/tool-auth-challenges";
import type { RunAppCatalogHost } from "./run-app-catalog";

/** One of a run's tool calls, as its engine reported the outcome. */
export interface RunToolResult {
  toolCallId: string;
  toolName: string;
  serverId: string;
  result: unknown;
}

/** A server's request that the person sign in, for the run's client page. */
export interface RunSignIn {
  serverId: string;
  /** The call the server refused. */
  requestId: string;
  card: SignInCard;
}

/** Names cut to this length keep the run page's view bounded. */
const MAX_NAME_CHARS = 256;

/**
 * The sign-in card a run's client shows for one of its tool results, or
 * `undefined` when the result asks nothing or the client doesn't prompt for
 * it. The client's policy decides as the chat's does
 * (`server/utils/auth-challenge-chat.ts`). A run saves no call to replay, so
 * the card asks the person to sign in and run it again, as the chat's does
 * when nothing can hold the call.
 */
export async function runSignIn(
  call: RunToolResult,
  manager: Pick<MCPClientManager, "listTools" | "getServerConfig">,
  run: {
    host?: RunAppCatalogHost;
    servers: readonly { id: string; name: string }[];
  },
): Promise<RunSignIn | undefined> {
  const challenge = readToolAuthChallenge({ result: call.result });
  // A step-up is the scope flow's, which a run doesn't have.
  if (!challenge || challenge.source === "http_403_insufficient_scope") return;
  // The challenge as the server sent it stays out of the page's view.
  const { raw: _raw, ...signal } = challenge;
  const decision = decideAuthChallengeAction(
    signal,
    authChallengePolicyFrom(run.host?.mcpProfile),
    signal.source === "tool_result_meta"
      ? await declaredSchemes(manager, call)
      : undefined,
  );
  if (decision.action === "passthrough") return;
  const config = manager.getServerConfig(call.serverId);
  const name =
    run.servers.find(({ id }) => id === call.serverId)?.name ?? call.serverId;
  return {
    serverId: call.serverId,
    requestId: call.toolCallId,
    card: {
      serverName: name.slice(0, MAX_NAME_CHARS),
      serverOrigin: originOf(
        config && "url" in config ? config.url : undefined,
      ),
      toolName: call.toolName.slice(0, MAX_NAME_CHARS),
      signal,
      explanation: describeAuthChallengeDecision(signal, {
        action: "notify",
        reason: "honored",
      }),
      expiresAt: Date.now() + SCOPE_STEP_UP_LIVE_TTL_MS,
    },
  };
}

/** The tool's `securitySchemes`, which decide a `_meta` challenge. */
async function declaredSchemes(
  manager: Pick<MCPClientManager, "listTools">,
  { serverId, toolName }: RunToolResult,
): Promise<ToolSecuritySchemeResolution> {
  try {
    return resolveToolSecuritySchemes({
      declaration: await findCurrentTool(manager, serverId, toolName),
    });
  } catch (error) {
    // As the chat does: an unread declaration leaves the schemes unresolved,
    // and the client then tells the person to sign in without starting it.
    logger.debug("Could not read the tool's sign-in schemes", {
      errorName: error instanceof Error ? error.name : typeof error,
    });
    return { schemes: [], source: "unresolved" };
  }
}

function originOf(url: string | undefined): string {
  if (!url) return "";
  try {
    return new URL(url).origin;
  } catch {
    // A server configured without a URL the page can name shows no origin.
    return "";
  }
}
