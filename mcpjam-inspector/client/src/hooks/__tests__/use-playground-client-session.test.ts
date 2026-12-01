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
