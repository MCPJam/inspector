import { describe, expect, it, vi } from "vitest";
import type { MCPClientManager } from "@mcpjam/sdk";
import {
  MCP_RESOURCE_TOOL_NAMES,
  MODEL_OUTPUT_CAP,
} from "@/shared/mcp-resource-tools";
import type {
  ServerToolSnapshot,
  ServerToolSnapshotServer,
} from "../../../utils/export-helpers";
import { addResourcesForGeneration } from "../generation-resources";

vi.mock("../../../utils/logger.js", () => ({ logger: { warn: vi.fn() } }));

const REFUNDS = { uri: "harbor://policies/refunds", name: "refunds" };
const CARD = { uri: "ui://harbor/card", name: "card" };
const ORDER = { uriTemplate: "harbor://orders/{orderId}", name: "order" };

function setUp(
  options: {
    servers?: Partial<ServerToolSnapshotServer>[];
    config?: Record<string, unknown>;
    resources?: object[] | Error;
    templates?: object[];
  } = {},
) {
  const {
    servers = [{}],
    config = {},
    resources = [REFUNDS, CARD],
    templates = [ORDER],
  } = options;
  const manager = {
    listResources: vi.fn(async (serverId: string) => {
      if (resources instanceof Error && serverId === "srv-0") throw resources;
      return { resources: resources instanceof Error ? [REFUNDS] : resources };
    }),
    listResourceTemplates: vi.fn(async () => ({
      resourceTemplates: templates,
    })),
    readResource: vi.fn(),
  };
  const snapshot: ServerToolSnapshot = {
    version: 2,
    capturedAt: 0,
    servers: servers.map((server, index) => ({
      serverId: `srv-${index}`,
      tools: [],
      initialize: { capabilities: { resources: {} } },
      ...server,
    })),
  };
  const loadClientConfig = vi.fn(async () => config);
  return {
    manager,
    snapshot,
    loadClientConfig,
    add: (source?: "generate" | "import") =>
      addResourcesForGeneration(
        snapshot,
        manager as unknown as MCPClientManager,
        loadClientConfig,
        source,
      ),
  };
}

const toolNames = (snapshot: ServerToolSnapshot) =>
  snapshot.builtInTools?.map((tool) => tool.name);

describe("addResourcesForGeneration", () => {
  it("adds names and URIs, never contents, with the tools that read them", async () => {
    const { add, manager } = setUp({
      resources: [
        { ...REFUNDS, title: "Refund policy", size: 9, _meta: { secret: 1 } },
        CARD,
      ],
    });
    const result = await add();
    expect(result.servers[0]!.resources).toEqual([
      { ...REFUNDS, name: "Refund policy" },
    ]);
    expect(result.servers[0]!.resourceTemplates).toEqual([ORDER]);
    expect(toolNames(result)).toEqual([...MCP_RESOURCE_TOOL_NAMES]);
    expect(manager.readResource).not.toHaveBeenCalled();
  });

  it("follows the client's switches", async () => {
    const modelResources = { list: true, read: true, omitUiFromLists: false };
    const { add, manager } = setUp({
      config: { mcpProfile: { modelResources } },
    });
    const result = await add();
    expect(result.servers[0]!.resources).toEqual([REFUNDS, CARD]);
    expect(toolNames(result)).toEqual([
      "list_mcp_resources",
      "read_mcp_resource",
    ]);
    expect(manager.listResourceTemplates).not.toHaveBeenCalled();
  });

  it("changes nothing for Generate when any server has a tool", async () => {
    const { add, snapshot, manager } = setUp({
      servers: [{}, { tools: [{ name: "echo" }] }],
    });
    expect(await add("generate")).toBe(snapshot);
    expect(manager.listResources).not.toHaveBeenCalled();
  });

  it("covers an import next to tools, but a server's own tool of the same name wins", async () => {
    const { add } = setUp({
      servers: [{}, { tools: [{ name: "list_mcp_resources" }] }],
    });
    expect(toolNames(await add("import"))).toEqual([
      "list_mcp_resource_templates",
      "read_mcp_resource",
    ]);
  });

  it("asks nothing of a client or a server when no server offers resources", async () => {
    const { add, snapshot, manager, loadClientConfig } = setUp({
      servers: [{ initialize: { capabilities: { tools: {} } } }],
    });
    expect(await add()).toBe(snapshot);
    expect(loadClientConfig).not.toHaveBeenCalled();
    expect(manager.listResources).not.toHaveBeenCalled();
  });

  it.each([
    ["the client is a harness", { config: { harness: "claude-code" } }],
    ["nothing is listed", { resources: [CARD], templates: [] }],
    [
      "the client has every switch off",
      { config: { mcpProfile: { modelResources: {} } } },
    ],
  ])("changes nothing when %s", async (_why, options) => {
    const { add, snapshot } = setUp(options);
    expect(await add()).toBe(snapshot);
  });

  it("changes nothing when the client cannot be loaded", async () => {
    const { add, snapshot, loadClientConfig } = setUp();
    loadClientConfig.mockRejectedValue(new Error("not found"));
    expect(await add()).toBe(snapshot);
  });

  it("keeps the other servers when one fails to list", async () => {
    const { add } = setUp({
      servers: [{}, {}],
      resources: new Error("boom"),
      templates: [],
    });
    const { servers } = await add();
    expect(servers.map((server) => server.resources)).toEqual([[], [REFUNDS]]);
  });

  it("shares one size limit between the servers", async () => {
    const { add } = setUp({
      servers: [{}, {}],
      resources: Array.from({ length: 1000 }, (_, i) => ({
        uri: `harbor://notes/${i}`,
        name: `note ${i}`,
        description: "x".repeat(100),
      })),
      templates: [],
    });
    const { servers } = await add();
    for (const { resources } of servers) {
      const size = JSON.stringify(resources).length;
      expect(size).toBeGreaterThan(MODEL_OUTPUT_CAP / 2 - 500);
      expect(size).toBeLessThan(MODEL_OUTPUT_CAP / 2 + 500);
    }
  });
});
