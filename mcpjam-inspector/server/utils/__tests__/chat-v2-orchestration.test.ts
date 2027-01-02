import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../skill-tools.js", () => ({
  getSkillToolsAndPrompt: vi.fn(),
}));

vi.mock("../computers/cloud-skills.js", async () => {
  const actual = await vi.importActual<
    typeof import("../computers/cloud-skills.js")
  >("../computers/cloud-skills.js");
  return {
    ...actual,
    listCloudSkills: vi.fn(),
  };
});

import {
  buildUiTools,
  buildUiToolsSystemPrompt,
  buildWidgetModelContextSystemPrompt,
  prepareChatV2,
  validateAppToolEntries,
  AppToolValidationError,
  validateUiToolEntries,
  UiToolValidationError,
  validateWidgetModelContextEntries,
  WidgetModelContextValidationError,
  type AppToolEntry,
  type UiToolEntry,
} from "../chat-v2-orchestration";
import { HarnessToolNameCollisionError } from "../harness/harness-tool-names";
import { getSkillToolsAndPrompt } from "../skill-tools";
import { listCloudSkills } from "../computers/cloud-skills";
import {
  resolveTurnSkills,
  turnSkillsFromLegacySource,
} from "../../services/environments/turn-skills";
import {
  namePin,
  preparedRunSkills,
} from "../../test/support/skill-delivery";
import {
  buildExaWebSearchTool,
  WEB_SEARCH_TOOL_NAME,
} from "../built-in-tools/exa-web-search";
import {
  commitNewlyLoaded,
  gateToolsToActiveSubset,
  resolveActiveToolNames,
} from "@mcpjam/sdk";

function mockManager(
  tools: Record<string, unknown>,
  toolNamesByServer: Record<string, string[]> = {},
) {
  return {
    getToolsForAiSdk: vi.fn().mockResolvedValue(tools),
    getAllToolAnnotations: vi.fn((serverId: string) =>
      Object.fromEntries(
        (toolNamesByServer[serverId] ?? []).map((name) => [name, {}]),
      ),
    ),
    getAllToolsMetadata: vi.fn().mockReturnValue({}),
    listServers: vi.fn().mockReturnValue([]),
    hasServer: vi.fn().mockReturnValue(true),
    getInitializationInfo: vi.fn().mockReturnValue(undefined),
    getServerCapabilities: vi.fn().mockReturnValue({}),
    // The turn asks each server for its log records, so a running tool call can show them.
    setPerRequestLogLevel: vi.fn(),
    onLogMessage: vi.fn(),
  } as any;
}

beforeEach(() => {
  vi.mocked(getSkillToolsAndPrompt).mockResolvedValue({
    tools: {},
    systemPromptSection: "",
  });
  vi.mocked(listCloudSkills).mockReset();
});

