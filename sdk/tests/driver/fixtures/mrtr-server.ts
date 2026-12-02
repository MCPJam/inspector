/**
 * The SDK's dual-era MRTR fixture (`tests/support/mrtr-fixture.ts`) over real
 * HTTP: its tools answer `input_required` on the first call and complete on
 * the retry carrying the accepted elicitation.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";

import { toNodeHandler } from "@modelcontextprotocol/node";

import { createMrtrFixtureHandler } from "../../support/mrtr-fixture.js";

export async function startMrtrServer() {
  const server = http.createServer(toNodeHandler(createMrtrFixtureHandler()));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
