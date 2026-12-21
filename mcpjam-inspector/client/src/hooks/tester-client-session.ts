import { isToolUIPart, type UIMessage } from "ai";
import { resolveClientSessionCapabilities } from "@/shared/client-session/capabilities";
import { createClientSession } from "@/shared/client-session/session";
import type {
  ClientIntent,
  IntentReceipt,
  PendingItem,
  SessionView,
} from "@/shared/client-session/types";
import { isForwardingApprovalId } from "@/shared/forwarding-approval";
import { effectiveHarnessId } from "@/shared/harness-descriptors";
import type { HostedElicitationRequestEvent } from "@/shared/hosted-elicitation";
import type { UseChatSessionReturn } from "./use-chat-session";

type ClientProfile = Parameters<
  typeof resolveClientSessionCapabilities
>[0]["profile"];

/** A study server that waits on the tester to sign in. */
export interface TesterSignIn {
  serverId: string;
  serverName: string;
  connecting: boolean;
  failure?: string;
}

/** The tester's chat on a study link, as the study page runs it. */
export type TesterChatSource = Pick<
  UseChatSessionReturn,
  "status" | "stop" | "respondToElicitation" | "addToolApprovalResponse"
> & {
  /** The chat session, which a reload of the study link resumes. */
  sessionId: string;
  scenarioId: string;
  /** The study's client, which decides what the page may offer. */
  profile: ClientProfile;
  messages: readonly UIMessage[];
  /** Why the last reply failed, in words for the tester. */
  failure?: string;
  pendingElicitations: readonly HostedElicitationRequestEvent[];
  signIns: readonly TesterSignIn[];
  /** Resolves false when the chat didn't send it. */
  send: (text: string) => Promise<boolean>;
  signIn: (serverId: string, action: "open" | "dismiss") => Promise<boolean>;
};

const taken = (ok: boolean): IntentReceipt =>
  ok ? { ok: true, outcome: "accepted" } : { ok: false, reason: "lost" };
const done = (ok: boolean): IntentReceipt =>
  ok ? { ok: true, outcome: "executed" } : { ok: false, reason: "refused" };

/**
 * The client session of a tester or study guest on a study link, surface
 * `user-testing`. The model is the study's and stays locked: no intent here
 * changes it. The page that shows this session renders with the chat that
 * owns it, so it reads each change as it draws and no listener is told.
 */
export function createTesterClientSession(now: () => number = Date.now) {
  let source: TesterChatSource | undefined;
  let shown: { source?: TesterChatSource; view: SessionView } | undefined;
  // Each time a server's sign-in changes it is a new request, so an answer
  // to one that failed can't stand for the next.
  const signIns = new Map<string, { state: string; id: string }>();
  let minted = 0;

  function signInRequestId({ serverId, connecting, failure }: TesterSignIn) {
    const state = JSON.stringify([connecting, failure ?? null]);
    const known = signIns.get(serverId);
    if (known?.state === state) return known.id;
    minted += 1;
    const id = `${serverId}#${minted}`;
    signIns.set(serverId, { state, id });
    return id;
  }

  function testerView(chat: TesterChatSource | undefined): SessionView {
    const sessionId = chat?.sessionId ?? "";
    const pending: PendingItem[] = [];
    for (const question of chat?.pendingElicitations ?? []) {
      if (question.chatSessionId && question.chatSessionId !== sessionId)
        continue;
      pending.push({
        kind: "question",
        mode: question.mode,
        ownerId: question.serverId,
        requestId: question.rendezvousId,
        expiresAt: question.expiresAt,
        form: question,
      });
    }
    // The thread draws each approval in its tool's card.
    for (const message of chat?.messages ?? []) {
      for (const part of message.parts) {
        if (!isToolUIPart(part) || part.state !== "approval-requested")
          continue;
        const requestId = part.approval.id;
        pending.push({
          kind: "approval",
          source: isForwardingApprovalId(requestId)
            ? "harness-forwarding"
            : "mcp",
          ownerId: part.toolCallId,
          requestId,
        });
      }
    }
    const asking = new Set<string>();
    for (const signIn of chat?.signIns ?? []) {
      asking.add(signIn.serverId);
      pending.push({
        kind: "sign-in",
        ownerId: signIn.serverId,
        requestId: signInRequestId(signIn),
        serverId: signIn.serverId,
        serverName: signIn.serverName,
        connecting: signIn.connecting,
        failure: signIn.failure,
      });
    }
    for (const serverId of signIns.keys())
      if (!asking.has(serverId)) signIns.delete(serverId);
    // A reply still streaming keeps its Stop, whatever else waits.
    const streaming =
      chat?.status === "streaming" || chat?.status === "submitted";
    const status = !chat
      ? "ended"
      : streaming
        ? "streaming"
        : pending.length
          ? "waiting"
          : "idle";
    return {
      sessionId,
      selectionId: JSON.stringify([chat?.scenarioId ?? null, sessionId]),
      status,
      client: {
        profileId: chat?.scenarioId ?? "",
        harness: effectiveHarnessId(chat?.profile) ?? "mcpjam",
        surface: "user-testing",
      },
      messages: chat?.messages ?? [],
      pending,
      notices: chat?.failure
        ? [{ id: "reply-failed", message: chat.failure }]
        : [],
      apps: { open: [] },
      skills: { available: [], attached: [] },
      events: { connections: [], recent: [] },
      ...resolveClientSessionCapabilities({
        profile: chat?.profile ?? {},
        surface: "user-testing",
        approvalOrigin: "chat",
        status,
        driverAdmitted: false,
        connected: {
          conversation: true,
          approvals: true,
          questions: true,
          "sign-in": true,
        },
      }),
    };
  }

  const session = createClientSession({
    now,
    view() {
      if (!shown || shown.source !== source)
        shown = { source, view: testerView(source) };
      return shown.view;
    },
    subscribe: () => () => undefined,
    async execute(intent: ClientIntent): Promise<IntentReceipt> {
      const chat = source;
      if (!chat) return { ok: false, reason: "stale" };
      switch (intent.kind) {
        case "send":
          return done(await chat.send(intent.text));
        case "stop":
          chat.stop();
          return { ok: true, outcome: "executed" };
        case "decide":
          return taken(
            await chat.addToolApprovalResponse({
              id: intent.request.requestId,
              approved: intent.approved,
              reason: intent.reason,
            }),
          );
        case "answer":
          return taken(
            await chat.respondToElicitation({
              rendezvousId: intent.request.requestId,
              action: intent.action,
              content: intent.content,
            }),
          );
        case "sign-in":
          return done(await chat.signIn(intent.request.ownerId, intent.action));
        default:
          return { ok: false, reason: "unsupported" };
      }
    },
  });

  return {
    session,
    /** The chat as this render drew it; the page reads it as it renders. */
    show(next: TesterChatSource) {
      source = next;
    },
  };
}
