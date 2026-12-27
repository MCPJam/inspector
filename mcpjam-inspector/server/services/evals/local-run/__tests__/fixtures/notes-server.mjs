// Stdio MCP server for the local eval engine's tests: a read-only tool, and
// one that asks the user before it acts.
import { McpServer, inputRequired } from "@modelcontextprotocol/server";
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
server.registerTool(
  "buy_milk",
  { description: "Buy milk, once the user confirms." },
  async ({ mcpReq }) => {
    if (!mcpReq.inputResponses) {
      return inputRequired({
        inputRequests: {
          confirm: inputRequired.elicit({
            message: "Buy milk?",
            requestedSchema: {
              type: "object",
              properties: { confirm: { type: "boolean" } },
              required: ["confirm"],
            },
          }),
        },
      });
    }
    const answer = mcpReq.inputResponses.confirm;
    return { content: [{ type: "text", text: `answer: ${JSON.stringify(answer)}` }] };
  },
);
await server.connect(new StdioServerTransport());