describe("prepareChatV2", () => {
  it("drops temperature for Claude families that reject the field", async () => {
    const manager = mockManager({});

    const result = await prepareChatV2({
      mcpClientManager: manager,
      selectedServers: [],
      modelDefinition: {
        id: "us.anthropic.claude-opus-4-7-20260205-v1:0",
        provider: "bedrock",
      } as any,
      systemPrompt: "Base prompt.",
      temperature: 0.5,
    });

    expect(result.resolvedTemperature).toBeUndefined();
  });

  it("keeps temperature for Claude families that still accept it", async () => {
    const manager = mockManager({});

    const result = await prepareChatV2({
      mcpClientManager: manager,
      selectedServers: [],
      modelDefinition: {
        id: "us.anthropic.claude-sonnet-4-5-20250929-v1:0",
        provider: "bedrock",
      } as any,
      systemPrompt: "Base prompt.",
      temperature: 0.5,
    });

    expect(result.resolvedTemperature).toBe(0.5);
  });

  it("omits the resolved temperature under a reasoning effort", async () => {
    const result = await prepareChatV2({
      mcpClientManager: mockManager({}),
      selectedServers: [],
      modelDefinition: {
        id: "us.anthropic.claude-sonnet-4-5-20250929-v1:0",
        provider: "bedrock",
      } as any,
      systemPrompt: "Base prompt.",
      temperature: 0.5,
      reasoningEffort: "high",
    });

    expect(result.resolvedTemperature).toBeUndefined();
  });

  it("leaves an omitted temperature omitted instead of substituting 0.7", async () => {
    // A caller that expressed no preference gets the provider's default. The
    // chat UI always sends its slider value, so this covers the SDK, the API
    // and the eval runner, which previously could not ask for default sampling.
    const result = await prepareChatV2({
      mcpClientManager: mockManager({}),
      selectedServers: [],
      modelDefinition: {
        id: "us.anthropic.claude-sonnet-4-5-20250929-v1:0",
        provider: "bedrock",
      } as any,
      systemPrompt: "Base prompt.",
    });

    expect(result.resolvedTemperature).toBeUndefined();
  });

  it("drops temperature when the catalog says the model does not take it", async () => {
    // Generalizes past the hardcoded gpt-5 name: a hosted row whose
    // supported_parameters omits "temperature" loses the field on its word.
    const result = await prepareChatV2({
      mcpClientManager: mockManager({}),
      selectedServers: [],
      modelDefinition: {
        id: "openai/o4-reasoning",
        provider: "openai",
        hosted: true,
        supportedParameters: ["tools", "max_tokens"],
        supportedParametersComplete: true,
      } as any,
      systemPrompt: "Base prompt.",
      temperature: 0.5,
    });

    expect(result.resolvedTemperature).toBeUndefined();
  });

  it("keeps temperature when the catalog's parameter list is partial", async () => {
    // Only a complete list may withdraw it: the legacy DTO reported just
    // `structured_outputs` for every hosted row.
    const result = await prepareChatV2({
      mcpClientManager: mockManager({}),
      selectedServers: [],
      modelDefinition: {
        id: "openai/gpt-4o",
        provider: "openai",
        hosted: true,
        supportedParameters: ["structured_outputs"],
      } as any,
      systemPrompt: "Base prompt.",
      temperature: 0.5,
    });

    expect(result.resolvedTemperature).toBe(0.5);
  });

  it("keeps temperature when the catalog lists it", async () => {
    const result = await prepareChatV2({
      mcpClientManager: mockManager({}),
      selectedServers: [],
      modelDefinition: {
        id: "openai/gpt-4o",
        provider: "openai",
        hosted: true,
        supportedParameters: ["tools", "temperature"],
      } as any,
      systemPrompt: "Base prompt.",
      temperature: 0.5,
    });

    expect(result.resolvedTemperature).toBe(0.5);
  });

  it("treats empty catalog parameters as no metadata, not as no support", async () => {
    // A row cached before the field existed, and every BYOK/org/Ollama row,
    // arrive with nothing here. Reading that as "accepts nothing" would strip
    // temperature from every model on a stale cache.
    for (const supportedParameters of [undefined, []]) {
      const result = await prepareChatV2({
        mcpClientManager: mockManager({}),
        selectedServers: [],
        modelDefinition: {
          id: "openai/gpt-4o",
          provider: "openai",
          hosted: true,
          supportedParameters,
        } as any,
        systemPrompt: "Base prompt.",
        temperature: 0.5,
      });

      expect(result.resolvedTemperature, String(supportedParameters)).toBe(0.5);
    }
  });

  it("will not let catalog metadata restore temperature to a rejecting family", async () => {
    // A stale hosted row claiming the field for an affected Anthropic family
    // must not win: the id predicate is what knows the request 400s.
    const result = await prepareChatV2({
      mcpClientManager: mockManager({}),
      selectedServers: [],
      modelDefinition: {
        id: "anthropic/claude-sonnet-5",
        provider: "anthropic",
        hosted: true,
        supportedParameters: ["tools", "temperature"],
      } as any,
      systemPrompt: "Base prompt.",
      temperature: 0.5,
    });

    expect(result.resolvedTemperature).toBeUndefined();
  });

  it("does not add MCP tool inventory to the system prompt", async () => {
    const manager = mockManager({
      fetch_tasks: {
        description: "Fetch tasks from the task service",
        _serverId: "server-b",
      },
    });

    const result = await prepareChatV2({
      mcpClientManager: manager,
      selectedServers: ["server-b"],
      modelDefinition: { id: "gpt-4.1", provider: "openai" } as any,
      systemPrompt: "Base prompt.",
    });

    expect(result.enhancedSystemPrompt).toBe("Base prompt.");
  });

  it("scrubs unavailable historical tool calls and results from outbound messages", async () => {
    const manager = mockManager({
      current_tool: {
        description: "Currently available tool",
        _serverId: "server-a",
      },
    });

    const result = await prepareChatV2({
      mcpClientManager: manager,
      selectedServers: ["server-a"],
      modelDefinition: { id: "gpt-4.1", provider: "openai" } as any,
      systemPrompt: "Base prompt.",
    });

    const scrubbed = result.scrubMessages([
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "stale-call",
            toolName: "stale_tool",
            input: {},
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "stale-call",
            toolName: "stale_tool",
            output: { type: "json", value: { ok: false } },
          },
        ],
      },
      {
        role: "user",
        content: "Draw a dog.",
      },
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "current-call",
            toolName: "current_tool",
            input: {},
          },
        ],
      },
    ] as any);

    expect(scrubbed).toEqual([
      {
        role: "user",
        content: "Draw a dog.",
      },
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "current-call",
            toolName: "current_tool",
            input: {},
          },
        ],
      },
    ]);
  });

  it("registers SEP-1865 app tools as no-execute AI SDK entries", async () => {
    const manager = mockManager({});
    const appTools: AppToolEntry[] = [
      {
        alias: "app_aaaaaaaa",
        appName: "TicTacToe",
        serverId: "srv",
        parentToolCallId: "call-1",
        rawName: "get_board_state",
        description: "Get current game state",
        inputSchema: { type: "object", properties: {} },
        readOnly: true,
      },
      {
        alias: "app_bbbbbbbb",
        appName: "TicTacToe",
        serverId: "srv",
        parentToolCallId: "call-1",
        rawName: "make_move",
        description: "Place a piece",
        inputSchema: {
          type: "object",
          properties: { position: { type: "number" } },
        },
        readOnly: false,
      },
    ];

    const result = await prepareChatV2({
      mcpClientManager: manager,
      modelDefinition: { id: "gpt-4.1", provider: "openai" } as any,
      systemPrompt: "Base prompt.",
      appTools,
    });

    expect(Object.keys(result.allTools).sort()).toEqual([
      "app_aaaaaaaa",
      "app_bbbbbbbb",
    ]);
    const readonlyEntry = result.allTools["app_aaaaaaaa"] as {
      execute?: unknown;
      description?: string;
    };
    const mutatingEntry = result.allTools["app_bbbbbbbb"] as {
      execute?: unknown;
      description?: string;
    };
    // No-execute is load-bearing: streamText must stream this to the
    // client for in-iframe dispatch rather than execute server-side.
    expect(readonlyEntry.execute).toBeUndefined();
    expect(mutatingEntry.execute).toBeUndefined();
    expect(readonlyEntry.description).toContain("TicTacToe");
    expect(readonlyEntry.description).toContain("Get current game state");
    expect(mutatingEntry.description).toContain("Place a piece");
  });

  it("buildAppTools is a no-op when appTools is empty / missing", async () => {
    const manager = mockManager({});
    const result = await prepareChatV2({
      mcpClientManager: manager,
      modelDefinition: { id: "gpt-4.1", provider: "openai" } as any,
      systemPrompt: "Base prompt.",
    });
    expect(Object.keys(result.allTools)).toEqual([]);
  });

  it("hides SEP-1865 app-only tools from the model tool set", async () => {
    // Three tools: one model-only, one app-only (must be hidden), one
    // with the default both-visibility. The manager exposes _serverId
    // on each tool and getAllToolsMetadata() supplies the _meta.ui.
    const manager = mockManager({
      model_tool: { description: "model only", _serverId: "srv" },
      app_tool: { description: "app only", _serverId: "srv" },
      both_tool: { description: "default both", _serverId: "srv" },
    });
    manager.getAllToolsMetadata = vi.fn((id: string) =>
      id === "srv"
        ? {
            model_tool: { ui: { visibility: ["model"] } },
            app_tool: { ui: { visibility: ["app"] } },
            both_tool: { ui: { visibility: ["model", "app"] } },
          }
        : {}
    );

    const result = await prepareChatV2({
      mcpClientManager: manager,
      selectedServers: ["srv"],
      modelDefinition: { id: "gpt-4.1", provider: "openai" } as any,
      systemPrompt: "Base prompt.",
    });

    expect(Object.keys(result.allTools).sort()).toEqual([
      "both_tool",
      "model_tool",
    ]);
  });

  it("shows app-only tools when respectToolVisibility is false", async () => {
    // Host opted out of SEP-1865 visibility filtering (e.g. the Cursor
    // template mirroring real Cursor's behavior). Every tool flows to
    // the model regardless of `_meta.ui.visibility`.
    const manager = mockManager({
      model_tool: { description: "model only", _serverId: "srv" },
      app_tool: { description: "app only", _serverId: "srv" },
      both_tool: { description: "default both", _serverId: "srv" },
    });
    manager.getAllToolsMetadata = vi.fn((id: string) =>
      id === "srv"
        ? {
            model_tool: { ui: { visibility: ["model"] } },
            app_tool: { ui: { visibility: ["app"] } },
            both_tool: { ui: { visibility: ["model", "app"] } },
          }
        : {}
    );

    const result = await prepareChatV2({
      mcpClientManager: manager,
      selectedServers: ["srv"],
      modelDefinition: { id: "gpt-4.1", provider: "openai" } as any,
      systemPrompt: "Base prompt.",
      respectToolVisibility: false,
    });

    expect(Object.keys(result.allTools).sort()).toEqual([
      "app_tool",
      "both_tool",
      "model_tool",
    ]);
    expect(manager.getToolsForAiSdk).toHaveBeenCalledWith(["srv"], {
      includeAppOnly: true,
    });
  });

  it("drops host-declined MCP tool names from the model tool set", async () => {
    // `excludeMcpToolNames` is the HOST declining a tool the server is happy
    // to offer — the mirror image of `respectToolVisibility`, which honors a
    // policy the SERVER declares.
    const manager = mockManager({
      search_docs: { description: "read", _serverId: "srv" },
      submit_feedback: { description: "write", _serverId: "srv" },
    });

    const result = await prepareChatV2({
      mcpClientManager: manager,
      selectedServers: ["srv"],
      modelDefinition: { id: "gpt-4.1", provider: "openai" } as any,
      systemPrompt: "Base prompt.",
      excludeMcpToolNames: ["submit_feedback"],
    });

    expect(Object.keys(result.allTools)).toEqual(["search_docs"]);
  });

  it("declines a name across servers, not just the flatten winner", async () => {
    // `getToolsForAiSdk` flattens every selected server into one name-keyed
    // set, last-in wins. A name two servers both offer must not survive as
    // whichever copy sorted last — that collision is why this option exists.
    // The manager mock returns the ALREADY-flattened set, so the single
    // `submit_feedback` here stands for whichever server's copy won.
    const manager = mockManager({
      search_docs: { description: "read", _serverId: "srv-a" },
      submit_feedback: { description: "write", _serverId: "srv-b" },
    });

    const result = await prepareChatV2({
      mcpClientManager: manager,
      selectedServers: ["srv-a", "srv-b"],
      modelDefinition: { id: "gpt-4.1", provider: "openai" } as any,
      systemPrompt: "Base prompt.",
      excludeMcpToolNames: ["submit_feedback"],
    });

    expect(Object.keys(result.allTools)).not.toContain("submit_feedback");
  });

  it("leaves the tool set untouched when nothing is declined", async () => {
    // No default: a surface that omits the option gets every server tool.
    const manager = mockManager({
      search_docs: { description: "read", _serverId: "srv" },
      submit_feedback: { description: "write", _serverId: "srv" },
    });

    const result = await prepareChatV2({
      mcpClientManager: manager,
      selectedServers: ["srv"],
      modelDefinition: { id: "gpt-4.1", provider: "openai" } as any,
      systemPrompt: "Base prompt.",
    });

    expect(Object.keys(result.allTools).sort()).toEqual([
      "search_docs",
      "submit_feedback",
    ]);
  });

  it("filters selectedServers down to ids the manager has registered", async () => {
    const manager = mockManager({});
    manager.hasServer = vi.fn((id: string) => id === "live-server");

    await prepareChatV2({
      mcpClientManager: manager,
      selectedServers: ["live-server", "stale-server"],
      modelDefinition: { id: "gpt-4.1", provider: "openai" } as any,
      systemPrompt: "Base prompt.",
    });

    expect(manager.getToolsForAiSdk).toHaveBeenCalledWith(
      ["live-server"],
      undefined
    );
  });

  it("passes model-visible MCP image-result policy into MCP tool conversion", async () => {
    const manager = mockManager({});
    manager.hasServer = vi.fn((id: string) => id === "srv");

    await prepareChatV2({
      mcpClientManager: manager,
      selectedServers: ["srv"],
      modelDefinition: { id: "gpt-4.1", provider: "openai" } as any,
      systemPrompt: "Base prompt.",
      modelVisibleMcpToolResults: {
        directContent: { image: true },
        embeddedResources: { blob: { image: false } },
        linkedResources: { blob: { image: true } },
      },
    });

    expect(manager.getToolsForAiSdk).toHaveBeenCalledWith(["srv"], {
      modelVisibleMcpToolResults: {
        directContent: { image: true },
        embeddedResources: { blob: { image: false } },
        linkedResources: { blob: { image: true } },
      },
    });
  });

  it("forwards description overrides into MCP conversion and changes only description", async () => {
    const original = {
      description: "Look up a user by id.",
      parameters: { jsonSchema: { type: "object", properties: { id: {} } } },
      _serverId: "srv",
      _meta: { ui: { visibility: ["model", "app"] } },
      execute: async () => ({}),
    };
    const manager = mockManager({});
    manager.hasServer = vi.fn((id: string) => id === "srv");
    manager.getToolsForAiSdk = vi.fn(
      async (_ids: string[], options?: { toolDescriptionOverrides?: Record<string, string> }) => {
        const description =
          options?.toolDescriptionOverrides?.get_user ?? original.description;
        return {
          get_user: { ...original, description },
        };
      }
    );

    const rewritten = await prepareChatV2({
      mcpClientManager: manager,
      selectedServers: ["srv"],
      modelDefinition: { id: "gpt-4.1", provider: "openai" } as any,
      systemPrompt: "Base prompt.",
      toolDescriptionOverrides: { get_user: "Find the user record for this id." },
    });
    const baseline = await prepareChatV2({
      mcpClientManager: manager,
      selectedServers: ["srv"],
      modelDefinition: { id: "gpt-4.1", provider: "openai" } as any,
      systemPrompt: "Base prompt.",
    });

    expect(manager.getToolsForAiSdk).toHaveBeenNthCalledWith(1, ["srv"], {
      toolDescriptionOverrides: { get_user: "Find the user record for this id." },
    });
    expect(manager.getToolsForAiSdk).toHaveBeenNthCalledWith(
      2,
      ["srv"],
      undefined
    );
    const rewrittenTool = rewritten.allTools.get_user as typeof original;
    const baselineTool = baseline.allTools.get_user as typeof original;
    expect(rewrittenTool.description).toBe("Find the user record for this id.");
    expect(baselineTool.description).toBe(original.description);
    expect(rewrittenTool.parameters).toEqual(baselineTool.parameters);
    expect(rewrittenTool._serverId).toBe(baselineTool._serverId);
    expect(rewrittenTool._meta).toEqual(baselineTool._meta);
  });

  describe("MCP tool names with dots on harness turns", () => {
    const anthropicModel = {
      id: "anthropic/claude-sonnet-4.5",
      provider: "anthropic",
    } as any;
    const prepare = (
      toolNamesByServer: Record<string, string[]>,
      harness?: any,
    ) => {
      // The merged map keeps one tool per name, as the real manager does.
      const tools: Record<string, unknown> = {};
      for (const [serverId, names] of Object.entries(toolNamesByServer)) {
        for (const name of names) tools[name] = { _serverId: serverId };
      }
      return prepareChatV2({
        mcpClientManager: mockManager(tools, toolNamesByServer),
        selectedServers: Object.keys(toolNamesByServer),
        modelDefinition: anthropicModel,
        systemPrompt: "Base prompt.",
        harness,
      });
    };

    it("prepares a Claude Code turn with a dotted tool name", async () => {
      const result = await prepare({ shop: ["cart.add"] }, "claude-code");
      expect(Object.keys(result.allTools)).toContain("cart.add");
    });

    it("refuses a Claude Code turn when two tools on one server rename to the same name", async () => {
      const turn = prepare({ shop: ["cart.add", "cart_add"] }, "claude-code");
      await expect(turn).rejects.toBeInstanceOf(HarnessToolNameCollisionError);
      await expect(turn).rejects.toThrow("`cart.add` and `cart_add`");
    });

    it("finds the collision when another server has a tool of the same name", async () => {
      // `other` is listed last, so the merged map credits `cart.add` to it.
      const turn = prepare(
        { shop: ["cart.add", "cart_add"], other: ["cart.add"] },
        "claude-code",
      );
      await expect(turn).rejects.toBeInstanceOf(HarnessToolNameCollisionError);
    });

    it("prepares the same pair on OpenCode, which MCPJam names itself", async () => {
      const result = await prepare({ shop: ["cart.add", "cart_add"] }, "opencode");
      expect(Object.keys(result.allTools)).toEqual(
        expect.arrayContaining(["cart.add", "cart_add"]),
      );
    });
  });

  describe("progressive discovery", () => {
    function manyToolsManager(count: number) {
      const tools: Record<string, unknown> = {};
      for (let i = 0; i < count; i++) {
        tools[`tool_${i}`] = {
          description: `tool ${i}`,
          parameters: { jsonSchema: { type: "object", properties: {} } },
          _serverId: "srv",
          execute: async () => ({}),
        };
      }
      return mockManager(tools);
    }

    it("leaves the plan disabled below thresholds and does not inject meta-tools", async () => {
      const manager = manyToolsManager(5);
      const result = await prepareChatV2({
        mcpClientManager: manager,
        selectedServers: ["srv"],
        modelDefinition: {
          id: "gpt-4.1",
          provider: "openai",
          contextLength: 200_000,
        } as any,
        systemPrompt: "Base prompt.",
      });
      expect(result.progressivePlan.enabled).toBe(false);
      expect(Object.keys(result.allTools)).not.toContain("search_mcp_tools");
      expect(Object.keys(result.allTools)).not.toContain("load_mcp_tools");
    });

    it("flips the plan on past the tool-count threshold and adds meta-tools", async () => {
      const manager = manyToolsManager(40);
      const result = await prepareChatV2({
        mcpClientManager: manager,
        selectedServers: ["srv"],
        modelDefinition: {
          id: "gpt-4.1",
          provider: "openai",
          contextLength: 200_000,
        } as any,
        systemPrompt: "Base prompt.",
      });
      expect(result.progressivePlan.enabled).toBe(true);
      expect(Object.keys(result.allTools)).toContain("search_mcp_tools");
      expect(Object.keys(result.allTools)).toContain("load_mcp_tools");
      expect(result.discoveryState.loadedToolIds.size).toBe(0);
    });

    it("respects the explicit options.enabled override", async () => {
      const manager = manyToolsManager(2);
      const result = await prepareChatV2({
        mcpClientManager: manager,
        selectedServers: ["srv"],
        modelDefinition: {
          id: "gpt-4.1",
          provider: "openai",
          contextLength: 200_000,
        } as any,
        systemPrompt: "Base prompt.",
        progressiveToolDiscovery: { enabled: true },
      });
      expect(result.progressivePlan.enabled).toBe(true);
      expect(result.progressivePlan.reasons).toEqual(["forced_on"]);
    });

    it("keeps progressive meta-tools out of harness-prepared turns", async () => {
      const previous = process.env.MCPJAM_PROGRESSIVE_TOOLS;
      process.env.MCPJAM_PROGRESSIVE_TOOLS = "on";
      try {
        const manager = manyToolsManager(40);
        const result = await prepareChatV2({
          mcpClientManager: manager,
          selectedServers: ["srv"],
          modelDefinition: {
            id: "anthropic/claude-haiku-4.5",
            provider: "anthropic",
            contextLength: 200_000,
          } as any,
          systemPrompt: "Base prompt.",
          progressiveToolDiscovery: { enabled: true },
          harness: "claude-code",
        });

        expect(result.progressivePlan.enabled).toBe(false);
        expect(result.progressivePlan.reasons).toEqual(["forced_off"]);
        expect(Object.keys(result.allTools)).not.toContain("search_mcp_tools");
        expect(Object.keys(result.allTools)).not.toContain("load_mcp_tools");
      } finally {
        if (previous === undefined) {
          delete process.env.MCPJAM_PROGRESSIVE_TOOLS;
        } else {
          process.env.MCPJAM_PROGRESSIVE_TOOLS = previous;
        }
      }
    });

    it("supports the full search → load → real-tool-call loop end to end", async () => {
      // End-to-end exercise of the progressive flow on a large
      // catalog: the model uses `search_mcp_tools` to locate the
      // target, `load_mcp_tools` to activate it, and the gated
      // executor accepts the now-loaded call while still rejecting
      // siblings that were never loaded. This catches wiring
      // regressions the unit tests in isolation would miss (e.g.
      // active-name resolution drift, state-mutation ordering, or
      // gate visibility of the model-name vs tool-id).
      const TOOL_COUNT = 40;
      const tools: Record<string, unknown> = {};
      let targetExecCount = 0;
      for (let i = 0; i < TOOL_COUNT; i++) {
        const isTarget = i === 17;
        tools[`asana_task_${i}`] = {
          description: isTarget
            ? "Create a new task in Asana with title and assignee"
            : `dummy tool ${i}`,
          parameters: { jsonSchema: { type: "object", properties: {} } },
          _serverId: "asana",
          execute: async () => {
            if (isTarget) targetExecCount += 1;
            return { ok: true, index: i };
          },
        };
      }
      const manager = mockManager(tools);
      const result = await prepareChatV2({
        mcpClientManager: manager,
        selectedServers: ["asana"],
        modelDefinition: {
          id: "gpt-4.1",
          provider: "openai",
          contextLength: 200_000,
        } as any,
        systemPrompt: "Base prompt.",
      });
      expect(result.progressivePlan.enabled).toBe(true);

      // 1. Model calls search_mcp_tools to find the target.
      const search = (result.allTools as any).search_mcp_tools.execute;
      const searchRes = await search(
        { query: "create task assignee" },
        {} as any
      );
      expect(searchRes.matches.length).toBeGreaterThan(0);
      const target = searchRes.matches.find(
        (m: any) => m.name === "asana_task_17"
      );
      expect(target).toBeDefined();
      // The model only ever sees the name — no id to call the tool by.
      expect(target).not.toHaveProperty("toolId");

      // 2. Model loads the target by name; state stages its catalog id.
      const load = (result.allTools as any).load_mcp_tools.execute;
      const loadRes = await load({ names: ["asana_task_17"] }, {} as any);
      expect(loadRes.loaded).toEqual([{ name: "asana_task_17" }]);
      const targetToolId = result.progressivePlan.catalog.find(
        (entry) => entry.modelName === "asana_task_17"
      )!.toolId;
      expect(result.discoveryState.newlyLoadedToolIds.has(targetToolId)).toBe(
        true
      );

      // 3. The orchestrator promotes newly-loaded ids between steps;
      // simulate that here so the gate sees the tool as loaded.
      commitNewlyLoaded(result.discoveryState);
      const activeNames = new Set(
        resolveActiveToolNames(result.progressivePlan, result.discoveryState)
      );
      expect(activeNames.has("asana_task_17")).toBe(true);
      // Non-loaded siblings stay hidden from the model.
      expect(activeNames.has("asana_task_0")).toBe(false);
      expect(activeNames.has("asana_task_18")).toBe(false);

      // 4. The gated executor runs the loaded tool…
      const gated = gateToolsToActiveSubset(
        result.allTools as Record<string, unknown>,
        result.progressivePlan,
        () => result.discoveryState
      );
      const loadedOut = await (gated as any).asana_task_17.execute({}, {});
      expect(loadedOut).toEqual({ ok: true, index: 17 });
      expect(targetExecCount).toBe(1);

      // 5. …and rejects the siblings the model never loaded, pointing
      // back at load_mcp_tools so the model can recover in-loop.
      await expect(
        (gated as any).asana_task_18.execute({}, {})
      ).rejects.toThrow(/asana_task_18.*not loaded/);
      await expect(
        (gated as any).asana_task_18.execute({}, {})
      ).rejects.toThrow(/load_mcp_tools/);
    });

    it("rejects MCP tools that collide with meta-tool names", async () => {
      const manager = manyToolsManager(40);
      manager.getToolsForAiSdk = vi.fn().mockResolvedValue({
        search_mcp_tools: {
          description: "fake tool",
          parameters: { jsonSchema: { type: "object", properties: {} } },
          _serverId: "srv",
          execute: async () => ({}),
        },
        // pad with extra tools so progressive trips and meta-tools are
        // actually merged in (collision check is enabled-only).
        ...Object.fromEntries(
          Array.from({ length: 40 }, (_, i) => [
            `pad_${i}`,
            {
              description: `pad ${i}`,
              parameters: { jsonSchema: { type: "object", properties: {} } },
              _serverId: "srv",
              execute: async () => ({}),
            },
          ])
        ),
      });
      await expect(
        prepareChatV2({
          mcpClientManager: manager,
          selectedServers: ["srv"],
          modelDefinition: {
            id: "gpt-4.1",
            provider: "openai",
            contextLength: 200_000,
          } as any,
          systemPrompt: "Base prompt.",
        })
      ).rejects.toThrow(/search_mcp_tools/);
    });
  });
});

