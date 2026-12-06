/**
 * Business sessions for local coding agents: identity, state machine,
 * routing and persistence. Processes are not this module's concern; it
 * depends only on `AgentConnection`.
 *
 *   starting ──▶ running ◀──▶ awaiting_approval
 *      │            │                 │
 *      └────────────┴──────┬──────────┘
 *                          ▼
 *                 stopped (asked) | crashed (the agent went away)
 *
 * PERSIST BEFORE PUSH. Every event is written to the store, which assigns its
 * `seq`, and only then handed to subscribers. A client that reconnects sends
 * the last `seq` it saw and `subscribe` replays exactly what came after it;
 * the replay read and the listener registration happen in one synchronous
 * step, so no event can fall between them.
 *
 * A crash keeps history: the session moves to `crashed` and stays readable.
 * Sessions left running by a previous Inspector process are marked crashed
 * when the manager is created, since their CLI died with it.
 */
import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { isAbsolute } from "node:path";
import type {
  AgentCliId,
  AgentMcpServer,
  AgentSessionErrorCode,
  AgentSessionSummary,
} from "../../../shared/agent-session-protocol.js";
import {
  isTerminalAgentSessionState,
  type AgentApprovalOutcome,
  type AgentSessionState,
  type AgentTraceEvent,
  type AgentTraceEventBody,
} from "../../../shared/agent-session-trace.js";
import { logger } from "../logger.js";
import {
  AgentUnavailableError,
  type AgentConnection,
  type AgentConnectionFactory,
} from "./agent-connection.js";
import type { AgentSessionStore, StoredAgentSession } from "./store.js";

