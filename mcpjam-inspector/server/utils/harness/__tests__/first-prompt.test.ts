import { EventEmitter } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import {
  firstPromptGate,
  startupDeadline,
  withinStartup,
} from "../first-prompt.js";
import { createClaudeCodeHarness } from "../claude-code-bootstrap.js";

afterEach(() => vi.useRealTimers());

// Run the installed bridge's actual query handoff. Inspector already listed
// 13 tools upstream, but the proxy to the live Claude process stalls.
async function fixture(managed = true) {
  vi.useFakeTimers();
  const bundle = await createClaudeCodeHarness().getBootstrap?.();
  const source = bundle?.files.find((file) =>
    file.path.endsWith("/bridge.mjs"),
  )?.content;
  if (!source) throw new Error("Missing Claude bridge");
  const open = new Function(
    "claudeSdk",
    "turn",
    "start",
    "queryInput",
    "abortCtl",
    `
    return (async () => {
      const mcpServers = start.mcpServers, emit = turn.emit, env = {}, permissionOptions = {};
      const lastClaudeSessionId = undefined, skillsOption = undefined, nativeTools = undefined,
        inactiveNativeTools = [], questionPreToolUseHook = undefined, workdir = ".";
      const gatewayModelOverrideSettingsFor = () => ({}), createClaudeCodeSystemPrompt = () => "";
      ${source.slice(source.indexOf("  const q = claudeSdk.query"), source.indexOf("  gracefulAbort = () => {"))}
    })();
  `,
  );
  const calls: unknown[] = [];
  const persona = vi.fn(async () => "real prompt");
  const gate = firstPromptGate("Claude Code", ["proxy"], persona);
  const abort = new AbortController();
  const status = vi
    .fn<() => Promise<object[]>>()
    .mockResolvedValue([{ name: "proxy", status: "pending" }]);
  const close = vi.fn();
  const query = vi.fn(({ prompt }) => {
    void (async () => {
      for await (const input of prompt) calls.push(input);
    })();
    return { mcpServerStatus: status, close };
  });
  const turn = {
    firstTurn: true,
    abortSignal: abort.signal,
    requestToolResult: () => {
      const reply = Promise.withResolvers<{ output: unknown }>();
      respond = reply.resolve;
      return reply.promise;
    },
    emit: ({ rawValue }: { rawValue: { servers: unknown } }) => {
      void gate
        .accept(rawValue.servers, { proxy: "proxy" }, abort.signal)
        .then((output) => respond({ output }));
    },
  };
  let respond: (reply: { output: unknown }) => void;
  const monitored = new Function(
    "runTurn",
    "mcpjamOpenPausedMcpRelay",
    source.slice(
      source.indexOf("async function runMonitoredTurn"),
      source.indexOf("async function mcpjamOpenPausedMcpRelay"),
    ) + "; return runMonitoredTurn;",
  );
  type Observe = (
    request: EventEmitter,
    name: string,
  ) => (reply: EventEmitter) => void;
  let observe: Observe;
  const relay = vi.fn((_config, listener: Observe) => {
    observe = listener;
  });
  const reply = (payload: object, statusCode = 200, relayCode?: string) => {
    const request = Object.assign(new EventEmitter(), { method: "POST" });
    const receive = observe(request, "proxy");
    request.emit("data", JSON.stringify({ id: 1, method: "tools/list" }));
    const response = Object.assign(new EventEmitter(), {
      statusCode,
      relayCode,
      headers: {},
    });
    receive(response);
    response.emit(
      "data",
      JSON.stringify({ jsonrpc: "2.0", id: 1, ...payload }),
    );
    response.emit("end");
  };
  const drive = (start: unknown) =>
    open(
      { query },
      turn,
      start,
      {
        input: (async function* () {
          yield { message: { content: "eval" } };
        })(),
        close: vi.fn(),
      },
      abort,
    );
  const run = () =>
    monitored(drive, relay)(
      {
        env: managed ? { MCPJAM_WAIT_FOR_TOOLS: "1" } : {},
        mcpServers: { proxy: { type: "http" } },
        prompt: "eval",
      },
      turn,
    );
  return { calls, persona, status, close, query, run, abort, reply, gate };
}

it("does not release either model when the proxy stalls and Claude fails discovery", async () => {
  const f = await fixture();
  const pending = f.run();
  await vi.advanceTimersByTimeAsync(29_800);
  expect(f.calls).toEqual([]);
  f.status.mockResolvedValue([{ name: "proxy", status: "failed" }]);
  const failure = expect(pending).rejects.toThrow(/proxy/);
  await vi.advanceTimersByTimeAsync(100);
  await failure;
  expect(f.persona).not.toHaveBeenCalled();
  expect(f.calls).toEqual([]);
  expect(f.close).toHaveBeenCalledOnce();
});

