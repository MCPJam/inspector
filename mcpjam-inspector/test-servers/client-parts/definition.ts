/**
 * One deterministic MCP server that exercises every part of a client page, as
 * a stored mock definition. A workspace that saves it (`create_mock_server`)
 * gets it served by MCPJam at `/api/web/mock-mcp/<mockId>`, which is how
 * hosted Jamroom reaches it; `server.ts` serves the same definition locally.
 *
 * Each part is declared where MCPJam reads it, and each call a test needs to
 * see leaves a receipt in the `received` records, which `list_received`
 * lists by part:
 *
 * - global entry point: `open_board`, `_meta["openai/ui"].entrypoints` global
 * - quick action: on that entry point, calling the app-only `add_card`
 * - thread entry point: `open_panel`, opened beside the conversation
 * - App settings: the `openai/settings` capability; the value is the record
 * - mention resource: the `openai/mentions` capability and `search_mentions`,
 *   which finds the `notes://` resource
 * - form question: `pick_priority`, whose saved answer asks a form with a
 *   choice field and echoes the reply it received
 * - gated write: `send_report`, a write a client asks the user to approve
 * - App-provided tool: `show_tally`, whose App registers `read_tally`
 *
 * Every App button calls the app-only `record_app_click`, so a click inside
 * an App is a receipt too.
 */
import type {
  JsonObject,
  MockDefinition,
  MockToolState,
} from "@mcpjam/sdk/mocks";
import { APP_IDS, appHtml, appTitle, appUri } from "./apps.js";

/** The parts `list_received` reports, one receipt per call the server answered. */
export const RECEIPT_PARTS = [
  "global-entry",
  "thread-entry",
  "quick-action",
  "mention-search",
  "gated-write",
  "app-tool-host",
  "app-click",
] as const;
export type ReceiptPart = (typeof RECEIPT_PARTS)[number];

export const SETTINGS_CAPABILITY = {
  readTool: "read_settings",
  updateTool: "update_settings",
};
export const MENTIONS_CAPABILITY = { searchTool: "search_mentions" };
export const MENTION_RESOURCE_URI = "notes://client-parts/kickoff";
const DENSITIES = ["comfortable", "compact"];

export const QUICK_ACTION = {
  title: "Add card",
  icons: [
    {
      src: `data:image/svg+xml,${encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path d="M8 3v10M3 8h10" stroke="currentColor"/></svg>',
      )}`,
      mimeType: "image/svg+xml",
    },
  ],
  target: {
    type: "tool",
    name: "add_card",
    arguments: { title: "Quick card" },
  },
};

/** An input schema that takes exactly `properties`, every one required. */
function input(properties: JsonObject = {}): JsonObject {
  const required = Object.keys(properties);
  return {
    type: "object",
    properties,
    ...(required.length > 0 && { required }),
    additionalProperties: false,
  };
}

const READ_ONLY = { readOnlyHint: true };
const WRITE = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
};

/**
 * A `state` that keeps one `received` record per call, tagged with `part`.
 * Opening an App, searching mentions and recording a click stay read-only, as
 * the MCP Apps and mention rules ask: a receipt is the fixture's log of what it
 * received, and nothing a user sees changes.
 */
function receipt(
  part: ReceiptPart,
  result: JsonObject,
  fields: JsonObject = {},
): MockToolState {
  return {
    op: "create",
    collection: "received",
    value: { part, ...fields },
    result,
  };
}

const MODEL_AND_APP = { visibility: ["model", "app"] };
const APP_ONLY = { ui: { visibility: ["app"] } };

const SETTINGS_DOCUMENT_SCHEMA: JsonObject = {
  type: "object",
  properties: {
    density: {
      type: "string",
      title: "Card density",
      description: "How much room each card on the board takes.",
      enum: DENSITIES,
    },
  },
  required: ["density"],
  additionalProperties: false,
};

const MENTION_ITEM: JsonObject = {
  type: "resource",
  resourceUri: MENTION_RESOURCE_URI,
  title: "Kickoff notes",
  subtitle: "Client parts board",
};