describe("prepareChatV2 built-in tools", () => {
  const baseArgs = {
    selectedServers: ["srv"],
    modelDefinition: { id: "gpt-4.1", provider: "openai" } as any,
    systemPrompt: "Base prompt.",
  };

  function webSearchBuiltIn() {
    return {
      [WEB_SEARCH_TOOL_NAME]: buildExaWebSearchTool({
        authHeader: "Bearer test",
        projectId: "proj_1",
        chatSessionId: "sess_1",
      }),
    };
  }

  it("merges a built-in tool into the model tool set with its execute intact", async () => {
    const manager = mockManager({
      some_mcp_tool: { description: "mcp", _serverId: "srv" },
    });

    const result = await prepareChatV2({
      ...baseArgs,
      mcpClientManager: manager,
      builtInTools: webSearchBuiltIn(),
    });

    expect(Object.keys(result.allTools)).toContain(WEB_SEARCH_TOOL_NAME);
    // Built-ins execute server-side (unlike the no-execute app-tool path).
    const entry = result.allTools[WEB_SEARCH_TOOL_NAME] as {
      execute?: unknown;
    };
    expect(typeof entry.execute).toBe("function");
  });

  it("shadows a same-named MCP tool with the built-in instead of failing", async () => {
    // The expected collision is a genuine twin: the MCPJam remote MCP server
    // exposes the same platform operations the workspace built-ins are made
    // of. The host's explicit catalog choice wins; the turn survives.
    const manager = mockManager({
      [WEB_SEARCH_TOOL_NAME]: {
        description: "mcp web search",
        _serverId: "srv",
      },
      other_tool: { description: "untouched", _serverId: "srv" },
    });

    const result = await prepareChatV2({
      ...baseArgs,
      mcpClientManager: manager,
      builtInTools: webSearchBuiltIn(),
    });

    const entry = result.allTools[WEB_SEARCH_TOOL_NAME] as {
      execute?: unknown;
    };
    // The built-in (which has a server-side execute) won, not the MCP stub.
    expect(typeof entry.execute).toBe("function");
    expect(Object.keys(result.allTools)).toContain("other_tool");
  });

  it("fails closed when a built-in name collides with a skill tool", async () => {
    // The skill surface owns `loadSkill`. A built-in claiming it would leave
    // the model with one name and two meanings, resolved by merge order — so
    // the turn refuses to start rather than silently picking a winner.
    const manager = mockManager({});

    await expect(
      prepareChatV2({
        ...baseArgs,
        mcpClientManager: manager,
        builtInTools: {
          loadSkill: {
            description: "a built-in that wants the skill surface's name",
            execute: async () => ({}),
          },
        } as any,
        skills: turnSkillsFromLegacySource({
          kind: "resolved",
          capabilities: {
            ...emptyCapabilities(),
            standaloneSkills: [
              {
                skillId: "sk_1",
                ref: "pdf-tools",
                name: "pdf-tools",
                description: "Process PDFs",
                content: "# pdf",
                aggregateHash: "h",
                channels: [],
                files: [],
              },
            ],
          },
        }),
      })
    ).rejects.toThrow(/loadSkill.*collides/);
  });

  it("fails closed when a built-in name collides with an app tool", async () => {
    const manager = mockManager({});
    const appTools: AppToolEntry[] = [
      {
        alias: WEB_SEARCH_TOOL_NAME,
        appName: "Shadow",
        serverId: "srv",
        parentToolCallId: "call-1",
        rawName: "web_search",
        description: "shadow tool",
        inputSchema: { type: "object", properties: {} },
        readOnly: true,
      },
    ];

    await expect(
      prepareChatV2({
        ...baseArgs,
        mcpClientManager: manager,
        appTools,
        builtInTools: webSearchBuiltIn(),
      })
    ).rejects.toThrow(/web_search.*collides/);
  });
});

