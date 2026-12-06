/**
 * SQLite persistence for local coding-agent sessions.
 *
 * Built on Node's own `node:sqlite` (unflagged since Node 22.13, and Node 24
 * is what the repo pins), so there is no native dependency to install. It is
 * loaded with a dynamic `import()` from `open()`: the server bundle must keep
 * starting on an older Node 22, where this feature is simply unavailable.
 *
 * ONE write path for history: `appendEvent`. It assigns the session's next
 * `seq` in the same transaction that inserts the event, and keeps the
 * derived columns in step from the event itself: a `state_changed` event
 * moves `sessions.state`, a `permission_request` opens an approval row, a
 * `permission_resolved` closes it. So the event log and the tables can never
 * disagree, and a replay after any `seq` is exactly what the client missed.
 *
 * What is NOT stored: the MCP server configs a session was started with. Their
 * headers and env carry credentials, and nothing replays them.
 */
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import { z } from "zod";
import {
  AgentCliIdSchema,
  type AgentCliId,
  type AgentSessionSummary,
} from "../../../shared/agent-session-protocol.js";
import {
  AgentPermissionOptionSchema,
  AgentSessionStateSchema,
  AgentTraceEventBodySchema,
  isTerminalAgentSessionState,
  type AgentPermissionOption,
  type AgentTraceEvent,
  type AgentTraceEventBody,
} from "../../../shared/agent-session-trace.js";

/** Replay page size when the caller does not pass one. */
export const DEFAULT_REPLAY_LIMIT = 5_000;

export interface StoredAgentSession extends AgentSessionSummary {
  /** The project the opening nonce was bound to; never sent to a client. */
  projectId: string;
}

