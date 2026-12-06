import { describe, expect, it } from "vitest";
import { AgentTraceEventBodySchema } from "../../../../shared/agent-session-trace.js";
import {
  MAX_RAW_JSON_CHARS,
  boundJson,
  normalizePermissionRequest,
  normalizeSessionUpdate,
} from "../trace-normalizer.js";

describe("normalizeSessionUpdate", () => {
  it("maps message chunks, keeping non-text content types", () => {
    expect(
      normalizeSessionUpdate({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "hi" },
        messageId: "m1",
      }),
    ).toEqual({ type: "agent_message_chunk", text: "hi", messageId: "m1" });
    expect(
      normalizeSessionUpdate({
        sessionUpdate: "agent_message_chunk",
        content: { type: "image", data: "AAAA", mimeType: "image/png" },
      }),
    ).toEqual({ type: "agent_message_chunk", text: "", contentType: "image" });
    expect(
      normalizeSessionUpdate({
        sessionUpdate: "agent_message_chunk",
        content: { type: "resource_link", name: "a", uri: "file:///a.ts" },
      }),
    ).toEqual({
      type: "agent_message_chunk",
      text: "file:///a.ts",
      contentType: "resource_link",
    });
  });

  it("maps tool calls with locations and bounded raw input", () => {
    const event = normalizeSessionUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "t1",
      title: "Edit a.ts",
      kind: "edit",
      status: "in_progress",
      locations: [{ path: "/w/a.ts", line: 3 }],
      rawInput: { path: "/w/a.ts" },
    });
    expect(event).toEqual({
      type: "tool_call",
      toolCallId: "t1",
      title: "Edit a.ts",
      kind: "edit",
      status: "in_progress",
      locations: ["/w/a.ts"],
      rawInput: { path: "/w/a.ts" },
    });
    expect(AgentTraceEventBodySchema.safeParse(event).success).toBe(true);
  });

  it("joins tool output text, diffs and terminals", () => {
    expect(
      normalizeSessionUpdate({
        sessionUpdate: "tool_call_update",
        toolCallId: "t1",
        status: "failed",
        content: [
          { type: "content", content: { type: "text", text: "boom" } },
          { type: "diff", path: "/w/a.ts", newText: "x" },
          { type: "terminal", terminalId: "term-1" },
        ],
        rawOutput: { code: 1 },
      }),
    ).toEqual({
      type: "tool_call_update",
      toolCallId: "t1",
      status: "failed",
      text: "boom\ndiff: /w/a.ts\nterminal: term-1",
      rawOutput: { code: 1 },
    });
  });

  it("maps plans and drops updates a trace does not show", () => {
    expect(
      normalizeSessionUpdate({
        sessionUpdate: "plan",
        entries: [{ content: "Write tests", priority: "high", status: "pending" }],
      }),
    ).toEqual({
      type: "plan",
      entries: [{ content: "Write tests", priority: "high", status: "pending" }],
    });
    expect(
      normalizeSessionUpdate({
        sessionUpdate: "available_commands_update",
        availableCommands: [],
      }),
    ).toBeNull();
    expect(
      normalizeSessionUpdate({
        sessionUpdate: "user_message_chunk",
        content: { type: "text", text: "echo" },
      }),
    ).toBeNull();
  });
});

describe("normalizePermissionRequest", () => {
  it("keeps the tool call and the offered options", () => {
    expect(
      normalizePermissionRequest("perm-1", {
        sessionId: "s",
        toolCall: { toolCallId: "t1", title: "Run rm -rf dist" },
        options: [
          { optionId: "a", name: "Allow", kind: "allow_once", _meta: { x: 1 } },
        ],
      }),
    ).toEqual({
      type: "permission_request",
      requestId: "perm-1",
      toolCallId: "t1",
      title: "Run rm -rf dist",
      options: [{ optionId: "a", name: "Allow", kind: "allow_once" }],
    });
  });
});

describe("boundJson", () => {
  it("passes small values through and truncates large ones", () => {
    expect(boundJson({ a: 1 })).toEqual({ a: 1 });
    const big = boundJson({ blob: "x".repeat(MAX_RAW_JSON_CHARS * 2) });
    expect(big).toMatchObject({ truncated: true });
    expect(JSON.stringify(big).length).toBeLessThan(MAX_RAW_JSON_CHARS + 100);
  });

  it("describes values that cannot be serialized", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(boundJson(cyclic)).toHaveProperty("unserializable");
  });
});
