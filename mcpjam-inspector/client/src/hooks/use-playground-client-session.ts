import { getToolName, isToolUIPart, type UIMessage } from "ai";
import { useState } from "react";
import type { ClientActionReceipt } from "@mcpjam/sdk/contract";
import type { RecorderProps } from "@/components/chat-v2/thread/recorder-types";
import { createAppStepClock, type PersonAppStep } from "@/lib/app-step-recording";
import { resolveClientSessionCapabilities } from "@/shared/client-session/capabilities";
import { buildDecisionReceipt, type DecisionContext } from "@/shared/client-session/decision-receipt";
import { createClientSession } from "@/shared/client-session/session";
import type { ClientDecision, PendingItem, SessionView } from "@/shared/client-session/types";
import { isForwardingApprovalId } from "@/shared/forwarding-approval";
import { effectiveHarnessId } from "@/shared/harness-descriptors";
import type { HostedElicitationRequestEvent } from "@/shared/hosted-elicitation";
import type { MrtrElicitationResponse } from "@/shared/mrtr-continuation";
import type { HostedMrtrRound } from "@/stores/hosted-mrtr-store";
import type { UseChatSessionReturn } from "./use-chat-session";

type ChatSource = Pick<UseChatSessionReturn, "messages" | "status" | "pendingElicitations" |
  "respondToElicitation" | "addToolApprovalResponse"> & {
  sessionId: string | null;
  projectId?: string | null;
  profileId?: string | null;
  profile?: Parameters<typeof resolveClientSessionCapabilities>[0]["profile"] | null;
  /** True while the chat can't take a tool approval, such as behind a stopped write's warning. */
  refusesApprovals?: () => boolean;
  /** Tool name to the server that serves it, as the chat's tool list has it. */
  toolServerMap?: Readonly<Record<string, string>>;
  /** Set while recording is on: keeps a receipt for each decision the person made. */
  decisionRecorder?: {
    add(chatSessionId: string, promptIndex: number, receipt: ClientActionReceipt): void;
    /** Writes kept receipts; called once a turn has ended and been saved. */
    flush(): Promise<void>;
  };
  /** Set while recording is on: keeps the person's clicks and typing in the chat's apps. */
  appStepRecorder?: {
    add(chatSessionId: string, promptIndex: number, step: PersonAppStep): void;
    flush(): Promise<void>;
  };
};

export function createPlaygroundClientSession(now: () => number = Date.now) {
  let source: ChatSource | undefined;
  const listeners = new Set<() => void>();
  // When each request first showed, so a receipt can say how long the person took.
  const firstSeen = new Map<string, number>();
  // What the person saw, captured before the decision runs: answering a
  // question removes it from the pending list.
  const contexts = new Map<string, { chatSessionId: string; promptIndex: number; context: DecisionContext; startedAt: number }>();
  let lastOrder = -1;
  const appSteps = createAppStepClock(now);
  // Stable, so passing it to the thread doesn't re-render every message. Each
  // step lands on the turn the chat is on when the person acts, as a decision does.
  const appRecorder: RecorderProps = {
    recordCapable: true,
    onRecorderReady: ({ toolCallId }) => appSteps.started(toolCallId),
    onRecorderStep({ toolCallId, toolName, step }) {
      const recorder = source?.appStepRecorder;
      if (!recorder || !source?.sessionId) return;
      const row = appSteps.step(toolCallId, toolName, step);
      if (!row) return;
      recorder.add(source.sessionId, currentPromptIndex(source.messages), row);
      if (isTurnOver(source.status)) void recorder.flush();
    },
  };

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
    for (const item of pending) if (!firstSeen.has(item.requestId)) firstSeen.set(item.requestId, now());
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
      if (intent.kind === "decide" && source.refusesApprovals?.()) return { ok: false, reason: "refused" };
      // Only a decision the server or the chat took counts: a refused or
      // failed one must not leave a receipt behind.
      let taken: boolean;
      if (intent.kind === "answer") {
        taken = await source.respondToElicitation({
          rendezvousId: intent.request.requestId, action: intent.action, content: intent.content,
        });
      } else if (intent.kind === "decide") {
        taken = await source.addToolApprovalResponse({ id: intent.request.requestId, approved: intent.approved, reason: intent.reason });
      } else {
        return { ok: false, reason: "unsupported" };
      }
      return taken ? { ok: true, outcome: "accepted" } : { ok: false, reason: "lost" };
    },
    onDecided(decision) {
      const captured = contexts.get(decision.id);
      contexts.delete(decision.id);
      const recorder = source?.decisionRecorder;
      if (!captured || !recorder) return;
      const decidedAt = now();
      lastOrder = Math.max(decidedAt, lastOrder + 1);
      const receipt = buildDecisionReceipt({
        id: crypto.randomUUID(), order: lastOrder, startedAt: captured.startedAt, decidedAt,
        decision, context: captured.context,
      });
      if (!receipt) return;
      recorder.add(captured.chatSessionId, captured.promptIndex, receipt);
      if (isTurnOver(source?.status)) void recorder.flush();
    },
  });

  async function decide(
    expected: Pick<SessionView, "sessionId" | "selectionId">,
    kind: "approval" | "question",
    requestId: string,
    makeDecision: (request: PendingItem) => ClientDecision,
  ): Promise<boolean> {
    const state = session.view();
    const matches = state.pending.filter((item) => item.kind === kind && item.requestId === requestId);
    if (matches.length !== 1) return false;
    const id = `${kind}:${requestId}`;
    if (source?.decisionRecorder && source.sessionId && !contexts.has(id)) {
      contexts.set(id, {
        chatSessionId: source.sessionId,
        promptIndex: currentPromptIndex(source.messages),
        startedAt: firstSeen.get(requestId) ?? now(),
        context: kind === "approval"
          ? approvalContext(source.messages, requestId, source.toolServerMap)
          : questionContext(source.pendingElicitations.find((item) => item.rendezvousId === requestId),
            source.messages, source.toolServerMap),
      });
    }
    return (await session.dispatch({ ...makeDecision(matches[0]), target: expected, id })).ok;
  }

  /**
   * A server question answered through a suspended multi-round request
   * (MCP 2026-07-28). Those rounds have their own form host rather than the
   * question dialog, so the chat reports them here once the answers are sent,
   * with the chat they were given in.
   */
  function recordQuestionRound(
    round: HostedMrtrRound,
    responses: Record<string, MrtrElicitationResponse>,
    origin: { chatSessionId: string; messages: readonly Pick<UIMessage, "role">[] },
  ) {
    const recorder = source?.decisionRecorder;
    if (!recorder || !origin.chatSessionId) return;
    const startedAt = Date.parse(round.timestamp);
    const decidedAt = now();
    const promptIndex = currentPromptIndex(origin.messages);
    for (const request of round.requests) {
      const response = responses[request.key];
      if (!response || request.mode !== "form") continue;
      lastOrder = Math.max(decidedAt, lastOrder + 1);
      const receipt = buildDecisionReceipt({
        id: crypto.randomUUID(), order: lastOrder,
        startedAt: Number.isFinite(startedAt) ? startedAt : decidedAt, decidedAt,
        decision: {
          kind: "answer", request: { ownerId: round.serverId, requestId: request.key },
          action: response.action, ...(response.content && { content: response.content }),
        },
        context: {
          serverId: round.serverId,
          ...(round.serverName && { serverName: round.serverName }),
          ...(round.method === "tools/call" && round.operationLabel && { toolName: round.operationLabel }),
          message: request.message,
          fields: formFieldNames(request.requestedSchema),
        },
      });
      if (receipt) recorder.add(origin.chatSessionId, promptIndex, receipt);
    }
    if (isTurnOver(source?.status)) void recorder.flush();
  }

  return {
    session,
    recordQuestionRound,
    update(next: ChatSource) {
      source = next;
      // Notes when each request first showed, for the receipt's elapsed time.
      view();
      // The server saves a turn before its stream closes, so a chat that is no
      // longer streaming has a saved turn to write receipts onto.
      if (isTurnOver(next.status)) {
        void next.decisionRecorder?.flush();
        void next.appStepRecorder?.flush();
      }
      for (const listener of listeners) listener();
    },
    decide,
    /** The thread's recorder bundle: every app in the chat records the person's steps. */
    appRecorder,
  };
}

