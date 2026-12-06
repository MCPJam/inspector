/**
 * Wire protocol for local coding-agent sessions: ONE multiplexed WebSocket
 * between the browser and the local Inspector server.
 *
 * Every frame, in both directions, is `{ sessionId, channel, seq, payload }`:
 *
 *   - `sessionId` — the Inspector session the frame belongs to, or `null` for
 *     a connection-scoped frame (creating a session, listing agents, a frame
 *     that could not be tied to a session).
 *   - `channel` — `chat` (conversation text), `trace` (tool calls, thoughts,
 *     plans, turn ends), `approval` (permission requests and decisions) or
 *     `control` (lifecycle).
 *   - `seq` — server to client: the event's persisted per-session sequence
 *     number, or 0 for a frame that is not part of session history (a reply,
 *     an error). A client resumes by sending the last persisted `seq` it saw.
 *     Client to server: the client's own counter, echoed in error replies.
 *   - `payload` — a message discriminated by `type`.
 */
import { z } from "zod";
import {
  AgentApprovalOutcomeSchema,
  AgentSessionStateSchema,
  AgentTraceEventSchema,
  type AgentTraceEvent,
} from "./agent-session-trace.js";

export const AGENT_SESSION_CHANNELS = [
  "chat",
  "trace",
  "approval",
  "control",
] as const;
export const AgentSessionChannelSchema = z.enum(AGENT_SESSION_CHANNELS);
export type AgentSessionChannel = z.infer<typeof AgentSessionChannelSchema>;

/** The coding-agent CLIs the registry knows how to start over ACP. */
export const AGENT_CLI_IDS = [
  "claude-code",
  "codex",
  "cursor",
  "opencode",
  "copilot",
  "antigravity",
] as const;
export const AgentCliIdSchema = z.enum(AGENT_CLI_IDS);
export type AgentCliId = z.infer<typeof AgentCliIdSchema>;

const NameValueSchema = z.object({
  name: z.string().min(1).max(256),
  value: z.string().max(8192),
});

/**
 * MCP servers handed to the agent in ACP `session/new`. The agent, not the
 * Inspector, connects to them. A stdio entry is a command the AGENT will run
 * on this machine as the user.
 */
export const AgentMcpServerSchema = z.union([
  z.object({
    type: z.literal("http"),
    name: z.string().min(1).max(256),
    url: z.string().url(),
    headers: z.array(NameValueSchema).max(64).default([]),
  }),
  z.object({
    type: z.literal("stdio"),
    name: z.string().min(1).max(256),
    command: z.string().min(1).max(4096),
    args: z.array(z.string().max(4096)).max(64).default([]),
    env: z.array(NameValueSchema).max(64).default([]),
  }),
]);
export type AgentMcpServer = z.infer<typeof AgentMcpServerSchema>;

export const AgentSessionSummarySchema = z.object({
  id: z.string(),
  cli: AgentCliIdSchema,
  cwd: z.string(),
  state: AgentSessionStateSchema,
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
  /** Highest persisted `seq`; 0 before the first event. */
  lastSeq: z.number().int().nonnegative(),
});
export type AgentSessionSummary = z.infer<typeof AgentSessionSummarySchema>;

/** Longest prompt the server accepts in one frame. */
export const MAX_AGENT_PROMPT_CHARS = 200_000;

// ── Client → server ─────────────────────────────────────────────────────────

export const AgentClientMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("create_session"),
    /** Echoed in the `session_created` reply so the client can match it. */
    requestId: z.string().min(1).max(128),
    cli: AgentCliIdSchema,
    /** Absolute path of the directory the agent works in. */
    cwd: z.string().min(1).max(4096),
    mcpServers: z.array(AgentMcpServerSchema).max(32).optional(),
  }),
  z.object({
    type: z.literal("prompt"),
    text: z.string().min(1).max(MAX_AGENT_PROMPT_CHARS),
  }),
  z.object({
    type: z.literal("approval_decision"),
    requestId: z.string().min(1),
    outcome: AgentApprovalOutcomeSchema,
  }),
  /** Cancel the turn in flight; the session stays open. */
  z.object({ type: z.literal("cancel") }),
  /** End the session and stop its process. */
  z.object({ type: z.literal("stop") }),
  /** Attach to a session: replay events after `afterSeq`, then stream. */
  z.object({
    type: z.literal("resume"),
    afterSeq: z.number().int().nonnegative(),
  }),
  z.object({ type: z.literal("list_agents") }),
]);
export type AgentClientMessage = z.infer<typeof AgentClientMessageSchema>;
export type AgentClientMessageType = AgentClientMessage["type"];

/** The one channel each client message travels on. */
export const CLIENT_MESSAGE_CHANNEL: Record<
  AgentClientMessageType,
  AgentSessionChannel