it.each([0, 13, 128])(
  "releases the same live query after 10 seconds with %i tools",
  async (count) => {
    const f = await fixture();
    const pending = f.run();
    f.status.mockResolvedValue([
      { name: "proxy", status: "connected", tools: Array(count).fill({}) },
    ]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(f.calls).toEqual([]);
    expect(f.persona).not.toHaveBeenCalled();
    f.reply({ result: { tools: Array(count).fill({}) } });
    await vi.advanceTimersByTimeAsync(100);
    await pending;
    expect(f.query).toHaveBeenCalledOnce();
    expect(f.persona).toHaveBeenCalledOnce();
    expect(f.calls).toEqual([
      { message: { content: [{ type: "text", text: "real prompt" }] } },
    ]);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(f.gate.signal.aborted).toBe(false);
  },
);

const usable = { name: "echo", inputSchema: { type: "object" } };

it.each([
  [
    "a top-level anyOf",
    {
      name: "choice",
      inputSchema: {
        type: "object",
        anyOf: [{ required: ["a"] }, { required: ["b"] }],
      },
    },
  ],
  ["a duplicate name", usable],
] as const)(
  "releases the first prompt when Claude filters %s",
  async (_, filtered) => {
    const f = await fixture();
    f.status.mockResolvedValue([
      { name: "proxy", status: "connected", tools: [{ name: usable.name }] },
    ]);
    const pending = f.run();
    await vi.advanceTimersByTimeAsync(100);
    expect(f.persona).not.toHaveBeenCalled();
    f.reply({ result: { tools: [usable, filtered] } });
    await vi.advanceTimersByTimeAsync(100);
    expect(f.calls).toHaveLength(1);
    await pending;
  },
);

it("keeps the prompt blocked when Claude drops every listed tool", async () => {
  const f = await fixture();
  f.status.mockResolvedValue([
    { name: "proxy", status: "connected", tools: [] },
  ]);
  const pending = f.run();
  await vi.advanceTimersByTimeAsync(100);
  f.reply({
    result: { tools: [{ name: "invalid", inputSchema: { type: "string" } }] },
  });
  await vi.advanceTimersByTimeAsync(29_900);
  expect(f.gate.failure?.code).toBe("server_not_connected");
  expect(f.persona).not.toHaveBeenCalled();
  expect(f.calls).toEqual([]);
  const stopped = expect(pending).rejects.toThrow();
  f.abort.abort();
  await vi.advanceTimersByTimeAsync(100);
  await stopped;
});

it.each([
  [401, -32603, "failed: HTTP 401", undefined],
  [502, undefined, "failed: HTTP 502", undefined],
  [502, undefined, "failed: relay ECONNRESET", "ECONNRESET"],
  [200, -32603, "failed: JSON-RPC -32603", undefined],
  [200, "sensitive", "failed", undefined],
] as const)("reports only safe list failures (%s, %s, %s)", async (status, code, reason, relayCode) => {
  const f = await fixture();
  f.status.mockResolvedValue([
    { name: "proxy", status: "connected", tools: [] },
  ]);
  const pending = expect(f.run()).rejects.toThrow(/proxy/);
  await vi.advanceTimersByTimeAsync(100);
  f.reply({ error: { code, message: "private" } }, status, relayCode);
  await vi.advanceTimersByTimeAsync(100);
  await pending;
  expect(f.gate.failure?.message).toBe(
    `Claude Code could not load tools from all selected servers: proxy (${reason}).`,
  );
  expect(f.gate.failure?.code).toBe("server_not_connected");
  expect(f.persona).not.toHaveBeenCalled();
  expect(f.calls).toEqual([]);
});

it("keeps direct chat on the unmodified prompt path", async () => {
  const f = await fixture(false);
  await f.run();
  await vi.advanceTimersByTimeAsync(0);
  expect(f.status).not.toHaveBeenCalled();
  expect(f.calls).toEqual([{ message: { content: "eval" } }]);
});

it("deducts shared Eval discovery and iteration setup without charging time in the queue", async () => {
  vi.useFakeTimers();
  const sharedMs = 8_000;
  await vi.advanceTimersByTimeAsync(60_000);
  const deadline = startupDeadline(Date.now(), sharedMs);
  await vi.advanceTimersByTimeAsync(2_000);
  const gate = firstPromptGate(
    "Codex",
    ["proxy"],
    undefined,
    undefined,
    deadline,
  );
  await vi.advanceTimersByTimeAsync(19_999);
  expect(gate.signal.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(gate.failure?.code).toBe("server_not_connected");
});

it("disposes a manager that connects after the shared deadline", async () => {
  vi.useFakeTimers();
  const late = Promise.withResolvers<string>();
  let names = ["opaque"];
  const dispose = vi.fn(async () => {});
  const result = expect(
    withinStartup(
      startupDeadline(),
      "claude-code",
      () => names,
      () => late.promise,
      dispose,
    ),
  ).rejects.toMatchObject({
    code: "server_not_connected",
    message: expect.stringContaining("stateless (pending)"),
  });
  names = ["stateless"];
  await vi.advanceTimersByTimeAsync(30_000);
  await result;
  late.resolve("manager");
  await vi.advanceTimersByTimeAsync(0);
  expect(dispose).toHaveBeenCalledExactlyOnceWith("manager");
});

it("times out a hung status read on the setup clock", async () => {
  const f = await fixture();
  await vi.advanceTimersByTimeAsync(15_000);
  const hung = Promise.withResolvers<object[]>();
  f.status.mockReturnValue(hung.promise);
  f.gate.signal.addEventListener("abort", () => f.abort.abort());
  const pending = f.run();
  await vi.advanceTimersByTimeAsync(15_000);
  expect(f.gate.failure).toMatchObject({
    code: "server_not_connected",
    message: expect.stringContaining("proxy (pending)"),
  });
  expect(f.close).toHaveBeenCalledOnce();
  expect(f.persona).not.toHaveBeenCalled();
  expect(f.calls).toEqual([]);
  hung.reject(new Error("closed"));
  await expect(pending).rejects.toThrow("closed");
});

it("reports all selected servers when one fails, without spending on a persona", async () => {
  const persona = vi.fn();
  const gate = firstPromptGate("Codex", ["a", "b"], persona, {
    a: "Good",
    b: "Bad",
  });
  expect(
    await gate.accept(
      [
        { name: "first", status: "connected", listed: true },
        { name: "second", status: "needs-auth", listed: false },
      ],
      { first: "a", second: "b" },
      gate.signal,
    ),
  ).toBe(false);
  expect(gate.failure?.message).toContain("Good (connected), Bad (needs-auth)");
  expect(persona).not.toHaveBeenCalled();
});
