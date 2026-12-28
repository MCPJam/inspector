import { McpServer, createMcpHandler } from "@modelcontextprotocol/server";
import type { Hono } from "hono";
import { z } from "zod/v4";
import type { HostCompatCatalog } from "@mcpjam/sdk/host-compat";
import { CANIUSE_LANDING_HOSTS } from "../config.js";
import type { CaniuseMcpToolCallEvent } from "../utils/log-events/caniuse-mcp.js";
import { getSystemLogger } from "../utils/request-logger.js";
import { reportRouteFailure } from "../utils/route-error-report.js";
import {
  CaniuseInputError,
  createCaniuseQueries,
} from "./generated/caniuse-matrix.mjs";
import { readPublicHostCatalog } from "./v1/host-catalog.js";

const log = getSystemLogger("caniuse-mcp");

type Queries = ReturnType<typeof createCaniuseQueries>;
let cached: { catalog: HostCompatCatalog; queries: Queries } | undefined;

type Run = (queries: Queries) => Record<string, unknown>;

/** Runs one tool call and records how it ended. */
async function lookup(tool: CaniuseMcpToolCallEvent["tool"], run: Run) {
  const startedAt = Date.now();
  let catalogSource: CaniuseMcpToolCallEvent["catalogSource"];
  const record = (
    outcome: CaniuseMcpToolCallEvent["outcome"],
    options?: { error: unknown },
  ) =>
    log.event(
      "caniuse_mcp.tool_call",
      { tool, outcome, catalogSource, durationMs: Date.now() - startedAt },
      options,
    );
  try {
    const { envelope } = await readPublicHostCatalog();
    catalogSource = envelope.source === "bundled" ? "bundled" : "live";
    const result = answer(envelope, run);
    record("ok");
    return result;
  } catch (error) {
    if (error instanceof CaniuseInputError) {
      record("invalid_input");
      throw error;
    }
    record("error", { error });
    reportRouteFailure("[caniuse-mcp] lookup failed", error, {
      source: "caniuse-mcp",
      hop: "mcpjam_internal",
    });
    throw new Error("The compatibility lookup failed. Try again.", {
      cause: error,
    });
  }
}

type Envelope = Awaited<ReturnType<typeof readPublicHostCatalog>>["envelope"];

function answer(envelope: Envelope, run: Run) {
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
        // The tools never change while the server runs.
        capabilities: { tools: { listChanged: false } },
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
      () => lookup("list_clients", (queries) => queries.listClients()),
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
      (input) =>
        lookup("search_capabilities", (queries) =>
          queries.searchCapabilities(input),
        ),
    );
    server.registerTool(
      "get_support",
      {
        description:
          "Compare a capability slug across all or selected client IDs. Returns support levels, caveats, probe evidence and available protocol-version or mode slices. profileProvenance says where a client's data comes from: probe (tested), vendor-doc (the vendor's docs) or assumed (not tested).",
        inputSchema: z
          .object({
            capability: slug,
            clients: z.array(slug).min(1).max(64).optional(),
            slice: slug.optional(),
          })
          .strict(),
        annotations,
      },
      (input) =>
        lookup("get_support", (queries) => queries.getSupport(input)),
    );
    return server;
  },
  {
    legacy: "stateless",
    maxRequestBodySize: 64 * 1024,
    // Nothing is ever published, so an open stream would only hold a socket.
    maxSubscriptions: 0,
    // Mostly malformed requests from anonymous callers: count, never page.
    onerror: (error) =>
      log.event("caniuse_mcp.request_rejected", {}, { error }),
  },
);

export function mountCaniuseMcp(app: Hono) {
  app.get("/.well-known/openai-apps-challenge", (c, next) => {
    // This public ownership proof belongs only to the caniuse.dev listing.
    // Other domains on the same hosted Inspector must not present it.
    const host = c.req.header("Host")?.toLowerCase().replace(/:\d+$/, "");
    if (host !== "caniuse.dev" || !CANIUSE_LANDING_HOSTS.has(host)) return next();
    return c.text("gpCsffamNH8v_tRt_aVatU9BEMG28U4rMu5wxQB1-xE");
  });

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
