import { describe, expect, it } from "vitest";
import type { ClientDecision, ClientIntent, ClientIntentInput, ClientSession, SessionView } from "./types";

interface TestAdapter {
  session: ClientSession;
  update(state: Partial<SessionView>): void;
  executions: readonly ClientIntent[];
}

export function clientSessionContractSuite(name: string, makeAdapter: (now: () => number) => TestAdapter) {
  const request = { ownerId: "server-a", requestId: "question-1" };
  const answer: ClientDecision = { kind: "answer", request, action: "accept", content: { city: "Lima" } };
  function intent(adapter: TestAdapter, id = "answer-1"): ClientIntent {
    const { sessionId, selectionId } = adapter.session.view();
    return { ...answer, id, target: { sessionId, selectionId } };
  }
  function prepare(now: () => number = () => 10) {
    const adapter = makeAdapter(now);
    adapter.update({ pending: [{ ...request, expiresAt: 20, kind: "question", mode: "form" }] });
    return adapter;
  }

  describe(name, () => {
    it("does not dispatch a stale selection", async () => {
      const adapter = prepare();
      const original = intent(adapter);
      adapter.update({ selectionId: "replacement" });
      expect(await adapter.session.dispatch(original)).toEqual({ ok: false, reason: "stale" });
      expect(adapter.executions).toHaveLength(0);
    });

    it("never sends a late answer to a different pending request or owner", async () => {
      const adapter = prepare();
      const original = intent(adapter);
      adapter.update({ pending: [{ ...request, ownerId: "server-b", kind: "question", mode: "form" }] });
      expect(await adapter.session.dispatch(original)).toEqual({ ok: false, reason: "not-pending" });
      expect(adapter.executions).toHaveLength(0);
    });

    it("coalesces duplicate UI events and excludes a second decision for one request", async () => {
      const adapter = prepare();
      const event = intent(adapter);
      const [first, duplicate, other] = await Promise.all([
        adapter.session.dispatch(event), adapter.session.dispatch(event), adapter.session.dispatch(intent(adapter, "next-click")),
      ]);
      expect(first).toMatchObject({ ok: true });
      expect(duplicate).toEqual(first);
      expect(other).toEqual({ ok: false, reason: "not-pending" });
      expect(adapter.executions).toHaveLength(1);
    });

    it("does not dispatch an expired item", async () => {
      const adapter = prepare(() => 20);
      expect(await adapter.session.dispatch(intent(adapter))).toEqual({ ok: false, reason: "expired" });
      expect(adapter.executions).toHaveLength(0);
    });

    it("does not execute a decision removed after dispatch", async () => {
      const adapter = prepare();
      const pending = adapter.session.dispatch(intent(adapter));
      adapter.update({ pending: [] });
      expect(await pending).toEqual({ ok: false, reason: "not-pending" });
      expect(adapter.executions).toHaveLength(0);
    });

    it("answers an App part it can't serve as unsupported, and one for another selection as stale", async () => {
      const adapter = prepare();
      const { sessionId, selectionId } = adapter.session.view();
      const parts: ClientIntentInput[] = [
        { kind: "quick-action", serverId: "server-a", toolName: "board" },
        { kind: "settings", serverId: "server-a", set: { density: "compact" } },
        { kind: "mention", serverId: "server-a", query: "kick" },
      ];
      for (const [index, part] of parts.entries()) {
        const id = `part-${index}`;
        expect(await adapter.session.dispatch({ ...part, id, target: { sessionId, selectionId: "elsewhere" } }))
          .toEqual({ ok: false, reason: "stale" });
        expect(await adapter.session.dispatch({ ...part, id, target: { sessionId, selectionId } }))
          .toEqual({ ok: false, reason: "unsupported" });
      }
      expect(adapter.executions).toHaveLength(0);
    });

    it("checks the expiry again at execution", async () => {
      let now = 19;
      const adapter = prepare(() => now);
      const pending = adapter.session.dispatch(intent(adapter));
      now = 20;
      expect(await pending).toEqual({ ok: false, reason: "expired" });
      expect(adapter.executions).toHaveLength(0);
    });
  });
}
