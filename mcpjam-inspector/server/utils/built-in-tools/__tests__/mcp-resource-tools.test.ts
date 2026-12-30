import { describe, expect, it, vi } from "vitest";
import type { MCPClientManager } from "@mcpjam/sdk";
import {
  builtInMcpResourceToolNames,
  createMcpResourceTools,
  mcpResourceToolsEnabledFor,
  resolveMcpResourceServers,
} from "../mcp-resource-tools";
import {
  isTruncatedForModel,
  MCP_RESOURCE_TOOL_NAMES,
} from "@/shared/mcp-resource-tools";
import type { ChatOrigin } from "../../chat-origin";

function makeManager(overrides: Partial<Record<keyof MCPClientManager, unknown>> = {}) {
  return {
    hasServer: vi.fn().mockReturnValue(true),
    getServerCapabilities: vi.fn().mockReturnValue({ resources: {} }),
    listResources: vi.fn().mockResolvedValue({ resources: [] }),
    listResourceTemplates: vi.fn().mockResolvedValue({ resourceTemplates: [] }),
    readResource: vi.fn().mockResolvedValue({ contents: [] }),
    ...overrides,
  } as unknown as MCPClientManager;
}

describe("mcpResourceToolsEnabledFor", () => {
  it("enables only Playground, User Testing, Swarms and Evals", () => {
    const origins: ChatOrigin[] = [
      "playground",
      "eval",
      "scenario",
      "swarm",
      "api",
      "event",
      "mcpjam_agent",
      "readiness",
    ];
    expect(origins.filter(mcpResourceToolsEnabledFor).sort()).toEqual([
      "eval",
      "playground",
      "scenario",
      "swarm",
    ]);
  });
});

describe("builtInMcpResourceToolNames", () => {
  it("names MCPJam's own tools and leaves out a server's tool of the same name", () => {
    expect(
      builtInMcpResourceToolNames({
        get_order: { _serverId: "srv-1" },
        list_mcp_resources: { _serverId: "srv-1" },
        read_mcp_resource: { _toolOrigin: "builtin" },
      }),
    ).toEqual(["read_mcp_resource"]);
    expect(builtInMcpResourceToolNames({})).toEqual([]);
  });
});

describe("resolveMcpResourceServers", () => {
  it("disambiguates duplicate labels with server ids and multi-account connections with account labels", () => {
    const manager = makeManager();
    const entries = resolveMcpResourceServers({
      manager,
      serverIds: ["srv-1", "srv-2", "srv-multi", "srv-down"],
      labels: {
        "srv-1": "Docs",
        "srv-2": "Docs",
        "srv-multi": "GitHub",
        "srv-down": "Down",
      },
      groups: {
        "srv-multi": [
          {
            serverId: "srv-multi",
            connectionId: "conn-work",
            key: "srv-multi::work",
            label: "Work",
          },
          {
            serverId: "srv-multi",
            connectionId: "conn-personal",
            key: "srv-multi::personal",
            label: "Personal",
          },
        ],
      },
      unavailable: ["srv-down"],
    });

    expect(entries).toEqual([
      { name: "Docs (srv-1)", connectionKey: "srv-1" },
      { name: "Docs (srv-2)", connectionKey: "srv-2" },
      { name: "GitHub (Personal)", connectionKey: "srv-multi::personal" },
      { name: "GitHub (Work)", connectionKey: "srv-multi::work" },
    ]);
  });
});

