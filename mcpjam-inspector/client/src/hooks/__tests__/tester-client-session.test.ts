import { describe, expect, it, vi } from "vitest";
import { clientSessionContractSuite } from "@/shared/client-session/contract-suite";
import type {
  ClientIntent,
  ClientIntentInput,
  SessionView,
} from "@/shared/client-session/types";
import {
  createTesterClientSession,
  type TesterChatSource,
} from "../tester-client-session";

function chatSource(
  overrides: Partial<TesterChatSource> = {},
): TesterChatSource {
  return {
    sessionId: "chat-1",
    scenarioId: "study-1",
    profile: { hostStyle: "chatgpt" },
    messages: [],
    status: "ready",
    pendingElicitations: [],
    signIns: [],
    send: vi.fn(async () => true),
    stop: vi.fn(),
    respondToElicitation: vi.fn(async () => true),
    addToolApprovalResponse: vi.fn(async () => true),
    signIn: vi.fn(async () => true),
    ...overrides,
  };
}

clientSessionContractSuite("tester client session", (now) => {
  const adapter = createTesterClientSession(now);
  const executions: ClientIntent[] = [];
  let source = chatSource({
    status: "streaming",
    respondToElicitation: vi.fn(async (answer) => {
      const { sessionId, selectionId } = adapter.session.view();
      executions.push({
        kind: "answer",
        id: answer.rendezvousId,
        target: { sessionId, selectionId },
        request: { requestId: answer.rendezvousId, ownerId: "server-a" },
        action: answer.action,
        content: answer.content,
      });
      return true;
    }),
  });
  adapter.show(source);
  return {
    session: adapter.session,
    executions,
    update(state) {
      // Another chat on the study link is a new selection.
      if (state.selectionId)
        source = { ...source, sessionId: state.selectionId };
      if (state.pending) {
        source = {
          ...source,
          pendingElicitations: state.pending.flatMap((item) =>
            item.kind === "question" &&
            (item.mode === "form" || item.mode === "url")
              ? [
                  {
                    kind: "request" as const,
                    mode: item.mode,
                    rendezvousId: item.requestId,
                    serverId: item.ownerId,
                    message: "Which city?",
                    expiresAt: item.expiresAt ?? 30,
                  },
                ]
              : [],
          ),
        };
      }
      adapter.show({ ...source });
    },
  };
});

/** Dispatches `input` as the client page does, for the view it shows now. */
function dispatch(
  session: ReturnType<typeof createTesterClientSession>["session"],
  input: ClientIntentInput,
) {
  const { sessionId, selectionId } = session.view();
  return session.dispatch({
    ...input,
    target: { sessionId, selectionId },
    id: crypto.randomUUID(),
  });
}

const approvalMessage: SessionView["messages"][number] = {
  id: "assistant-1",
  role: "assistant",
  parts: [
    {
      type: "tool-reserve_seat",
      toolCallId: "call-1",
      input: { seat: 12 },
      state: "approval-requested",
      approval: { id: "approval-1" },
    },
  ],
};

