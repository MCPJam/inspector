import assert from "node:assert/strict";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

test("mcp --reports honors an explicit request timeout", async () => {
  const http = createServer((_request, response) => {
    setTimeout(() => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({ items: [{ id: "fixture", name: "Fixture" }] }),
      );
    }, 250);
  });
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  const address = http.address();
  assert.ok(address && typeof address !== "string");
  const client = new Client({ name: "reports-timeout", version: "1" });
  try {
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [
          fileURLToPath(new URL("../dist/index.js", import.meta.url)),
          "mcp",
          "--reports",
          "--timeout",
          "40",
          "--quiet",
        ],
        env: {
          MCPJAM_API_KEY: "sk_fixture",
          MCPJAM_API_URL: `http://127.0.0.1:${address.port}/api/v1`,
          MCPJAM_TELEMETRY_DISABLED: "1",
        },
        stderr: "pipe",
      }),
    );
    const result = await client.callTool({
      name: "open_report",
      arguments: {},
    });
    assert.equal(result.isError, true);
    assert.match(JSON.stringify(result.content), /timed out after 40ms/);
  } finally {
    await client.close();
    http.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      http.close((err) => (err ? reject(err) : resolve())),
    );
  }
});
