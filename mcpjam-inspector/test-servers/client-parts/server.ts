/**
 * The client-parts fixture on this machine, for local tests and
 * `qa:start --local`. Hosted MCPJam connects to no private address, so on
 * Jamroom the same definition runs as a stored mock instead.
 *
 * It serves `CLIENT_PARTS_DEFINITION` at `/mcp` with no real server behind it.
 * Its records live in this process and start again from the seed with each
 * server.
 *
 *   npx tsx test-servers/client-parts/server.ts [--port 3115]
 *   npx tsx test-servers/client-parts/server.ts --definition
 *
 * `--definition` prints the definition as JSON, ready for `create_mock_server`.
 */
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { getRequestListener } from "@hono/node-server";
import { buildMock, NO_REAL_SERVER } from "@mcpjam/sdk/mocks";
import { CLIENT_PARTS_DEFINITION } from "./definition.js";
import { createMemoryRecordStore } from "./memory-records.js";

export interface ClientPartsServer {
  /** The MCP endpoint: `http://<host>:<port>/mcp`. */
  url: string;
  close(): Promise<void>;
}

export async function startClientPartsServer({
  port = 0,
  host = "127.0.0.1",
}: { port?: number; host?: string } = {}): Promise<ClientPartsServer> {
  const mcp = buildMock(CLIENT_PARTS_DEFINITION, NO_REAL_SERVER, {
    records: {
      store: createMemoryRecordStore(CLIENT_PARTS_DEFINITION.seed),
      context: { scope: "version" },
    },
  });
  const server = createServer(
    getRequestListener(
      (request) =>
        new URL(request.url).pathname === "/mcp"
          ? mcp.fetch(request)
          : new Response("Not found. The MCP endpoint is /mcp.", {
              status: 404,
            }),
      { overrideGlobalObjects: false },
    ),
  );
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve());
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    server.close();
    throw new Error("The client parts fixture is not listening on a TCP port.");
  }
  return {
    url: `http://${host}:${address.port}/mcp`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        // Open MCP streams would otherwise hold the server until they time out.
        server.closeAllConnections();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const { values } = parseArgs({
    options: {
      port: { type: "string", default: "0" },
      definition: { type: "boolean", default: false },
    },
  });
  if (values.definition) {
    process.stdout.write(
      `${JSON.stringify(CLIENT_PARTS_DEFINITION, null, 2)}\n`,
    );
  } else {
    const port = Number(values.port);
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      throw new Error(`--port must be a port number, not ${values.port}.`);
    }
    const { url } = await startClientPartsServer({ port });
    process.stdout.write(`Client parts fixture: ${url}\n`);
  }
}