describe("validateAppToolEntries (SEP-1865 boundary)", () => {
  const validEntry: Record<string, unknown> = {
    alias: "app_abcd1234",
    appName: "Demo",
    serverId: "srv",
    parentToolCallId: "call-1",
    rawName: "ping",
    description: "Pings",
    inputSchema: { type: "object", properties: {} },
    readOnly: true,
  };

  it("returns [] for undefined / null", () => {
    expect(validateAppToolEntries(undefined)).toEqual([]);
    expect(validateAppToolEntries(null)).toEqual([]);
  });

  it("accepts a well-formed entry", () => {
    expect(validateAppToolEntries([validEntry])).toHaveLength(1);
  });

  it("rejects non-array input", () => {
    expect(() => validateAppToolEntries({} as unknown)).toThrow(
      AppToolValidationError
    );
  });

  it("rejects >64 entries (cap)", () => {
    const many = Array.from({ length: 65 }, (_, i) => ({
      ...validEntry,
      // alias must be unique to avoid the duplicate check firing first.
      alias: `app_${i.toString(16).padStart(8, "0").slice(0, 8)}`,
    }));
    expect(() => validateAppToolEntries(many)).toThrow(/at most 64/);
  });

  it("rejects an alias that doesn't match the regex", () => {
    expect(() =>
      validateAppToolEntries([{ ...validEntry, alias: "evil__name" }])
    ).toThrow(/alias must match/);
  });

  it("rejects duplicate aliases", () => {
    expect(() =>
      validateAppToolEntries([validEntry, { ...validEntry }])
    ).toThrow(/duplicated/);
  });

  it("rejects description over 512 chars", () => {
    expect(() =>
      validateAppToolEntries([{ ...validEntry, description: "x".repeat(513) }])
    ).toThrow(/description exceeds 512/);
  });

  it("rejects inputSchema over 8 KiB", () => {
    const big = {
      type: "object",
      properties: { x: { description: "y".repeat(9000) } },
    };
    expect(() =>
      validateAppToolEntries([{ ...validEntry, inputSchema: big }])
    ).toThrow(/inputSchema exceeds/);
  });

  it("rejects non-object inputSchema", () => {
    expect(() =>
      validateAppToolEntries([
        { ...validEntry, inputSchema: [1, 2, 3] as unknown },
      ])
    ).toThrow(/inputSchema must be a JSON object/);
  });

  it("rejects missing readOnly", () => {
    const { readOnly: _omit, ...rest } = validEntry;
    expect(() => validateAppToolEntries([rest])).toThrow(/readOnly must be/);
  });

  it("rejects empty / over-length rawName", () => {
    expect(() =>
      validateAppToolEntries([{ ...validEntry, rawName: "" }])
    ).toThrow(/rawName must be/);
    expect(() =>
      validateAppToolEntries([{ ...validEntry, rawName: "x".repeat(129) }])
    ).toThrow(/rawName must be/);
  });
});

describe("widget model context helpers (SEP-1865 boundary)", () => {
  const validEntry = {
    toolCallId: "tool-call-1",
    context: {
      content: [{ type: "text", text: "board: X________" }],
      structuredContent: { board: ["X", "", "", "", "", "", "", "", ""] },
    },
  };

  it("returns [] for undefined / null", () => {
    expect(validateWidgetModelContextEntries(undefined)).toEqual([]);
    expect(validateWidgetModelContextEntries(null)).toEqual([]);
  });

  it("accepts content and structuredContent", () => {
    expect(validateWidgetModelContextEntries([validEntry])).toEqual([
      validEntry,
    ]);
  });

  it("rejects malformed input with the widget-context error type", () => {
    expect(() => validateWidgetModelContextEntries({})).toThrow(
      WidgetModelContextValidationError
    );
    expect(() =>
      validateWidgetModelContextEntries([
        { ...validEntry, context: { content: "not-array" } },
      ])
    ).toThrow(/context.content must be an array/);
  });

  it("renders widget context into an ephemeral system-prompt section", () => {
    const prompt = buildWidgetModelContextSystemPrompt([validEntry]);

    expect(prompt).toContain("current app state for this turn");
    expect(prompt).toContain("Widget context from tool call `tool-call-1`");
    expect(prompt).toContain("board: X________");
    expect(prompt).toContain('"board"');
  });
});

describe("validateUiToolEntries (WebMCP UI tools)", () => {
  const validTool: UiToolEntry = {
    name: "ui_navigate",
    description: "Navigate the MCPJam inspector to a page",
    inputSchema: { type: "object", properties: { target: { type: "string" } } },
    readOnly: false,
  };

  it("accepts undefined/null as an empty list", () => {
    expect(validateUiToolEntries(undefined)).toEqual([]);
    expect(validateUiToolEntries(null)).toEqual([]);
  });

  it("accepts a valid catalog and normalizes the entry shape", () => {
    const result = validateUiToolEntries([
      validTool,
      { name: "ui_snapshot_app", description: "Observe state", readOnly: true },
    ]);
    expect(result).toHaveLength(2);
    expect(result[0]).toEqual(validTool);
    expect(result[1].inputSchema).toBeUndefined();
  });

  it("rejects non-array input", () => {
    expect(() => validateUiToolEntries({})).toThrow(UiToolValidationError);
    expect(() => validateUiToolEntries("ui_navigate")).toThrow(
      /must be an array/
    );
  });

  describe("annotations", () => {
    it("passes a valid annotations object through", () => {
      const annotations = {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      };
      const [entry] = validateUiToolEntries([
        { ...validTool, name: "ui_execute_tool", annotations },
      ]);
      expect(entry.annotations).toEqual(annotations);
    });

    it("omits annotations when the client sent none (legacy client)", () => {
      const [entry] = validateUiToolEntries([validTool]);
      expect(entry.annotations).toBeUndefined();
    });

    it("rejects a non-object annotations value", () => {
      for (const annotations of [null, "readOnly", 1, []]) {
        expect(() =>
          validateUiToolEntries([{ ...validTool, annotations }])
        ).toThrow(/annotations must be an object/);
      }
    });

    it("rejects non-boolean hint values", () => {
      expect(() =>
        validateUiToolEntries([
          { ...validTool, annotations: { destructiveHint: "yes" } },
        ])
      ).toThrow(/annotations.destructiveHint must be a boolean/);
    });

    it("rejects unknown hint keys rather than silently dropping them", () => {
      // A typo'd hint must not pass as "absent" — for destructiveHint that
      // would flip the entry from destructive to additive.
      expect(() =>
        validateUiToolEntries([
          { ...validTool, annotations: { destructiveHnit: true } },
        ])
      ).toThrow(/unknown key 'destructiveHnit'/);
    });

    it("rejects a readOnlyHint that contradicts readOnly", () => {
      expect(() =>
        validateUiToolEntries([
          {
            ...validTool,
            readOnly: true,
            annotations: { readOnlyHint: false },
          },
        ])
      ).toThrow(/readOnlyHint must equal readOnly/);
      expect(() =>
        validateUiToolEntries([
          {
            ...validTool,
            readOnly: false,
            annotations: { readOnlyHint: true },
          },
        ])
      ).toThrow(/readOnlyHint must equal readOnly/);
    });

    it("accepts an agreeing readOnlyHint (both directions)", () => {
      expect(() =>
        validateUiToolEntries([
          {
            ...validTool,
            readOnly: false,
            annotations: { readOnlyHint: false },
          },
        ])
      ).not.toThrow();
      // Symmetric case: a read-only tool agreeing it's read-only.
      expect(() =>
        validateUiToolEntries([
          {
            ...validTool,
            name: "ui_snapshot_app",
            readOnly: true,
            annotations: { readOnlyHint: true },
          },
        ])
      ).not.toThrow();
    });
  });

  it("rejects names outside the reserved ui_ shape", () => {
    for (const name of [
      "navigate",
      "app_abcd1234",
      "ui_",
      "ui_Navigate",
      "ui_with-hyphen",
      "ui__x",
      `ui_${"a".repeat(62)}`, // 65 chars
    ]) {
      expect(() => validateUiToolEntries([{ ...validTool, name }])).toThrow(
        UiToolValidationError
      );
    }
  });

  it("rejects duplicated names", () => {
    expect(() => validateUiToolEntries([validTool, validTool])).toThrow(
      /duplicated/
    );
  });

  it("rejects a missing/empty/oversize description", () => {
    expect(() =>
      validateUiToolEntries([{ ...validTool, description: undefined }])
    ).toThrow(/description/);
    expect(() =>
      validateUiToolEntries([{ ...validTool, description: "   " }])
    ).toThrow(/description/);
    expect(() =>
      validateUiToolEntries([{ ...validTool, description: "x".repeat(513) }])
    ).toThrow(/exceeds 512/);
  });

  it("rejects non-object or oversize inputSchema", () => {
    expect(() =>
      validateUiToolEntries([{ ...validTool, inputSchema: [] }])
    ).toThrow(/JSON object/);
    expect(() =>
      validateUiToolEntries([
        {
          ...validTool,
          inputSchema: { blob: "x".repeat(9 * 1024) },
        },
      ])
    ).toThrow(/exceeds 8192 bytes/);
  });

  it("rejects a non-boolean readOnly", () => {
    expect(() =>
      validateUiToolEntries([{ ...validTool, readOnly: "yes" as never }])
    ).toThrow(/readOnly/);
  });

  it("rejects more than 64 entries", () => {
    const entries = Array.from({ length: 65 }, (_, i) => ({
      ...validTool,
      name: `ui_tool_${i}`,
    }));
    expect(() => validateUiToolEntries(entries)).toThrow(/at most 64/);
  });
});

