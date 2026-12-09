import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { DriverErrorCode } from "../../src/driver/errors.js";
import { DRIVER_PROTOCOL_VERSION } from "../../src/driver/protocol/index.js";
import { RpcConnection } from "../../src/driver/rpc.js";
import { startFakeMcpjam } from "./fixtures/fake-mcpjam.js";
import { startMrtrServer } from "./fixtures/mrtr-server.js";
import {
  scriptedProviderConfig,
  startScriptedLlm,
} from "./fixtures/scripted-llm.js";
import { connectDriver } from "./harness.js";

type HandleResult = { handle: string };
type RunResult = {
  handle: string;
  data: { text: string; toolCalls: Array<{ toolName: string }> };
};

describe("driver protocol", () => {
  it("answers driver.hello with its versions", async () => {
    const h = connectDriver();
    await expect(h.hello()).resolves.toMatchObject({
      protocolVersion: DRIVER_PROTOCOL_VERSION,
      nodeVersion: process.versions.node,
    });
    h.close();
  });

  it("refuses a client that speaks another protocol version", async () => {
    const h = connectDriver();
    await expect(
      h.call("driver.hello", {
        protocolVersion: "999",
        client: { name: "test", version: "0" },
      })
    ).rejects.toMatchObject({ code: DriverErrorCode.ProtocolMismatch });
    h.close();
  });

  it("refuses engine calls before driver.hello", async () => {
    const h = connectDriver();
    await expect(h.call("MCPClientManager.new", {})).rejects.toMatchObject({
      code: DriverErrorCode.NotInitialized,
    });
    h.close();
  });

  it("refuses params that fail the method's schema", async () => {
    const h = connectDriver();
    await h.hello();
    await expect(
      h.call("MCPClientManager.connectToServer", {
        self: { $handle: "h1" },
        serverId: "x",
        config: { command: "node", url: "http://both" },
      })
    ).rejects.toMatchObject({ code: DriverErrorCode.InvalidParams });
    h.close();
  });

  it("reports a handle that doesn't exist or has the wrong kind", async () => {
    const h = connectDriver();
    await h.hello();
    await expect(
      h.call("MCPClientManager.listServers", { self: { $handle: "h99" } })
    ).rejects.toMatchObject({ code: DriverErrorCode.HandleNotFound });
    const { handle } = (await h.call("EvalSuite.new", {})) as HandleResult;
    await expect(
      h.call("MCPClientManager.listServers", { self: { $handle: handle } })
    ).rejects.toMatchObject({ code: DriverErrorCode.HandleNotFound });
    h.close();
  });
});

