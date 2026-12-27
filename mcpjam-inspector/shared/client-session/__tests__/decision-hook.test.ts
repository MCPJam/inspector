import { describe, expect, it, vi } from "vitest";
import { resolveClientSessionCapabilities } from "../capabilities";
import { createClientSession } from "../session";
import type { ClientIntent, IntentReceipt, SessionView } from "../types";

function harness(answeredBy: "driver" | "nobody" = "driver", execute?: () => Promise<IntentReceipt>) {
  const capabilities = resolveClientSessionCapabilities({
    profile: {}, surface: "evals", approvalOrigin: "eval", driverAdmitted: answeredBy === "driver",
    connected: { conversation: true, approvals: true, questions: true }, status: "waiting",
  });
  let view: SessionView = {
    sessionId: "s", selectionId: "sel", status: "waiting",
    client: { profileId: "p", harness: "mcpjam", surface: "evals" },
    messages: [], notices: [], apps: { open: [] }, skills: { available: [], attached: [] },
    events: { connections: [], recent: [] }, ...capabilities,
    pending: [{ kind: "question", mode: "form", ownerId: "srv", requestId: "q1", expiresAt: 100 }],
  };
  const onDecided = vi.fn();
  const session = createClientSession({
    now: () => 0, view: () => view, subscribe: () => () => undefined, onDecided,
    execute: execute ?? (async () => ({ ok: true, outcome: "executed" })),
  });
  const answer = (id: string, requestId = "q1"): ClientIntent => ({
    kind: "answer", id, target: { sessionId: "s", selectionId: "sel" },
    request: { ownerId: "srv", requestId }, action: "accept", content: { city: "Lima" },
  });
  return { session, onDecided, answer, setView: (next: Partial<SessionView>) => { view = { ...view, ...next }; } };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("createClientSession onDecided", () => {
  it("fires once for an executed decision, even when the intent repeats", async () => {
    const { session, onDecided, answer } = harness();
    await Promise.all([session.dispatch(answer("a")), session.dispatch(answer("a"))]);
    await settle();
    expect(onDecided).toHaveBeenCalledOnce();
    expect(onDecided.mock.calls[0]![0]).toMatchObject({ kind: "answer", content: { city: "Lima" } });
  });

  it("never fires for a refused, stale or failed decision", async () => {
    const refused = harness("nobody");
    await refused.session.dispatch(refused.answer("a"));
    const notPending = harness();
    await notPending.session.dispatch(notPending.answer("b", "missing"));
    const failed = harness("driver", async () => ({ ok: false, reason: "lost" }));
    await failed.session.dispatch(failed.answer("c"));
    const thrown = harness("driver", async () => { throw new Error("offline"); });
    await thrown.session.dispatch(thrown.answer("d"));
    await settle();
    for (const { onDecided } of [refused, notPending, failed, thrown]) expect(onDecided).not.toHaveBeenCalled();
  });

  it("does not fire for intents that are not decisions", async () => {
    const { session, onDecided } = harness();
    await session.dispatch({ kind: "send", text: "hi", id: "send", target: { sessionId: "s", selectionId: "sel" } });
    await settle();
    expect(onDecided).not.toHaveBeenCalled();
  });
});
