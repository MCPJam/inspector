/**
 * The local fixture, reached by the MCP SDK's client over HTTP and read with
 * the functions MCPJam reads each client part with.
 */
import { randomUUID } from "node:crypto";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import type {
  ElicitRequest,
  ElicitResult,
  Tool,
} from "@modelcontextprotocol/client";
import { pluginExtensionStyleDefaults } from "@mcpjam/sdk/host-config/internal";
import { getToolVisibility } from "@mcpjam/sdk/widget-runtime";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  pluginEntrypointDiagnostics,
  pluginEntrypointKinds,
  pluginEntrypointPlan,
  pluginQuickAction,
} from "../../../shared/plugin-activation.js";
import { entrypointIssues } from "../../../shared/plugin-entry-checks.js";
import {
  parsePluginMentionItems,
  pluginMentionSearchTool,
  pluginMentionsCapability,
} from "../../../shared/plugin-mentions.js";
import {
  parsePluginSettingsDocument,
  parsePluginSettingsSet,
  parsePluginSettingsUpdate,
  pluginSettingsCapability,
} from "../../../shared/plugin-settings.js";
import { APP_IDS, appUri } from "../apps.js";
import {
  MENTION_RESOURCE_URI,
  MENTIONS_CAPABILITY,
  QUICK_ACTION,
  SETTINGS_CAPABILITY,
  type ReceiptPart,
} from "../definition.js";
import { startClientPartsServer, type ClientPartsServer } from "../server.js";

/** ChatGPT lists and opens every entry point; Claude hides or refuses some. */
const ENTRY_RULES = ["chatgpt", "claude"].map(
  (hostStyle) => pluginExtensionStyleDefaults({ hostStyle }).behavior,
);

const receivedSchema = z.object({
  records: z.array(z.record(z.string(), z.unknown())),
});
const appMetaSchema = z.object({ ui: z.object({ resourceUri: z.string() }) });

let server: ClientPartsServer;
const clients: Client[] = [];

beforeEach(async () => {
  server = await startClientPartsServer();
});

afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
  await server.close();
});

/**
 * A client that negotiates as MCPJam does, landing on 2026-07-28, or one that
 * speaks only 2025-11-25. It answers each form with `reply`.
 */
async function connect(options: { legacy?: true; reply?: ElicitResult } = {}) {
  const asked: ElicitRequest["params"][] = [];
  const client = new Client(
    { name: "client-parts-test", version: "1.0.0" },
    {
      capabilities: { elicitation: { form: {} } },
      ...(options.legacy
        ? { supportedProtocolVersions: ["2025-11-25"] }
        : { versionNegotiation: { mode: "auto" } }),
    },
  );
  client.setRequestHandler("elicitation/create", async (request) => {
    asked.push(request.params);
    return options.reply ?? { action: "decline" };
  });
  await client.connect(new StreamableHTTPClientTransport(new URL(server.url)));
  clients.push(client);
  const { tools } = await client.listTools();
  const tool = (name: string): Tool => {
    const found = tools.find((candidate) => candidate.name === name);
    if (!found) throw new Error(`The fixture lists no tool named ${name}.`);
    return found;
  };
  return { client, asked, tools, tool };
}

async function received(client: Client, part: ReceiptPart) {
  const result = await client.callTool({
    name: "list_received",
    arguments: { part },
  });
  return receivedSchema.parse(result.structuredContent).records;
}