describe("driver over the MRTR fixture", () => {
  let mrtr: Awaited<ReturnType<typeof startMrtrServer>>;
  let llm: Awaited<ReturnType<typeof startScriptedLlm>>;

  beforeAll(async () => {
    mrtr = await startMrtrServer();
    llm = await startScriptedLlm([
      {
        match: "confirm",
        toolCalls: [{ name: "confirm", arguments: { topic: "tea" } }],
        text: "confirmed",
      },
    ]);
  });
  afterAll(async () => {
    await mrtr.close();
    await llm.close();
  });

  /** A manager whose input rounds are answered by client callbacks. */
  async function connectWithCollector(
    h: ReturnType<typeof connectDriver>,
    collect: (...args: unknown[]) => unknown = async (request) => {
      const { inputRequests } = request as { inputRequests: object };
      return Object.fromEntries(
        Object.keys(inputRequests).map((key) => [
          key,
          { action: "accept", content: { answer: "yes" } },
        ])
      );
    }
  ) {
    await h.hello();
    const { handle } = (await h.call(
      "MCPClientManager.new",
      {}
    )) as HandleResult;
    const self = { $handle: handle };
    const selected: unknown[] = [];
    // Registered before connect, so the modern request envelope advertises
    // elicitation.
    await h.call("MCPClientManager.setMrtrInputCollector", {
      self,
      serverId: "fixture",
      collect: h.callback(collect),
      selectFormSchema: h.callback(async (params) => {
        selected.push(params);
        return (params as { requestedSchema: unknown }).requestedSchema;
      }),
    });
    await h.call("MCPClientManager.connectToServer", {
      self,
      serverId: "fixture",
      config: {
        url: mrtr.url,
        mcpProtocolVersion: "2026-07-28",
        timeout: 10_000,
      },
    });
    return { self, selected };
  }

  it("runs a tool's input round through client callbacks", async () => {
    const h = connectDriver();
    const { self, selected } = await connectWithCollector(h);
    const result = (await h.call("MCPClientManager.executeTool", {
      self,
      serverId: "fixture",
      toolName: "confirm",
      args: { topic: "tea" },
    })) as { content: Array<{ text: string }> };
    expect(result.content[0]?.text).toBe("answer:yes");
    expect(selected).toHaveLength(1);
    // Both callbacks name the executeTool request that caused them.
    const causes = h.invocations.slice(-2).map((i) => i.causedBy);
    expect(causes[0]).toBeDefined();
    expect(causes[1]).toBe(causes[0]);
    await h.call("MCPClientManager.disconnectAllServers", { self });
    h.close();
  });

  it("runs a HostRunner prompt whose tool call asks for input", async () => {
    const h = connectDriver();
    const { self } = await connectWithCollector(h);
    const tools = (await h.call("MCPClientManager.getTools", { self })) as {
      handle: string;
      tools: Array<{ name: string; execute?: unknown }>;
    };
    expect(tools.tools.map((t) => t.name)).toContain("confirm");
    expect(tools.tools[0]).not.toHaveProperty("execute");
    const runner = (await h.call("HostRunner.new", {
      config: {
        ...scriptedProviderConfig(llm.baseUrl),
        tools: { $handle: tools.handle },
        mcpClientManager: self,
      },
    })) as HandleResult;
    const result = (await h.call("HostExecutor.run", {
      self: { $handle: runner.handle },
      message: "please confirm",
    })) as RunResult;
    expect(result.data.text).toBe("confirmed");
    expect(result.data.toolCalls.map((c) => c.toolName)).toEqual(["confirm"]);
    await expect(
      h.call("PromptResult.toEvalResult", { self: { $handle: result.handle } })
    ).resolves.toMatchObject({ caseTitle: "please confirm" });
    await h.call("MCPClientManager.disconnectAllServers", { self });
    h.close();
  });

  it("stops on a hasToolCall descriptor, clones runners and builds error results", async () => {
    const h = connectDriver();
    const { self } = await connectWithCollector(h);
    const tools = (await h.call("MCPClientManager.getTools", {
      self,
    })) as HandleResult;
    const runner = (await h.call("HostRunner.new", {
      config: {
        ...scriptedProviderConfig(llm.baseUrl),
        tools: { $handle: tools.handle },
        mcpClientManager: self,
      },
    })) as HandleResult;
    const clone = (await h.call("HostRunner.withOptions", {
      self: { $handle: runner.handle },
      options: { systemPrompt: "Be brief." },
    })) as HandleResult;
    expect(clone.handle).not.toBe(runner.handle);
    const result = (await h
      .call("HostExecutor.run", {
        self: { $handle: clone.handle },
        message: "please confirm",
        options: {
          stopWhen: { kind: "hasToolCall", toolName: "confirm" },
          timeout: { totalMs: 30_000 },
          context: { $handle: runner.handle },
        },
      })
      .catch((error: unknown) => error)) as { code?: number };
    // `context` must name PromptResult handles, not a runner.
    expect(result.code).toBe(DriverErrorCode.HandleNotFound);
    const stopped = (await h.call("HostExecutor.run", {
      self: { $handle: clone.handle },
      message: "please confirm",
      options: { stopWhen: [{ kind: "hasToolCall", toolName: "confirm" }] },
    })) as RunResult;
    expect(stopped.data.toolCalls.map((c) => c.toolName)).toEqual(["confirm"]);
    await expect(
      h.call("HostRunner.getReasoningEffort", {
        self: { $handle: runner.handle },
      })
    ).resolves.toBeNull();
    const failed = (await h.call("PromptResult.new", {
      error: "boom",
      latency: 5,
    })) as HandleResult;
    await expect(
      h.call("PromptResult.toEvalResult", { self: { $handle: failed.handle } })
    ).resolves.toMatchObject({ passed: false });
    await expect(
      h.call("functions.parseLLMString", { llmString: "anthropic/claude-x" })
    ).resolves.toEqual({
      type: "builtin",
      provider: "anthropic",
      model: "claude-x",
    });
    await h.call("MCPClientManager.disconnectAllServers", { self });
    h.close();
  });

  it("runs a suite at concurrency 5 whose execute callbacks drive the runner while input callbacks arrive", async () => {
    const h = connectDriver();
    const { self, selected } = await connectWithCollector(h);
    const tools = (await h.call("MCPClientManager.getTools", {
      self,
    })) as HandleResult;
    const runner = (await h.call("HostRunner.new", {
      config: {
        ...scriptedProviderConfig(llm.baseUrl),
        tools: { $handle: tools.handle },
        mcpClientManager: self,
      },
    })) as HandleResult;
    let inFlight = 0;
    let peak = 0;
    const test = (await h.call("EvalTest.new", {
      config: {
        id: "confirms",
        name: "confirms",
        execute: h.callback(async (arg) => {
          const { executor } = arg as { executor: { $handle: string } };
          inFlight += 1;
          peak = Math.max(peak, inFlight);
          try {
            const run = (await h.call("HostExecutor.run", {
              self: executor,
              message: "please confirm",
            })) as RunResult;
            if (run.data.text !== "confirmed") throw new Error(run.data.text);
          } finally {
            inFlight -= 1;
          }
        }),
      },
    })) as HandleResult;
    const suite = (await h.call("EvalSuite.new", {
      config: { name: "tracer" },
    })) as HandleResult;
    await h.call("EvalSuite._add", {
      self: { $handle: suite.handle },
      test: { $handle: test.handle },
    });
    const result = (await h.call("EvalSuite.run", {
      self: { $handle: suite.handle },
      executor: { $handle: runner.handle },
      options: { iterations: 5, concurrency: 5 },
    })) as { aggregate: { iterations: number; successes: number } };
    expect(result.aggregate).toMatchObject({ iterations: 5, successes: 5 });
    expect(peak).toBeGreaterThan(1);
    expect(selected).toHaveLength(5);
    await h.call("MCPClientManager.disconnectAllServers", { self });
    h.close();
  });

  it("fails a call with Timeout when a callback it waits on never answers", async () => {
    const h = connectDriver();
    const { self } = await connectWithCollector(h, () => new Promise(() => {}));
    await expect(
      h.call(
        "MCPClientManager.executeTool",
        {
          self,
          serverId: "fixture",
          toolName: "confirm",
          args: { topic: "tea" },
        },
        300
      )
    ).rejects.toMatchObject({ code: DriverErrorCode.Timeout });
    h.close();
  });

  it("forwards manager loggers to client callbacks without waiting on them", async () => {
    const reported = vi.spyOn(console, "error").mockImplementation(() => {});
    const h = connectDriver();
    await h.hello();
    const outcomes: unknown[] = [];
    const { handle } = (await h.call("MCPClientManager.new", {
      options: {
        negotiationOutcomeLogger: h.callback((event) => {
          outcomes.push(event);
        }),
        rpcLogger: h.callback(() => {
          throw new Error("logger broke");
        }),
      },
    })) as HandleResult;
    const self = { $handle: handle };
    await h.call("MCPClientManager.connectToServer", {
      self,
      serverId: "fixture",
      config: { url: mrtr.url, timeout: 10_000 },
    });
    await h.call("MCPClientManager.pingServer", {
      self,
      serverId: "fixture",
      options: { timeout: 5_000 },
    });
    await vi.waitFor(() => expect(outcomes).toHaveLength(1));
    expect(outcomes[0]).toMatchObject({
      serverId: "fixture",
      transport: "http",
      outcome: "connected",
    });
    // A throwing logger is reported and never fails the call it observed.
    await vi.waitFor(() =>
      expect(reported).toHaveBeenCalledWith(
        expect.stringContaining("the rpcLogger callback failed: logger broke")
      )
    );
    await h.call("MCPClientManager.disconnectAllServers", { self });
    h.close();
    reported.mockRestore();
  });
});

