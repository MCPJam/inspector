import { readFile } from "node:fs/promises";
import { serve } from "@hono/node-server";
import {
  buildMock,
  MCP_APP_MIME_TYPE,
  NO_REAL_SERVER,
} from "@mcpjam/sdk/mocks";
import type { MockDefinition } from "@mcpjam/sdk/mocks";
import { Hono } from "hono";
import { cors } from "hono/cors";

const resourceUri = "ui://hello-world/app.html";
const appHtml = await readFile(new URL("./dist/index.html", import.meta.url), "utf8");

const definition: MockDefinition = {
  serverInfo: { name: "hello-world-ui", version: "1.0.0" },
  tools: {
    hello_world: {
      title: "Hello World",
      description: "Returns a greeting and opens the Hello World UI.",
      inputSchema: { type: "object", properties: {} },
      _meta: { ui: { resourceUri } },
      answer: {
        from: "saved",
        cases: [
          {
            result: {
              content: [{ type: "text", text: "Hello, world!" }],
            },
          },
        ],
      },
    },
  },
  resources: {
    [resourceUri]: {
      name: "Hello World",
      title: "Hello World",
      mimeType: MCP_APP_MIME_TYPE,
      text: appHtml,
    },
  },
};

const handler = buildMock(definition, NO_REAL_SERVER);
const app = new Hono();

app.get("/", (context) => context.html(appHtml));
app.use("/mcp", cors());
app.all("/mcp", (context) => handler.fetch(context.req.raw));

const port = Number(process.env.PORT ?? 3001);

serve({ fetch: app.fetch, hostname: "127.0.0.1", port });