function isTurnOver(status: ChatSource["status"] | undefined): boolean {
  return status === "ready" || status === "error";
}

/** The prompt that opened the current turn, counted as the server counts it: every user message. */
function currentPromptIndex(messages: readonly Pick<UIMessage, "role">[]): number {
  return Math.max(0, messages.filter((message) => message.role === "user").length - 1);
}

function approvalContext(
  messages: readonly UIMessage[], approvalId: string, toolServerMap: ChatSource["toolServerMap"],
): DecisionContext {
  for (const message of messages) {
    for (const part of message.parts) {
      if (!isToolUIPart(part) || part.state !== "approval-requested" || part.approval.id !== approvalId) continue;
      const toolName = getToolName(part);
      const serverName = toolServerMap?.[toolName];
      return { toolName, invocationId: part.toolCallId, ...(serverName && { serverName }) };
    }
  }
  return {};
}

/**
 * The question's message and fields, and the tool call that asked when the
 * chat can tell: the one call still running on the asking server.
 */
function questionContext(
  question: HostedElicitationRequestEvent | undefined, messages: readonly UIMessage[],
  toolServerMap: ChatSource["toolServerMap"],
): DecisionContext {
  if (!question) return {};
  const serverName = question.serverName;
  const running = (messages.at(-1)?.parts ?? []).filter(isToolUIPart)
    .filter((part) => part.state === "input-available")
    .filter((part) => {
      const server = toolServerMap?.[getToolName(part)];
      return !server || server === serverName || server === question.serverId;
    });
  const asker = running.length === 1 ? running[0] : undefined;
  return {
    serverId: question.serverId,
    ...(serverName && { serverName }),
    ...(asker && { toolName: getToolName(asker), invocationId: asker.toolCallId }),
    message: question.message,
    fields: formFieldNames(question.requestedSchema),
  };
}

function formFieldNames(schema: unknown): string[] {
  if (!schema || typeof schema !== "object") return [];
  const properties = (schema as { properties?: unknown }).properties;
  return properties && typeof properties === "object" ? Object.keys(properties) : [];
}

export function playgroundSelection(sessionId: string | null, projectId?: string | null, profileId?: string | null) {
  return { sessionId: sessionId ?? "", selectionId: JSON.stringify([projectId, profileId, sessionId ?? ""]) };
}

export function usePlaygroundClientSession() {
  const [adapter] = useState(() => createPlaygroundClientSession());
  return adapter;
}
