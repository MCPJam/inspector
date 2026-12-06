import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  AgentApprovalOutcome,
  AgentStopReason,
  AgentTraceEvent,
} from "../../../../shared/agent-session-trace.js";
import {
  AgentUnavailableError,
  type AgentConnection,
  type AgentConnectionRequest,
} from "../agent-connection.js";
import { AgentSessionError, AgentSessionManager } from "../session-manager.js";
import { AgentSessionStore } from "../store.js";

/** A scripted AgentConnection: the test drives events, turns and exits. */
class FakeConnection implements AgentConnection {
  startError: Error | null = null;
  closed = 0;
  cancels = 0;
  prompts: string[] = [];
  private finishTurn: ((reason: AgentStopReason) => void) | null = null;
  private readonly pending = new Map<string, Set<string>>();

  constructor(readonly request: AgentConnectionRequest) {}

  async start(): Promise<void> {
    if (this.startError) throw this.startError;
  }

  prompt(text: string): Promise<AgentStopReason> {
    this.prompts.push(text);
    return new Promise((resolve) => {
      this.finishTurn = resolve;
    });
  }

  endTurn(reason: AgentStopReason = "end_turn"): void {
    this.finishTurn?.(reason);
  }

  askPermission(requestId: string): void {
    this.pending.set(requestId, new Set(["allow", "deny"]));
    this.request.onEvent({
      type: "permission_request",
      requestId,
      toolCallId: `tool-${requestId}`,
      options: [
        { optionId: "allow", name: "Allow", kind: "allow_once" },
        { optionId: "deny", name: "Deny", kind: "reject_once" },
      ],
    });
  }

  respondToPermission(requestId: string, outcome: AgentApprovalOutcome): boolean {
    const options = this.pending.get(requestId);
    if (!options) return false;
    if (outcome.outcome === "selected" && !options.has(outcome.optionId)) {
      return false;
    }
    this.pending.delete(requestId);
    this.request.onEvent({ type: "permission_resolved", requestId, outcome });
    return true;
  }

  async cancel(): Promise<void> {
    this.cancels += 1;
    for (const requestId of [...this.pending.keys()]) {
      this.respondToPermission(requestId, { outcome: "cancelled" });
    }
    this.endTurn("cancelled");
  }

  async close(): Promise<void> {
    this.closed += 1;
    for (const requestId of [...this.pending.keys()]) {
      this.respondToPermission(requestId, { outcome: "cancelled" });
    }
  }

  crash(message = "The agent exited with code 1."): void {
    this.request.onExit({ message });
  }
}

let dir: string;
let store: AgentSessionStore;
let connections: FakeConnection[];
let ids: number;

function makeManager(options: { maxLiveSessions?: number } = {}) {
  return new AgentSessionManager({
    store,
    connect: (request) => {
      const connection = new FakeConnection(request);
      connections.push(connection);
      return connection;
    },
    newSessionId: () => `s${++ids}`,
    ...options,
  });
}

async function startSession(manager: AgentSessionManager) {
  const { session, started } = manager.createSession({
    projectId: "proj_1",
    cli: "claude-code",
    cwd: dir,
  });
  await started;
  const connection = connections[connections.length - 1];
  if (!connection) throw new Error("no connection was made");
  return { id: session.id, connection };
}

function types(events: AgentTraceEvent[]): string[] {
  return events.map((event) =>
    event.type === "state_changed" ? `state:${event.state}` : event.type,
  );
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "mcpjam-agent-session-manager-"));
  store = await AgentSessionStore.open(join(dir, "sessions.sqlite"));
  connections = [];
  ids = 0;
});

afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("AgentSessionManager", () => {
  it("starts a session and runs a turn, persisting before it pushes", async () => {
    const manager = makeManager();
    const { session, started } = manager.createSession({
      projectId: "proj_1",
      cli: "claude-code",
      cwd: dir,
    });
    expect(session.state).toBe("starting");
    const pushed: AgentTraceEvent[] = [];
    manager.subscribe(session.id, "proj_1", 0, (event) => {
      // Persisted first: the store already holds the event being pushed.
      expect(store.getSession(session.id)?.lastSeq).toBe(event.seq);
      pushed.push(event);
    });
    await started;
    const connection = connections[0]!;
    const { done } = manager.prompt(session.id, "fix the bug");
    connection.request.onEvent({ type: "agent_message_chunk", text: "done" });
    connection.endTurn();
    await done;

    expect(connection.prompts).toEqual(["fix the bug"]);
    expect(types(pushed)).toEqual([
      "state:running",
      "user_message",
      "agent_message_chunk",
      "turn_end",
    ]);
    expect(pushed.map((event) => event.seq)).toEqual([2, 3, 4, 5]);
  });

  it("refuses a second prompt while a turn is in flight", async () => {
    const manager = makeManager();
    const { id, connection } = await startSession(manager);
    const first = manager.prompt(id, "one");
    expect(() => manager.prompt(id, "two")).toThrow(
      expect.objectContaining({ code: "turn_in_progress" }),
    );
    connection.endTurn();
    await first.done;
    expect(() => manager.prompt(id, "two")).not.toThrow();
  });

  it("round-trips an approval through awaiting_approval and back", async () => {
    const manager = makeManager();
    const { id, connection } = await startSession(manager);
    manager.prompt(id, "run the tests");
    connection.askPermission("perm-1");
    expect(manager.getSession(id)?.state).toBe("awaiting_approval");
    expect(store.pendingApprovals(id).map((a) => a.requestId)).toEqual([
      "perm-1",
    ]);

    expect(() =>
      manager.decideApproval(id, "perm-1", { outcome: "selected", optionId: "nope" }),
    ).toThrow(expect.objectContaining({ code: "unknown_approval" }));
    manager.decideApproval(id, "perm-1", { outcome: "selected", optionId: "allow" });

    expect(manager.getSession(id)?.state).toBe("running");
    expect(store.pendingApprovals(id)).toEqual([]);
    expect(types(store.readEventsAfter(id, 0)).slice(-4)).toEqual([
      "permission_request",
      "state:awaiting_approval",
      "permission_resolved",
      "state:running",
    ]);
  });

  it("marks a session crashed when its agent exits, keeping history", async () => {
    const manager = makeManager();
    const { id, connection } = await startSession(manager);
    manager.prompt(id, "hello");
    connection.askPermission("perm-1");
    connection.crash("The agent was killed by SIGKILL.");

    expect(manager.getSession(id)?.state).toBe("crashed");
    expect(manager.liveSessionCount()).toBe(0);
    const history = store.readEventsAfter(id, 0);
    expect(types(history)).toEqual([
      "state:starting",
      "state:running",
      "user_message",
      "permission_request",
      "state:awaiting_approval",
      "error",
      "permission_resolved",
      "state:crashed",
    ]);
    expect(store.pendingApprovals(id)).toEqual([]);
    expect(history.at(-1)).toMatchObject({
      reason: "The agent was killed by SIGKILL.",
    });
    expect(() => manager.prompt(id, "again")).toThrow(
      expect.objectContaining({ code: "session_not_running" }),
    );
  });

  it("replays exactly the missed events on reconnect, then streams live", async () => {
    const manager = makeManager();
    const { id, connection } = await startSession(manager);
    const firstSocket: AgentTraceEvent[] = [];
    const first = manager.subscribe(id, "proj_1", 0, (e) => firstSocket.push(e));
    const turn = manager.prompt(id, "one");
    connection.request.onEvent({ type: "agent_thought_chunk", text: "hmm" });
    const lastSeen = firstSocket.at(-1)!.seq;
    first.unsubscribe();

    // Events while disconnected.
    connection.request.onEvent({ type: "agent_message_chunk", text: "a" });
    connection.endTurn();
    await turn.done;

    const secondSocket: AgentTraceEvent[] = [];
    const second = manager.subscribe(id, "proj_1", lastSeen, (e) =>
      secondSocket.push(e),
    );
    expect(types(second.replay)).toEqual(["agent_message_chunk", "turn_end"]);
    expect(second.replay[0]!.seq).toBe(lastSeen + 1);

    manager.prompt(id, "two");
    const all = [...second.replay, ...secondSocket].map((e) => e.seq);
    expect(all).toEqual(
      Array.from({ length: all.length }, (_, i) => lastSeen + 1 + i),
    );
    expect(() => manager.subscribe(id, "other_project", 0, () => undefined)).toThrow(
      expect.objectContaining({ code: "unknown_session" }),
    );
  });

  it("caps live sessions and frees a slot on stop", async () => {
    const manager = makeManager({ maxLiveSessions: 1 });
    const { id, connection } = await startSession(manager);
    expect(() =>
      manager.createSession({ projectId: "proj_1", cli: "codex", cwd: dir }),
    ).toThrow(expect.objectContaining({ code: "too_many_sessions" }));
    connection.askPermission("perm-1");
    await manager.stop(id);
    expect(connection.closed).toBe(1);
    expect(manager.getSession(id)?.state).toBe("stopped");
    expect(store.pendingApprovals(id)).toEqual([]);
    // An exit after a stop is not a crash.
    connection.crash();
    expect(manager.getSession(id)?.state).toBe("stopped");
    await expect(startSession(manager)).resolves.toBeTruthy();
  });

  it("records a failed start as a crash with the reason", async () => {
    const manager = new AgentSessionManager({
      store,
      connect: (request) => {
        const connection = new FakeConnection(request);
        connection.startError = new AgentUnavailableError(
          "codex is not installed on this machine.",
        );
        return connection;
      },
      newSessionId: () => "s-fail",
    });
    const { started } = manager.createSession({
      projectId: "proj_1",
      cli: "codex",
      cwd: dir,
    });
    await started;
    expect(manager.getSession("s-fail")?.state).toBe("crashed");
    expect(store.readEventsAfter("s-fail", 0)).toContainEqual(
      expect.objectContaining({ type: "error", code: "agent_unavailable" }),
    );
    expect(manager.liveSessionCount()).toBe(0);
  });

  it("rejects a cwd that is not a directory", () => {
    const manager = makeManager();
    for (const cwd of ["relative", join(dir, "missing")]) {
      expect(() =>
        manager.createSession({ projectId: "proj_1", cli: "codex", cwd }),
      ).toThrow(AgentSessionError);
    }
  });

  it("cancels a turn without ending the session", async () => {
    const manager = makeManager();
    const { id, connection } = await startSession(manager);
    const turn = manager.prompt(id, "long task");
    await manager.cancel(id);
    await turn.done;
    expect(connection.cancels).toBe(1);
    expect(manager.getSession(id)?.state).toBe("running");
    expect(store.readEventsAfter(id, 0).at(-1)).toMatchObject({
      type: "turn_end",
      stopReason: "cancelled",
    });
  });

  it("marks sessions left running by a previous process as crashed", async () => {
    const first = makeManager();
    const { id } = await startSession(first);
    const second = makeManager();
    expect(second.getSession(id)?.state).toBe("crashed");
  });
});
