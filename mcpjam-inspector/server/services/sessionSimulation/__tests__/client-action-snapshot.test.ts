import { expect, it } from "vitest";
import { TurnClientActions } from "../client-action-snapshot";

it("bounds UTF-8 bytes and counts omitted receipts across late App updates", () => {
  const receipts = Array.from({ length: 200 }, (_, order) => ({
    id: crypto.randomUUID(),
    order,
    actor: "persona" as const,
    surface: "client" as const,
    kind: "approval" as const,
    outcome: "approved" as const,
    startedAt: 1,
    elapsedMs: 1,
    toolName: "語".repeat(256),
  }));
  const turn = new TurnClientActions();
  turn.append(receipts.slice(1, 180));
  const snapshot = turn.append([receipts[0], ...receipts.slice(180)]);
  const count = snapshot.clientActions.length;
  expect(snapshot.clientActions).toEqual(receipts.slice(0, count));
  expect(snapshot.clientActionsOmitted).toBe(200 - count);
  expect(
    Buffer.byteLength(JSON.stringify(snapshot.clientActions)),
  ).toBeLessThanOrEqual(128 * 1024);
  expect(
    Buffer.byteLength(JSON.stringify(receipts.slice(0, count + 1))),
  ).toBeGreaterThan(128 * 1024);
});

it("preserves an omitted-only prefix even when later records would fit", () => {
  const first = {
    id: crypto.randomUUID(),
    order: 1,
    actor: "persona" as const,
    surface: "client" as const,
    kind: "approval" as const,
    outcome: "approved" as const,
    startedAt: 1,
    elapsedMs: 1,
    toolName: "a".repeat(128 * 1024),
  };
  const turn = new TurnClientActions();
  const snapshot = turn.append([first]);
  expect(snapshot).toEqual({ clientActions: [], clientActionsOmitted: 1 });
  const earlier = {
    ...first,
    order: 0,
    id: crypto.randomUUID(),
    toolName: "lookup",
  };
  expect(
    turn.append([
      { ...first, order: 2, id: crypto.randomUUID(), toolName: "lookup" },
    ]),
  ).toEqual({ clientActions: [], clientActionsOmitted: 2 });
  expect(turn.append([earlier])).toEqual({
    clientActions: [earlier],
    clientActionsOmitted: 2,
  });
});