> = {
  create_session: "control",
  prompt: "chat",
  approval_decision: "approval",
  cancel: "control",
  stop: "control",
  resume: "control",
  list_agents: "control",
};

/** Messages addressed to the connection rather than to one session. */
const CONNECTION_SCOPED: ReadonlySet<AgentClientMessageType> = new Set([
  "create_session",
  "list_agents",
]);

export const AgentClientFrameSchema = z
  .object({
    sessionId: z.string().min(1).max(128).nullable(),
    channel: AgentSessionChannelSchema,
    seq: z.number().int().nonnegative(),
    payload: AgentClientMessageSchema,
  })
  .superRefine((frame, ctx) => {
    const expected = CLIENT_MESSAGE_CHANNEL[frame.payload.type];
    if (frame.channel !== expected) {
      ctx.addIssue({
        code: "custom",
        path: ["channel"],
        message: `${frame.payload.type} travels on the ${expected} channel`,
      });
    }
    const connectionScoped = CONNECTION_SCOPED.has(frame.payload.type);
    if (connectionScoped && frame.sessionId !== null) {
      ctx.addIssue({
        code: "custom",
        path: ["sessionId"],
        message: `${frame.payload.type} must not name a session`,
      });
    }
    if (!connectionScoped && frame.sessionId === null) {
      ctx.addIssue({
        code: "custom",
        path: ["sessionId"],
        message: `${frame.payload.type} needs a sessionId`,
      });
    }
  });
export type AgentClientFrame = z.infer<typeof AgentClientFrameSchema>;

// ── Server → client ─────────────────────────────────────────────────────────

export const AGENT_SESSION_ERROR_CODES = [
  "unauthorized",
  "unavailable",
  "invalid_frame",
  "unknown_session",
  "session_not_running",
  "turn_in_progress",
  "unknown_approval",
  "agent_unavailable",
  "invalid_cwd",
  "too_many_sessions",
  "start_failed",
  "internal",
] as const;
export const AgentSessionErrorCodeSchema = z.enum(AGENT_SESSION_ERROR_CODES);
export type AgentSessionErrorCode = z.infer<typeof AgentSessionErrorCodeSchema>;

export const AgentAvailabilitySchema = z.object({
  id: AgentCliIdSchema,
  displayName: z.string(),
  installed: z.boolean(),
  /** How to install the ACP entry point when it is missing. */
  installHint: z.string(),
});
export type AgentAvailability = z.infer<typeof AgentAvailabilitySchema>;

export const AgentServerMessageSchema = z.discriminatedUnion("type", [
  /** A persisted event; the frame's `seq` equals `event.seq`. */
  z.object({ type: z.literal("event"), event: AgentTraceEventSchema }),
  z.object({
    type: z.literal("session_created"),
    requestId: z.string(),
    session: AgentSessionSummarySchema,
  }),
  /** Sent after a `resume` replay; live events follow. */
  z.object({
    type: z.literal("replay_complete"),
    session: AgentSessionSummarySchema,
  }),
  z.object({
    type: z.literal("agents"),
    agents: z.array(AgentAvailabilitySchema),
  }),
  z.object({
    type: z.literal("error"),
    code: AgentSessionErrorCodeSchema,
    message: z.string(),
    /** The client frame `seq` this answers, when there was one. */
    inReplyTo: z.number().int().nonnegative().optional(),
  }),
]);
export type AgentServerMessage = z.infer<typeof AgentServerMessageSchema>;

export const AgentServerFrameSchema = z.object({
  sessionId: z.string().nullable(),
  channel: AgentSessionChannelSchema,
  seq: z.number().int().nonnegative(),
  payload: AgentServerMessageSchema,
});
export type AgentServerFrame = z.infer<typeof AgentServerFrameSchema>;

/** The channel a persisted event is pushed on. */
export function channelForTraceEvent(
  event: Pick<AgentTraceEvent, "type">,
): AgentSessionChannel {
  switch (event.type) {
    case "user_message":
    case "agent_message_chunk":
      return "chat";
    case "permission_request":
    case "permission_resolved":
      return "approval";
    case "state_changed":
      return "control";
    case "agent_thought_chunk":
    case "tool_call":
    case "tool_call_update":
    case "plan":
    case "turn_end":
    case "error":
      return "trace";
  }
}

/** Wrap a persisted event in its frame. */
export function eventFrame(event: AgentTraceEvent): AgentServerFrame {
  return {
    sessionId: event.sessionId,
    channel: channelForTraceEvent(event),
    seq: event.seq,
    payload: { type: "event", event },
  };
}

/** A control-channel frame that is not part of session history. */
export function controlFrame(
  sessionId: string | null,
  payload: Exclude<AgentServerMessage, { type: "event" }>,
): AgentServerFrame {
  return { sessionId, channel: "control", seq: 0, payload };
}