export interface PendingApproval {
  requestId: string;
  toolCallId: string;
  title: string | null;
  options: AgentPermissionOption[];
  requestedSeq: number;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS sessions (
  id          TEXT PRIMARY KEY,
  project_id  TEXT NOT NULL,
  cli         TEXT NOT NULL,
  cwd         TEXT NOT NULL,
  state       TEXT NOT NULL,
  last_seq    INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_project ON sessions (project_id, updated_at);
CREATE TABLE IF NOT EXISTS events (
  session_id  TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  seq         INTEGER NOT NULL,
  at          INTEGER NOT NULL,
  type        TEXT NOT NULL,
  body        TEXT NOT NULL,
  PRIMARY KEY (session_id, seq)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS approvals (
  session_id     TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  request_id     TEXT NOT NULL,
  tool_call_id   TEXT NOT NULL,
  title          TEXT,
  options        TEXT NOT NULL,
  requested_seq  INTEGER NOT NULL,
  outcome        TEXT,
  resolved_seq   INTEGER,
  PRIMARY KEY (session_id, request_id)
);
`;

const SessionRowSchema = z.object({
  id: z.string(),
  project_id: z.string(),
  cli: AgentCliIdSchema,
  cwd: z.string(),
  state: AgentSessionStateSchema,
  last_seq: z.number().int(),
  created_at: z.number().int(),
  updated_at: z.number().int(),
});

const EventRowSchema = z.object({
  seq: z.number().int(),
  at: z.number().int(),
  body: z.string(),
});

const ApprovalRowSchema = z.object({
  request_id: z.string(),
  tool_call_id: z.string(),
  title: z.string().nullable(),
  options: z.string(),
  requested_seq: z.number().int(),
});

function toSession(row: Record<string, SQLOutputValue>): StoredAgentSession {
  const parsed = SessionRowSchema.parse(row);
  return {
    id: parsed.id,
    projectId: parsed.project_id,
    cli: parsed.cli,
    cwd: parsed.cwd,
    state: parsed.state,
    lastSeq: parsed.last_seq,
    createdAt: parsed.created_at,
    updatedAt: parsed.updated_at,
  };
}

export class AgentSessionStore {
  private constructor(
    private readonly db: DatabaseSync,
    private readonly now: () => number,
  ) {}

  /**
   * Open (creating if needed) the store at `filename`, or `:memory:`.
   * Throws when this Node has no `node:sqlite`; callers treat that as the
   * feature being unavailable.
   */
  static async open(
    filename: string,
    options: { now?: () => number } = {},
  ): Promise<AgentSessionStore> {
    const { DatabaseSync } = await import("node:sqlite");
    if (filename !== ":memory:") {
      mkdirSync(dirname(filename), { recursive: true, mode: 0o700 });
    }
    const db = new DatabaseSync(filename, { enableForeignKeyConstraints: true });
    if (filename !== ":memory:") db.exec("PRAGMA journal_mode = WAL;");
    db.exec(SCHEMA);
    return new AgentSessionStore(db, options.now ?? Date.now);
  }

  close(): void {
    if (this.db.isOpen) this.db.close();
  }

  /** Run `fn` in one IMMEDIATE transaction; any throw rolls it back. */
  private transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  createSession(args: {
    id: string;
    projectId: string;
    cli: AgentCliId;
    cwd: string;
  }): StoredAgentSession {
    const at = this.now();
    this.db
      .prepare(
        `INSERT INTO sessions (id, project_id, cli, cwd, state, last_seq, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'starting', 0, ?, ?)`,
      )
      .run(args.id, args.projectId, args.cli, args.cwd, at, at);
    return {
      ...args,
      state: "starting",
      lastSeq: 0,
      createdAt: at,
      updatedAt: at,
    };
  }

  getSession(id: string): StoredAgentSession | null {
    const row = this.db.prepare("SELECT * FROM sessions WHERE id = ?").get(id);
    return row ? toSession(row) : null;
  }

  listSessions(projectId: string): StoredAgentSession[] {
    return this.db
      .prepare(
        "SELECT * FROM sessions WHERE project_id = ? ORDER BY updated_at DESC",
      )
      .all(projectId)
      .map(toSession);
  }

  /**
   * Persist one event and return it with its assigned `seq`. The ONLY way
   * history, session state and approvals change.
   */
  appendEvent(sessionId: string, body: AgentTraceEventBody): AgentTraceEvent {
    const valid = AgentTraceEventBodySchema.parse(body);
    return this.transaction(() => {
      const row = this.db
        .prepare("SELECT last_seq FROM sessions WHERE id = ?")
        .get(sessionId);
      if (!row) throw new Error(`unknown agent session ${sessionId}`);
      const seq = z.number().int().parse(row.last_seq) + 1;
      const at = this.now();
      this.db
        .prepare(
          "INSERT INTO events (session_id, seq, at, type, body) VALUES (?, ?, ?, ?, ?)",
        )
        .run(sessionId, seq, at, valid.type, JSON.stringify(valid));
      if (valid.type === "state_changed") {
        this.db
          .prepare(
            "UPDATE sessions SET last_seq = ?, updated_at = ?, state = ? WHERE id = ?",
          )
          .run(seq, at, valid.state, sessionId);
      } else {
        this.db
          .prepare(
            "UPDATE sessions SET last_seq = ?, updated_at = ? WHERE id = ?",
          )
          .run(seq, at, sessionId);
      }
      if (valid.type === "permission_request") {
        this.db
          .prepare(
            `INSERT INTO approvals (session_id, request_id, tool_call_id, title, options, requested_seq)
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .run(
            sessionId,
            valid.requestId,
            valid.toolCallId,
            valid.title ?? null,
            JSON.stringify(valid.options),
            seq,
          );
      } else if (valid.type === "permission_resolved") {
        this.db
          .prepare(
            `UPDATE approvals SET outcome = ?, resolved_seq = ?
             WHERE session_id = ? AND request_id = ? AND outcome IS NULL`,
          )
          .run(JSON.stringify(valid.outcome), seq, sessionId, valid.requestId);
      }
      return { ...valid, sessionId, seq, at };
    });
  }

  /** Events with `seq > afterSeq`, oldest first, at most `limit`. */
  readEventsAfter(
    sessionId: string,
    afterSeq: number,
    limit: number = DEFAULT_REPLAY_LIMIT,
  ): AgentTraceEvent[] {
    return this.db
      .prepare(
        `SELECT seq, at, body FROM events
         WHERE session_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?`,
      )
      .all(sessionId, afterSeq, limit)
      .map((raw) => {
        const row = EventRowSchema.parse(raw);
        const body = AgentTraceEventBodySchema.parse(JSON.parse(row.body));
        return { ...body, sessionId, seq: row.seq, at: row.at };
      });
  }

  pendingApprovals(sessionId: string): PendingApproval[] {
    return this.db
      .prepare(
        `SELECT request_id, tool_call_id, title, options, requested_seq FROM approvals
         WHERE session_id = ? AND outcome IS NULL ORDER BY requested_seq ASC`,
      )
      .all(sessionId)
      .map((raw) => {
        const row = ApprovalRowSchema.parse(raw);
        return {
          requestId: row.request_id,
          toolCallId: row.tool_call_id,
          title: row.title,
          options: z
            .array(AgentPermissionOptionSchema)
            .parse(JSON.parse(row.options)),
          requestedSeq: row.requested_seq,
        };
      });
  }

  /**
   * Sessions this process can no longer drive: their CLI died with the
   * Inspector that started it. Each open approval is closed as cancelled and
   * the session is marked `crashed`, history kept. Returns the ids marked.
   */
  markInterruptedSessions(reason: string): string[] {
    const open = this.db
      .prepare("SELECT * FROM sessions")
      .all()
      .map(toSession)
      .filter((session) => !isTerminalAgentSessionState(session.state));
    for (const session of open) {
      for (const approval of this.pendingApprovals(session.id)) {
        this.appendEvent(session.id, {
          type: "permission_resolved",
          requestId: approval.requestId,
          outcome: { outcome: "cancelled" },
        });
      }
      this.appendEvent(session.id, {
        type: "state_changed",
        state: "crashed",
        reason,
      });
    }
    return open.map((session) => session.id);
  }
}