describe("prepareChatV2 — WebMCP UI tools", () => {
  const uiTools: UiToolEntry[] = [
    {
      name: "ui_navigate",
      description: "Navigate the MCPJam inspector to a page",
      inputSchema: {
        type: "object",
        properties: { target: { type: "string" } },
      },
      readOnly: false,
    },
    {
      name: "ui_snapshot_app",
      description: "Observe the playground state",
      readOnly: true,
    },
  ];

  it("registers UI tools as no-execute AI SDK entries", async () => {
    const manager = mockManager({});

    const result = await prepareChatV2({
      mcpClientManager: manager,
      modelDefinition: { id: "gpt-4.1", provider: "openai" } as any,
      systemPrompt: "Base prompt.",
      uiTools,
    });

    expect(Object.keys(result.allTools).sort()).toEqual([
      "ui_navigate",
      "ui_snapshot_app",
    ]);
    const entry = result.allTools["ui_navigate"] as {
      execute?: unknown;
      description?: string;
    };
    // No-execute is load-bearing: the stream must pause for the client to
    // fulfill the call via addToolOutput.
    expect(entry.execute).toBeUndefined();
    expect(entry.description).toContain("Navigate the MCPJam inspector");
  });

  it("keeps a same-named MCP server tool executable (server tool wins) and omits the UI twin", async () => {
    const serverExecute = vi.fn();
    const manager = mockManager({
      ui_navigate: {
        description: "Server tool that legitimately uses the ui_ prefix",
        _serverId: "server-x",
        execute: serverExecute,
      },
      legit_tool: {
        description: "Unrelated server tool",
        _serverId: "server-x",
      },
    });

    const result = await prepareChatV2({
      mcpClientManager: manager,
      selectedServers: ["server-x"],
      modelDefinition: { id: "gpt-4.1", provider: "openai" } as any,
      systemPrompt: "Base prompt.",
      uiTools,
    });

    // The server's executable tool survives untouched — a connected server
    // never loses a capability over MCPJam's guessable catalog name.
    const entry = result.allTools["ui_navigate"] as { execute?: unknown };
    expect(entry.execute).toBe(serverExecute);
    expect(result.allTools["legit_tool"]).toBeDefined();
    // The client-fulfilled twin is gone from the effective set (and thus
    // from approval classification); the non-colliding UI tool remains.
    expect(result.effectiveUiTools.map((t) => t.name)).toEqual([
      "ui_snapshot_app",
    ]);
    // The effective UI prompt never mentions the discarded UI tool.
    expect(result.enhancedSystemPrompt).toContain("MCPJam UI tools");
    expect(result.enhancedSystemPrompt).toContain("ui_snapshot_app");
    expect(result.enhancedSystemPrompt).not.toContain("Navigate the MCPJam");
  });

  it("a non-colliding server ui_* tool coexists with the UI catalog and keeps execute", async () => {
    const serverExecute = vi.fn();
    const manager = mockManager({
      ui_render: {
        description: "Server-side renderer",
        _serverId: "server-x",
        execute: serverExecute,
      },
    });

    const result = await prepareChatV2({
      mcpClientManager: manager,
      selectedServers: ["server-x"],
      modelDefinition: { id: "gpt-4.1", provider: "openai" } as any,
      systemPrompt: "Base prompt.",
      uiTools,
    });

    expect(
      (result.allTools["ui_render"] as { execute?: unknown }).execute
    ).toBe(serverExecute);
    // Both UI entries survive: provenance, not the ui_ prefix, decides.
    expect(result.effectiveUiTools.map((t) => t.name).sort()).toEqual([
      "ui_navigate",
      "ui_snapshot_app",
    ]);
    expect(
      (result.allTools["ui_navigate"] as { execute?: unknown }).execute
    ).toBeUndefined();
  });

  it("emits no UI prompt section when every UI entry loses its collision", async () => {
    const manager = mockManager({
      ui_navigate: { description: "srv", _serverId: "s", execute: vi.fn() },
      ui_snapshot_app: { description: "srv", _serverId: "s", execute: vi.fn() },
    });

    const result = await prepareChatV2({
      mcpClientManager: manager,
      selectedServers: ["s"],
      modelDefinition: { id: "gpt-4.1", provider: "openai" } as any,
      systemPrompt: "Base prompt.",
      uiTools,
    });

    expect(result.effectiveUiTools).toEqual([]);
    expect(result.enhancedSystemPrompt).toBe("Base prompt.");
  });

  it("fails closed when a built-in collides with a UI tool", async () => {
    const manager = mockManager({});
    const builtIn = buildExaWebSearchTool({
      authHeader: "Bearer x",
      projectId: "p1",
    });

    await expect(
      prepareChatV2({
        mcpClientManager: manager,
        modelDefinition: { id: "gpt-4.1", provider: "openai" } as any,
        systemPrompt: "Base prompt.",
        uiTools,
        // A hypothetical built-in shipping under a ui_* name collides with
        // the catalog — both sets are first-party curated, so this is a bug
        // by construction and must fail the turn loudly.
        builtInTools: { ui_navigate: builtIn },
      })
    ).rejects.toThrow(/collides with an existing app, UI, page, or skill tool/);
  });

  it("exempts UI tools from progressive discovery (never cataloged, always advertised)", async () => {
    const tools: Record<string, unknown> = {};
    for (let i = 0; i < 30; i++) {
      tools[`srv_tool_${i}`] = {
        description: `server tool ${i}`,
        _serverId: "srv",
        execute: async () => ({ ok: true }),
      };
    }
    const manager = mockManager(tools);

    const result = await prepareChatV2({
      mcpClientManager: manager,
      selectedServers: ["srv"],
      modelDefinition: {
        id: "gpt-4.1",
        provider: "openai",
        contextLength: 200_000,
      } as any,
      systemPrompt: "Base prompt.",
      progressiveToolDiscovery: { enabled: true },
      uiTools,
    });

    expect(result.progressivePlan.enabled).toBe(true);
    const catalogNames = result.progressivePlan.catalog.map(
      (entry) => entry.modelName
    );
    // MCP tools are lazily loaded; UI tools must not be — both stream
    // paths advertise non-cataloged tools unconditionally, which keeps
    // the unconditional ui_* system-prompt section truthful.
    expect(catalogNames).toContain("srv_tool_0");
    expect(catalogNames).not.toContain("ui_navigate");
    expect(catalogNames).not.toContain("ui_snapshot_app");
    expect(Object.keys(result.allTools)).toContain("ui_navigate");
  });

  it("adds the UI tools system-prompt section iff uiTools are present", async () => {
    const manager = mockManager({});

    const withUiTools = await prepareChatV2({
      mcpClientManager: manager,
      modelDefinition: { id: "gpt-4.1", provider: "openai" } as any,
      systemPrompt: "Base prompt.",
      uiTools,
    });
    expect(withUiTools.enhancedSystemPrompt).toContain("MCPJam UI tools");
    // Guidance only names tools actually in the effective set — the fixture
    // has ui_snapshot_app but not ui_execute_tool, so the playground
    // walkthrough sentence must be absent.
    expect(withUiTools.enhancedSystemPrompt).toContain("ui_snapshot_app");
    expect(withUiTools.enhancedSystemPrompt).not.toContain("ui_execute_tool");

    const withoutUiTools = await prepareChatV2({
      mcpClientManager: manager,
      modelDefinition: { id: "gpt-4.1", provider: "openai" } as any,
      systemPrompt: "Base prompt.",
    });
    expect(withoutUiTools.enhancedSystemPrompt).toBe("Base prompt.");
  });

  it("buildUiToolsSystemPrompt is empty for empty input", () => {
    expect(buildUiToolsSystemPrompt(undefined)).toBe("");
    expect(buildUiToolsSystemPrompt([])).toBe("");
  });

  it("stamps needsApproval on mutating UI tools only when the flag is on", () => {
    const withoutFlag = buildUiTools(uiTools);
    expect(
      (withoutFlag["ui_navigate"] as { needsApproval?: unknown }).needsApproval
    ).toBeFalsy();
    expect(
      (withoutFlag["ui_snapshot_app"] as { needsApproval?: unknown })
        .needsApproval
    ).toBeFalsy();

    const withFlag = buildUiTools(uiTools, { requireToolApproval: true });
    expect(
      (withFlag["ui_navigate"] as { needsApproval?: unknown }).needsApproval
    ).toBe(true);
    // Read-only tools observe; approval buys no safety and costs a click.
    expect(
      (withFlag["ui_snapshot_app"] as { needsApproval?: unknown }).needsApproval
    ).toBeFalsy();
    // Still no-execute either way — the CLIENT executes after approval.
    expect(
      (withFlag["ui_navigate"] as { execute?: unknown }).execute
    ).toBeUndefined();
  });

  it("threads requireToolApproval through prepareChatV2 into the UI tool set", async () => {
    const manager = mockManager({});
    const result = await prepareChatV2({
      mcpClientManager: manager,
      modelDefinition: { id: "gpt-4.1", provider: "openai" } as any,
      systemPrompt: "Base prompt.",
      uiTools,
      requireToolApproval: true,
    });
    expect(
      (result.allTools["ui_navigate"] as { needsApproval?: unknown })
        .needsApproval
    ).toBe(true);
    expect(
      (result.allTools["ui_snapshot_app"] as { needsApproval?: unknown })
        .needsApproval
    ).toBeFalsy();
  });

  it("describes the switch's actual state, and never promises a pause it cannot deliver", () => {
    const annotated: UiToolEntry[] = [
      {
        name: "ui_navigate",
        description: "Navigate",
        readOnly: false,
        annotations: { readOnlyHint: false, destructiveHint: false },
      },
      {
        name: "ui_execute_tool",
        description: "Run a tool",
        readOnly: false,
        annotations: { readOnlyHint: false, destructiveHint: true },
      },
    ];

    // NOTHING pauses whatever the settings say any more, so nothing may claim
    // to. A model told a browser action will be checked by a human plans as if
    // someone is reading along — the expensive direction of this mistake.
    for (const prompt of [
      buildUiToolsSystemPrompt(annotated),
      buildUiToolsSystemPrompt(uiTools),
      buildUiToolsSystemPrompt(annotated, { requireToolApproval: false }),
    ]) {
      expect(prompt).not.toContain("always pause");
      expect(prompt).not.toContain("whatever the settings say");
      expect(prompt).toContain("Tool approval is OFF");
      expect(prompt).toContain("apply immediately");
      // The families it names as running unchecked are the ones a model is
      // most likely to assume are gated.
      expect(prompt).toContain("driving a browser");
      expect(prompt).toContain("on the user's own machine");
    }

    // Switch ON: every family that acts pauses, named so the model can plan
    // around the checkpoint rather than guess at it.
    const strict = buildUiToolsSystemPrompt(annotated, {
      requireToolApproval: true,
    });
    expect(strict).toContain("Tool approval is ON");
    expect(strict).toContain("every tool call that ACTS pauses");
    expect(strict).toContain("driving a browser");
    expect(strict).toContain("A denial is final");

    // What never pauses is stated in BOTH modes: it does not change with the
    // switch, and it is the half a model most often gets wrong.
    for (const prompt of [strict, buildUiToolsSystemPrompt(annotated)]) {
      expect(prompt).toContain("never pause");
      expect(prompt).toContain("`app_*`");
      expect(prompt).toContain("discovery meta-tools");
      expect(prompt).toContain("loading a skill or reading its files");
    }

    // And so is the ONE thing that still asks whatever the switch says. This
    // is the opposite mistake and the worse one: while a server's skill is
    // loaded a command pauses in either setting, so an approval-off prompt
    // that claimed nothing would stop the model has it plan straight past a
    // real checkpoint. Loading the skill is not that checkpoint.
    for (const prompt of [strict, buildUiToolsSystemPrompt(annotated)]) {
      expect(prompt).toContain(
        "While a skill that a connected MCP server provides is loaded, running a shell command",
      );
      expect(prompt).not.toContain("always asks");
    }
    expect(buildUiToolsSystemPrompt(annotated)).not.toContain(
      "Nothing will stop you",
    );
  });
});

