/**
 * Local coding-agent sessions WebSocket (`GET /api/web/agent-sessions`).
 *
 * ONE multiplexed socket per browser tab: every frame is
 * `{ sessionId, channel, seq, payload }` (see
 * `shared/agent-session-protocol.ts`), and one socket can create, drive and
 * resume any number of the project's sessions. Sessions outlive the socket: a
 * client that reconnects sends `resume` with the last `seq` it saw and gets
 * exactly what it missed, then live events.
 *
 * TRUST MODEL — read before editing. Each session runs a coding-agent CLI on
 * this machine, as the user, with the user's environment and home. There is
 * no sandbox; the CLI's own permission prompts, relayed here on the approval
 * channel, are what bound the agent. The gates in front of that, copied from
 * the local terminal (`local-computer-terminal.ts`):
 *   1. `MCPJAM_LOCAL_AGENT_SESSIONS_ENABLED` (default off) — a clean 4503.
 *   2. The `Origin` header must be on the allowlist; an ABSENT Origin is
 *      rejected (browsers always send one on a handshake).
 *   3. A single-use, 60s, project-bound nonce from
 *      `POST /api/mcp/agent-sessions/token` on `Sec-WebSocket-Protocol`,
 *      whose consent fingerprint must still match the live capability.
 * The socket is bound to the nonce's project: it can only see and drive that
 * project's sessions. Mounted only when `!HOSTED_MODE`.
 */
import type { MiddlewareHandler } from "hono";
import type { UpgradeWebSocket, WSContext } from "hono/ws";
import {
  AgentClientFrameSchema,
  controlFrame,
  eventFrame,
  type AgentClientFrame,
  type AgentServerFrame,
  type AgentSessionErrorCode,
} from "../../../shared/agent-session-protocol.js";
import { LOCAL_AGENT_SESSIONS_ENABLED } from "../../config.js";
import { isAllowedRequestOrigin } from "../../middleware/origin-validation.js";
import { detectAgentClis } from "../../utils/agent-sessions/agent-registry.js";
import {
  getAgentSessionRuntime,
  shutdownAgentSessionRuntime,
  type AgentSessionRuntime,
} from "../../utils/agent-sessions/runtime.js";
import { AgentSessionError } from "../../utils/agent-sessions/session-manager.js";
import { getLocalConsentFingerprint } from "../../utils/computers/local-consent.js";
import { consumeLocalNonce } from "../../utils/computers/local-terminal-auth.js";
import { logger } from "../../utils/logger.js";

const CLOSE_UNAUTHORIZED = 4401;
const CLOSE_UNAVAILABLE = 4503;
/** Largest client frame accepted, in characters. */
const MAX_FRAME_CHARS = 512 * 1024;

const liveSockets = new Set<WSContext>();
let shuttingDown = false;

/**
 * Close every agent-session socket, refuse new ones, and stop every session
 * and agent process. For a TERMINATING process: `server.close()` leaves
 * established sockets attached, and agent CLIs are detached process groups.
 */
