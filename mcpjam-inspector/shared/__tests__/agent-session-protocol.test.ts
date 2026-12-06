import { describe, expect, it } from "vitest";
import {
  AgentClientFrameSchema,
  AgentServerFrameSchema,
  channelForTraceEvent,
  controlFrame,
  eventFrame,
} from "../agent-session-protocol.js";
import {
  AgentTraceEventBodySchema,
  AgentTraceEventSchema,
  isTerminalAgentSessionState,
  type AgentTraceEvent,
} from "../agent-session-trace.js";

describe("agent session client frames", () => {
  it("accepts a create_session frame with MCP servers and fills defaults", () => {
    const parsed = AgentClientFrameSchema.parse({
      sessionId: null,
      channel: "control",
      seq: 1,
      payload: {
        type: "create_session",
        requestId: "req-1",
        cli: "claude-code",
        cwd: "/tmp/project",
        mcpServers: [
          { type: "http", name: "everything", url: "http://localhost:3001/mcp" },
          { type: "stdio", name: "fs", command: "/usr/local/bin/mcp-fs" },
        ],
      },
    });
    expect(parsed.payload).toMatchObject({
      type: "create_session",
      mcpServers: [
        { type: "http", headers: [] },
        { type: "stdio", args: [], env: [] },
      ],
    });
  });

  it("accepts session-scoped messages on their own channel", () => {
    const frames = [
      { channel: "chat", payload: { type: "prompt", text: "hi" } },
      {
        channel: "approval",
        payload: {
          type: "approval_decision",
          requestId: "perm-1",
          outcome: { outcome: "selected", optionId: "allow" },
        },
      },
      { channel: "control", payload: { type: "cancel" } },
      { channel: "control", payload: { type: "stop" } },
      { channel: "control", payload: { type: "resume", afterSeq: 12 } },
    ];
    for (const frame of frames) {
      expect(
        AgentClientFrameSchema.safeParse({ sessionId: "s1", seq: 2, ...frame })
          .success,
      ).toBe(true);
    }
  });

  it("rejects a message on the wrong channel", () => {
    const result = AgentClientFrameSchema.safeParse({
      sessionId: "s1",
      channel: "control",
      seq: 1,
      payload: { type: "prompt", text: "hi" },
    });
    expect(result.success).toBe(false);
  });

  it("requires a sessionId for session messages and forbids one for create", () => {
    expect(
      AgentClientFrameSchema.safeParse({
        sessionId: null,
        channel: "control",
        seq: 1,
        payload: { type: "stop" },
      }).success,
    ).toBe(false);
    expect(
      AgentClientFrameSchema.safeParse({
        sessionId: "s1",
        channel: "control",
        seq: 1,
        payload: {
          type: "create_session",
          requestId: "r",
          cli: "codex",
          cwd: "/tmp",
        },
      }).success,
    ).toBe(false);
  });

  it("rejects unknown CLIs, negative seq and empty prompts", () => {
    const bad = [
      {
        sessionId: null,
        channel: "control",
        seq: 1,
        payload: { type: "create_session", requestId: "r", cli: "vim", cwd: "/" },
      },
      {
        sessionId: "s1",
        channel: "control",
        seq: -1,
        payload: { type: "cancel" },
      },
      { sessionId: "s1", channel: "chat", seq: 1, payload: { type: "prompt", text: "" } },
    ];
    for (const frame of bad) {
      expect(AgentClientFrameSchema.safeParse(frame).success).toBe(false);
    }
  });
});

describe("agent session server frames", () => {
  const event: AgentTraceEvent = {
    sessionId: "s1",
    seq: 3,
    at: 1_700_000_000_000,
    type: "tool_call",
    toolCallId: "t1",
    title: "Read file",
    kind: "read",
    status: "pending",
  };

  it("wraps a persisted event with its seq and channel", () => {
    const frame = eventFrame(event);
    expect(frame).toEqual({
      sessionId: "s1",
      channel: "trace",
      seq: 3,
      payload: { type: "event", event },
    });
    expect(AgentServerFrameSchema.parse(frame)).toEqual(frame);
  });

  it("routes each event type to its channel", () => {
    expect(channelForTraceEvent({ type: "user_message" })).toBe("chat");
    expect(channelForTraceEvent({ type: "agent_message_chunk" })).toBe("chat");
    expect(channelForTraceEvent({ type: "permission_request" })).toBe(
      "approval",
    );
    expect(channelForTraceEvent({ type: "state_changed" })).toBe("control");
    expect(channelForTraceEvent({ type: "turn_end" })).toBe("trace");
  });

  it("builds control frames outside session history", () => {
    const frame = controlFrame(null, {
      type: "error",
      code: "invalid_frame",
      message: "bad",
      inReplyTo: 4,
    });
    expect(frame.seq).toBe(0);
    expect(AgentServerFrameSchema.parse(frame)).toEqual(frame);
  });
});

describe("agent trace events", () => {
  it("validates persisted events and rejects a zero seq", () => {
    expect(
      AgentTraceEventSchema.safeParse({
        sessionId: "s1",
        seq: 1,
        at: 0,
        type: "turn_end",
        stopReason: "end_turn",
      }).success,
    ).toBe(true);
    expect(
      AgentTraceEventSchema.safeParse({
        sessionId: "s1",
        seq: 0,
        at: 0,
        type: "turn_end",
        stopReason: "end_turn",
      }).success,
    ).toBe(false);
  });

  it("rejects an unknown event type", () => {
    expect(AgentTraceEventBodySchema.safeParse({ type: "nope" }).success).toBe(
      false,
    );
  });

  it("knows which states are terminal", () => {
    expect(isTerminalAgentSessionState("stopped")).toBe(true);
    expect(isTerminalAgentSessionState("crashed")).toBe(true);
    expect(isTerminalAgentSessionState("awaiting_approval")).toBe(false);
  });
});