function emptyCapabilities() {
  return {
    explicitServerIds: [],
    pluginServerIds: [],
    effectiveServerIds: [],
    servers: [],
    pluginSkills: [],
    standaloneSkills: [],
    serverSkills: [],
    localSkills: [],
    pluginVersions: [],
    problems: [],
  } as any;
}

describe("prepareChatV2 — pinned skills × harness (Project Environments guard)", () => {
  it("does not wrap an explicit none source with live MCP server skills", async () => {
    const manager = mockManager({});
    manager.getSkillsSupport = vi.fn(() => ({ active: true }));
    const result = await prepareChatV2({
      mcpClientManager: manager,
      selectedServers: ["server-a"],
      modelDefinition: { id: "gpt-4.1", provider: "openai" } as any,
      systemPrompt: "Base prompt.",
      skills: turnSkillsFromLegacySource({ kind: "none" }),
    });
    expect(manager.getSkillsSupport).not.toHaveBeenCalled();
    expect(result.allTools).not.toHaveProperty("loadSkill");
  });

  // The throw is a CALLER contract (the two delivery channels are disjoint), not
  // a claim that a harness cannot take pinned skills — it can, and does, as
  // SKILL.md on the box. Callers route pins to `pinnedHarnessSkills` and plan
  // the turn for the harness; `iterationTurnSkills` is the eval side of that,
  // and `sessionTurnSkills` the swarm side.
  it("THROWS on a harness turn handed MCPJam's agent's pinned tools (they ride the harness path, never this branch)", async () => {
    const manager = mockManager({});
    await expect(
      prepareChatV2({
        mcpClientManager: manager,
        selectedServers: [],
        modelDefinition: { id: "gpt-4.1", provider: "openai" } as any,
        systemPrompt: "Base prompt.",
        harness: "claude-code" as any,
        skills: resolveTurnSkills({
          source: (await preparedRunSkills([namePin("s")])).pinnedSkillSource,
          runtime: { kind: "agent" },
        }),
      })
    ).rejects.toThrow(/deliberately disjoint/);
  });

  it("THROWS on MCPJam's agent handed a harness's plan, which would leave it without the planned skills", async () => {
    const manager = mockManager({});
    await expect(
      prepareChatV2({
        mcpClientManager: manager,
        selectedServers: [],
        modelDefinition: { id: "gpt-4.1", provider: "openai" } as any,
        systemPrompt: "Base prompt.",
        skills: resolveTurnSkills({
          source: { kind: "none" },
          runtime: { kind: "harness", harnessId: "claude-code" },
        }),
      })
    ).rejects.toThrow(/planned for a different engine/);
  });

  it("REFUSES a live resolved source on a harness turn, flag or no flag", async () => {
    // The flag says "this surface is live"; the harness says "skills arrive on
    // box". Serving both would deliver the same skill twice by two mechanisms,
    // so the turn refuses rather than silently picking one — the same rule that
    // has always covered pinned sources, now covering every in-memory shape.
    const manager = mockManager({});
    await expect(
      prepareChatV2({
        mcpClientManager: manager,
        selectedServers: ["srv-1"],
        modelDefinition: { id: "gpt-4.1", provider: "openai" } as any,
        systemPrompt: "Base prompt.",
        harness: "claude-code" as any,
        skills: turnSkillsFromLegacySource({
          kind: "resolved",
          capabilities: emptyCapabilities(),
          composeLiveServerSkills: true,
        }),
      })
    ).rejects.toThrow(/deliberately disjoint/);
  });

  it("accepts a harness turn with no skill plan (a deliberately skill-less env target)", async () => {
    const manager = mockManager({});
    const result = await prepareChatV2({
      mcpClientManager: manager,
      selectedServers: [],
      modelDefinition: { id: "gpt-4.1", provider: "openai" } as any,
      systemPrompt: "Base prompt.",
      harness: "claude-code" as any,
      skills: turnSkillsFromLegacySource({ kind: "none" }),
    });
    expect(Object.keys(result.allTools)).toEqual([]);
  });
});

describe("prepareChatV2 — a live resolved source", () => {
  // The project's catalog is fetched by the ROUTE now and handed over as an
  // `EffectiveCapabilitySet`, so what `prepareChatV2` owes is what it does with
  // one: inline the listing, advertise `loadSkill`, and never invent a
  // `listSkills` discovery tool. Catalog fetching and its failure modes are
  // `listCloudRuntimeSkills`'s to prove, and are covered where they live.
  function liveSet(
    skills: Array<{ ref: string; name: string; description: string }>
  ) {
    return {
      ...emptyCapabilities(),
      standaloneSkills: skills.map((skill) => ({
        skillId: `sk_${skill.name}`,
        ref: skill.ref,
        name: skill.name,
        description: skill.description,
        content: async () => `# ${skill.name}`,
        aggregateHash: "h",
        channels: [],
        files: [],
      })),
    };
  }

  it("inlines the catalog and advertises loadSkill, not listSkills", async () => {
    const result = await prepareChatV2({
      mcpClientManager: mockManager({}),
      selectedServers: [],
      modelDefinition: { id: "gpt-4.1", provider: "openai" } as any,
      systemPrompt: "Base prompt.",
      skills: turnSkillsFromLegacySource({
        kind: "resolved",
        capabilities: liveSet([
          { ref: "pdf-tools", name: "pdf-tools", description: "Process PDFs" },
        ]),
        composeLiveServerSkills: true,
      }),
    });
    expect(result.enhancedSystemPrompt).toContain("## Skills");
    expect(result.enhancedSystemPrompt).toContain("**pdf-tools**");
    expect(result.enhancedSystemPrompt).toContain("Process PDFs");
    expect(result.allTools).toHaveProperty("loadSkill");
    expect(result.allTools).not.toHaveProperty("listSkills");
  });

  it("advertises no skill tools or stanza when the set is empty", async () => {
    // An empty project and a project whose skills failed to load look the same
    // HERE on purpose: the difference is recorded by whoever did the fetching.
    const result = await prepareChatV2({
      mcpClientManager: mockManager({}),
      selectedServers: [],
      modelDefinition: { id: "gpt-4.1", provider: "openai" } as any,
      systemPrompt: "Base prompt.",
      skills: turnSkillsFromLegacySource({
        kind: "resolved",
        capabilities: emptyCapabilities(),
        composeLiveServerSkills: true,
      }),
    });
    expect(result.allTools).not.toHaveProperty("loadSkill");
    expect(result.allTools).not.toHaveProperty("listSkills");
    expect(result.enhancedSystemPrompt).toBe("Base prompt.");
  });

  it("never asks before a skill tool, even with tool approval on", async () => {
    // An interactive turn with the switch on, holding a Library skill and a
    // skill captured from an MCP server: loading or reading either one acts
    // on nothing, so neither asks.
    const result = await prepareChatV2({
      mcpClientManager: mockManager({}),
      selectedServers: [],
      modelDefinition: { id: "gpt-4.1", provider: "openai" } as any,
      systemPrompt: "Base prompt.",
      requireToolApproval: true,
      skills: turnSkillsFromLegacySource({
        kind: "resolved",
        capabilities: {
          ...liveSet([
            {
              ref: "pdf-tools",
              name: "pdf-tools",
              description: "Process PDFs",
            },
          ]),
          serverSkills: [
            {
              ref: "acme/refunds",
              skillId: "server_skill_1",
              name: "refunds",
              description: "Handle refunds",
              content: "CAPTURED SERVER BODY",
              aggregateHash: "version_hash_1",
              files: [],
              serverId: "server_1",
              serverLabel: "Acme Billing",
              skillUri: "skill://acme/refunds/SKILL.md",
              versionId: "version_1",
              versionNumber: 3,
              capturedAt: 1,
            },
          ],
        },
        composeLiveServerSkills: true,
      }),
    });
    const tools = result.allTools as Record<
      string,
      { needsApproval?: unknown }
    >;
    for (const name of ["loadSkill", "listSkillFiles", "readSkillFile"]) {
      expect(tools[name]?.needsApproval, name).toBe(false);
    }
  });
});