describe("driver process", () => {
  it("answers on stdout and exits when stdin closes", async () => {
    const main = fileURLToPath(
      new URL("../../src/driver/main.ts", import.meta.url)
    );
    // From source, the build-time version constant has to be preset.
    const version =
      "data:text/javascript,globalThis.__MCPJAM_SDK_VERSION__='0.0.0-test'";
    const child = spawn(
      process.execPath,
      ["--import", version, "--import", "tsx", main],
      { stdio: ["pipe", "pipe", "inherit"] }
    );
    const lines = createInterface({ input: child.stdout });
    child.stdin.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "driver.hello",
        params: {
          protocolVersion: DRIVER_PROTOCOL_VERSION,
          client: { name: "test", version: "0" },
        },
      })}\n`
    );
    const [line] = (await once(lines, "line")) as [string];
    expect(JSON.parse(line)).toMatchObject({
      id: 1,
      result: { protocolVersion: DRIVER_PROTOCOL_VERSION },
    });
    child.stdin.end();
    const [code] = (await once(child, "exit")) as [number];
    expect(code).toBe(0);
  }, 30_000);

  it("flushes queued Python eval events and pending completions when stdin closes", async () => {
    const backend = await startFakeMcpjam();
    const main = fileURLToPath(new URL("../../src/driver/main.ts", import.meta.url));
    const mockTransport = `data:text/javascript,${encodeURIComponent(`
      globalThis.__MCPJAM_SDK_VERSION__ = "0.0.0-test";
      const originalFetch = globalThis.fetch;
      globalThis.fetch = async (url, options) => {
        if (String(url).startsWith(${JSON.stringify(backend.baseUrl)} + "/")) {
          return originalFetch(url, options);
        }
        if (url !== "https://us.i.posthog.com/batch/") throw new Error("Unexpected request");
        const events = JSON.parse(options.body).batch;
        await new Promise((resolve) => setTimeout(resolve, 150));
        for (const event of events) {
          process.stderr.write(JSON.stringify({
            event: event.event,
            language: event.properties.sdk_language,
            outcome: event.properties.outcome,
            entryPoint: event.properties.entry_point,
          }) + "\\n");
        }
        return new Response("{}");
      };
    `)}`;
    const child = spawn(
      process.execPath,
      ["--import", mockTransport, "--import", "tsx", main],
      {
        stdio: ["pipe", "pipe", "pipe"],
        env: {
          ...process.env,
          DO_NOT_TRACK: "0",
          MCPJAM_TELEMETRY_DISABLED: "0",
          MCPJAM_BASE_URL: backend.baseUrl,
          MCPJAM_API_KEY: "sk_fixture",
        },
      }
    );
    const closed = once(child, "close");
    const client = new RpcConnection(child.stdout, child.stdin);
    client.handle("callback.invoke", () => null);
    let received = "";
    child.stderr.setEncoding("utf8").on("data", (text: string) => {
      received += text;
    });
    try {
      await expect(client.request("driver.hello", {
        protocolVersion: DRIVER_PROTOCOL_VERSION,
        client: { name: "python", version: "1.0.0" },
      })).resolves.toMatchObject({ protocolVersion: DRIVER_PROTOCOL_VERSION });
      const manager = (await client.request("MCPClientManager.new", {})) as HandleResult;
      const self = { $handle: manager.handle };
      const tools = (await client.request("MCPClientManager.getTools", { self })) as HandleResult;
      const runner = (await client.request("HostRunner.new", {
        config: {
          ...scriptedProviderConfig("http://127.0.0.1:1"),
          tools: { $handle: tools.handle },
          mcpClientManager: self,
        },
      })) as HandleResult;
      const test = (await client.request("EvalTest.new", {
        config: { id: "close-eval", name: "close-eval", execute: { $callback: "noop" } },
      })) as HandleResult;
      await client.request("EvalTest.run", {
        self: { $handle: test.handle },
        executor: { $handle: runner.handle },
        options: { iterations: 1, mcpjam: { enabled: false } },
      });
      await expect(client.request("functions.runSuiteFile", {
        sourceText: "unsupported input",
        options: { servers: {}, inference: {} },
      })).rejects.toBeDefined();
      child.stdin.end();
      await expect(closed).resolves.toEqual([0, null]);
      const events = received.trim().split("\n").map((line) => JSON.parse(line));
      expect(events).toHaveLength(3);
      expect(events).toEqual(expect.arrayContaining([
        { event: "eval_test_run_triggered", language: "python" },
        { event: "sdk_run_completed", language: "python", entryPoint: "eval_test", outcome: expect.any(String) },
        { event: "sdk_run_completed", language: "python", entryPoint: "suite_file", outcome: "errored" },
      ]));
    } finally {
      child.kill();
      await backend.close();
    }
  }, 30_000);
});