export async function shutdownAgentSessions(): Promise<void> {
  shuttingDown = true;
  for (const ws of liveSockets) ws.close(1001, "Inspector shutting down");
  liveSockets.clear();
  try {
    await shutdownAgentSessionRuntime();
  } catch (error) {
    // Shutdown continues regardless: the rest of the teardown must still run.
    logger.warn("[agent-sessions] shutdown did not complete cleanly", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/** Test seam: the shutdown latch is module state. */
export function resetAgentSessionsShutdownForTests(): void {
  shuttingDown = false;
  liveSockets.clear();
}

type Handshake =
  | { ok: true; projectId: string }
  | { ok: false; code: number; message: string };

async function authorizeHandshake(
  origin: string | undefined,
  nonce: string,
): Promise<Handshake> {
  if (shuttingDown) {
    return { ok: false, code: CLOSE_UNAVAILABLE, message: "The inspector is shutting down." };
  }
  if (!LOCAL_AGENT_SESSIONS_ENABLED) {
    return {
      ok: false,
      code: CLOSE_UNAVAILABLE,
      message: "Local agent sessions are turned off on this server.",
    };
  }
  if (!isAllowedRequestOrigin(origin)) {
    return {
      ok: false,
      code: CLOSE_UNAUTHORIZED,
      message: "Agent sessions must be opened from the inspector UI.",
    };
  }
  // Single use: redeeming removes it, so a replayed handshake fails.
  const claim = consumeLocalNonce("agent-sessions", nonce);
  if (!claim) {
    return {
      ok: false,
      code: CLOSE_UNAUTHORIZED,
      message: "Invalid or expired agent session token.",
    };
  }
  if (claim.consentFingerprint !== (await getLocalConsentFingerprint())) {
    return {
      ok: false,
      code: CLOSE_UNAUTHORIZED,
      message: "Local computer consent is no longer valid.",
    };
  }
  return { ok: true, projectId: claim.projectId };
}

/** One socket's view: the project it is bound to and what it follows. */
class AgentSessionSocket {
  private readonly subscriptions = new Map<string, () => void>();
  private closed = false;

  constructor(
    private readonly ws: WSContext,
    private readonly projectId: string,
    private readonly runtime: AgentSessionRuntime,
  ) {}

  send(frame: AgentServerFrame): void {
    if (!this.closed) this.ws.send(JSON.stringify(frame));
  }

  private fail(
    sessionId: string | null,
    code: AgentSessionErrorCode,
    message: string,
    inReplyTo?: number,
  ): void {
    this.send(
      controlFrame(sessionId, {
        type: "error",
        code,
        message,
        ...(inReplyTo !== undefined ? { inReplyTo } : {}),
      }),
    );
  }

  async receive(raw: string): Promise<void> {
    if (raw.length > MAX_FRAME_CHARS) {
      this.fail(null, "invalid_frame", "That message is too large.");
      return;
    }
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      this.fail(null, "invalid_frame", "Messages must be JSON.");
      return;
    }
    const parsed = AgentClientFrameSchema.safeParse(json);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      this.fail(
        null,
        "invalid_frame",
        issue ? `${issue.path.join(".") || "frame"}: ${issue.message}` : "Invalid frame.",
      );
      return;
    }
    const frame = parsed.data;
    try {
      await this.dispatch(frame);
    } catch (error) {
      if (error instanceof AgentSessionError) {
        this.fail(frame.sessionId, error.code, error.message, frame.seq);
        return;
      }
      logger.error("[agent-sessions] failed to handle a frame", error, {
        type: frame.payload.type,
      });
      this.fail(
        frame.sessionId,
        "internal",
        "The inspector could not handle that request. Check the server log.",
        frame.seq,
      );
    }
  }

  private follow(sessionId: string, afterSeq: number): void {
    this.subscriptions.get(sessionId)?.();
    const { replay, unsubscribe } = this.runtime.manager.subscribe(
      sessionId,
      this.projectId,
      afterSeq,
      (event) => this.send(eventFrame(event)),
    );
    this.subscriptions.set(sessionId, unsubscribe);
    for (const event of replay) this.send(eventFrame(event));
  }

  /** Session-scoped messages only act on sessions this socket follows. */
  private requireFollowed(sessionId: string): string {
    if (!this.subscriptions.has(sessionId)) {
      throw new AgentSessionError(
        "unknown_session",
        "Resume this session on this connection first.",
      );
    }
    return sessionId;
  }

  private async dispatch(frame: AgentClientFrame): Promise<void> {
    const { manager } = this.runtime;
    const message = frame.payload;
    switch (message.type) {
      case "list_agents":
        this.send(controlFrame(null, { type: "agents", agents: detectAgentClis() }));
        return;
      case "create_session": {
        const { session } = manager.createSession({
          projectId: this.projectId,
          cli: message.cli,
          cwd: message.cwd,
          mcpServers: message.mcpServers,
        });
        this.send(
          controlFrame(session.id, {
            type: "session_created",
            requestId: message.requestId,
            session,
          }),
        );
        this.follow(session.id, 0);
        return;
      }
      case "resume": {
        const sessionId = frame.sessionId ?? "";
        this.follow(sessionId, message.afterSeq);
        const session = manager.getSession(sessionId);
        if (session) {
          this.send(controlFrame(sessionId, { type: "replay_complete", session }));
        }
        return;
      }
      case "prompt": {
        const sessionId = this.requireFollowed(frame.sessionId ?? "");
        const { done } = manager.prompt(sessionId, message.text);
        done.catch((error: unknown) => {
          logger.error("[agent-sessions] a turn could not be recorded", error, {
            sessionId,
          });
        });
        return;
      }
      case "approval_decision":
        manager.decideApproval(
          this.requireFollowed(frame.sessionId ?? ""),
          message.requestId,
          message.outcome,
        );
        return;
      case "cancel":
        await manager.cancel(this.requireFollowed(frame.sessionId ?? ""));
        return;
      case "stop":
        await manager.stop(this.requireFollowed(frame.sessionId ?? ""));
        return;
    }
  }

  close(): void {
    this.closed = true;
    for (const unsubscribe of this.subscriptions.values()) unsubscribe();
    this.subscriptions.clear();
  }
}

export function createAgentSessionsWsHandler(
  upgradeWebSocket: UpgradeWebSocket<
    unknown,
    { onError: (err: unknown) => void }
  >,
  deps: { getRuntime?: () => Promise<AgentSessionRuntime> } = {},
): MiddlewareHandler {
  const getRuntime = deps.getRuntime ?? getAgentSessionRuntime;
  return upgradeWebSocket(async (c) => {
    // The nonce rides Sec-WebSocket-Protocol: a browser cannot set headers on
    // a WebSocket handshake, and a query string would land in access logs.
    const nonce =
      (c.req.header("sec-websocket-protocol") ?? "").split(",")[0]?.trim() ?? "";
    let handshake = await authorizeHandshake(c.req.header("Origin"), nonce);
    let runtime: AgentSessionRuntime | null = null;
    if (handshake.ok) {
      try {
        runtime = await getRuntime();
      } catch (error) {
        handshake = {
          ok: false,
          code: CLOSE_UNAVAILABLE,
          message: `Local agent sessions are unavailable: ${
            error instanceof Error ? error.message : String(error)
          }`,
        };
      }
    }
    let socket: AgentSessionSocket | null = null;

    return {
      onOpen: (_evt, ws) => {
        if (!handshake.ok || !runtime) {
          const { code, message } = handshake.ok
            ? { code: CLOSE_UNAVAILABLE, message: "Agent sessions unavailable." }
            : handshake;
          ws.send(
            JSON.stringify(
              controlFrame(null, {
                type: "error",
                code: code === CLOSE_UNAUTHORIZED ? "unauthorized" : "unavailable",
                message,
              }),
            ),
          );
          ws.close(code, message.slice(0, 120));
          return;
        }
        liveSockets.add(ws);
        socket = new AgentSessionSocket(ws, handshake.projectId, runtime);
      },
      onMessage: (evt) => {
        if (!socket) return;
        if (typeof evt.data !== "string") {
          socket.send(
            controlFrame(null, {
              type: "error",
              code: "invalid_frame",
              message: "Binary frames are not supported.",
            }),
          );
          return;
        }
        void socket.receive(evt.data);
      },
      onClose: (_evt, ws) => {
        liveSockets.delete(ws);
        socket?.close();
        socket = null;
      },
      onError: (evt) => {
        logger.debug("[agent-sessions] websocket error", { event: evt.type });
      },
    };
  });
}
