import { emptyHostConfigInputV2 } from "@mcpjam/sdk/host-config/templates";
import { FIXED_TIME } from "../visual/app-data";
import type { AppFixture } from "../visual/app-network";
import { memberFixture, server, weatherTool } from "../visual/product-data";
import { weatherTurn } from "../visual/turn-data";

export const LOCAL = "http://127.0.0.1:6289";
export const HOSTED = "http://127.0.0.1:6290";
export const COMPOSER = "Try a prompt that could call your tools...";

const MODEL_ID = "anthropic/claude-haiku-4.5";
const client = {
  hostId: "visualclient0000000000001",
  name: "Default client",
  hostConfigId: "visualconfig0000000000001",
  modelId: MODEL_ID,
  hostStyle: "mcpjam",
  serverCount: 1,
  ownerScope: "project",
  createdAt: FIXED_TIME,
  updatedAt: FIXED_TIME,
};

/** A signed-in member whose Playground has one connected server, Weather. */
export function playgroundFixture(serverIds = [server._id]): AppFixture {
  return {
    ...memberFixture,
    queries: {
      ...memberFixture.queries,
      "elicitations:listPendingElicitations": [],
      "hosts:listHosts": [client],
      "hosts:getHost": {
        hostId: client.hostId,
        name: client.name,
        config: {
          id: client.hostConfigId,
          schemaVersion: 2,
          ...emptyHostConfigInputV2({
            modelId: MODEL_ID,
            systemPrompt: "You are a helpful assistant with access to MCP tools.",
            serverIds,
          }),
        },
      },
    },
    storage: {
      "mcpjam-auto-connect-servers": "true",
      "mcpjam:conformance-spotlight:status": "dismissed",
    },
    actions: { "chatSessionPromote:findSimilarPlaygroundPrompt": null },
    streams: { "/api/web/chat-v2": weatherTurn },
    statuses: { "/api/web/chat-history/detail": 404 },
    responses: {
      ...memberFixture.responses,
      "/api/web/chat-history/detail": {
        ok: false,
        code: "NOT_FOUND",
        message: "Chat session not found",
      },
    },
  };
}

const connected = {
  success: true,
  status: "connected",
  initInfo: {
    serverInfo: { name: "Weather", version: "1.0.0" },
    protocolVersion: "2025-06-18",
    capabilities: { tools: {} },
  },
};

/** The same workspace for the local app, whose server calls go to `/api/mcp`. */
export function localPlaygroundFixture(): AppFixture {
  const fixture = playgroundFixture();
  return {
    ...fixture,
    queries: { ...fixture.queries, "hosts:getLocalBrowserSettings": null },
    streams: { "/api/mcp/chat-v2": weatherTurn },
    responses: {
      ...fixture.responses,
      "/api/mcp/events/subscriptions": { subscriptions: [] },
      "/api/mcp/servers": { success: true, servers: [] },
      "/api/mcp/servers/reconnect": connected,
      "/api/mcp/servers/init-info/Weather": { success: true, initInfo: connected.initInfo },
      "/api/mcp/tools/list": { tools: [weatherTool] },
      "/api/mcp/tools/list-multi": { results: { Weather: { tools: [weatherTool] } } },
      "/api/mcp/prompts/list-multi": { results: { Weather: { prompts: [] } } },
    },
  };
}
