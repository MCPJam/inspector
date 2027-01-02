import { describe, expect, it, vi } from "vitest";
import { clientSessionContractSuite } from "@/shared/client-session/contract-suite";
import type { ClientIntent } from "@/shared/client-session/types";
import { createPlaygroundClientSession, playgroundSelection } from "../use-playground-client-session";

clientSessionContractSuite("Playground client session", (now) => {
  const adapter = createPlaygroundClientSession(now);
  const executions: ClientIntent[] = [];
  let sessionId = "chat-1";
  const source: Parameters<typeof adapter.update>[0] = {
    sessionId, messages: [], pendingElicitations: [], status: "streaming",
    addToolApprovalResponse: vi.fn(async () => true),
    respondToElicitation: vi.fn(async (answer) => {
      executions.push({
        kind: "answer", id: answer.rendezvousId, target: playgroundSelection(sessionId),
        request: { requestId: answer.rendezvousId, ownerId: "server-a" },
        action: answer.action, content: answer.content,
      });
      return true;
    }),
  };
  adapter.update(source);
  return {
    session: adapter.session,
    executions,
    update(state) {
      if (state.selectionId) sessionId = state.selectionId;
      if (state.pending) {
        source.pendingElicitations = state.pending.flatMap((item) =>
          item.kind === "question" && (item.mode === "form" || item.mode === "url")
            ? [{
                kind: "request", mode: item.mode, rendezvousId: item.requestId,
                serverId: item.ownerId, message: "Which city?", expiresAt: item.expiresAt ?? 30,
              }]
            : []);
      }
      adapter.update({ ...source, sessionId });
    },
  };
});

describe("Playground approval dispatch", () => {
  it("forwards the original denial reason through the chat owner once", async () => {
    const adapter = createPlaygroundClientSession();
    const addToolApprovalResponse = vi.fn();
    adapter.update({
      sessionId: "chat", status: "ready", pendingElicitations: [],
      addToolApprovalResponse, respondToElicitation: vi.fn(),
      messages: [{
        id: "assistant", role: "assistant",
        parts: [{ type: "tool-reserve", input: {}, toolCallId: "call", state: "approval-requested", approval: { id: "approval" } }],
      }],
    });
    const decide = () => adapter.decide(playgroundSelection("chat"), "approval", "approval", (request) => ({
      kind: "decide", request, approved: false, reason: "Wrong item",
    }));
    await Promise.all([decide(), decide()]);
    expect(addToolApprovalResponse).toHaveBeenCalledOnce();
    expect(addToolApprovalResponse).toHaveBeenCalledWith({ id: "approval", approved: false, reason: "Wrong item" });
  });

  it.each([true, false])("says whether the chat took the approval: %s", async (taken) => {
    const adapter = createPlaygroundClientSession();
    adapter.update({
      sessionId: "chat", status: "ready", pendingElicitations: [],
      addToolApprovalResponse: vi.fn(async () => taken), respondToElicitation: vi.fn(),
      messages: [{
        id: "assistant", role: "assistant",
        parts: [{ type: "tool-reserve", input: {}, toolCallId: "call", state: "approval-requested", approval: { id: "approval" } }],
      }],
    });
    await expect(adapter.decide(playgroundSelection("chat"), "approval", "approval", (request) => ({
      kind: "decide", request, approved: true,
    }))).resolves.toBe(taken);
  });

  it("sends an approval it refused once the chat can take it", async () => {
    const adapter = createPlaygroundClientSession();
    let blocked = true;
    const addToolApprovalResponse = vi.fn(async () => true);
    adapter.update({
      sessionId: "chat", status: "ready", pendingElicitations: [],
      addToolApprovalResponse, respondToElicitation: vi.fn(), refusesApprovals: () => blocked,
      messages: [{
        id: "assistant", role: "assistant",
        parts: [{ type: "tool-reserve", input: {}, toolCallId: "call", state: "approval-requested", approval: { id: "approval" } }],
      }],
    });
    const approve = () => adapter.decide(playgroundSelection("chat"), "approval", "approval", (request) => ({
      kind: "decide", request, approved: true,
    }));
    await expect(approve()).resolves.toBe(false);
    expect(addToolApprovalResponse).not.toHaveBeenCalled();
    blocked = false;
    await expect(approve()).resolves.toBe(true);
    expect(addToolApprovalResponse).toHaveBeenCalledTimes(1);
  });

  it("still answers a server question while approvals are refused", async () => {
    const adapter = createPlaygroundClientSession(() => 1_000);
    const respondToElicitation = vi.fn(async () => true);
    adapter.update({
      sessionId: "chat", status: "ready", messages: [], refusesApprovals: () => true,
      addToolApprovalResponse: vi.fn(async () => true), respondToElicitation,
      pendingElicitations: [{
        kind: "request", mode: "form", rendezvousId: "q1", serverId: "srv", message: "Which city?", expiresAt: 99_999,
      }],
    });
    await expect(adapter.decide(playgroundSelection("chat"), "question", "q1", (request) => ({
      kind: "answer", request, action: "cancel",
    }))).resolves.toBe(true);
    expect(respondToElicitation).toHaveBeenCalledTimes(1);
  });
});