describe("the client-parts fixture over HTTP", () => {
  it("declares both entry points and the quick action as MCPJam lists them", async () => {
    const { client, tools, tool } = await connect();
    expect(client.getNegotiatedProtocolVersion()).toBe("2026-07-28");
    expect(pluginEntrypointDiagnostics(tools, "client-parts")).toEqual([]);
    expect(
      tools.flatMap((entry) =>
        pluginEntrypointKinds(entry).map((kind) => [entry.name, kind]),
      ),
    ).toEqual([
      ["open_board", "global"],
      ["open_panel", "thread"],
    ]);
    expect(pluginQuickAction(tool("open_board"))).toEqual(QUICK_ACTION);
    for (const rules of ENTRY_RULES) {
      expect(entrypointIssues(tool("open_board"), rules)).toEqual({});
      expect(entrypointIssues(tool("open_panel"), rules)).toEqual({});
    }
    // The model sees only what it may call; the rest is for Apps and the client.
    expect(
      tools
        .filter((entry) => getToolVisibility(entry._meta).includes("model"))
        .map((entry) => entry.name),
    ).toEqual([
      "open_board",
      "open_panel",
      "show_tally",
      "pick_priority",
      "send_report",
    ]);
  });

  it("serves each App as static HTML with a heading and one button", async () => {
    const { client, tools } = await connect();
    for (const app of APP_IDS) {
      const uri = appUri(app);
      expect(
        tools.filter(
          (tool) =>
            appMetaSchema.safeParse(tool._meta).data?.ui.resourceUri === uri,
        ),
      ).toHaveLength(1);
      const { contents } = await client.readResource({ uri });
      expect(contents).toHaveLength(1);
      const [content] = contents;
      expect(content.mimeType).toBe("text/html;profile=mcp-app");
      const html = "text" in content ? content.text : "";
      expect(html).toMatch(/<h1>Client parts \w+<\/h1>/);
      expect(html.match(/<button\b/g)).toHaveLength(1);
      expect(html).not.toMatch(/https?:|fetch\(|XMLHttpRequest|WebSocket/);
      expect(html.includes('name: "read_tally"')).toBe(app === "tally");
    }
  });

  it("records each entry point and the quick action when a client opens them", async () => {
    const { client, tool } = await connect();
    const opens: [ReceiptPart, ReturnType<typeof pluginEntrypointPlan>][] = [
      [
        "global-entry",
        pluginEntrypointPlan(tool("open_board"), { kind: "global" }),
      ],
      [
        "thread-entry",
        pluginEntrypointPlan(tool("open_panel"), {
          kind: "thread",
          threadId: "thread-1",
        }),
      ],
      [
        "quick-action",
        pluginEntrypointPlan(tool("open_board"), {
          kind: "quick-action",
          requestId: randomUUID(),
        }),
      ],
    ];
    for (const [part, plan] of opens) {
      expect(await received(client, part)).toEqual([]);
      expect((await client.callTool(plan.params)).isError).toBeFalsy();
      expect(await received(client, part)).toHaveLength(1);
    }
    expect(await received(client, "quick-action")).toEqual([
      { part: "quick-action", title: "Quick card" },
    ]);
  });

  it("records the tally App's host call and a click inside an App", async () => {
    const { client } = await connect();
    await client.callTool({ name: "show_tally", arguments: {} });
    await client.callTool({
      name: "record_app_click",
      arguments: { app: "tally" },
    });
    expect(await received(client, "app-tool-host")).toEqual([
      { part: "app-tool-host" },
    ]);
    expect(await received(client, "app-click")).toEqual([
      { part: "app-click", app: "tally" },
    ]);
  });

  it("reads and saves App settings through the openai/settings tools", async () => {
    const { client } = await connect();
    const capability = pluginSettingsCapability(
      client.getServerCapabilities(),
      "mrtr",
    );
    expect(capability).toEqual(SETTINGS_CAPABILITY);
    const read = async () =>
      parsePluginSettingsDocument(
        (
          await client.callTool({
            name: SETTINGS_CAPABILITY.readTool,
            arguments: {},
          })
        ).structuredContent,
      );
    const { fields, values } = await read();
    expect(fields.map((field) => field.name)).toEqual(["density"]);
    expect(values).toEqual({ density: "comfortable" });
    const updated = await client.callTool({
      name: SETTINGS_CAPABILITY.updateTool,
      arguments: parsePluginSettingsSet(fields, {
        set: { density: "compact" },
      }),
    });
    expect(
      parsePluginSettingsUpdate(fields, updated.structuredContent),
    ).toEqual({ density: "compact" });
    expect((await read()).values).toEqual({ density: "compact" });
  });

  it("finds the mention resource for the composer and records each search", async () => {
    const { client, tools } = await connect();
    const serverCapabilities = client.getServerCapabilities();
    expect(pluginMentionsCapability(serverCapabilities, "mrtr")).toEqual(
      MENTIONS_CAPABILITY,
    );
    const search = pluginMentionSearchTool(
      { tools, serverCapabilities, transport: "mrtr" },
      "client-parts",
    );
    expect(search.diagnostics).toEqual([]);
    expect(search.tool?.name).toBe(MENTIONS_CAPABILITY.searchTool);
    const items = parsePluginMentionItems(
      await client.callTool({
        name: MENTIONS_CAPABILITY.searchTool,
        arguments: { query: "kick" },
      }),
    );
    expect(items).toEqual([
      expect.objectContaining({
        type: "resource",
        resourceUri: MENTION_RESOURCE_URI,
        title: "Kickoff notes",
      }),
    ]);
    expect((await client.listResources()).resources).toContainEqual(
      expect.objectContaining({ uri: MENTION_RESOURCE_URI }),
    );
    expect(
      (await client.readResource({ uri: MENTION_RESOURCE_URI })).contents,
    ).toEqual([
      expect.objectContaining({
        mimeType: "text/markdown",
        text: expect.stringContaining("The board ships on Friday."),
      }),
    ]);
    expect(await received(client, "mention-search")).toEqual([
      { part: "mention-search", query: "kick" },
    ]);
  });

  it("asks its form question with a choice field and echoes the reply", async () => {
    const accepting = await connect({
      reply: { action: "accept", content: { priority: "high" } },
    });
    const accepted = await accepting.client.callTool({
      name: "pick_priority",
      arguments: {},
    });
    expect(accepting.asked).toEqual([
      expect.objectContaining({
        mode: "form",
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
      }),
    ]);
    expect(accepted.structuredContent).toEqual({
      action: "accept",
      content: { priority: "high" },
    });
    const declining = await connect();
    const declined = await declining.client.callTool({
      name: "pick_priority",
      arguments: {},
    });
    expect(declined.structuredContent).toEqual({
      action: "decline",
      content: {},
    });
  });

  it("counts the gated write once per call that runs", async () => {
    const { client, tool } = await connect();
    expect(tool("send_report").annotations).toMatchObject({
      readOnlyHint: false,
    });
    expect(await received(client, "gated-write")).toEqual([]);
    await client.callTool({
      name: "send_report",
      arguments: { summary: "Weekly" },
    });
    expect(await received(client, "gated-write")).toEqual([
      { part: "gated-write", summary: "Weekly" },
    ]);
  });

  // A mock keeps no session, so it can ask a form only over 2026-07-28.
  it("on 2025-11-25 keeps its capabilities but can't ask its form question", async () => {
    const { client, asked } = await connect({
      legacy: true,
      reply: { action: "accept", content: { priority: "low" } },
    });
    expect(client.getNegotiatedProtocolVersion()).toBe("2025-11-25");
    const capabilities = client.getServerCapabilities();
    expect(pluginSettingsCapability(capabilities, "legacy")).toEqual(
      SETTINGS_CAPABILITY,
    );
    expect(pluginMentionsCapability(capabilities, "legacy")).toEqual(
      MENTIONS_CAPABILITY,
    );
    const result = await client.callTool({
      name: "pick_priority",
      arguments: {},
    });
    expect(result.isError).toBe(true);
    expect(result.content).toEqual([
      expect.objectContaining({ text: expect.stringContaining("2026-07-28") }),
    ]);
    expect(asked).toEqual([]);
  });
});