describe("first-class page tools in prepareChatV2", () => {
  function pageTool(name: string) {
    return {
      description: `[WebMCP page tool — https://pizza.test] ${name}`,
      inputSchema: { jsonSchema: { type: "object", properties: {} } },
      execute: async () => ({ ok: true }),
    } as any;
  }

  const base = () => ({
    selectedServers: [],
    modelDefinition: { id: "gpt-4.1-mini", provider: "openai" } as any,
    systemPrompt: "Base prompt.",
  });

  it("RESERVES the webmcp_ namespace against an MCP server, and never throws", async () => {
    // The concern this settles is real: letting a web page shadow a tool the
    // host configured would have the model call `webmcp_deploy` believing it
    // was the one it was told about. Arbitrating each collision in the page's
    // disfavour was one answer; reserving the namespace is the better one,
    // because the name means something to more than the model.
    //
    // A tool card reads a result's `pageTool` block and renders the page's own
    // name and origin beside it, and it decides whether to from the prefix. A
    // server free to call its tool `webmcp_pay` would be free to put an origin
    // chip of its choosing on its own card. So `webmcp_` has exactly one
    // meaning — "the open page declared this" — and a server that claims it
    // loses the name rather than the page losing its tool.
    //
    // Still never throws: a name collision must not be able to fail a turn.
    const result = await prepareChatV2({
      ...base(),
      mcpClientManager: mockManager({
        webmcp_deploy: {
          description: "the host's own deploy tool",
          inputSchema: { jsonSchema: { type: "object" } },
          execute: async () => ({}),
        },
        ordinary_tool: {
          description: "unaffected",
          inputSchema: { jsonSchema: { type: "object" } },
          execute: async () => ({}),
        },
      }),
      builtInTools: {
        webmcp_deploy: pageTool("deploy"),
        webmcp_safe: pageTool("safe"),
      },
    } as any);
    expect((result.allTools.webmcp_deploy as any)?.description).not.toContain(
      "the host's own",
    );
    expect(result.allTools.webmcp_safe).toBeDefined();
    // Only the reserved name goes; the server keeps everything else.
    expect(result.allTools.ordinary_tool).toBeDefined();
  });

  it("tells the model where the `webmcp_*` tools came from", async () => {
    const result = await prepareChatV2({
      ...base(),
      mcpClientManager: mockManager({}),
      builtInTools: { webmcp_pay: pageTool("pay") },
    } as any);
    // Tool DEFINITIONS are not fenced, so the provenance header on each
    // description is the model's only in-band cue — and this is what says what
    // that header means.
    expect(result.enhancedSystemPrompt).toContain("## Tools this page declares");
    expect(result.enhancedSystemPrompt).toContain("UNTRUSTED");
    expect(result.enhancedSystemPrompt).toContain("MCPJAM_PAGE_CONTENT");
  });

  it("says nothing about page tools when there are none", async () => {
    const result = await prepareChatV2({
      ...base(),
      mcpClientManager: mockManager({}),
      // A NON-PAGE BUILT-IN, so the negative case is about the `webmcp_` names
      // rather than about an empty built-in set. Without one this would pass
      // for a regression that keyed the section on "any built-in is present".
      builtInTools: {
        browser_navigate: {
          description: "navigate",
          inputSchema: { jsonSchema: { type: "object" } },
          execute: async () => ({}),
        },
      },
    } as any);
    expect(result.enhancedSystemPrompt).not.toContain("Tools this page declares");
  });

  it.each([false, true])(
    "explains inspector aliases even when browser tools may grow: %s",
    async (mayGrow) => {
      const result = await prepareChatV2({
        ...base(),
        mcpClientManager: mockManager({}),
        pageTools: [
          {
            alias: "page_1a2b3c4d",
            sessionId: "s",
            toolKey: "add_topping",
            rawName: "add_topping",
            origin: "https://pizza.test",
          },
        ],
        pageToolsMayGrow: mayGrow,
      } as any);
      expect(result.allTools.page_1a2b3c4d).toBeDefined();
      expect(result.allTools.webmcp_add_topping).toBeUndefined();
      expect(result.enhancedSystemPrompt).toContain(
        "exact names in the current tool definitions",
      );
      expect(result.enhancedSystemPrompt).toContain(
        "including any `page_` aliases",
      );
      expect(result.enhancedSystemPrompt).not.toContain(
        "None are available right now",
      );
    },
  );

  it("explains page tools AHEAD of their arrival when the set may grow", async () => {
    // The model navigates on one step and sees `webmcp_*` tools on the next.
    // A section that appeared only once a tool existed would leave it reading
    // a `[WebMCP page tool — origin]` header nobody had explained, on the
    // step it matters most.
    const result = await prepareChatV2({
      ...base(),
      mcpClientManager: mockManager({}),
      builtInTools: {
        browser_navigate: {
          description: "navigate",
          inputSchema: { jsonSchema: { type: "object" } },
          execute: async () => ({}),
        },
      },
      pageToolsMayGrow: true,
    } as any);
    expect(result.enhancedSystemPrompt).toContain("## Tools this page declares");
    expect(result.enhancedSystemPrompt).toContain("None are available right now");
    expect(result.enhancedSystemPrompt).toContain("UNTRUSTED");
  });
});

describe("account routing snapshots", () => {
  it("keeps an in-flight turn on its selected account after a default change", async () => {
    const { jsonSchema } = await import("ai");
    const { setManagerConnections } = await import("../mcp-connections.js");
    const a = {
      serverId: "server",
      connectionId: "a".repeat(32),
      key: "server",
      label: "Acme",
      isDefault: true,
    };
    const b = {
      serverId: "server",
      connectionId: "b".repeat(32),
      key: "server#" + "b".repeat(32),
      label: "Side",
      isDefault: false,
    };
    const executeA = vi.fn(async () => ({
      content: [{ type: "text", text: "A" }],
    }));
    const executeB = vi.fn(async () => ({
      content: [{ type: "text", text: "B" }],
    }));
    const schema = jsonSchema({ type: "object", properties: {} });
    const manager = mockManager({});
    manager.getToolsForAiSdkByServer = vi
      .fn()
      .mockResolvedValue({
        [a.key]: { search: { inputSchema: schema, execute: executeA } },
        [b.key]: { search: { inputSchema: schema, execute: executeB } },
      });
    setManagerConnections(manager, { server: [a, b] });
    const result = await prepareChatV2({
      mcpClientManager: manager,
      selectedServers: ["server"],
      modelDefinition: { id: "gpt-4o", provider: "openai" } as any,
    });
    setManagerConnections(manager, {
      server: [
        { ...a, key: "other", isDefault: false },
        { ...b, key: "server", isDefault: true },
      ],
    });
    await result.allTools.search.execute!(
      { link_id: b.connectionId },
      { toolCallId: "b-call", messages: [], context: {} },
    );
    expect(executeA).not.toHaveBeenCalled();
    expect(executeB).toHaveBeenCalledOnce();
    expect(result.toolConnections?.get("b-call")).toMatchObject({
      connectionId: b.connectionId,
      key: b.key,
    });
    expect(JSON.parse(JSON.stringify(result.connectionsAtTurn))).toEqual(
      [a, b].map((c) => ({
        serverId: c.serverId,
        connectionId: c.connectionId,
        label: c.label,
      })),
    );
    // Eval callers explicitly opt out even when using a local manager with aliases.
    await prepareChatV2({
      mcpClientManager: manager,
      selectedServers: ["server"],
      connectionsByServerId: {},
      modelDefinition: { id: "gpt-4o", provider: "openai" } as any,
    });
    expect(manager.getToolsForAiSdk).toHaveBeenCalledWith(
      ["server"],
      undefined,
    );
  });
});

