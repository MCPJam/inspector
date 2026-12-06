import { describe, expect, it, vi } from "vitest";
import type { AgentTraceEventBody } from "../../../../shared/agent-session-trace.js";
import {
  AgentUnavailableError,
  createProcessAgentConnectionFactory,
} from "../agent-connection.js";
import { agentCliDefinition } from "../agent-registry.js";
import type {
  AgentCliExit,
  AgentCliLaunchRequest,
  AgentCliProcess,
} from "../cli-supervisor.js";
import {
  inMemoryStdio,
  serveFakeAgent,
  type FakeTurn,
} from "./helpers/fake-acp-agent.js";

/**
 * A stand-in for a supervised process: in-memory stdio with the fake ACP agent
 * on the far end, and an exit the test controls.
 */
function fakeProcess(
  onPrompt: (turn: FakeTurn) => Promise<"end_turn">,
  options: Parameters<typeof serveFakeAgent>[2] = {},
) {
  const stdio = inMemoryStdio();
  serveFakeAgent(stdio.agentStream, onPrompt, options);
  let exit!: (value: AgentCliExit) => void;
  const exited = new Promise<AgentCliExit>((resolve) => {
    exit = resolve;
  });
  const stop = vi.fn(async () => {
    exit({ exitCode: null, signal: "SIGTERM" });
    return "graceful" as const;
  });
  const proc: AgentCliProcess = {
    pid: 4242,
    stdin: stdio.stdin,
    stdout: stdio.stdout,
    stderrTail: () => "Error: not logged in",
    exited,
    stop,
  };
  return { proc, stop, crash: () => exit({ exitCode: 1, signal: null }) };
}

function makeFactory(proc: AgentCliProcess | null) {
  const launches: AgentCliLaunchRequest[] = [];
  const factory = createProcessAgentConnectionFactory({
    launch: async (request) => {
      launches.push(request);
      if (!proc) throw new Error("no process");
      return proc;
    },
    resolveCli: (id) =>
      id === "codex"
        ? { definition: agentCliDefinition("codex"), executable: "/opt/bin/codex-acp" }
        : null,
    env: () => ({ HOME: "/home/dev" }),
  });
  return { factory, launches };
}

describe("process agent connection", () => {
  it("launches the resolved CLI and speaks ACP over its stdio", async () => {
    const fake = fakeProcess(async (turn) => {
      await turn.update({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: `you said ${turn.text}` },
      });
      return "end_turn";
    });
    const { factory, launches } = makeFactory(fake.proc);
    const events: AgentTraceEventBody[] = [];
    const onExit = vi.fn();
    const connection = factory({
      sessionId: "s1",
      cli: "codex",
      cwd: "/work",
      onEvent: (event) => events.push(event),
      onExit,
    });
    await connection.start({ mcpServers: [] });
    expect(launches).toEqual([
      {
        sessionId: "s1",
        executable: "/opt/bin/codex-acp",
        args: [],
        cwd: "/work",
        env: { HOME: "/home/dev" },
      },
    ]);
    await expect(connection.prompt("hi")).resolves.toBe("end_turn");
    expect(events).toEqual([{ type: "agent_message_chunk", text: "you said hi" }]);

    await connection.close();
    expect(fake.stop).toHaveBeenCalledTimes(1);
    // A close is not a crash.
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(onExit).not.toHaveBeenCalled();
  });

  it("reports an unexpected exit with the CLI's stderr", async () => {
    const fake = fakeProcess(async () => "end_turn");
    const { factory } = makeFactory(fake.proc);
    const onExit = vi.fn();
    const connection = factory({
      sessionId: "s1",
      cli: "codex",
      cwd: "/work",
      onEvent: () => undefined,
      onExit,
    });
    await connection.start({ mcpServers: [] });
    fake.crash();
    await vi.waitFor(() => expect(onExit).toHaveBeenCalledTimes(1));
    expect(onExit.mock.calls[0]?.[0]).toEqual({
      message: "The agent exited with code 1: Error: not logged in",
    });
  });

  it("refuses a CLI that is not installed, without launching", async () => {
    const { factory, launches } = makeFactory(null);
    const connection = factory({
      sessionId: "s1",
      cli: "cursor",
      cwd: "/work",
      onEvent: () => undefined,
      onExit: () => undefined,
    });
    await expect(connection.start({ mcpServers: [] })).rejects.toBeInstanceOf(
      AgentUnavailableError,
    );
    expect(launches).toEqual([]);
  });

  it("stops the process when the ACP session cannot be opened", async () => {
    const fake = fakeProcess(async () => "end_turn", {
      failNewSession: "Authentication required",
    });
    const { factory } = makeFactory(fake.proc);
    const connection = factory({
      sessionId: "s1",
      cli: "codex",
      cwd: "/work",
      onEvent: () => undefined,
      onExit: () => undefined,
    });
    await expect(connection.start({ mcpServers: [] })).rejects.toThrow(
      /not logged in/,
    );
    expect(fake.stop).toHaveBeenCalledTimes(1);
  });
});
