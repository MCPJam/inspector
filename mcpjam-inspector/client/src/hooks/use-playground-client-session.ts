import { isToolUIPart } from "ai";
import { useState } from "react";
import { resolveClientSessionCapabilities } from "@/shared/client-session/capabilities";
import { createClientSession } from "@/shared/client-session/session";
import type { ClientDecision, PendingItem, SessionView } from "@/shared/client-session/types";
import { isForwardingApprovalId } from "@/shared/forwarding-approval";
import { effectiveHarnessId } from "@/shared/harness-descriptors";
import type { UseChatSessionReturn } from "./use-chat-session";

type ChatSource = Pick<UseChatSessionReturn, "messages" | "status" | "pendingElicitations" |
  "respondToElicitation" | "addToolApprovalResponse"> & {
  sessionId: string | null;
  projectId?: string | null;
  profileId?: string | null;
  profile?: Parameters<typeof resolveClientSessionCapabilities>[0]["profile"] | null;
};

export function createPlaygroundClientSession(now?: () => number) {
  let source: ChatSource | undefined;
  const listeners = new Set<() => void>();

  function view(): SessionView {
    const { sessionId, selectionId } = playgroundSelection(source?.sessionId ?? null, source?.projectId, source?.profileId);
    const pending: PendingItem[] = [];
    for (const question of source?.pendingElicitations ?? []) {
      if (question.chatSessionId && question.chatSessionId !== sessionId) continue;
      pending.push({
        kind: "question", mode: question.mode, ownerId: question.serverId,
        requestId: question.rendezvousId, expiresAt: question.expiresAt,
      });
    }
    for (const message of source?.messages ?? []) {
      for (const part of message.parts) {
        if (!isToolUIPart(part) || part.state !== "approval-requested") continue;
        const requestId = part.approval.id;
        pending.push({
          kind: "approval", source: isForwardingApprovalId(requestId) ? "harness-forwarding" : "mcp",
          ownerId: part.toolCallId, requestId,
        });
      }
    }
    const status = !source ? "ended" : pending.length ? "waiting" :
      source.status === "streaming" || source.status === "submitted" ? "streaming" : "idle";
    return {
      sessionId, selectionId, status, messages: source?.messages ?? [], pending,
      client: { profileId: source?.profileId ?? "adhoc", harness: effectiveHarnessId(source?.profile) ?? "mcpjam", surface: "playground" },
      notices: [], apps: { open: [] }, skills: { available: [], attached: [] }, events: { connections: [], recent: [] },
      ...resolveClientSessionCapabilities({
        profile: source?.profile ?? {}, surface: "playground", approvalOrigin: "chat", status,
        driverAdmitted: false, connected: { approvals: true, questions: true },
      }),
    };
  }

  const session = createClientSession({
    now,
    view,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    async execute(intent) {
      if (!source) return { ok: false, reason: "stale" };
      if (intent.kind === "answer") {
        await source.respondToElicitation({
          rendezvousId: intent.request.requestId, action: intent.action, content: intent.content,
        });
      } else if (intent.kind === "decide") {
        await source.addToolApprovalResponse({ id: intent.request.requestId, approved: intent.approved, reason: intent.reason });
      } else {
        return { ok: false, reason: "unsupported" };
      }
      return { ok: true, outcome: "accepted" };
    },
  });

  async function decide(
    expected: Pick<SessionView, "sessionId" | "selectionId">,
    kind: "approval" | "question",
    requestId: string,
    makeDecision: (request: PendingItem) => ClientDecision,
  ): Promise<void> {
    const state = session.view();
    const matches = state.pending.filter((item) => item.kind === kind && item.requestId === requestId);
    if (matches.length !== 1) return;
    await session.dispatch({ ...makeDecision(matches[0]), target: expected, id: `${kind}:${requestId}` });
  }

  return {
    session,
    update(next: ChatSource) {
      source = next;
      for (const listener of listeners) listener();
    },
    decide,
  };
}

export function playgroundSelection(sessionId: string | null, projectId?: string | null, profileId?: string | null) {
  return { sessionId: sessionId ?? "", selectionId: JSON.stringify([projectId, profileId, sessionId ?? ""]) };
}

export function usePlaygroundClientSession() {
  const [adapter] = useState(createPlaygroundClientSession);
  return adapter;
}
