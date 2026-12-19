import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { loadEvalSuiteFile } from "@mcpjam/sdk";
import type { PlatformApiClient } from "@mcpjam/sdk/platform";
import { WebSocketServer } from "ws";
import {
  closesLocalRuns,
  openLocalRun,
  parseLocalServerFlags,
  splitCommandLine,
} from "../src/lib/local-servers.js";
import { validateImportToolReferences } from "../src/lib/eval-import-live-validation.js";
import { CliError } from "../src/lib/output.js";

// The fake relay below listens on loopback; never send it through a proxy.
process.env.NO_PROXY = [process.env.NO_PROXY, "127.0.0.1"]
  .filter(Boolean)
  .join(",");

async function listen(server: http.Server | WebSocketServer): Promise<number> {
  if (server instanceof http.Server) server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return (server.address() as AddressInfo).port;
}

async function captureStderr(fn: () => Promise<void>): Promise<string> {
  const original = process.stderr.write.bind(process.stderr);
  let stderr = "";
  process.stderr.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
    if (typeof chunk === "string") {
      stderr += chunk;
      return true;
    }
    return (original as (...args: unknown[]) => boolean)(chunk, ...rest);
  }) as typeof process.stderr.write;
  try {
    await fn();
  } finally {
    process.stderr.write = original;
  }
  return stderr;
}

async function waitFor(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("Timed out waiting");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const isUsageError = (error: unknown) =>
  error instanceof CliError && error.exitCode === 2;

test("parseLocalServerFlags reads a URL target and a command target", () => {
  assert.deepEqual(
    parseLocalServerFlags([
      "echo=http://localhost:9090/mcp",
      'files=npx -y "@acme/files server" --root .',
    ]),
    [
      { name: "echo", target: { kind: "http", url: "http://localhost:9090/mcp" } },
      {
        name: "files",
        target: {
          kind: "stdio",
          command: "npx",
          args: ["-y", "@acme/files server", "--root", "."],
        },
      },
    ],
  );
  assert.deepEqual(parseLocalServerFlags(undefined), []);
});

test("parseLocalServerFlags refuses a missing part, a repeated name and a bad URL", () => {
  for (const values of [
    ["=http://localhost:9090/mcp"],
    ["echo="],
    ["echo"],
    ["echo=http://localhost:1/mcp", "ECHO=http://localhost:2/mcp"],
    ["echo=http://[bad"],
    ['echo=""'],
  ]) {
    assert.throws(() => parseLocalServerFlags(values), isUsageError, values.join(" "));
  }
});

test("splitCommandLine groups quoted words and keeps backslashes", () => {
  assert.deepEqual(
    splitCommandLine(`C:\\tools\\server.exe --name 'a b' "c d"  e`),
    ["C:\\tools\\server.exe", "--name", "a b", "c d", "e"],
  );
  assert.throws(() => splitCommandLine('node "server.js'), isUsageError);
});

test("openLocalRun refuses a URL where nothing answers, before asking MCPJam", async () => {
  const closed = http.createServer();
  const port = await listen(closed);
  await new Promise((resolve) => closed.close(resolve));
  const client = new Proxy(
    {},
    {
      get() {
        throw new Error("No MCPJam call was expected");
      },
    },
  ) as PlatformApiClient;

  await assert.rejects(
    openLocalRun({
      client,
      specs: parseLocalServerFlags([`echo=http://127.0.0.1:${port}/mcp`]),
      timeoutMs: 5_000,
      quiet: true,
      command: "mcpjam cloud eval run --local",
    }),
    (error: unknown) =>
      error instanceof CliError &&
      error.code === "LOCAL_SERVER_UNREACHABLE" &&
      error.message.includes(`Nothing answered at http://127.0.0.1:${port}/mcp for "echo"`),
  );
});

test("openLocalRun holds the server open through the relay and closes it when the action ends", async (t) => {
  const target = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end('{"jsonrpc":"2.0","id":1,"result":{}}');
  });
  const targetPort = await listen(target);
  const edge = new WebSocketServer({
    host: "127.0.0.1",
    port: 0,
    handleProtocols: (protocols) =>
      protocols.has("mcpjam-tunnel.v1") ? "mcpjam-tunnel.v1" : false,
  });
  const edgePort = await listen(edge);
  t.after(() => {
    target.close();
    edge.close();
  });

  const statuses: number[] = [];
  edge.on("connection", (socket) => {
    socket.on("message", (data, isBinary) => {
      if (isBinary) return;
      const frame = JSON.parse(String(data)) as { t: string; status?: number };
      if (frame.t === "res") statuses.push(frame.status!);
    });
    socket.send(
      JSON.stringify({
        t: "hello",
        proto: 1,
        slug: "calm-otter",
        limits: { maxReqBody: 1_000_000, chunk: 65_536, maxInflight: 8 },
      }),
    );
    // One request that waited 1.5 s for a slot at the edge.
    socket.send(
      JSON.stringify({
        t: "req",
        id: 1,
        method: "POST",
        url: "/api/mcp/adapter-http/srv_local",
        headers: [
          ["content-type", "application/json"],
          ["x-mcpjam-tunnel-wait-ms", "1500"],
        ],
        hasBody: false,
      }),
    );
  });

  const calls: string[] = [];
  const client = {
    listProjects: async () => ({
      items: [{ id: "proj_1", name: "Acme", updatedAt: 1 }],
    }),
    openLocalServer: async (params: { name: string; kind: string }) => {
      calls.push(`open ${params.name} ${params.kind}`);
      return {
        serverId: "srv_local",
        name: params.name,
        slug: "calm-otter",
        url: "https://calm-otter.tunnels.example/api/mcp/adapter-http/srv_local",
        connectToken: "connect-token",
        relayWsUrl: `ws://127.0.0.1:${edgePort}/agent`,
        secretVersion: 1,
      };
    },
    closeLocalServer: async (params: { serverId: string }) => {
      calls.push(`close ${params.serverId}`);
      return { serverId: params.serverId, status: "closed" };
    },
  } as unknown as PlatformApiClient;

  const listeners = process.listenerCount("SIGINT");
  let bindings: unknown;
  const stderr = await captureStderr(
    closesLocalRuns(async () => {
      const run = await openLocalRun({
        client,
        projectSelector: "proj_1",
        specs: parseLocalServerFlags([`echo=http://127.0.0.1:${targetPort}/mcp`]),
        timeoutMs: 5_000,
        command: "mcpjam cloud eval run --local",
      });
      bindings = run.bindings;
      assert.equal(process.listenerCount("SIGINT"), listeners + 1);
      await waitFor(() => statuses.length === 1);
    }),
  );

  assert.deepEqual(bindings, [{ name: "echo", serverId: "srv_local" }]);
  assert.deepEqual(statuses, [200]);
  assert.deepEqual(calls, ["open echo url", "close srv_local"]);
  assert.equal(process.listenerCount("SIGINT"), listeners);
  assert.match(stderr, /Opened "echo" from this machine/);
  assert.match(
    stderr,
    /Closed "echo": 1 request reached it\. 1 waited for a free slot on its tunnel, up to 1\.5 s, which slowed the run\./,
  );
});