export class AgentSessionError extends Error {
  constructor(
    readonly code: AgentSessionErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export type AgentEventListener = (event: AgentTraceEvent) => void;

interface LiveSession {
  connection: AgentConnection;
  pendingApprovals: Set<string>;
  turnInFlight: boolean;
  /** Set once `stop()` has begun, so the exit it causes is not a crash. */
  stopping: boolean;
}

export interface AgentSessionManagerOptions {
  store: AgentSessionStore;
  connect: AgentConnectionFactory;
  /** Live (non-terminal) sessions at once. */
  maxLiveSessions?: number;
  newSessionId?: () => string;
}

export const DEFAULT_MAX_LIVE_SESSIONS = 4;

function toSummary(session: StoredAgentSession): AgentSessionSummary {
  return {
    id: session.id,
    cli: session.cli,
    cwd: session.cwd,
    state: session.state,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    lastSeq: session.lastSeq,
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class AgentSessionManager {
  private readonly store: AgentSessionStore;
  private readonly connect: AgentConnectionFactory;
  private readonly maxLiveSessions: number;
  private readonly newSessionId: () => string;
  private readonly live = new Map<string, LiveSession>();
  private readonly listeners = new Map<string, Set<AgentEventListener>>();

  constructor(options: AgentSessionManagerOptions) {
    this.store = options.store;
    this.connect = options.connect;
    this.maxLiveSessions = options.maxLiveSessions ?? DEFAULT_MAX_LIVE_SESSIONS;
    this.newSessionId = options.newSessionId ?? randomUUID;
    const interrupted = this.store.markInterruptedSessions(
      "The Inspector stopped while this session was running.",
    );
    if (interrupted.length > 0) {
      logger.info("[agent-sessions] marked interrupted sessions crashed", {
        count: interrupted.length,
      });
    }
  }

  /**
   * Create a session and start its agent in the background. The summary is
   * returned at once in `starting`; `started` settles (never rejects) once the
   * agent is running or the start has failed and the session crashed.
   */
  createSession(args: {
    projectId: string;
    cli: AgentCliId;
    cwd: string;
    mcpServers?: readonly AgentMcpServer[];
  }): { session: AgentSessionSummary; started: Promise<void> } {
    if (!isAbsolute(args.cwd) || !this.isDirectory(args.cwd)) {
      throw new AgentSessionError(
        "invalid_cwd",
        `${args.cwd} is not a directory on this machine.`,
      );
    }
    if (this.live.size >= this.maxLiveSessions) {
      throw new AgentSessionError(
        "too_many_sessions",
        `${this.maxLiveSessions} agent sessions are already running. Stop one first.`,
      );
    }
    const id = this.newSessionId();
    this.store.createSession({
      id,
      projectId: args.projectId,
      cli: args.cli,
      cwd: args.cwd,
    });
    this.record(id, { type: "state_changed", state: "starting" });
    const entry: LiveSession = {
      connection: this.connect({
        sessionId: id,
        cli: args.cli,
        cwd: args.cwd,
        onEvent: (event) => this.onAgentEvent(id, event),
        onExit: ({ message }) => this.onAgentExit(id, message),
      }),
      pendingApprovals: new Set(),
      turnInFlight: false,
      stopping: false,
    };
    this.live.set(id, entry);
    const started = entry.connection
      .start({ mcpServers: args.mcpServers ?? [] })
      .then(
        () => {
          if (this.live.get(id) === entry && this.stateOf(id) === "starting") {
            this.record(id, { type: "state_changed", state: "running" });
          }
        },
        (error: unknown) => {
          if (this.live.get(id) !== entry) return;
          this.live.delete(id);
          const message = errorMessage(error);
          this.record(id, {
            type: "error",
            message,
            code:
              error instanceof AgentUnavailableError
                ? "agent_unavailable"
                : "start_failed",
          });
          this.finish(id, "crashed", message);
        },
      );
    return { session: toSummary(this.requireSession(id)), started };
  }

  /**
   * Replay the events after `afterSeq` and register `listener` for every
   * later one, atomically. Sessions of another project read as unknown.
   */
  subscribe(
    sessionId: string,
    projectId: string,
    afterSeq: number,
    listener: AgentEventListener,
  ): {
    session: AgentSessionSummary;
    replay: AgentTraceEvent[];
    unsubscribe: () => void;
  } {
    const stored = this.store.getSession(sessionId);
    if (!stored || stored.projectId !== projectId) {
      throw new AgentSessionError("unknown_session", "No such agent session.");
    }
    const replay = this.store.readEventsAfter(sessionId, afterSeq);
    let set = this.listeners.get(sessionId);
    if (!set) {
      set = new Set();
      this.listeners.set(sessionId, set);
    }
    set.add(listener);
    return {
      session: toSummary(stored),
      replay,
      unsubscribe: () => {
        set.delete(listener);
        if (set.size === 0) this.listeners.delete(sessionId);
      },
    };
  }

  /** Send a prompt. Throws when the session cannot take one now. */
  prompt(sessionId: string, text: string): { done: Promise<void> } {
    const entry = this.requireLive(sessionId);
    const state = this.stateOf(sessionId);
    if (state !== "running" && state !== "awaiting_approval") {
      throw new AgentSessionError(
        "session_not_running",
        "The agent is still starting. Send the prompt once it is running.",
      );
    }
    if (entry.turnInFlight) {
      throw new AgentSessionError(
        "turn_in_progress",
        "The agent is still working on the last prompt. Cancel it or wait.",
      );
    }
    entry.turnInFlight = true;
    this.record(sessionId, { type: "user_message", text });
    const done = entry.connection.prompt(text).then(
      (stopReason) => {
        if (this.live.get(sessionId) === entry) {
          this.record(sessionId, { type: "turn_end", stopReason });
        }
      },
      (error: unknown) => {
        if (this.live.get(sessionId) === entry && !entry.stopping) {
          this.record(sessionId, {
            type: "error",
            message: errorMessage(error),
            code: "turn_failed",
          });
        }
      },
    );
    return {
      done: done.finally(() => {
        entry.turnInFlight = false;
      }),
    };
  }

  decideApproval(
    sessionId: string,
    requestId: string,
    outcome: AgentApprovalOutcome,
  ): void {
    const entry = this.requireLive(sessionId);
    if (!entry.connection.respondToPermission(requestId, outcome)) {
      throw new AgentSessionError(
        "unknown_approval",
        "That approval is no longer pending, or the option was not offered.",
      );
    }
  }

  async cancel(sessionId: string): Promise<void> {
    await this.requireLive(sessionId).connection.cancel();
  }

  /** Stop a session and its agent. Stopping a finished session is a no-op. */
  async stop(sessionId: string, reason?: string): Promise<void> {
    this.requireSession(sessionId);
    const entry = this.live.get(sessionId);
    if (entry) {
      entry.stopping = true;
      try {
        await entry.connection.close();
      } finally {
        this.live.delete(sessionId);
      }
    }
    if (!isTerminalAgentSessionState(this.stateOf(sessionId))) {
      this.finish(sessionId, "stopped", reason);
    }
  }

  /** Stop every live session. For Inspector shutdown. */
  async shutdown(): Promise<void> {
    await Promise.all(
      [...this.live.keys()].map((id) =>
        this.stop(id, "The Inspector shut down.").catch((error: unknown) => {
          logger.warn("[agent-sessions] failed to stop a session at shutdown", {
            sessionId: id,
            error: errorMessage(error),
          });
        }),
      ),
    );
  }

  liveSessionCount(): number {
    return this.live.size;
  }

  getSession(sessionId: string): AgentSessionSummary | null {
    const stored = this.store.getSession(sessionId);
    return stored ? toSummary(stored) : null;
  }

  // ── internals ──────────────────────────────────────────────────────────────

  /** Persist, then push. The store assigns `seq`. */
  private record(sessionId: string, body: AgentTraceEventBody): AgentTraceEvent {
    const event = this.store.appendEvent(sessionId, body);
    for (const listener of this.listeners.get(sessionId) ?? []) {
      try {
        listener(event);
      } catch (error) {
        // One broken subscriber must not stop the others or the agent; the
        // event is already persisted and will replay on reconnect.
        logger.warn("[agent-sessions] subscriber failed", {
          sessionId,
          error: errorMessage(error),
        });
      }
    }
    return event;
  }

  private onAgentEvent(sessionId: string, event: AgentTraceEventBody): void {
    const entry = this.live.get(sessionId);
    if (!entry || isTerminalAgentSessionState(this.stateOf(sessionId))) {
      logger.debug("[agent-sessions] dropped an event for a finished session", {
        sessionId,
        type: event.type,
      });
      return;
    }
    this.record(sessionId, event);
    if (event.type === "permission_request") {
      entry.pendingApprovals.add(event.requestId);
      if (this.stateOf(sessionId) === "running") {
        this.record(sessionId, { type: "state_changed", state: "awaiting_approval" });
      }
    } else if (event.type === "permission_resolved") {
      entry.pendingApprovals.delete(event.requestId);
      if (
        entry.pendingApprovals.size === 0 &&
        !entry.stopping &&
        this.stateOf(sessionId) === "awaiting_approval"
      ) {
        this.record(sessionId, { type: "state_changed", state: "running" });
      }
    }
  }

  private onAgentExit(sessionId: string, message: string): void {
    const entry = this.live.get(sessionId);
    if (!entry || entry.stopping) return;
    this.live.delete(sessionId);
    if (isTerminalAgentSessionState(this.stateOf(sessionId))) return;
    logger.info("[agent-sessions] agent exited unexpectedly", { sessionId });
    this.record(sessionId, { type: "error", message, code: "agent_exited" });
    this.finish(sessionId, "crashed", message);
  }

  /**
   * Enter a terminal state. Any approval still open can never be answered
   * now, so it is closed as cancelled first and no approval outlives its
   * session.
   */
  private finish(
    sessionId: string,
    state: "stopped" | "crashed",
    reason: string | undefined,
  ): void {
    for (const approval of this.store.pendingApprovals(sessionId)) {
      this.record(sessionId, {
        type: "permission_resolved",
        requestId: approval.requestId,
        outcome: { outcome: "cancelled" },
      });
    }
    this.record(sessionId, {
      type: "state_changed",
      state,
      ...(reason ? { reason } : {}),
    });
  }

  private stateOf(sessionId: string): AgentSessionState {
    return this.requireSession(sessionId).state;
  }

  private requireSession(sessionId: string): StoredAgentSession {
    const stored = this.store.getSession(sessionId);
    if (!stored) {
      throw new AgentSessionError("unknown_session", "No such agent session.");
    }
    return stored;
  }

  private requireLive(sessionId: string): LiveSession {
    const entry = this.live.get(sessionId);
    if (!entry) {
      this.requireSession(sessionId);
      throw new AgentSessionError(
        "session_not_running",
        "This agent session has ended. Start a new one.",
      );
    }
    return entry;
  }

  private isDirectory(path: string): boolean {
    try {
      return statSync(path).isDirectory();
    } catch {
      // Missing or unreadable: not a directory the agent can work in.
      return false;
    }
  }
}