describe("Playground decision recording", () => {
  it("records each decision with what the person saw, on the turn it belongs to", async () => {
    let clock = 1_000;
    const adapter = createPlaygroundClientSession(() => clock);
    const recordDecision = vi.fn();
    const flush = vi.fn(async () => undefined);
    const base = {
      sessionId: "chat", status: "streaming" as const, decisionRecorder: { add: recordDecision, flush },
      toolServerMap: { book_flight: "flights", list_bookings: "flights" },
      addToolApprovalResponse: vi.fn(async () => true), respondToElicitation: vi.fn(async () => true),
    };
    const messages = [
      { id: "u1", role: "user" as const, parts: [{ type: "text" as const, text: "Book a flight" }] },
      {
        id: "a1", role: "assistant" as const,
        parts: [
          { type: "tool-book_flight" as const, input: { city: "?" }, toolCallId: "call-1", state: "input-available" as const },
        ],
      },
    ];
    adapter.update({
      ...base, messages,
      pendingElicitations: [{
        kind: "request", mode: "form", rendezvousId: "q1", serverId: "srv-flights", serverName: "flights",
        message: "Which city?", requestedSchema: { type: "object", properties: { city: { type: "string" } } }, expiresAt: 99_999,
      }],
    });
    clock = 1_400;
    await adapter.decide(playgroundSelection("chat"), "question", "q1", (request) => ({
      kind: "answer", request, action: "accept", content: { city: "Lima" },
    }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(recordDecision).toHaveBeenCalledWith("chat", 0, expect.objectContaining({
      actor: "person", kind: "question", outcome: "accepted", elapsedMs: 400,
      serverId: "srv-flights", serverName: "flights", toolName: "book_flight", invocationId: "call-1",
      asked: { message: "Which city?", fields: ["city"] }, reply: { content: { city: "Lima" } },
    }));

    adapter.update({
      ...base, pendingElicitations: [],
      messages: [...messages.slice(0, 1), {
        id: "a1", role: "assistant" as const,
        parts: [{
          type: "tool-book_flight" as const, input: { city: "Lima" }, toolCallId: "call-2",
          state: "approval-requested" as const, approval: { id: "ap-1" },
        }],
      }],
    });
    await adapter.decide(playgroundSelection("chat"), "approval", "ap-1", (request) => ({ kind: "decide", request, approved: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    const approval = recordDecision.mock.calls[1]![2];
    expect(approval).toMatchObject({
      kind: "approval", outcome: "approved", toolName: "book_flight", serverName: "flights", invocationId: "call-2",
    });
    expect(approval.order).toBeGreaterThan(recordDecision.mock.calls[0]![2].order);
    // Both turns were still streaming; the receipts are written once a turn ends.
    expect(flush).not.toHaveBeenCalled();
    adapter.update({ ...base, status: "ready", pendingElicitations: [], messages });
    expect(flush).toHaveBeenCalledOnce();
  });

  it("records nothing while recording is off", async () => {
    const adapter = createPlaygroundClientSession();
    const addToolApprovalResponse = vi.fn();
    adapter.update({
      sessionId: "chat", status: "ready", pendingElicitations: [], addToolApprovalResponse, respondToElicitation: vi.fn(),
      messages: [{ id: "a", role: "assistant", parts: [{ type: "tool-x", input: {}, toolCallId: "c", state: "approval-requested", approval: { id: "ap" } }] }],
    });
    await adapter.decide(playgroundSelection("chat"), "approval", "ap", (request) => ({ kind: "decide", request, approved: true }));
    expect(addToolApprovalResponse).toHaveBeenCalledOnce();
  });

  it("records nothing for an answer the server refused or that failed to send", async () => {
    const adapter = createPlaygroundClientSession(() => 1_000);
    const add = vi.fn();
    const respondToElicitation = vi.fn(async () => false);
    adapter.update({
      sessionId: "chat", status: "ready", messages: [], addToolApprovalResponse: vi.fn(async () => false), respondToElicitation,
      decisionRecorder: { add, flush: vi.fn(async () => undefined) },
      pendingElicitations: [{
        kind: "request", mode: "form", rendezvousId: "q1", serverId: "srv", message: "Which city?", expiresAt: 99_999,
      }],
    });
    await adapter.decide(playgroundSelection("chat"), "question", "q1", (request) => ({
      kind: "answer", request, action: "accept", content: { city: "Lima" },
    }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(respondToElicitation).toHaveBeenCalledOnce();
    expect(add).not.toHaveBeenCalled();
  });

  it("keeps a placeholder for a reply value that reads as a secret", async () => {
    const adapter = createPlaygroundClientSession(() => 1_000);
    const add = vi.fn();
    adapter.update({
      sessionId: "chat", status: "streaming", messages: [], addToolApprovalResponse: vi.fn(async () => true),
      respondToElicitation: vi.fn(async () => true), decisionRecorder: { add, flush: vi.fn(async () => undefined) },
      pendingElicitations: [{
        kind: "request", mode: "form", rendezvousId: "q1", serverId: "srv", message: "Sign in", expiresAt: 99_999,
        requestedSchema: { type: "object", properties: {
          user: { type: "string" }, password: { type: "string" }, note: { type: "string" },
          secret_code: { type: "number" }, seats: { type: "number" }, token: { type: "boolean" },
        } },
      }],
    });
    await adapter.decide(playgroundSelection("chat"), "question", "q1", (request) => ({
      kind: "answer", request, action: "accept",
      content: { user: "ada", password: "hunter2", note: "sk-live-0123456789abcdefghijklmnop", secret_code: 123456, seats: 2, token: true },
    }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(add.mock.calls[0]![2].reply).toEqual({
      content: {
        user: "ada", password: "{{secret:?}}", note: "{{secret:?}}",
        secret_code: "{{secret:?}}", seats: 2, token: "{{secret:?}}",
      },
    });
  });
});

describe("Playground multi-round question recording", () => {
  it("records each answered form question of a round, with the asking tool", () => {
    const adapter = createPlaygroundClientSession(() => 5_000);
    const add = vi.fn();
    adapter.update({
      sessionId: "chat", status: "streaming", pendingElicitations: [],
      addToolApprovalResponse: vi.fn(), respondToElicitation: vi.fn(),
      decisionRecorder: { add, flush: vi.fn(async () => undefined) },
      messages: [{ id: "u1", role: "user", parts: [{ type: "text", text: "Plan my trip" }] }],
    });
    adapter.recordQuestionRound({
      key: "cont:0", continuationId: "cont", round: 0, serverId: "srv-1", serverName: "flights-qa",
      method: "tools/call", operationLabel: "plan_trip", expiresAt: 9_999, timestamp: new Date(4_000).toISOString(),
      requests: [
        { key: "city", mode: "form", message: "Which city?", requestedSchema: { type: "object", properties: { city: { type: "string" } } } },
        { key: "docs", mode: "url", message: "Open the docs", url: "https://example.com" },
      ],
    }, { city: { action: "accept", content: { city: "Lima" } }, docs: { action: "accept" } }, {
      chatSessionId: "chat", messages: [{ role: "user" }],
    });
    expect(add).toHaveBeenCalledOnce();
    expect(add).toHaveBeenCalledWith("chat", 0, expect.objectContaining({
      actor: "person", kind: "question", outcome: "accepted", startedAt: 4_000, elapsedMs: 1_000,
      serverId: "srv-1", serverName: "flights-qa", toolName: "plan_trip",
      asked: { message: "Which city?", fields: ["city"] }, reply: { content: { city: "Lima" } },
    }));
  });

  it("files a round's answers under the chat they were given in", () => {
    const adapter = createPlaygroundClientSession(() => 5_000);
    const add = vi.fn();
    // The person moved to another chat while the answers were being sent.
    adapter.update({
      sessionId: "other-chat", status: "ready", pendingElicitations: [], messages: [],
      addToolApprovalResponse: vi.fn(async () => true), respondToElicitation: vi.fn(async () => true),
      decisionRecorder: { add, flush: vi.fn(async () => undefined) },
    });
    adapter.recordQuestionRound({
      key: "cont:0", continuationId: "cont", round: 0, serverId: "srv-1", method: "tools/call",
      expiresAt: 9_999, timestamp: new Date(4_000).toISOString(),
      requests: [{ key: "city", mode: "form", message: "Which city?", requestedSchema: { type: "object", properties: {} } }],
    }, { city: { action: "decline" } }, {
      chatSessionId: "first-chat", messages: [{ role: "user" }, { role: "assistant" }, { role: "user" }],
    });
    expect(add).toHaveBeenCalledWith("first-chat", 1, expect.objectContaining({ kind: "question", outcome: "declined" }));
  });
});