const LOCAL_SUITE = `schemaVersion: "1"
mode: agentWorkflow
reportingMode: standard
suite:
  id: s_local
  name: Local suite
target:
  servers:
    - name: echo
defaults:
  model: anthropic/claude-haiku-4-5
  repetitions: 1
  passThreshold: 1
  validity: {}
cases:
  - id: c_echo
    title: Echoes through the server on this machine
    steps:
      - id: step-1
        kind: toolCall
        serverName: echo
        toolName: echo
        arguments:
          message: hi
      - id: step-2
        kind: assert
        assertion:
          type: noToolErrors
`;

test("a --local server's tools are read on this machine, not from the project's servers", async () => {
  const loaded = loadEvalSuiteFile(LOCAL_SUITE, {
    byteLength: Buffer.byteLength(LOCAL_SUITE),
  });
  assert.ok(loaded.ok);
  // The project has no saved server named echo.
  const client = {
    listProjectServers: async () => ({ items: [] }),
  } as unknown as PlatformApiClient;

  const read: string[] = [];
  const local = await validateImportToolReferences(client, {
    projectId: "proj_1",
    resolved: loaded.resolved,
    knobs: { localServers: [{ name: "echo", serverId: "srv_local" }] },
    localToolNames: async (name) => {
      read.push(name);
      return new Set(["echo"]);
    },
  });
  assert.deepEqual(local.findings, []);
  assert.deepEqual(read, ["echo"]);

  const saved = await validateImportToolReferences(client, {
    projectId: "proj_1",
    resolved: loaded.resolved,
  });
  assert.equal(saved.findings[0]?.code, "TOOL_REFERENCE_UNRESOLVED");
});
