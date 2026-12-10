import { McpServer, createMcpHandler } from "@modelcontextprotocol/server";
import type { Hono } from "hono";
import { z } from "zod/v4";
import type { HostCompatCatalog } from "@mcpjam/sdk/host-compat";
import { CANIUSE_LANDING_HOSTS } from "../config.js";
import { createCaniuseQueries } from "./generated/caniuse-matrix.mjs";
import { readPublicHostCatalog } from "./v1/host-catalog.js";

type Queries = ReturnType<typeof createCaniuseQueries>;
let cached: { catalog: HostCompatCatalog; queries: Queries } | undefined;

async function lookup(run: (queries: Queries) => Record<string, unknown>) {
  const { envelope } = await readPublicHostCatalog();
  if (cached?.catalog !== envelope.catalog) {
    cached = {
      catalog: envelope.catalog,
      queries: createCaniuseQueries(envelope.catalog),
    };
  }
  const result = {
    catalog: {
      url: "https://caniuse.dev/api/v1/host-catalog",
      source: envelope.source,
      version: envelope.version,
      publishedAt: envelope.publishedAt
        ? new Date(envelope.publishedAt).toISOString()
        : null,
    },
    ...run(cached.queries),
  };
  return {
    structuredContent: result,
    content: [{ type: "text" as const, text: JSON.stringify(result) }],
  };
}

const annotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};
const slug = z.string().trim().min(1).max(160);
const handler = createMcpHandler(
  () => {
    const server = new McpServer(
      { name: "caniuse-dev", title: "Can I Use MCP?", version: "0.1.0" },
      {
        instructions:
          "Use the public caniuse.dev catalog to check features before designing a plugin. Compare exact client surfaces, preserve untested, partial and beta statuses, and cite the returned capability URL.",
      },
    );
    server.registerTool(
      "list_clients",
      {
        description:
          "List external client profiles with their names and exact IDs, including separate web, desktop and CLI surfaces.",
        inputSchema: z.object({}).strict(),
        annotations,
      },
      () => lookup((queries) => queries.listClients()),
    );
    server.registerTool(
      "search_capabilities",
      {
        description:
          "Find public MCP capabilities by keyword or browse the catalog. Returns slugs and page links. Use nextOffset for more results.",
        inputSchema: z
          .object({
            query: z.string().max(160).optional(),
            offset: z.number().int().min(0).optional(),
            limit: z.number().int().min(1).max(50).optional(),
          })
          .strict(),
        annotations,
      },
      (input) => lookup((queries) => queries.searchCapabilities(input)),
    );
    server.registerTool(
      "get_support",
      {
        description:
          "Compare a capability slug across all or selected client IDs. Returns support levels, caveats, probe evidence and available protocol-version or mode slices.",
        inputSchema: z
          .object({
            capability: slug,
            clients: z.array(slug).min(1).max(64).optional(),
            slice: slug.optional(),
          })
          .strict(),
        annotations,
      },
      (input) => lookup((queries) => queries.getSupport(input)),
    );
    return server;
  },
  { legacy: "stateless", maxRequestBodySize: 64 * 1024 },
);

export function mountCaniuseMcp(app: Hono) {
  app.all("/mcp", async (c, next) => {
    const host = c.req.header("Host")?.toLowerCase().replace(/:\d+$/, "");
    if (!host || !CANIUSE_LANDING_HOSTS.has(host)) return next();
    c.header("Access-Control-Allow-Origin", "*");
    c.header("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
    c.header(
      "Access-Control-Allow-Headers",
      "Accept, Content-Type, MCP-Protocol-Version, MCP-Method, MCP-Name, MCP-Session-Id, Last-Event-ID",
    );
    if (c.req.method === "OPTIONS") return c.body(null, 204);
    const response = await handler.fetch(c.req.raw);
    return c.newResponse(response.body, response);
  });
}