describe("createMcpResourceTools", () => {
  it("returns empty toolset when there are no servers", () => {
    const manager = makeManager();
    expect(createMcpResourceTools({ manager, servers: [] })).toEqual({});
  });

  it("tags all three tools with _toolOrigin='builtin' and no _serverId", () => {
    const manager = makeManager();
    const tools = createMcpResourceTools({
      manager,
      servers: [{ name: "Docs", connectionKey: "docs-id" }],
    });
    expect(Object.keys(tools).sort()).toEqual([...MCP_RESOURCE_TOOL_NAMES].sort());
    for (const name of MCP_RESOURCE_TOOL_NAMES) {
      const entry = tools[name] as Record<string, unknown>;
      expect(entry._toolOrigin).toBe("builtin");
      expect("_serverId" in entry).toBe(false);
      expect(entry.needsApproval).toBe(false);
    }
  });

  it("filters ui:// entries from list_mcp_resources and list_mcp_resource_templates, while allowing ui:// reads", async () => {
    const manager = makeManager({
      listResources: vi.fn().mockResolvedValue({
        resources: [
          { uri: "ui://widget/chart.html", name: "Chart UI" },
          { uri: "file:///docs/guide.md", name: "Guide" },
        ],
      }),
      listResourceTemplates: vi.fn().mockResolvedValue({
        resourceTemplates: [
          { uriTemplate: "UI://widget/{id}", name: "Widget Template" },
          { uriTemplate: "file:///docs/{slug}.md", name: "Doc Template" },
        ],
      }),
      readResource: vi.fn().mockResolvedValue({
        contents: [
          {
            uri: "ui://widget/chart.html",
            mimeType: "text/html",
            text: "<div>chart</div>",
          },
        ],
      }),
    });

    const tools = createMcpResourceTools({
      manager,
      servers: [{ name: "Docs", connectionKey: "docs-id" }],
    });

    const listResult = await tools.list_mcp_resources!.execute!(
      {},
      {} as never,
    );
    expect(listResult).toEqual({
      resources: [
        { server: "Docs", uri: "file:///docs/guide.md", name: "Guide" },
      ],
    });

    const templatesResult = await tools.list_mcp_resource_templates!.execute!(
      {},
      {} as never,
    );
    expect(templatesResult).toEqual({
      resourceTemplates: [
        {
          server: "Docs",
          uriTemplate: "file:///docs/{slug}.md",
          name: "Doc Template",
        },
      ],
    });

    const readResult = await tools.read_mcp_resource!.execute!(
      { server: "Docs", uri: "ui://widget/chart.html" },
      {} as never,
    );
    expect(readResult).toEqual({
      server: "Docs",
      uri: "ui://widget/chart.html",
      contents: [
        {
          uri: "ui://widget/chart.html",
          mimeType: "text/html",
          text: "<div>chart</div>",
        },
      ],
    });
  });

  it("lists all servers sorted by server name when server is omitted and collects errors from failing servers", async () => {
    const manager = makeManager({
      listResources: vi.fn(async (serverId: string) => {
        if (serverId === "id-b") {
          throw new Error("connection reset");
        }
        return {
          resources: [{ uri: `file:///${serverId}.txt`, name: serverId }],
        };
      }),
    });

    const tools = createMcpResourceTools({
      manager,
      servers: [
        { name: "Zeta", connectionKey: "id-z" },
        { name: "Beta", connectionKey: "id-b" },
        { name: "Alpha", connectionKey: "id-a" },
      ],
    });

    const result = await tools.list_mcp_resources!.execute!({}, {} as never);
    expect(result).toEqual({
      resources: [
        { server: "Alpha", uri: "file:///id-a.txt", name: "id-a" },
        { server: "Zeta", uri: "file:///id-z.txt", name: "id-z" },
      ],
      errors: [{ server: "Beta", error: "connection reset" }],
    });
  });

  it("skips servers without resources capability on list and returns { error } on read without sending a request", async () => {
    const listResources = vi.fn().mockResolvedValue({
      resources: [{ uri: "file:///ok.md", name: "ok" }],
    });
    const readResource = vi.fn();
    const manager = makeManager({
      getServerCapabilities: vi.fn((serverId: string) =>
        serverId === "capable" ? { resources: {} } : { tools: {} },
      ),
      listResources,
      readResource,
    });

    const tools = createMcpResourceTools({
      manager,
      servers: [
        { name: "Capable", connectionKey: "capable" },
        { name: "ToolsOnly", connectionKey: "tools-only" },
      ],
    });

    const listResult = await tools.list_mcp_resources!.execute!(
      {},
      {} as never,
    );
    expect(listResult).toEqual({
      resources: [{ server: "Capable", uri: "file:///ok.md", name: "ok" }],
    });
    expect(listResources).toHaveBeenCalledTimes(1);
    expect(listResources).toHaveBeenCalledWith("capable", undefined, undefined);

    const readResult = await tools.read_mcp_resource!.execute!(
      { server: "ToolsOnly", uri: "file:///secret.md" },
      {} as never,
    );
    expect(readResult).toEqual({
      error: "MCP server 'ToolsOnly' does not declare the resources capability.",
    });
    expect(readResource).not.toHaveBeenCalled();
  });

  it("returns { error } for unknown server names and read failures (including input-required)", async () => {
    const manager = makeManager({
      readResource: vi
        .fn()
        .mockRejectedValue(
          new Error("Server requested user input for resources/read"),
        ),
    });
    const tools = createMcpResourceTools({
      manager,
      servers: [{ name: "Docs", connectionKey: "docs-id" }],
    });

    expect(
      await tools.list_mcp_resources!.execute!(
        { server: "Missing" as never },
        {} as never,
      ),
    ).toEqual({ error: "Unknown MCP server 'Missing'." });

    expect(
      await tools.read_mcp_resource!.execute!(
        { server: "Missing" as never, uri: "file:///a.md" },
        {} as never,
      ),
    ).toEqual({ error: "Unknown MCP server 'Missing'." });

    expect(
      await tools.read_mcp_resource!.execute!(
        { server: "Docs", uri: "file:///needs-input.md" },
        {} as never,
      ),
    ).toEqual({
      error: "Server requested user input for resources/read",
    });
  });

  it("truncates long resource read results in the middle at 24,000 chars", async () => {
    const manager = makeManager({
      readResource: vi.fn().mockResolvedValue({
        contents: [
          {
            uri: "file:///huge.txt",
            mimeType: "text/plain",
            text: "A".repeat(15_000) + "M".repeat(5_000) + "Z".repeat(15_000),
          },
        ],
      }),
    });
    const tools = createMcpResourceTools({
      manager,
      servers: [{ name: "Docs", connectionKey: "docs-id" }],
    });

    const result = await tools.read_mcp_resource!.execute!(
      { server: "Docs", uri: "file:///huge.txt" },
      {} as never,
    );
    expect(isTruncatedForModel(result)).toBe(true);
    if (isTruncatedForModel(result)) {
      expect(result.totalChars).toBeGreaterThan(35_000);
      expect(result.preview).toContain("chars truncated…");
    }
  });

  it("rethrows hosted MRTR suspend signals so the turn can pause and resume", async () => {
    const suspendSignal = Object.assign(new Error("MRTR suspended"), {
      code: "MRTR_SUSPENDED",
      continuationId: "cont-1",
    });
    const manager = makeManager({
      readResource: vi.fn(async () => {
        throw suspendSignal;
      }),
    });
    const tools = createMcpResourceTools({
      manager,
      servers: [{ name: "Docs", connectionKey: "docs-id" }],
    });

    await expect(
      tools.read_mcp_resource!.execute!(
        { server: "Docs", uri: "file:///needs-input.md" },
        {} as never,
      ),
    ).rejects.toBe(suspendSignal);
  });

  it("offers only the operations the client's setting allows", () => {
    const build = (policy: Partial<Record<"list" | "templates" | "read", true>>) =>
      Object.keys(
        createMcpResourceTools({
          manager: makeManager({}),
          servers: [{ name: "Docs", connectionKey: "docs-id" }],
          policy: {
            list: false,
            templates: false,
            read: false,
            omitUiFromLists: true,
            ...policy,
          },
        }),
      );
    expect(build({})).toEqual([]);
    expect(build({ read: true })).toEqual(["read_mcp_resource"]);
    expect(build({ list: true, templates: true })).toEqual([
      "list_mcp_resources",
      "list_mcp_resource_templates",
    ]);
  });

  it("lists ui:// entries when the client's setting shows them", async () => {
    const tools = createMcpResourceTools({
      manager: makeManager({
        listResources: vi.fn().mockResolvedValue({
          resources: [{ uri: "ui://widget/a.html", name: "a" }],
        }),
        listResourceTemplates: vi.fn().mockResolvedValue({
          resourceTemplates: [{ uriTemplate: "ui://widget/{id}", name: "t" }],
        }),
      }),
      servers: [{ name: "Docs", connectionKey: "docs-id" }],
      policy: {
        list: true,
        templates: true,
        read: true,
        omitUiFromLists: false,
      },
    });
    expect(
      await tools.list_mcp_resources!.execute!({}, {} as never),
    ).toMatchObject({ resources: [{ uri: "ui://widget/a.html" }] });
    expect(
      await tools.list_mcp_resource_templates!.execute!({}, {} as never),
    ).toMatchObject({
      resourceTemplates: [{ uriTemplate: "ui://widget/{id}" }],
    });
  });
});
