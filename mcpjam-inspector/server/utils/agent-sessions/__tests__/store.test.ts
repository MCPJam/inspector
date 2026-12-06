import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentSessionStore } from "../store.js";

let dir: string;
let store: AgentSessionStore;
let clock: number;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "mcpjam-agent-sessions-store-"));
  clock = 1_000;
  store = await AgentSessionStore.open(join(dir, "nested", "sessions.sqlite"), {
    now: () => clock,
  });
});

afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

function createSession(id = "s1", projectId = "proj_1") {
  return store.createSession({ id, projectId, cli: "codex", cwd: "/work" });
}

describe("AgentSessionStore", () => {
  it("creates a session in the starting state with no events", () => {
    const session = createSession();
    expect(session).toMatchObject({
      id: "s1",
      projectId: "proj_1",
      state: "starting",
      lastSeq: 0,
      createdAt: 1_000,
    });
    expect(store.getSession("s1")).toEqual(session);
    expect(store.getSession("missing")).toBeNull();
  });

  it("assigns a monotonic seq per session, independently across sessions", () => {
    createSession("a");
    createSession("b");
    const a1 = store.appendEvent("a", { type: "user_message", text: "one" });
    const a2 = store.appendEvent("a", { type: "user_message", text: "two" });
    const b1 = store.appendEvent("b", { type: "user_message", text: "uno" });
    expect([a1.seq, a2.seq, b1.seq]).toEqual([1, 2, 1]);
    expect(store.getSession("a")?.lastSeq).toBe(2);
  });

  it("replays exactly the events after a seq, in order", () => {
    createSession();
    for (const text of ["a", "b", "c", "d"]) {
      clock += 1;
      store.appendEvent("s1", { type: "agent_message_chunk", text });
    }
    const replay = store.readEventsAfter("s1", 2);
    expect(replay.map((event) => [event.seq, event.type])).toEqual([
      [3, "agent_message_chunk"],
      [4, "agent_message_chunk"],
    ]);
    expect(replay[0]).toMatchObject({ sessionId: "s1", text: "c", at: 1_003 });
    expect(store.readEventsAfter("s1", 0, 1)).toHaveLength(1);
    expect(store.readEventsAfter("s1", 4)).toEqual([]);
  });

  it("moves session state only through state_changed events", () => {
    createSession();
    clock = 2_000;
    store.appendEvent("s1", { type: "state_changed", state: "running" });
    expect(store.getSession("s1")).toMatchObject({
      state: "running",
      updatedAt: 2_000,
      lastSeq: 1,
    });
  });

  it("opens and closes approvals from permission events", () => {
    createSession();
    const request = store.appendEvent("s1", {
      type: "permission_request",
      requestId: "perm-1",
      toolCallId: "tool-1",
      title: "Run npm test",
      options: [
        { optionId: "allow", name: "Allow", kind: "allow_once" },
        { optionId: "deny", name: "Deny", kind: "reject_once" },
      ],
    });
    expect(store.pendingApprovals("s1")).toEqual([
      {
        requestId: "perm-1",
        toolCallId: "tool-1",
        title: "Run npm test",
        options: [
          { optionId: "allow", name: "Allow", kind: "allow_once" },
          { optionId: "deny", name: "Deny", kind: "reject_once" },
        ],
        requestedSeq: request.seq,
      },
    ]);
    store.appendEvent("s1", {
      type: "permission_resolved",
      requestId: "perm-1",
      outcome: { outcome: "selected", optionId: "allow" },
    });
    expect(store.pendingApprovals("s1")).toEqual([]);
  });

  it("rejects an event for an unknown session without writing anything", () => {
    expect(() =>
      store.appendEvent("ghost", { type: "user_message", text: "x" }),
    ).toThrow(/unknown agent session/);
    createSession();
    expect(store.appendEvent("s1", { type: "user_message", text: "x" }).seq).toBe(1);
  });

  it("marks sessions interrupted by a restart as crashed and keeps history", () => {
    createSession("live");
    createSession("done");
    store.appendEvent("live", { type: "state_changed", state: "awaiting_approval" });
    store.appendEvent("live", {
      type: "permission_request",
      requestId: "perm-1",
      toolCallId: "t",
      options: [],
    });
    store.appendEvent("done", { type: "state_changed", state: "stopped" });

    expect(store.markInterruptedSessions("Inspector restarted")).toEqual([
      "live",
    ]);
    expect(store.getSession("live")?.state).toBe("crashed");
    expect(store.getSession("done")?.state).toBe("stopped");
    expect(store.pendingApprovals("live")).toEqual([]);
    expect(
      store.readEventsAfter("live", 0).map((event) => event.type),
    ).toEqual([
      "state_changed",
      "permission_request",
      "permission_resolved",
      "state_changed",
    ]);
  });

  it("persists across reopen", async () => {
    createSession();
    store.appendEvent("s1", { type: "user_message", text: "kept" });
    store.close();
    store = await AgentSessionStore.open(join(dir, "nested", "sessions.sqlite"));
    expect(store.readEventsAfter("s1", 0)).toMatchObject([
      { seq: 1, text: "kept" },
    ]);
    expect(store.listSessions("proj_1").map((s) => s.id)).toEqual(["s1"]);
    expect(store.listSessions("other")).toEqual([]);
  });
});