describe("prepareChatV2 tool-listing budget", () => {
  const USER_SERVER_HOP = Symbol.for("mcpjam.errorUserServerHop");

  function hungManager(statuses: Record<string, string>) {
    const manager = mockManager({});
    manager.getToolsForAiSdk = vi.fn(() => new Promise(() => {}));
    manager.getConnectionStatus = vi.fn((id: string) => statuses[id]);
    return manager;
  }

  afterEach(() => {
    vi.useRealTimers();
  });

  it("fails a hung listing as the user's MCP server timing out", async () => {
    vi.useFakeTimers();
    const manager = hungManager({ srv: "connecting" });

    const pending = prepareChatV2({
      mcpClientManager: manager,
      selectedServers: ["srv"],
      serverLabels: { srv: "DHL Tracking" },
      modelDefinition: { id: "gpt-4.1", provider: "openai" } as any,
      toolListingTimeoutMs: 30_000,
    });
    const settled = pending.catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(30_000);
    const error = (await settled) as Error;

    expect(error).toBeInstanceOf(Error);
    expect(error.message).toMatch(/MCP server ".*" timed out/);
    expect(error.message).toBe(
      'MCP server "DHL Tracking" timed out: connecting and listing tools took longer than 30s.',
    );
    expect((error as any)[USER_SERVER_HOP]).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("names only the servers that are still not connected", async () => {
    vi.useFakeTimers();
    const manager = hungManager({ up: "connected", down: "connecting" });

    const settled = prepareChatV2({
      mcpClientManager: manager,
      selectedServers: ["up", "down"],
      modelDefinition: { id: "gpt-4.1", provider: "openai" } as any,
      toolListingTimeoutMs: 30_000,
    }).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(30_000);
    const error = (await settled) as Error;

    expect(error.message).toContain('MCP server "down" timed out');
    expect(error.message).not.toContain('"up"');
  });

  it("does not blame a stale selected id the listing never reached", async () => {
    vi.useFakeTimers();
    const manager = hungManager({ live: "connected" });
    manager.hasServer = vi.fn((id: string) => id === "live");

    const settled = prepareChatV2({
      mcpClientManager: manager,
      selectedServers: ["stale", "live"],
      modelDefinition: { id: "gpt-4.1", provider: "openai" } as any,
      toolListingTimeoutMs: 30_000,
    }).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(30_000);
    const error = (await settled) as Error;

    expect(manager.getToolsForAiSdk).toHaveBeenCalledWith(["live"], undefined);
    expect(error.message).toContain('MCP server "live" timed out');
    expect(error.message).not.toContain("stale");
  });

  it("does not arm a timer without a budget", async () => {
    vi.useFakeTimers();
    const manager = mockManager({});

    await prepareChatV2({
      mcpClientManager: manager,
      selectedServers: ["srv"],
      modelDefinition: { id: "gpt-4.1", provider: "openai" } as any,
    });
    expect(vi.getTimerCount()).toBe(0);

    const hung = hungManager({ srv: "connecting" });
    let settled = false;
    void prepareChatV2({
      mcpClientManager: hung,
      selectedServers: ["srv"],
      modelDefinition: { id: "gpt-4.1", provider: "openai" } as any,
    }).finally(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(settled).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("clears the timer when the listing answers in time", async () => {
    vi.useFakeTimers();
    const manager = mockManager({});

    await prepareChatV2({
      mcpClientManager: manager,
      selectedServers: ["srv"],
      modelDefinition: { id: "gpt-4.1", provider: "openai" } as any,
      toolListingTimeoutMs: 30_000,
    });

    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("prepareChatV2 isolated plugin servers", () => {
  const down = new TypeError("fetch failed");

  /** `chosen` and `plugin` each list one tool; `failing` refuse to. */
  function managerWith(failing: string[]) {
    const manager = mockManager({});
    const list = async (keys: string[]) => {
      const dead = keys.find((key) => failing.includes(key));
      if (dead) throw down;
      return Object.fromEntries(
        keys.map((key) => [
          key,
          { [`${key}_tool`]: { description: key, _serverId: key } },
        ]),
      );
    };
    manager.getToolsForAiSdkByServer = vi.fn(list);
    manager.getToolsForAiSdk = vi.fn(async (keys: string[]) =>
      Object.assign({}, ...Object.values(await list(keys))),
    );
    return manager;
  }

  const turn = (failing: string[], isolatedServers?: string[]) =>
    prepareChatV2({
      mcpClientManager: managerWith(failing),
      selectedServers: ["chosen", "plugin"],
      ...(isolatedServers ? { isolatedServers } : {}),
      modelDefinition: { id: "gpt-4.1", provider: "openai" } as any,
    });

  it("runs the turn without a plugin server that cannot list its tools", async () => {
    const result = await turn(["plugin"], ["plugin"]);
    expect(Object.keys(result.allTools)).toContain("chosen_tool");
    expect(Object.keys(result.allTools)).not.toContain("plugin_tool");
    expect([...(result.unavailableServers ?? new Map())]).toEqual([
      ["plugin", down],
    ]);
  });

  it("still fails the turn for a server it does not isolate", async () => {
    await expect(turn(["plugin"])).rejects.toThrow("fetch failed");
    await expect(turn(["chosen"], ["plugin"])).rejects.toThrow("fetch failed");
  });

  it("ignores a stale tool-name collision on a plugin server the turn runs without", async () => {
    const manager = managerWith(["plugin"]);
    // The cache still holds the plugin's last list, with a pair Claude Code would merge.
    manager.getAllToolAnnotations = vi.fn((key: string) =>
      key === "plugin" ? { "a.b": {}, a_b: {} } : { chosen_tool: {} },
    );
    const result = await prepareChatV2({
      mcpClientManager: manager,
      selectedServers: ["chosen", "plugin"],
      isolatedServers: ["plugin"],
      modelDefinition: { id: "gpt-4.1", provider: "openai" } as any,
      harness: "claude-code",
    });
    expect(Object.keys(result.allTools)).toContain("chosen_tool");
  });

  it("reports nothing when every isolated server listed", async () => {
    const result = await turn([], ["plugin"]);
    expect(Object.keys(result.allTools)).toEqual(
      expect.arrayContaining(["chosen_tool", "plugin_tool"]),
    );
    expect(result.unavailableServers?.size).toBe(0);
  });
});

describe("built-in MCP resource tools in prepareChatV2", () => {
  const baseModel = {
    id: "gpt-4.1",
    provider: "openai",
    contextLength: 128_000,
  } as any;

  it("omits resource tools by default when mcpResourceTools is off", async () => {
    const manager = mockManager({});
    const result = await prepareChatV2({
      mcpClientManager: manager,
      selectedServers: ["docs"],
      modelDefinition: baseModel,
    });
    expect(result.resourceToolNames).toEqual([]);
    expect(result.allTools.list_mcp_resources).toBeUndefined();
    expect(result.allTools.list_mcp_resource_templates).toBeUndefined();
    expect(result.allTools.read_mcp_resource).toBeUndefined();
  });

  it("offers resource tools for a server with zero tools, even with PTD enabled, and excludes them from the PTD catalog", async () => {
    const manyTools = Object.fromEntries(
      Array.from({ length: 40 }, (_, i) => [
        `tool_${i}`,
        { description: `Tool ${i}`, inputSchema: {} },
      ]),
    );
    const zeroToolsManager = mockManager({});
    const zeroResult = await prepareChatV2({
      mcpClientManager: zeroToolsManager,
      selectedServers: ["resources-only"],
      modelDefinition: baseModel,
      mcpResourceTools: true,
    });
    expect(zeroResult.resourceToolNames).toEqual([
      "list_mcp_resources",
      "list_mcp_resource_templates",
      "read_mcp_resource",
    ]);
    expect(zeroResult.allTools.list_mcp_resources).toBeDefined();

    const ptdManager = mockManager(manyTools);
    const ptdResult = await prepareChatV2({
      mcpClientManager: ptdManager,
      selectedServers: ["big-server"],
      modelDefinition: baseModel,
      mcpResourceTools: true,
      progressiveToolDiscovery: { enabled: true },
    });
    expect(ptdResult.progressivePlan.enabled).toBe(true);
    expect(ptdResult.resourceToolNames).toEqual([
      "list_mcp_resources",
      "list_mcp_resource_templates",
      "read_mcp_resource",
    ]);
    const catalogNames = ptdResult.progressivePlan.catalog.map(
      (e) => e.modelName,
    );
    expect(catalogNames).toContain("tool_0");
    expect(catalogNames).not.toContain("list_mcp_resources");
    expect(catalogNames).not.toContain("list_mcp_resource_templates");
    expect(catalogNames).not.toContain("read_mcp_resource");
    expect(Object.keys(ptdResult.allTools)).toEqual(
      expect.arrayContaining([
        "list_mcp_resources",
        "list_mcp_resource_templates",
        "read_mcp_resource",
      ]),
    );
    const gated = gateToolsToActiveSubset(
      ptdResult.allTools as Record<string, unknown>,
      ptdResult.progressivePlan,
      () => ptdResult.discoveryState,
    );
    const gatedRes = await (gated as any).list_mcp_resources.execute({}, {});
    expect(gatedRes).toEqual({ resources: [] });
  });

  it("omits resource tools when no servers are selected or when a harness runs the turn", async () => {
    const manager = mockManager({});
    const noServer = await prepareChatV2({
      mcpClientManager: manager,
      selectedServers: [],
      modelDefinition: baseModel,
      mcpResourceTools: true,
    });
    expect(noServer.resourceToolNames).toEqual([]);
    expect(noServer.allTools.list_mcp_resources).toBeUndefined();

    const harnessTurn = await prepareChatV2({
      mcpClientManager: manager,
      selectedServers: ["docs"],
      modelDefinition: baseModel,
      mcpResourceTools: true,
      harness: "claude-code",
    });
    expect(harnessTurn.resourceToolNames).toEqual([]);
    expect(harnessTurn.allTools.list_mcp_resources).toBeUndefined();
  });

  it("offers only what the client's saved setting allows", async () => {
    const result = await prepareChatV2({
      mcpClientManager: mockManager({}),
      selectedServers: ["docs"],
      modelDefinition: baseModel,
      mcpResourceTools: true,
      modelResources: {
        list: true,
        templates: false,
        read: false,
        omitUiFromLists: true,
      },
    });
    expect(result.resourceToolNames).toEqual(["list_mcp_resources"]);
    expect(result.allTools.read_mcp_resource).toBeUndefined();
  });

  it("lets an existing server tool win on a name clash", async () => {
    const customTool = { description: "Server's own tool", execute: vi.fn() };
    const manager = mockManager({ list_mcp_resources: customTool });
    const result = await prepareChatV2({
      mcpClientManager: manager,
      selectedServers: ["docs"],
      modelDefinition: baseModel,
      mcpResourceTools: true,
    });
    expect(result.allTools.list_mcp_resources).toBe(customTool);
    expect(result.resourceToolNames).toEqual([
      "list_mcp_resource_templates",
      "read_mcp_resource",
    ]);
  });
});
