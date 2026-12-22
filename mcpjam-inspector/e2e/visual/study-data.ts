// A guest opening a ChatGPT-style study link (`/user-testing/<slug>/<token>`)
// with one server and three tasks, layered on the guest fixture in app-data.ts.
import { FIXED_TIME } from "./app-data";
import type { AppFixture } from "./app-network";
import { memberFixture, server, weatherTool } from "./product-data";
import { weatherTurn } from "./turn-data";

// The study belongs to its owner's project, not to the guest's own workspace,
// so the two ids differ as they do in production.
const STUDY_PROJECT_ID = "ffffffffffffffffffffffffffffffff";
const SCENARIO_ID = "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
const MODEL_ID = "openai/gpt-5-mini";
export const STUDY_PATH =
  "/user-testing/weekend-trip-planning/stk_visualWeekendTrip0001";

const tasks = [
  {
    id: "task-weather",
    title: "Check the weather in a city you're visiting",
    hint: "Any city works.",
  },
  { id: "task-pack", title: "Ask what to pack for a weekend there" },
  {
    id: "task-compare",
    title: "Compare the weather in two cities",
    hint: "For example, Lisbon and Porto.",
  },
];

const bootstrap = {
  projectId: STUDY_PROJECT_ID,
  scenarioId: SCENARIO_ID,
  name: "Weekend trip planning",
  description: "Plan a weekend away with a weather app in ChatGPT.",
  hostStyle: "chatgpt",
  mode: "anyone_with_link",
  allowGuestAccess: true,
  viewerIsProjectMember: false,
  systemPrompt:
    "You help people plan short trips. Use the weather tool for forecasts.",
  modelId: MODEL_ID,
  temperature: 0.7,
  requireToolApproval: false,
  servers: [
    {
      serverId: server._id,
      serverName: server.name,
      useOAuth: false,
      serverUrl: server.url,
      clientId: null,
      oauthScopes: null,
    },
  ],
  chatUi: {
    surfaces: {
      tasks: { items: tasks },
      perTurnFeedback: { enabled: false },
    },
  },
};

// The guest's own workspace already has its default client, as it does once
// `projectClients:ensureProjectClient` has run for that guest. With none, the
// composer keeps "Preparing a client…": the fake never lists a created one.
const guestDefaultClient = {
  hostId: "visual-client",
  name: "Default client",
  hostConfigId: "visual-client-config",
  modelId: MODEL_ID,
  hostStyle: "mcpjam",
  serverCount: 0,
  ownerScope: "project",
};

export const studyFixture: Partial<AppFixture> = {
  signedIn: false,
  queries: {
    "hosts:listHosts": [guestDefaultClient],
    "elicitations:listPendingElicitations": [],
  },
  // After a turn that called a tool, the Playground looks for an earlier
  // similar prompt; null is "none found".
  actions: { "chatSessionPromote:findSimilarPlaygroundPrompt": null },
  streams: { "/api/web/chat-v2": weatherTurn },
  // After each turn the Playground refreshes the thread's history row. A
  // guest's study conversation is not in their own history.
  statuses: { "/api/web/chat-history/detail": 404 },
  responses: {
    "/api/web/chat-history/detail": {
      ok: false,
      code: "NOT_FOUND",
      message: "Chat session not found",
    },
    "/api/web/scenarios/redeem": {
      scenarioId: SCENARIO_ID,
      accessVersion: 1,
      bootstrap,
    },
    "/api/web/servers/validate":
      memberFixture.responses["/api/web/servers/validate"],
    "/api/web/tools/list-multi": {
      results: { [server._id]: { tools: [weatherTool] } },
    },
    "/api/mcp/models": {
      ok: true,
      catalog_observed_at: FIXED_TIME,
      data: [
        {
          id: MODEL_ID,
          name: "GPT-5 Mini",
          guestAllowed: true,
          context_length: 400000,
          supported_parameters: ["tools", "tool_choice", "max_tokens"],
        },
      ],
    },
  },
};
