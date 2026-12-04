/**
 * The SDK's dual-era MRTR fixture (`tests/support/mrtr-fixture.ts`) over real
 * HTTP: its tools answer `input_required` on the first call and complete on
 * the retry carrying the accepted elicitation.
 *
 * It also has one plain tool, `echo`, that answers `echo:<text>` with no
 * input round, for callers that own no input collector (a suite-file run,
 * whose runner creates its own manager).
 */
import http from "node:http";
import type { AddressInfo } from "node:net";

import { toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { z } from "zod";

import { buildMrtrFixtureServer } from "../../support/mrtr-fixture.js";

function buildServer() {
  const server = buildMrtrFixtureServer();
  server.registerTool(
    "echo",
    {
      description: "Echoes its text back.",
      inputSchema: { text: z.string() },
    },
    async ({ text }) => ({
      content: [{ type: "text" as const, text: `echo:${text}` }],
    })
  );
  return server;
}

export async function startMrtrServer() {
  const server = http.createServer(
    toNodeHandler(createMcpHandler(buildServer))
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