export const CLIENT_PARTS_DEFINITION: MockDefinition = {
  serverInfo: {
    name: "client-parts",
    title: "Client parts fixture",
    version: "1.0.0",
  },
  // OpenAI's extensions read `extensions` on 2026-07-28 and either key on
  // earlier revisions; declaring both names the same tools, as its SDK does.
  capabilities: {
    extensions: {
      "openai/settings": SETTINGS_CAPABILITY,
      "openai/mentions": MENTIONS_CAPABILITY,
    },
    experimental: {
      "openai/settings": SETTINGS_CAPABILITY,
      "openai/mentions": MENTIONS_CAPABILITY,
    },
  },
  seed: { settings: { board: { density: "comfortable" } } },
  tools: {
    open_board: {
      title: appTitle("board"),
      description:
        "Opens the client parts board. The user can also open it from the Apps sidebar.",
      inputSchema: input(),
      annotations: READ_ONLY,
      _meta: {
        ui: { resourceUri: appUri("board"), ...MODEL_AND_APP },
        "openai/ui": {
          entrypoints: [{ type: "global", quickAction: QUICK_ACTION }],
        },
      },
      state: receipt("global-entry", { opened: appTitle("board") }),
    },
    add_card: {
      title: "Add card",
      description:
        "Adds a card to the client parts board. The board's quick action calls it.",
      inputSchema: input({ title: { type: "string", minLength: 1 } }),
      annotations: WRITE,
      _meta: APP_ONLY,
      state: receipt(
        "quick-action",
        { added: "{{input.title}}" },
        { title: "{{input.title}}" },
      ),
    },
    open_panel: {
      title: appTitle("panel"),
      description:
        "Opens the client parts panel. The user can also open it beside the conversation.",
      inputSchema: input(),
      annotations: READ_ONLY,
      _meta: {
        ui: { resourceUri: appUri("panel"), ...MODEL_AND_APP },
        "openai/ui": { entrypoints: [{ type: "thread" }] },
      },
      state: receipt("thread-entry", { opened: appTitle("panel") }),
    },
    show_tally: {
      title: appTitle("tally"),
      description:
        "Shows the tally App. The App offers its own tool, read_tally, which reads how many times its button was pressed.",
      inputSchema: input(),
      annotations: READ_ONLY,
      _meta: { ui: { resourceUri: appUri("tally"), ...MODEL_AND_APP } },
      state: receipt("app-tool-host", { opened: appTitle("tally") }),
    },
    record_app_click: {
      description:
        "Records a press of an App's button. The fixture's Apps call it through the host.",
      inputSchema: input({ app: { type: "string", enum: [...APP_IDS] } }),
      annotations: READ_ONLY,
      _meta: APP_ONLY,
      state: receipt(
        "app-click",
        { recorded: "{{input.app}}" },
        { app: "{{input.app}}" },
      ),
    },
    read_settings: {
      title: "Board settings",
      description: "Reads the client parts board's settings.",
      inputSchema: input(),
      outputSchema: {
        type: "object",
        properties: {
          schema: { type: "object" },
          values: { type: "object" },
          layout: { type: "array" },
        },
        required: ["schema", "values"],
      },
      annotations: READ_ONLY,
      _meta: APP_ONLY,
      state: {
        op: "get",
        collection: "settings",
        key: "board",
        result: {
          schema: SETTINGS_DOCUMENT_SCHEMA,
          layout: [
            {
              kind: "group",
              title: "Board",
              items: [{ kind: "property", property: "density" }],
            },
          ],
          values: { density: "{{record.density}}" },
        },
      },
    },
    update_settings: {
      title: "Change board settings",
      description: "Changes the client parts board's settings.",
      inputSchema: input({
        set: {
          ...input({ density: { type: "string", enum: DENSITIES } }),
          minProperties: 1,
        },
      }),
      outputSchema: {
        type: "object",
        properties: { values: { type: "object" } },
        required: ["values"],
      },
      annotations: { ...WRITE, idempotentHint: true },
      _meta: APP_ONLY,
      state: {
        op: "patch",
        collection: "settings",
        key: "board",
        set: { density: "{{input.set.density}}" },
        result: { values: { density: "{{record.density}}" } },
      },
    },
    search_mentions: {
      title: "Search client parts notes",
      description: "Finds notes the user can @-mention in the composer.",
      inputSchema: input({ query: { type: "string" } }),
      annotations: READ_ONLY,
      // The per-tool marker as well as the capability, as OpenAI's SDK declares it.
      _meta: { ...APP_ONLY, "openai/extensions": { "mentions/search": {} } },
      state: receipt(
        "mention-search",
        { items: [MENTION_ITEM] },
        { query: "{{input.query}}" },
      ),
    },
    pick_priority: {
      title: "Pick a priority",
      description:
        "Asks the user, with a form, which priority the next card gets, and returns the answer.",
      inputSchema: input(),
      annotations: READ_ONLY,
      answer: {
        from: "saved",
        cases: [
          {
            steps: [
              {
                kind: "ask",
                id: "priority",
                message: "Which priority should the next card get?",
                requestedSchema: {
                  type: "object",
                  properties: {
                    priority: {
                      type: "string",
                      title: "Priority",
                      enum: ["low", "medium", "high"],
                    },
                  },
                  required: ["priority"],
                },
              },
            ],
            result: {
              content: [
                {
                  type: "text",
                  text: "The form came back {{steps.priority.action}} with {{steps.priority.content}}.",
                },
              ],
              structuredContent: {
                action: "{{steps.priority.action}}",
                content: "{{steps.priority.content}}",
              },
            },
          },
        ],
      },
    },
    send_report: {
      title: "Send report",
      description:
        "Sends the board's report to the team. A client should ask the user to approve each send.",
      inputSchema: input({
        summary: {
          type: "string",
          minLength: 1,
          description: "One line on what the report says.",
        },
      }),
      annotations: { ...WRITE, openWorldHint: true },
      state: receipt(
        "gated-write",
        { sent: true, summary: "{{input.summary}}" },
        { summary: "{{input.summary}}" },
      ),
    },
    list_received: {
      title: "What the server received",
      description:
        "Lists the calls this server received for one client part. For tests; a client never needs it.",
      inputSchema: input({
        part: { type: "string", enum: [...RECEIPT_PARTS] },
      }),
      annotations: READ_ONLY,
      _meta: APP_ONLY,
      state: {
        op: "list",
        collection: "received",
        where: { part: "{{input.part}}" },
        limit: 200,
      },
    },
  },
  resources: {
    ...Object.fromEntries(
      APP_IDS.map((app) => [
        appUri(app),
        { name: `${app}.html`, title: appTitle(app), text: appHtml(app) },
      ]),
    ),
    [MENTION_RESOURCE_URI]: {
      name: "kickoff",
      title: "Kickoff notes",
      description: "Notes from the client parts board's kickoff.",
      mimeType: "text/markdown",
      text: "# Kickoff notes\n\n- The board ships on Friday.\n- Cards move from To do to Done.\n- The panel shows one card at a time.\n",
    },
  },
};
