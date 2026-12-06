import { describe, expect, it } from "vitest";
import type { AgentTraceEventBody } from "../../../../shared/agent-session-trace.js";
import { AcpClient } from "../acp-client.js";
import {
  ALLOW_DENY,
  aborted,
  inMemoryStreamPair,
  serveFakeAgent,
  type FakeTurn,
} from "./helpers/fake-acp-agent.js";

async function until(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("condition not met in time");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function setup(
  onPrompt: (turn: FakeTurn) => ReturnType<Parameters<typeof serveFakeAgent>[1]>,
  options: Parameters<typeof serveFakeAgent>[2] = {},
) {
  const pair = inMemoryStreamPair();
  const agentState = serveFakeAgent(pair.agent, onPrompt, options);
  const events: AgentTraceEventBody[] = [];
  let ids = 0;
  const client = new AcpClient({
    stream: pair.client,
    onEvent: (event) => events.push(event),
    newRequestId: () => `perm-${++ids}`,
  });
  return { client, events, agentState };
}

describe("AcpClient", () => {
  it("initializes and opens a session with the MCP servers", async () => {
    const { client, agentState } = setup(async () => "end_turn");
    const sessionId = await client.start({
      cwd: "/work",
      mcpServers: [
        {
          type: "http",
          name: "everything",
          url: "http://localhost:3001/mcp",
          headers: [{ name: "Authorization", value: "Bearer x" }],
        },
        { type: "stdio", name: "fs", command: "/bin/mcp-fs", args: ["-v"], env: [] },
      ],
    });
    expect(sessionId).toBe("agent-session-1");
    expect(agentState.newSessions).toEqual([
      {
        cwd: "/work",
        mcpServers: [
          {
            type: "http",
            name: "everything",
            url: "http://localhost:3001/mcp",
            headers: [{ name: "Authorization", value: "Bearer x" }],
          },
          { name: "fs", command: "/bin/mcp-fs", args: ["-v"], env: [] },
        ],
      },
    ]);
    client.close();
  });

  it("streams normalized updates in order and returns the stop reason", async () => {
    const { client, events } = setup(async (turn) => {
      await turn.update({
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text: "thinking" },
      });
      await turn.update({
        sessionUpdate: "tool_call",
        toolCallId: "t1",
        title: "Read README.md",
        kind: "read",
        status: "pending",
        locations: [{ path: "/work/README.md" }],
      });
      await turn.update({
        sessionUpdate: "tool_call_update",
        toolCallId: "t1",
        status: "completed",
        content: [{ type: "content", content: { type: "text", text: "# Hi" } }],
      });
      await turn.update({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: `echo: ${turn.text}` },
      });
      return "end_turn";
    });
    await client.start({ cwd: "/work", mcpServers: [] });
    await expect(client.prompt("hello")).resolves.toBe("end_turn");
    expect(events).toEqual([
      { type: "agent_thought_chunk", text: "thinking" },
      {
        type: "tool_call",
        toolCallId: "t1",
        title: "Read README.md",
        kind: "read",
        status: "pending",
        locations: ["/work/README.md"],
      },
      {
        type: "tool_call_update",
        toolCallId: "t1",
        status: "completed",
        text: "# Hi",
      },
      { type: "agent_message_chunk", text: "echo: hello" },
    ]);
    client.close();
  });

  it("round-trips a permission request", async () => {
    let answer: unknown = null;
    const { client, events } = setup(async (turn) => {
      answer = await turn.requestPermission("t1", "Run npm test", ALLOW_DENY);
      return "end_turn";
    });
    await client.start({ cwd: "/work", mcpServers: [] });
    const turn = client.prompt("go");
    await until(() => events.some((e) => e.type === "permission_request"));
    expect(events[0]).toEqual({
      type: "permission_request",
      requestId: "perm-1",
      toolCallId: "t1",
      title: "Run npm test",
      options: ALLOW_DENY,
    });
    expect(
      client.respondToPermission("perm-1", {
        outcome: "selected",
        optionId: "not-offered",
      }),
    ).toBe(false);
    expect(client.respondToPermission("perm-9", { outcome: "cancelled" })).toBe(
      false,
    );
    expect(
      client.respondToPermission("perm-1", { outcome: "selected", optionId: "allow" }),
    ).toBe(true);
    await expect(turn).resolves.toBe("end_turn");
    expect(answer).toEqual({ outcome: { outcome: "selected", optionId: "allow" } });
    expect(events[1]).toEqual({
      type: "permission_resolved",
      requestId: "perm-1",
      outcome: { outcome: "selected", optionId: "allow" },
    });
    client.close();
  });

  it("cancels a turn and answers its pending permission as cancelled", async () => {
    let answer: unknown = null;
    const { client, events, agentState } = setup(async (turn) => {
      answer = await turn.requestPermission("t1", "Delete dist", ALLOW_DENY);
      await aborted(turn.signal);
      return "cancelled";
    });
    await client.start({ cwd: "/work", mcpServers: [] });
    const turn = client.prompt("go");
    await until(() => events.length > 0);
    await client.cancel();
    await expect(turn).resolves.toBe("cancelled");
    expect(agentState.cancels).toBe(1);
    expect(answer).toEqual({ outcome: { outcome: "cancelled" } });
    expect(events.map((e) => e.type)).toEqual([
      "permission_request",
      "permission_resolved",
    ]);
    client.close();
  });

  it("surfaces a session/new failure from the agent", async () => {
    const { client } = setup(async () => "end_turn", {
      failNewSession: "Authentication required",
    });
    await expect(client.start({ cwd: "/work", mcpServers: [] })).rejects.toThrow();
    client.close();
  });
});
