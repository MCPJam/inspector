import { checkCallbackUrl, type ReceiverChoice } from "@mcpjam/sdk/events";
import type { EventsReceiverChoice } from "@/shared/events-api";
import { SERVER_PORT } from "../../config.js";
import { LOCAL_EVENTS_HOOKS_PATH, localEventsServerSegment } from "@/shared/local-events-hooks";
import type { HostedRelayFeed } from "./hosted-relay-feed.js";
import type { RelayInboxClient } from "./hosted-relay.js";

export function localEventsCallbackBase(): string {
  return `http://127.0.0.1:${SERVER_PORT}${LOCAL_EVENTS_HOOKS_PATH}`;
}

export interface LocalWebhookReceiver {
  callbackBase: string;
  insecure: boolean;
  kind: ReceiverChoice["kind"];
}

/** One person's MCPJam inbox for one project, and the feed read back from it. */
export interface HostedRelay {
  inbox: RelayInboxClient;
  feed: HostedRelayFeed;
}

/** An MCPJam URL. The hosted inbox mints the callback, so it has no base here. */
export interface HostedWebhookReceiver {
  kind: "hosted";
  insecure: false;
  relay: HostedRelay;
}

export type WebhookReceiver = LocalWebhookReceiver | HostedWebhookReceiver;

export function sameReceiver(a?: WebhookReceiver, b?: WebhookReceiver): boolean {
  if (a?.kind === "hosted" || b?.kind === "hosted") {
    return a?.kind === "hosted" && b?.kind === "hosted" && a.relay === b.relay;
  }
  return a?.kind === b?.kind && a?.callbackBase === b?.callbackBase;
}

export function parseReceiverChoice(value: unknown): EventsReceiverChoice | undefined {
  if (value === undefined) return { kind: "local" };
  if (typeof value !== "object" || value === null || !("kind" in value)) return undefined;
  if (value.kind === "local" || value.kind === "hosted") return { kind: value.kind };
  if (value.kind === "custom" && "baseUrl" in value && typeof value.baseUrl === "string") {
    return { kind: "custom", baseUrl: value.baseUrl };
  }
  return undefined;
}

export function resolveWebhookReceiver(
  choice: ReceiverChoice,
  localBaseUrl: string,
  serverId: string,
): { receiver: LocalWebhookReceiver } | { reason: string } {
  const checked = checkCallbackUrl(choice.kind === "custom" ? choice.baseUrl : localBaseUrl);
  if (!checked.ok) return { reason: checked.reason };
  const prefix = checked.url.href.replace(/\/+$/, "");
  return {
    receiver: {
      callbackBase: `${prefix}/${encodeURIComponent(localEventsServerSegment(serverId))}`,
      insecure: checked.insecure,
      kind: choice.kind,
    },
  };
}

export function localWebhookFailureKind(kind: string, receiver: WebhookReceiver): string {
  // Not the server's fault: MCPJam's own inbox failed.
  const problem = receiver.kind === "hosted" ? receiver.relay.inbox.problem : undefined;
  if (problem) return problem;
  if (kind === "InvalidParams" && receiver.insecure) return "callback_https_required";
  if (kind === "Forbidden") return "callback_auth_required";
  return kind;
}
