// Stdio MCP server for the local eval engine's tests: one read-only tool.
import { McpServer } from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";

const server = new McpServer(
  { name: "notes", version: "1.0.0" },
  { capabilities: { tools: {} } },
);
server.registerTool(
  "read_note",
  {
    description: "Read a note by id.",
    inputSchema: z.object({ id: z.string() }),
    annotations: { readOnlyHint: true },
  },
  async ({ id }) => ({ content: [{ type: "text", text: `note ${id}: buy milk` }] }),
);
await server.connect(new StdioServerTransport());
