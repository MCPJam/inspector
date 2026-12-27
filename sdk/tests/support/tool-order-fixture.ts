/**
 * A 2026-07-28 server whose `tools/list` carries `ttlMs` and answers two
 * listings in turn: `first` on the first request, `second` on the next, and
 * so on. The server is built per request, so the listing is chosen when a
 * request arrives; the count already includes the request being answered.
 * The ordering advice lists tools twice and compares, so a counted second
 * listing is also the proof that it was not served from the client's cache.
 */

import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import {
  CACHE_FIXTURE_SERVER_INFO,
  CACHE_FIXTURE_TTL_MS,
  serveCountingFixtureOnPort,
  type ServedCountingFixture,
} from "./cache-fixture.js";

export async function serveToolListings(listings: {
  first: readonly string[];
  second: readonly string[];
}): Promise<ServedCountingFixture> {
  // The handler reads the count of the fixture it is served by.
  const served: { fixture?: ServedCountingFixture } = {};
  const handler = createMcpHandler(() => {
    const server = new McpServer(CACHE_FIXTURE_SERVER_INFO, {
      capabilities: { tools: {} },
      cacheHints: {
        "tools/list": { ttlMs: CACHE_FIXTURE_TTL_MS, cacheScope: "public" },
      },
    });
    const isSecondListing =
      (served.fixture?.count("tools/list") ?? 0) % 2 === 0;
    for (const name of isSecondListing ? listings.second : listings.first) {
      server.registerTool(
        name,
        { description: `The ${name} tool.` },
        async () => ({ content: [{ type: "text" as const, text: name }] })
      );
    }
    return server;
  });
  served.fixture = await serveCountingFixtureOnPort(handler);
  return served.fixture;
}
