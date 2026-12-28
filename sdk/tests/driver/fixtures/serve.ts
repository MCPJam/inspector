/**
 * Starts every driver fixture in one process for the Python tests:
 *
 *   node --import tsx sdk/tests/driver/fixtures/serve.ts
 *
 * It prints one JSON line with the fixture URLs, then runs until stdin
 * closes. The LLM script comes from `SCRIPTED_LLM_SCRIPT` (a JSON array of
 * rules). A request to `<mcpjam>/__calls` returns the eval-run call counts.
 * The fake MCPJam's leases point at the scripted LLM, so `mcpjam/openai/…`
 * models and `EvalSuite.runWithClient` (saved client "My client") work too.
 * The events server takes plain-http callbacks (its labelled development
 * mode); POST `{name, data}` to `<eventsControl>/emit` to emit an event, and
 * GET `<eventsControl>/subscriptions` for its live webhook subscriptions.
 * `oauth` is an MCP endpoint behind a DCR authorization server on another
 * loopback origin; it also takes `X-Fixture-Key: fixture-key`.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { createFixtureHandler } from "../../support/dual-era-fixture.js";
import {
  serveExtensionTasksFixture,
  TASK_TOOL_NAME,
  taskTool,
} from "../../support/extension-tasks-fixture.js";
import { startEventsFixture } from "../../support/events-fixture.js";
import { startFakeMcpjam } from "./fake-mcpjam.js";
import { startOAuthFixture } from "./oauth-server.js";
import { startMrtrServer } from "./mrtr-server.js";
import { startScriptedLlm, type ScriptRule } from "./scripted-llm.js";

const script = JSON.parse(
  process.env.SCRIPTED_LLM_SCRIPT ?? "[]"
) as ScriptRule[];
const [llm, mrtr] = await Promise.all([
  startScriptedLlm(script),
  startMrtrServer(),
]);
const mcpjam = await startFakeMcpjam({ modelProxyUrl: llm.baseUrl });

// An MCP App server (a `ui://` resource and the tool that links it), for
// Apps conformance.
const appsServer = http.createServer(
  toNodeHandler(createFixtureHandler({ apps: true }))
);
await new Promise<void>((resolve) =>
  appsServer.listen(0, "127.0.0.1", resolve)
);
const appsUrl = `http://127.0.0.1:${(appsServer.address() as AddressInfo).port}/mcp`;

// A server whose one tool runs as a task that completes, for Tasks
// conformance (the 2026-07-28 tasks extension).
const tasks = await serveExtensionTasksFixture({
  tools: {
    [TASK_TOOL_NAME]: taskTool([
      { status: "working", ttlMs: 60_000, pollIntervalMs: 5 },
      {
        status: "completed",
        ttlMs: 30_000,
        result: { content: [{ type: "text", text: "done" }], isError: false },
      },
    ]),
  },
});

const oauth = await startOAuthFixture();
const events = await startEventsFixture({
  allowInsecureCallbacks: true,
  heartbeatMs: 50,
});
const eventsControl = http.createServer((request, response) => {
  const reply = (status: number, body: unknown) => {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
  };
  if (request.method === "GET" && request.url === "/subscriptions") {
    reply(200, events.subscriptions());
    return;
  }
  if (request.method !== "POST" || request.url !== "/emit") {
    reply(404, { error: `No route for ${request.method} ${request.url}` });
    return;
  }
  let raw = "";
  request.setEncoding("utf8");
  request.on("data", (chunk: string) => (raw += chunk));
  request.on("end", () => {
    const { name, data } = JSON.parse(raw) as {
      name: string;
      data: Record<string, unknown>;
    };
    events.emit(name, data).then(
      (stored) => reply(200, stored),
      (error: unknown) => reply(500, { error: String(error) })
    );
  });
});
await new Promise<void>((resolve) =>
  eventsControl.listen(0, "127.0.0.1", resolve)
);
const eventsControlUrl = `http://127.0.0.1:${(eventsControl.address() as AddressInfo).port}`;

process.stdout.write(
  `${JSON.stringify({
    llm: llm.baseUrl,
    mcpjam: mcpjam.baseUrl,
    mrtr: mrtr.url,
    apps: appsUrl,
    tasks: tasks.url,
    events: events.url,
    eventsControl: eventsControlUrl,
    oauth: oauth.url,
  })}\n`
);
const shutdown = async () => {
  await Promise.allSettled([
    llm.close(),
    mcpjam.close(),
    mrtr.close(),
    tasks.close(),
    events.close(),
    oauth.close(),
    new Promise<void>((resolve) => eventsControl.close(() => resolve())),
    new Promise<void>((resolve) => appsServer.close(() => resolve())),
  ]);
  process.exit(0);
};
process.stdin.on("end", () => void shutdown());
process.stdin.resume();
