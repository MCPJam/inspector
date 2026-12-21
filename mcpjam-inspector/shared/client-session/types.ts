import type { UIMessage } from "ai";
import type { AuthChallengeSignal } from "@mcpjam/sdk/browser";
import type { HarnessSurface } from "../harness-descriptors";
import type { HostedElicitationRequestEvent } from "../hosted-elicitation";
import type { RunAppCatalog } from "../unattended-workspace";

export type CapabilityGroup = "conversation" | "approvals" | "questions" | "consents" |
  "sign-in" | "apps" | "plugins" | "browser" | "skills" | "events" | "tasks";
export type Capability = { available: true } | { available: false; reason: string };

type PendingOwner = { ownerId: string; requestId: string; expiresAt?: number };
/**
 * `call` and `form` are what the person is shown, for an adapter whose
 * messages don't already carry them, such as a run's text transcript. A
 * sign-in's server name, progress and failure are shown with it, since no
 * message carries them.
 */
export type PendingItem = PendingOwner & (
  | { kind: "approval"; source: "mcp" | "page-tool" | "event-tool" | "vendor-runtime" | "harness-forwarding" | "plugin";
      call?: { toolName: string; input: Readonly<Record<string, unknown>> } }
  | { kind: "question"; mode: "form" | "url" | "url-required" | "multi-round" | "task-input";
      form?: HostedElicitationRequestEvent }
  | { kind: "consent"; consent: "local-browser" | "local-computer" | "stdio-command" | "local-harness" }
  | { kind: "confirm"; confirm: "download" | "checkout" | "open-link" | "display-mode"; instanceId: string }
  | { kind: "sign-in"; serverId: string; serverName?: string;
      /** A sign-in under way, which nothing should start again. */
      connecting?: boolean;
      /** Why the last sign-in didn't finish, in words for the person. */
      failure?: string;
      /** A call's sign-in challenge, for an adapter whose messages don't carry it, such as a run's. */
      card?: SignInCard }
  | { kind: "draft"; instanceId: string }
);

/**
 * A server's request that the person sign in, as the client's sign-in card
 * shows it, for an adapter whose messages don't carry the card.
 */
export interface SignInCard {
  serverName: string;
  /** The MCP server's origin, never its authorization server's. */
  serverOrigin: string;
  /** The call the server refused until the person signs in. */
  toolName: string;
  signal: AuthChallengeSignal;
  /** How the client handles the challenge, for the card's details. */
  explanation: string;
  /** When the card says the request expired. */
  expiresAt: number;
}

export interface SessionView {
  sessionId: string;
  /** Changes when an adapter replaces the selected conversation or run. */
  selectionId: string;
  client: { profileId: string; harness: string; surface: HarnessSurface };
  answeredBy: "person" | "driver" | "nobody";
  status: "idle" | "streaming" | "waiting" | "ended";
  messages: readonly UIMessage[];
  notices: readonly { id: string; message: string }[];
  pending: readonly PendingItem[];
  apps: {
    entries?: RunAppCatalog;
    /**
     * The side panel's tabs. A `settings` tab is a server's open settings,
     * which the page draws from that server's entry; every other tab is an App.
     */
    open: readonly { id: string; serverId: string; title: string; active: boolean; kind?: "settings" }[];
  };
  browser?: {
    engine: "local" | "hosted";
    heldBy: "agent" | "person" | "other";
    tabs: readonly { id: string; title: string; active: boolean }[];
    pageTools: readonly { tabId: string; name: string }[];
  };
  skills: { available: readonly string[]; attached: readonly string[] };
  events: { connections: readonly string[]; recent: readonly string[] };
  capabilities: Readonly<Record<CapabilityGroup, Capability>>;
}

type SessionTarget = Pick<SessionView, "sessionId" | "selectionId">;
export type ClientDecision =
  | { kind: "decide"; request: PendingOwner; approved: boolean; reason?: string }
  | { kind: "answer"; request: PendingOwner; action: "accept" | "decline" | "cancel"; content?: Readonly<Record<string, unknown>> }
  | { kind: "consent"; request: PendingOwner; approved: boolean }
  | { kind: "confirm"; request: PendingOwner; approved: boolean }
  | { kind: "sign-in"; request: PendingOwner; action: "open" | "dismiss" }
  | { kind: "send-draft"; request: PendingOwner; send: boolean };

export type ClientIntentInput = ClientDecision
  | { kind: "send"; text: string }
  | { kind: "stop" }
  | { kind: "edit"; messageId: string; text: string }
  | { kind: "open-app"; serverId: string; toolName: string; entrypoint: "global" | "thread" }
  | { kind: "close-app" | "select-app"; instanceId: string }
  /** The quick action an App's global entry declares, named by that entry's tool. */
  | { kind: "quick-action"; serverId: string; toolName: string }
  /** Opens a server's settings; with `set`, saves those values. */
  | { kind: "settings"; serverId: string; set?: Readonly<Record<string, string | number | boolean>> }
  /** Searches a server's @-mentions for `query`; its entry in `apps` shows what was found. */
  | { kind: "mention"; serverId: string; query: string }
  | { kind: "retry-discovery"; serverId: string }
  | { kind: "navigate"; tabId: string; url: string }
  | { kind: "invoke-page-tool"; tabId: string; name: string; args: Readonly<Record<string, unknown>> }
  | { kind: "attach-skill" | "detach-skill"; skillId: string }
  | { kind: "test-event"; connectionId: string };

export type ClientIntent = ClientIntentInput & { target: SessionTarget; id: string };

export type IntentReceipt =
  | { ok: true; outcome: "accepted" | "executed" | "resumed" }
  | { ok: false; reason: "stale" | "expired" | "not-pending" | "unsupported" | "denied-by-policy" | "lost" }
  /** The chat declined before sending anything, so the request can be answered again. */
  | { ok: false; reason: "refused" };

export interface ClientSession {
  view(): SessionView;
  subscribe(onChange: () => void): () => void;
  dispatch(intent: ClientIntent): Promise<IntentReceipt>;
}