describe("tester client session", () => {
  it("reports surface user-testing with the study's client, before any chat", () => {
    const adapter = createTesterClientSession();
    expect(adapter.session.view().status).toBe("ended");
    adapter.show(chatSource());
    const view = adapter.session.view();
    expect(view.client).toEqual({
      profileId: "study-1",
      harness: "mcpjam",
      surface: "user-testing",
    });
    expect(view.answeredBy).toBe("person");
    expect(view.capabilities.conversation.available).toBe(true);
    // The view is one object until the chat changes, as the page needs.
    expect(adapter.session.view()).toBe(view);
  });

  it("sends, stops and decides through the chat, and keeps the study's model", async () => {
    const adapter = createTesterClientSession();
    const source = chatSource({ messages: [approvalMessage] });
    adapter.show(source);
    expect(adapter.session.view().pending).toEqual([
      {
        kind: "approval",
        source: "mcp",
        ownerId: "call-1",
        requestId: "approval-1",
      },
    ]);
    expect(
      await dispatch(adapter.session, { kind: "send", text: "Hi" }),
    ).toEqual({
      ok: true,
      outcome: "executed",
    });
    expect(source.send).toHaveBeenCalledWith("Hi");
    await dispatch(adapter.session, { kind: "stop" });
    expect(source.stop).toHaveBeenCalledOnce();
    expect(
      await dispatch(adapter.session, {
        kind: "decide",
        request: { ownerId: "call-1", requestId: "approval-1" },
        approved: false,
        reason: "Wrong seat",
      }),
    ).toEqual({ ok: true, outcome: "accepted" });
    expect(source.addToolApprovalResponse).toHaveBeenCalledWith({
      id: "approval-1",
      approved: false,
      reason: "Wrong seat",
    });
    // Nothing on a study link opens an App or edits a sent message.
    expect(
      await dispatch(adapter.session, {
        kind: "edit",
        messageId: "user-1",
        text: "Other",
      }),
    ).toEqual({ ok: false, reason: "unsupported" });
  });

  it("gives a refused send back, so the composer keeps the text", async () => {
    const adapter = createTesterClientSession();
    adapter.show(chatSource({ send: vi.fn(async () => false) }));
    expect(
      await dispatch(adapter.session, { kind: "send", text: "Hi" }),
    ).toEqual({
      ok: false,
      reason: "refused",
    });
  });

  it("asks for a server's sign-in, and each new attempt is a new request", async () => {
    const adapter = createTesterClientSession();
    const signIn = vi.fn(async () => true);
    const asking = { serverId: "srv", serverName: "Asana", connecting: false };
    adapter.show(chatSource({ signIns: [asking], signIn }));
    const [first] = adapter.session.view().pending;
    expect(first).toMatchObject({
      kind: "sign-in",
      ownerId: "srv",
      serverId: "srv",
      serverName: "Asana",
      connecting: false,
    });
    const open = { kind: "sign-in", request: first, action: "open" } as const;
    expect(await dispatch(adapter.session, open)).toMatchObject({ ok: true });
    expect(signIn).toHaveBeenCalledWith("srv", "open");
    // Answered once: a second click is no new answer.
    expect(await dispatch(adapter.session, open)).toEqual({
      ok: false,
      reason: "not-pending",
    });

    adapter.show(
      chatSource({
        signIns: [{ ...asking, failure: "Authorization was cancelled." }],
        signIn,
      }),
    );
    const [failed] = adapter.session.view().pending;
    expect(failed).toMatchObject({ failure: "Authorization was cancelled." });
    expect(failed.requestId).not.toBe(first.requestId);
    expect(
      await dispatch(adapter.session, {
        kind: "sign-in",
        request: failed,
        action: "dismiss",
      }),
    ).toMatchObject({ ok: true });
    expect(signIn).toHaveBeenLastCalledWith("srv", "dismiss");
  });

  it("tells the tester why a reply failed, and keeps Stop while one streams", () => {
    const adapter = createTesterClientSession();
    adapter.show(
      chatSource({ status: "error", failure: "Couldn't get a reply." }),
    );
    expect(adapter.session.view().notices).toEqual([
      { id: "reply-failed", message: "Couldn't get a reply." },
    ]);
    adapter.show(
      chatSource({
        status: "streaming",
        signIns: [{ serverId: "srv", serverName: "Asana", connecting: false }],
      }),
    );
    expect(adapter.session.view().status).toBe("streaming");
  });

  it("shows the questions of this chat only, with the form to answer", () => {
    const adapter = createTesterClientSession();
    const question = {
      kind: "request" as const,
      mode: "form" as const,
      rendezvousId: "ask-1",
      serverId: "srv",
      message: "Which seat?",
      expiresAt: 100,
    };
    adapter.show(
      chatSource({
        pendingElicitations: [
          { ...question, chatSessionId: "chat-1" },
          { ...question, rendezvousId: "ask-2", chatSessionId: "other-chat" },
        ],
      }),
    );
    expect(adapter.session.view().pending).toEqual([
      {
        kind: "question",
        mode: "form",
        ownerId: "srv",
        requestId: "ask-1",
        expiresAt: 100,
        form: { ...question, chatSessionId: "chat-1" },
      },
    ]);
  });
});
