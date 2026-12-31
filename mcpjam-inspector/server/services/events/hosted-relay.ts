/**
 * The local app's side of the events relay (`routes/web/events-relay.ts`): an
 * MCPJam webhook URL for a server the local app is connected to.
 *
 * The local app holds no inbox credential. It asks the hosted app, with the
 * login of the person who chose the MCPJam URL, and reads deliveries back
 * from the inbox (`hosted-relay-feed.ts`).
 */

import { setTimeout as sleep } from "node:timers/promises";
import { InboxBackpressureError } from "@mcpjam/sdk/events";
import type { EventsViewerTokenResponse } from "@/shared/events-api";
import {
  latestLocalBearer,
  localBearerExpired,
} from "../../utils/latest-local-bearer.js";
import { resolveHostedApiOrigin } from "../api-keys-relay.js";
import { HttpInboxClient, InboxHttpError } from "./inbox-client.js";
import type { InboxEndpoint } from "./inbox-endpoint.js";
import type { RelayScope } from "./inbox-id.js";

/**
 * Never worded like an MCP server's own auth failure ("unauthorized", "token
 * expired"): the coordinator would stop the subscription for good.
 */
const SIGN_IN_AGAIN = "your MCPJam sign-in has expired, sign in again";

/** An open page renews an expired login within seconds. */
const LOGIN_WAIT_MS = 10_000;

/** Why the MCPJam URL itself can't be used now, as a failure the app explains. */
export type RelayProblem =
  | "callback_mcpjam_sign_in"
  | "callback_mcpjam_unavailable";

class SignInExpiredError extends Error {}

function relayProblem(error: unknown, url: string): RelayProblem | undefined {
  if (error instanceof SignInExpiredError) return "callback_mcpjam_sign_in";
  // The relay is busy, which the coordinator reports as such.
  if (error instanceof InboxBackpressureError) return undefined;
  if (error instanceof InboxHttpError) {
    if (error.httpStatus === 401) return "callback_mcpjam_sign_in";
    // A refusal about one slot means that the relay itself works.
    if (error.httpStatus < 500 && url.includes("/slots/")) return undefined;
  }
  return "callback_mcpjam_unavailable";
}

export interface RelayTarget {
  scope: RelayScope;
  projectId: string;
  /** One random id per local app session or conformance run. */
  sessionId: string;
  /** The login of the person this inbox belongs to. */
  bearer: string;
}

async function currentLogin(bearer: string): Promise<string> {
  const deadline = Date.now() + LOGIN_WAIT_MS;
  for (;;) {
    const token = latestLocalBearer(bearer);
    if (!localBearerExpired(token)) return token;
    if (Date.now() >= deadline) {
      throw new SignInExpiredError(`MCPJam webhook URL unavailable: ${SIGN_IN_AGAIN}.`);
    }
    await sleep(250);
  }
}

export function relayInboxEndpoint(target: RelayTarget): InboxEndpoint {
  const { scope, projectId, sessionId, bearer } = target;
  return {
    url: `${resolveHostedApiOrigin()}/api/web/events-relay/${scope}/${encodeURIComponent(projectId)}/${sessionId}`,
    headers: async () => ({
      authorization: `Bearer ${await currentLogin(bearer)}`,
    }),
    refusal: SIGN_IN_AGAIN,
  };
}

/** The inbox client, over the relay, plus a token to read the feed with. */
export class RelayInboxClient extends HttpInboxClient {
  /** Set while the last call failed for a reason of the relay's own. */
  problem: RelayProblem | undefined;

  constructor(target: RelayTarget) {
    super({
      inboxId: target.sessionId,
      endpoint: relayInboxEndpoint(target),
    });
  }

  protected override async request<T>(
    operation: string,
    method: "GET" | "POST",
    url: string,
    body?: unknown,
  ): Promise<T> {
    try {
      const answer = await super.request<T>(operation, method, url, body);
      this.problem = undefined;
      return answer;
    } catch (error) {
      this.problem = relayProblem(error, url);
      throw error;
    }
  }

  feedAccess(): Promise<EventsViewerTokenResponse> {
    return this.request<EventsViewerTokenResponse>(
      "feed access",
      "POST",
      this.adminPath("/viewer-token"),
    );
  }
}
