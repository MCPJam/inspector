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
    addToolApprovalResponse: vi.fn(),
    respondToElicitation: vi.fn(async (answer) => {
      executions.push({
        kind: "answer", id: answer.rendezvousId, target: playgroundSelection(sessionId),
        request: { requestId: answer.rendezvousId, ownerId: "server-a" },
        action: answer.action, content: answer.content,
      });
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
      addToolApprovalResponse: vi.fn(), respondToElicitation: vi.fn(),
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
});

