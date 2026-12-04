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
import { startFakeMcpjam } from "./fake-mcpjam.js";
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

process.stdout.write(
  `${JSON.stringify({
    llm: llm.baseUrl,
    mcpjam: mcpjam.baseUrl,
    mrtr: mrtr.url,
    apps: appsUrl,
    tasks: tasks.url,
  })}\n`
);
const shutdown = async () => {
  await Promise.allSettled([
    llm.close(),
    mcpjam.close(),
    mrtr.close(),
    tasks.close(),
    new Promise<void>((resolve) => appsServer.close(() => resolve())),
  ]);
  process.exit(0);
};
process.stdin.on("end", () => void shutdown());
process.stdin.resume();
