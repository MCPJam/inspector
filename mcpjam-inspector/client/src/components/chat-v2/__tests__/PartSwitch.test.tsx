import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { MCP_UI_EXTENSION_ID } from "@mcpjam/sdk/browser";
import { PartSwitch } from "../thread/part-switch";
import { withPageServices } from "@/test/page-services";
import { ActiveHostCapsResolverProvider } from "@/contexts/active-host-client-capabilities-context";
import { setApiContext } from "@/lib/apis/web/context";
import type { UIMessage } from "@ai-sdk/react";

const {
  mockDetectUIType,
  mockToolPart,
  mockWidgetReplay,
  mockForwardedWidgetCall,
} = vi.hoisted(() => ({
  mockDetectUIType: vi.fn(),
  mockToolPart: vi.fn(),
  mockWidgetReplay: vi.fn(),
  mockForwardedWidgetCall: vi.fn(),
}));

vi.mock("../thread/use-forwarded-widget-calls", () => ({
  useForwardedWidgetCalls: () => ({
    approvals: [],
    call: mockForwardedWidgetCall,
  }),
}));

// Mock all part components
vi.mock("../thread/parts/text-part", () => ({
  TextPart: ({ text, role }: { text: string; role: string }) => (
    <div data-testid="text-part" data-role={role}>
      {text}
    </div>
  ),
}));

vi.mock("../thread/parts/tool-part", () => ({
  ToolPart: (props: { part: any; serverId?: string; rawOutput?: unknown }) => {
    mockToolPart(props);
    return (
      <div
        data-testid="tool-part"
        data-server-id={props.serverId ?? ""}
        data-raw-output={JSON.stringify(props.rawOutput ?? null)}
      >
        {props.part.toolName || "tool"}
      </div>
    );
  },
}));

vi.mock("../thread/parts/reasoning-part", () => ({
  ReasoningPart: ({
    text,
    state,
    displayMode,
  }: {
    text: string;
    state: string;
    displayMode?: string;
  }) => (
    <div
      data-testid="reasoning-part"
      data-state={state}
      data-display-mode={displayMode ?? "inline"}
    >
      {text}
    </div>
  ),
}));

vi.mock("../thread/parts/file-part", () => ({
  FilePart: ({ part }: { part: any }) => (
    <div data-testid="file-part">{part.filename || "file"}</div>
  ),
}));

vi.mock("../thread/parts/source-url-part", () => ({
  SourceUrlPart: ({ part }: { part: any }) => (
    <div data-testid="source-url-part">{part.url}</div>
  ),
}));

vi.mock("../thread/parts/source-document-part", () => ({
  SourceDocumentPart: ({ part }: { part: any }) => (
    <div data-testid="source-document-part">{part.title}</div>
  ),
}));

vi.mock("../thread/parts/json-part", () => ({
  JsonPart: ({ label, value }: { label: string; value: any }) => (
    <div data-testid="json-part" data-label={label}>
      {JSON.stringify(value)}
    </div>
  ),
}));

// MCPUIResourcePart and ChatGPTAppRenderer were removed in the renderer
// consolidation (Phase 4). All UI-bearing tools now route through
// WidgetReplay → MCPAppsRenderer.

vi.mock("../thread/widget-replay", () => ({
  WidgetReplay: (props: { toolName: string; renderOverride?: any }) => {
    mockWidgetReplay(props);
    return (
      <div
        data-testid="widget-replay"
        data-cached-url={props.renderOverride?.cachedWidgetHtmlUrl ?? ""}
      >
        {props.toolName}
      </div>
    );
  },
}));

vi.mock("convex/react", () => ({
  useConvexAuth: () => ({ isAuthenticated: true }),
}));

vi.mock("@/state/app-state-context", () => ({
  useSharedAppState: () => ({
    projects: {
      default: {
        sharedProjectId: "project-1",
      },
    },
    activeProjectId: "default",
    selectedServer: "selected-server",
    servers: {},
  }),
}));

// Mock thread-helpers
vi.mock("../thread/thread-helpers", () => ({
  isToolPart: (part: any) => part.type === "tool-invocation",
  isDynamicTool: (part: any) => part.type === "dynamic-tool",
  isDataPart: (part: any) =>
    part.type?.startsWith("data-") || part.type?.endsWith("-data"),
  getToolInfo: (part: any) => ({
    toolName: part.toolName || "test-tool",
    toolCallId: part.toolCallId || "call-123",
    toolState: part.state || "output-available",
    input: part.input,
    output: part.output,
    rawOutput: part.output,
  }),
  getDataLabel: (type: string) => type.replace("-data", ""),
}));

// Mock mcp-tools-api
vi.mock("@/lib/apis/mcp-tools-api", () => ({
  callTool: vi.fn(),
  executeToolApi: vi.fn(),
  getToolServerId: () => "server-1",
}));

vi.mock("@/lib/toast", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

// Mock mcp-apps-utils
vi.mock("@/lib/mcp-ui/mcp-apps-utils", () => ({
  detectUIType: mockDetectUIType,
  getUIResourceUri: (_uiType: unknown, metadata: any) =>
    metadata?.ui?.resourceUri ?? null,
  UIType: {
    OPENAI_SDK: "openai-apps",
    MCP_APPS: "mcp-apps",
    MCP_UI: "mcp-ui",
    OPENAI_SDK_AND_MCP_APPS: "both",
  },
}));

describe("PartSwitch", () => {
  it("keeps browser readiness in the panel instead of rendering internal JSON", () => {
    const { container } = render(
      <PartSwitch
        {...defaultProps}
        part={
          {
            type: "data-browser-readiness",
            data: { reason: "browser_consent_required: Allow Browser" },
          } as any
        }
      />,
    );
    expect(container.textContent).toBe("");
  });
  const defaultProps = {
    role: "user" as UIMessage["role"],
    onSendFollowUp: vi.fn(),
    toolsMetadata: {},
    toolServerMap: {},
    pipWidgetId: null,
    fullscreenWidgetId: null,
    onRequestPip: vi.fn(),
    onExitPip: vi.fn(),
    onRequestFullscreen: vi.fn(),
    onExitFullscreen: vi.fn(),
  };

  it("tags a recorded click with its turn and the clicked element's text", () => {
    mockDetectUIType.mockReturnValue("mcp-apps");
    const onRecorderStep = vi.fn();
    render(
      <PartSwitch
        {...defaultProps}
        part={{
          type: "dynamic-tool",
          toolName: "search_flights",
          toolCallId: "call-7",
          state: "output-available",
          input: {},
          output: { content: [] },
        } as any}
        toolsMetadata={{
          search_flights: { ui: { resourceUri: "ui://widget/flights.html" } },
        }}
        recordCapable
        resolvePromptIndex={() => 2}
        onRecorderStep={onRecorderStep}
      />,
    );
    const step = { kind: "click", target: { testId: "fare-row" } };
    mockWidgetReplay.mock.calls.at(-1)?.[0].onRecorderStep(step, "LA2045 · $412");
    expect(onRecorderStep).toHaveBeenCalledWith({
      promptIndex: 2,
      toolName: "search_flights",
      toolCallId: "call-7",
      step,
      elementText: "LA2045 · $412",
    });
  });

  it("uses the gated widget route for context delivered in AI SDK result metadata", async () => {
    mockDetectUIType.mockReturnValue("mcp-apps");
    const originalResult = { content: [], structuredContent: { count: 7 }, _meta: { private: "widget-only" } };
    const context = {
      owner: {
        kind: "chat",
        userId: "user",
        serverId: "server",
        harnessSessionId: "lane",
      },
      parentExecutionId: "parent",
    };
    // The part reaches servers only through the page's services.
    const servers = { callTool: vi.fn(), executeToolApi: vi.fn() };
    render(
      <PartSwitch
        {...defaultProps}
        part={{
          type: "dynamic-tool",
          toolName: "qa_read",
          toolCallId: "call",
          state: "output-available",
          input: {},
          output: { type: "text", value: "model projection" },
          resultProviderMetadata: { mcpjam: { widgetContext: context, originalResult } },
        }}
      />,
      { wrapper: withPageServices({ servers }) },
    );
    const rendered = mockWidgetReplay.mock.calls.at(-1)?.[0];
    expect(rendered).toBeDefined();
    expect(rendered.toolOutput).toEqual(originalResult);
    expect(rendered.rawOutput).toEqual(originalResult);
    await rendered.onCallTool("qa_write", {});
    expect(mockForwardedWidgetCall).toHaveBeenCalledWith(
      context,
      "qa_write",
      {},
    );
    expect(servers.callTool).not.toHaveBeenCalled();
  });

  it("names the App when its ui/message sends a follow-up", () => {
    mockDetectUIType.mockReturnValue("mcp-apps");
    const onSendFollowUp = vi.fn();
    render(
      <PartSwitch
        {...defaultProps}
        onSendFollowUp={onSendFollowUp}
        part={{
          type: "dynamic-tool",
          toolName: "create_view",
          toolCallId: "toolu_open",
          state: "output-available",
          input: {},
          output: { content: [] },
          callProviderMetadata: { mcpjam: { serverId: "srv_1" } },
        }}
      />,
    );
    mockWidgetReplay.mock.calls.at(-1)?.[0].onSendFollowUp("Explain this");
    expect(onSendFollowUp).toHaveBeenCalledWith("Explain this", {
      toolCallId: "toolu_open",
      toolName: "create_view",
      serverId: "srv_1",
    });
  });

  it("opens an attributed App result without a current catalog entry", () => {
    mockDetectUIType.mockReturnValue(null);
    const marker = {
      instanceToken: "a".repeat(43), projectId: "project", workspaceId: "workspace",
      serverId: "server-1", hostId: "chatgpt",
    };
    const originalResult = {
      content: [{ type: "text", text: "Diagram displayed" }],
      structuredContent: { checkpointId: "drawing" },
      _meta: { "mcpjam/model-app": marker },
    };
    const part = {
      type: "dynamic-tool" as const, toolName: "create_view", toolCallId: "draw",
      input: {}, state: "output-available" as const,
      output: { output: { content: originalResult.content } },
      callProviderMetadata: { mcpjam: { serverId: "other-server" } },
      resultProviderMetadata: { mcpjam: { resultPresentation: true, originalResult } },
    };
    const view = render(<PartSwitch {...defaultProps} part={part} />);
    expect(view.queryByTestId("widget-replay")).toBeNull();
    view.rerender(<PartSwitch {...defaultProps} part={{
      ...part, callProviderMetadata: { mcpjam: { serverId: marker.serverId } },
    }} />);
    expect(screen.getByTestId("widget-replay")).toBeInTheDocument();
    expect(mockWidgetReplay.mock.calls.at(-1)?.[0].rawOutput).toEqual(originalResult);
  });

  it("renders titled App text as one labeled item and mention references using the same chip", () => {
    const view = render(
      <PartSwitch
        {...defaultProps}
        part={
          {
            type: "data-plugin-message-text",
            data: { title: "Triangle", text: "selected triangle detail" },
          } as any
        }
      />,
    );
    expect(screen.getByText("Triangle")).toBeInTheDocument();
    expect(view.container.querySelector("details summary")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /Remove/ }),
    ).not.toBeInTheDocument();
    view.rerender(
      <PartSwitch
        {...defaultProps}
        part={
          {
            type: "data-plugin-mention",
            data: {
              serverId: "s",
              toolName: "mentions",
              item: {
                type: "resource_link",
                uri: "fixture://part",
                name: "Part",
              },
            },
          } as any
        }
      />,
    );
    expect(screen.getByText("Part")).toBeInTheDocument();
    expect(view.container.querySelector("a")).toBeNull();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mockDetectUIType.mockReturnValue(null);
  });

  it.each(["openai-apps", "mcp-apps", "both", null])(
    "keeps recorded widgets static under placeholder policy (%s)",
    (uiType) => {
      mockDetectUIType.mockReturnValue(uiType);
      const fetch = vi.spyOn(globalThis, "fetch");
      const sendFollowUp = vi.fn();
      const modelContextUpdate = vi.fn();
      const servers = { callTool: vi.fn(), executeToolApi: vi.fn() };
      const { container } = render(
        <PartSwitch
          {...defaultProps}
          role="assistant"
          interactive={false}
          onSendFollowUp={sendFollowUp}
          onModelContextUpdate={modelContextUpdate}
          widgetPolicy="placeholder"
          part={
            {
              type: "dynamic-tool",
              toolName: "search",
              toolCallId: "call-123",
              state: "output-available",
              input: {},
              output: { answer: 42 },
            } as any
          }
          toolRenderOverrides={
            {
              "call-123": {
                resourceUri: "ui://search",
                cachedWidgetHtmlUrl: "https://example.com/widget",
                frozenScreenshotUrl: "https://example.com/screenshot",
              },
            } as any
          }
        />,
        { wrapper: withPageServices({ servers }) },
      );
      expect(
        container.querySelector('[data-widget-placeholder="true"]'),
      ).not.toBeNull();
      expect(screen.queryByTestId("tool-part")).not.toBeInTheDocument();
      expect(mockToolPart).not.toHaveBeenCalled();
      expect(mockWidgetReplay).not.toHaveBeenCalled();
      expect(container.querySelector("iframe, img")).toBeNull();
      expect(fetch).not.toHaveBeenCalled();
      expect(servers.callTool).not.toHaveBeenCalled();
      expect(servers.executeToolApi).not.toHaveBeenCalled();
      expect(sendFollowUp).not.toHaveBeenCalled();
      expect(modelContextUpdate).not.toHaveBeenCalled();
      fetch.mockRestore();
    },
  );

  it.each([null, "browser_consent_required"])(
    "hides internal browser readiness (%s)",
    (reason) => {
      const { container } = render(
        <PartSwitch
          {...defaultProps}
          part={{ type: "data-browser-readiness", data: { reason } } as any}
        />,
      );
      expect(container.textContent).toBe("");
    },
  );

  describe("text parts", () => {
    it("renders TextPart for text type", () => {
      const part = { type: "text", text: "Hello world" };

      render(<PartSwitch {...defaultProps} part={part as any} />);

      expect(screen.getByTestId("text-part")).toBeInTheDocument();
      expect(screen.getByTestId("text-part")).toHaveTextContent("Hello world");
    });

    it("passes role to TextPart", () => {
      const part = { type: "text", text: "Hello" };

      render(
        <PartSwitch {...defaultProps} part={part as any} role="assistant" />,
      );

      expect(screen.getByTestId("text-part")).toHaveAttribute(
        "data-role",
        "assistant",
      );
    });
  });

  describe("reasoning parts", () => {
    it("renders ReasoningPart for reasoning type", () => {
      const part = {
        type: "reasoning",
        text: "Thinking...",
        state: "thinking",
      };

      render(<PartSwitch {...defaultProps} part={part as any} />);

      expect(screen.getByTestId("reasoning-part")).toBeInTheDocument();
      expect(screen.getByTestId("reasoning-part")).toHaveTextContent(
        "Thinking...",
      );
    });

    it("passes state to ReasoningPart", () => {
      const part = { type: "reasoning", text: "Done", state: "done" };

      render(<PartSwitch {...defaultProps} part={part as any} />);

      expect(screen.getByTestId("reasoning-part")).toHaveAttribute(
        "data-state",
        "done",
      );
    });

    it("passes reasoning display mode to ReasoningPart", () => {
      const part = {
        type: "reasoning",
        text: "Hidden in traces",
        state: "done",
      };

      render(
        <PartSwitch
          {...defaultProps}
          part={part as any}
          reasoningDisplayMode="collapsed"
        />,
      );

      expect(screen.getByTestId("reasoning-part")).toHaveAttribute(
        "data-display-mode",
        "collapsed",
      );
    });

    it("passes collapsible reasoning display mode to ReasoningPart", () => {
      const part = {
        type: "reasoning",
        text: "Owner thread reasoning",
        state: "done",
      };

      render(
        <PartSwitch
          {...defaultProps}
          part={part as any}
          reasoningDisplayMode="collapsible"
        />,
      );

      expect(screen.getByTestId("reasoning-part")).toHaveAttribute(
        "data-display-mode",
        "collapsible",
      );
    });
  });

  describe("file parts", () => {
    it("renders FilePart for file type", () => {
      const part = { type: "file", filename: "test.txt", data: "content" };

      render(<PartSwitch {...defaultProps} part={part as any} />);

      expect(screen.getByTestId("file-part")).toBeInTheDocument();
    });
  });

  describe("source parts", () => {
    it("renders SourceUrlPart for source-url type", () => {
      const part = { type: "source-url", url: "https://example.com" };

      render(<PartSwitch {...defaultProps} part={part as any} />);

      expect(screen.getByTestId("source-url-part")).toBeInTheDocument();
      expect(screen.getByTestId("source-url-part")).toHaveTextContent(
        "https://example.com",
      );
    });

    it("renders SourceDocumentPart for source-document type", () => {
      const part = { type: "source-document", title: "Doc Title" };

      render(<PartSwitch {...defaultProps} part={part as any} />);

      expect(screen.getByTestId("source-document-part")).toBeInTheDocument();
      expect(screen.getByTestId("source-document-part")).toHaveTextContent(
        "Doc Title",
      );
    });
  });

  describe("step-start parts", () => {
    it("returns null for step-start type", () => {
      const part = { type: "step-start" };

      const { container } = render(
        <PartSwitch {...defaultProps} part={part as any} />,
      );

      expect(container.firstChild).toBeNull();
    });
  });

  describe("unknown parts", () => {
    it("renders JsonPart for unknown types", () => {
      const part = { type: "unknown-type", data: { foo: "bar" } };

      render(<PartSwitch {...defaultProps} part={part as any} />);

      expect(screen.getByTestId("json-part")).toBeInTheDocument();
      expect(screen.getByTestId("json-part")).toHaveAttribute(
        "data-label",
        "Unknown part",
      );
    });
  });

  describe("data parts", () => {
    it("renders JsonPart for data parts", () => {
      const part = { type: "custom-data", data: { value: 123 } };

      render(<PartSwitch {...defaultProps} part={part as any} />);

      expect(screen.getByTestId("json-part")).toBeInTheDocument();
    });
  });

  describe("tool parts", () => {
    it("renders ToolPart for tool-invocation type", () => {
      const part = {
        type: "tool-invocation",
        toolName: "read_file",
        toolCallId: "call-1",
        state: "output-available",
        input: { path: "/test.txt" },
        output: { content: "file content" },
      };

      render(
        <PartSwitch
          {...defaultProps}
          part={part as any}
          toolsMetadata={{}}
          toolServerMap={{}}
        />,
      );

      expect(screen.getByTestId("tool-part")).toBeInTheDocument();
    });

    it("passes provider metadata server id to tool parts", () => {
      const part = {
        type: "dynamic-tool",
        toolName: "qa_return_linked_image_resource",
        toolCallId: "call-1",
        state: "output-available",
        input: {},
        output: {
          content: [
            {
              type: "resource_link",
              uri: "example://linked-image.png",
              mimeType: "image/png",
            },
          ],
        },
        callProviderMetadata: {
          mcpjam: { serverId: "qa-server" },
        },
      };

      render(
        <PartSwitch
          {...defaultProps}
          part={part as any}
          toolsMetadata={{}}
          toolServerMap={{}}
        />,
      );

      expect(screen.getByTestId("tool-part")).toHaveAttribute(
        "data-server-id",
        "qa-server",
      );
    });

    it("addresses a managed turn's server by its local name", () => {
      // A local managed turn tags the call with the Convex id; this app's
      // own connections are keyed by name.
      setApiContext({
        projectId: "project-1",
        serverIdsByName: { "qa-server": "convex-server-1" },
      });
      try {
        const part = {
          type: "dynamic-tool",
          toolName: "qa_return_linked_image_resource",
          toolCallId: "call-1",
          state: "output-available",
          input: {},
          output: { content: [] },
          callProviderMetadata: {
            mcpjam: { serverId: "convex-server-1" },
          },
        };

        render(
          <PartSwitch
            {...defaultProps}
            part={part as any}
            toolsMetadata={{}}
            toolServerMap={{}}
          />,
        );

        expect(screen.getByTestId("tool-part")).toHaveAttribute(
          "data-server-id",
          "qa-server",
        );
      } finally {
        setApiContext(null);
      }
    });

    it("passes raw MCP result to tool parts instead of model-visible output", () => {
      const modelOutput = {
        type: "content",
        value: [{ type: "media", data: "aGVsbG8=", mediaType: "image/png" }],
      };
      const rawResult = {
        content: [
          {
            type: "resource",
            resource: {
              uri: "example://embedded-image.png",
              blob: "aGVsbG8=",
              mimeType: "image/png",
            },
          },
        ],
      };
      const part = {
        type: "dynamic-tool",
        toolName: "qa_return_embedded_image_resource",
        toolCallId: "call-1",
        state: "output-available",
        input: {},
        output: modelOutput,
        result: rawResult,
      };

      render(
        <PartSwitch
          {...defaultProps}
          part={part as any}
          toolsMetadata={{}}
          toolServerMap={{}}
        />,
      );

      expect(screen.getByTestId("tool-part")).toHaveAttribute(
        "data-raw-output",
        JSON.stringify(rawResult),
      );
    });

    it.each([
      "input-streaming",
      "input-available",
      "approval-requested",
      "approval-responded",
      "output-denied",
      "output-error",
    ])("does not mount an App for a pending/failed model tool: %s", (state) => {
      mockDetectUIType.mockReturnValue("mcp-apps");
      render(
        <PartSwitch
          {...defaultProps}
          part={
            {
              type: "tool-invocation",
              toolName: "pickFile",
              toolCallId: "pending-form",
              state,
              input: {},
            } as any
          }
          toolsMetadata={{ pickFile: { ui: { resourceUri: "ui://pick" } } }}
        />,
      );
      expect(mockWidgetReplay).not.toHaveBeenCalled();
      expect(screen.getByTestId("tool-part")).toBeInTheDocument();
    });
    it("mounts only after a pending model form succeeds and does not mount error results", () => {
      mockDetectUIType.mockReturnValue("mcp-apps");
      const part = {
        type: "tool-invocation",
        toolName: "pickFile",
        toolCallId: "pending-form",
        state: "input-available",
        input: {},
      };
      const view = render(<PartSwitch {...defaultProps} part={part as any} />);
      expect(mockWidgetReplay).not.toHaveBeenCalled();
      view.rerender(
        <PartSwitch
          {...defaultProps}
          part={
            {
              ...part,
              state: "output-available",
              output: { isError: true, content: [] },
            } as any
          }
        />,
      );
      expect(mockWidgetReplay).not.toHaveBeenCalled();
      view.rerender(
        <PartSwitch
          {...defaultProps}
          part={
            {
              ...part,
              state: "output-available",
              output: { content: [] },
            } as any
          }
        />,
      );
      expect(mockWidgetReplay).toHaveBeenCalledOnce();
    });

    it.each(["error-text", "error-json"])(
      "does not mount a guest after owned execution fails with %s",
      (type) => {
        mockDetectUIType.mockReturnValue("mcp-apps");
        render(
          <PartSwitch
            {...defaultProps}
            part={
              {
                type: "tool-invocation",
                toolName: "cad.tray",
                toolCallId: "owned-failed",
                state: "output-available",
                output: { type, value: "INSTANCE_BINDING_UNAVAILABLE" },
              } as any
            }
          />,
        );
        expect(mockWidgetReplay).not.toHaveBeenCalled();
        expect(screen.getByTestId("tool-part")).toBeInTheDocument();
      },
    );

    describe("host capability gate (Bug 1)", () => {
      it("renders WidgetReplay when the host advertises the MCP UI extension", () => {
        mockDetectUIType.mockReturnValue("mcp-apps");
        const part = {
          type: "tool-invocation",
          toolName: "create_view",
          toolCallId: "call-1",
          state: "output-available",
          input: { title: "Flow" },
          output: { content: "saved" },
        };
        const caps = {
          extensions: {
            [MCP_UI_EXTENSION_ID]: {
              mimeTypes: ["text/html;profile=mcp-app"],
            },
          },
        };
        render(
          <ActiveHostCapsResolverProvider value={() => caps}>
            <PartSwitch
              {...defaultProps}
              part={part as any}
              toolsMetadata={{
                create_view: {
                  ui: { resourceUri: "ui://widget/create-view.html" },
                },
              }}
            />
          </ActiveHostCapsResolverProvider>,
        );
        expect(screen.getByTestId("widget-replay")).toBeInTheDocument();
      });

      it("falls through to ToolPart when the host strips the UI extension (Codex)", () => {
        mockDetectUIType.mockReturnValue("mcp-apps");
        const part = {
          type: "tool-invocation",
          toolName: "create_view",
          toolCallId: "call-1",
          state: "output-available",
          input: { title: "Flow" },
          output: { content: "saved" },
        };
        // Mirrors the Codex catalog host definition's REPLACE (not spread) of
        // clientCapabilities.
        const codexCaps = { elicitation: {} };
        render(
          <ActiveHostCapsResolverProvider value={() => codexCaps}>
            <PartSwitch
              {...defaultProps}
              part={part as any}
              toolsMetadata={{
                create_view: {
                  ui: { resourceUri: "ui://widget/create-view.html" },
                },
              }}
            />
          </ActiveHostCapsResolverProvider>,
        );
        expect(screen.queryByTestId("widget-replay")).not.toBeInTheDocument();
        expect(screen.getByTestId("tool-part")).toBeInTheDocument();
      });

      it("renders WidgetReplay when no host is in scope (legacy surfaces)", () => {
        // No provider — context default is `undefined`, which preserves
        // historical tool-metadata-only behavior.
        mockDetectUIType.mockReturnValue("mcp-apps");
        const part = {
          type: "tool-invocation",
          toolName: "create_view",
          toolCallId: "call-1",
          state: "output-available",
          input: { title: "Flow" },
          output: { content: "saved" },
        };
        render(
          <PartSwitch
            {...defaultProps}
            part={part as any}
            toolsMetadata={{
              create_view: {
                ui: { resourceUri: "ui://widget/create-view.html" },
              },
            }}
          />,
        );
        expect(screen.getByTestId("widget-replay")).toBeInTheDocument();
      });
    });

    it("reuses WidgetReplay for offline widget overrides", () => {
      mockDetectUIType.mockReturnValue("mcp-apps");
      const part = {
        type: "tool-invocation",
        toolName: "create_view",
        toolCallId: "call-1",
        state: "output-available",
        input: { title: "Flow" },
        output: { content: "saved" },
      };

      render(
        <PartSwitch
          {...defaultProps}
          part={part as any}
          toolsMetadata={{
            create_view: {
              ui: { resourceUri: "ui://widget/create-view.html" },
            },
          }}
          toolRenderOverrides={{
            "call-1": {
              serverId: "server-1",
              isOffline: true,
              cachedWidgetHtmlUrl: "https://storage.example.com/widget.html",
              resourceUri: "ui://widget/create-view.html",
              toolMetadata: {
                ui: { resourceUri: "ui://widget/create-view.html" },
              },
            },
          }}
        />,
      );

      expect(screen.getByTestId("widget-replay")).toBeInTheDocument();
      expect(screen.getByTestId("widget-replay")).toHaveAttribute(
        "data-cached-url",
        "https://storage.example.com/widget.html",
      );
      expect(mockWidgetReplay).toHaveBeenCalledWith(
        expect.objectContaining({
          toolName: "create_view",
          renderOverride: expect.objectContaining({
            cachedWidgetHtmlUrl: "https://storage.example.com/widget.html",
          }),
        }),
      );
    });

    it("gives a reopened App the raw result from a toolOutput-only override", () => {
      mockDetectUIType.mockReturnValue("mcp-apps");
      const modelCopy = {
        type: "json",
        value: { content: [{ type: "text", text: "Showing card Visa" }] },
      };
      const rawResult = {
        content: [{ type: "text", text: "Showing card Visa" }],
        structuredContent: { card: "Visa" },
        _meta: { ui: { resourceUri: "ui://repro/card.html" } },
      };
      const part = {
        type: "dynamic-tool",
        toolName: "show_card",
        toolCallId: "call-card",
        state: "output-available",
        input: { name: "Visa" },
        output: modelCopy,
      };

      render(
        <PartSwitch
          {...defaultProps}
          part={part as any}
          toolsMetadata={{
            show_card: { ui: { resourceUri: "ui://repro/card.html" } },
          }}
          toolRenderOverrides={{ "call-card": { toolOutput: rawResult } }}
        />,
      );

      const rendered = mockWidgetReplay.mock.calls.at(-1)?.[0];
      expect(rendered.toolOutput).toEqual(rawResult);
      expect(rendered.rawOutput).toEqual(modelCopy);
    });

    it("uses recorded diagnostics and hides live controls for frozen widgets", () => {
      mockDetectUIType.mockReturnValue("mcp-apps");
      const part = {
        type: "tool-invocation",
        toolName: "create_view",
        toolCallId: "call-frozen",
        state: "output-available",
        input: { title: "Flow" },
        output: { content: "saved" },
      };

      render(
        <PartSwitch
          {...defaultProps}
          part={part as any}
          interactive
          showInlineEdit
          displayMode="inline"
          onDisplayModeChange={vi.fn()}
          toolsMetadata={{
            create_view: {
              ui: { resourceUri: "ui://widget/create-view.html" },
            },
          }}
          toolRenderOverrides={{
            "call-frozen": {
              frozenScreenshotUrl: "https://storage.example.com/widget.png",
              widgetCsp: { connectDomains: ["https://api.example.com"] },
              widgetPermissions: { clipboardWrite: {} },
              widgetPermissive: false,
              prefersBorder: true,
              recordedWidgetErrors: {
                consoleErrors: ["TypeError: broken"],
                blockedRequests: ["https://blocked.example.com"],
              },
            },
          }}
        />,
      );

      expect(screen.getByTestId("frozen-widget-replay")).toBeInTheDocument();
      expect(screen.queryByTestId("widget-replay")).not.toBeInTheDocument();
      expect(mockToolPart).toHaveBeenCalledWith(
        expect.objectContaining({
          displayMode: undefined,
          onDisplayModeChange: undefined,
          allowInlineEdit: false,
          recordedWidgetDiagnostics: {
            resourceUri: "ui://widget/create-view.html",
            csp: { connectDomains: ["https://api.example.com"] },
            permissions: { clipboardWrite: {} },
            permissive: false,
            prefersBorder: true,
            consoleErrors: ["TypeError: broken"],
            blockedRequests: ["https://blocked.example.com"],
          },
        }),
      );
    });

    it("keeps display modes, diagnostics, and edit enabled for live widgets", () => {
      mockDetectUIType.mockReturnValue("mcp-apps");
      const onDisplayModeChange = vi.fn();
      const part = {
        type: "tool-invocation",
        toolName: "create_view",
        toolCallId: "call-live",
        state: "output-available",
        input: { title: "Flow" },
        output: { content: "saved" },
      };

      render(
        <PartSwitch
          {...defaultProps}
          part={part as any}
          interactive
          showInlineEdit
          displayMode="inline"
          onDisplayModeChange={onDisplayModeChange}
          toolsMetadata={{
            create_view: {
              ui: { resourceUri: "ui://widget/create-view.html" },
            },
          }}
        />,
      );

      expect(screen.getByTestId("widget-replay")).toBeInTheDocument();
      expect(mockToolPart).toHaveBeenCalledWith(
        expect.objectContaining({
          displayMode: "inline",
          onDisplayModeChange,
          allowInlineEdit: true,
          recordedWidgetDiagnostics: undefined,
        }),
      );
    });

    it("shows an eval run's recorded errors next to the live App", () => {
      mockDetectUIType.mockReturnValue("mcp-apps");
      const part = {
        type: "tool-invocation",
        toolName: "create_view",
        toolCallId: "call-saved",
        state: "output-available",
        input: { title: "Flow" },
        output: { content: "saved" },
      };

      render(
        <PartSwitch
          {...defaultProps}
          part={part as any}
          toolsMetadata={{
            create_view: {
              ui: { resourceUri: "ui://widget/create-view.html" },
            },
          }}
          toolRenderOverrides={{
            "call-saved": {
              cachedWidgetHtmlUrl: "https://storage.example.com/widget.html",
              recordedWidgetErrors: {
                consoleErrors: ["TypeError: broken"],
                blockedRequests: [],
              },
            },
          }}
        />,
      );

      expect(screen.getByTestId("widget-replay")).toBeInTheDocument();
      expect(mockToolPart).toHaveBeenCalledWith(
        expect.objectContaining({
          recordedWidgetDiagnostics: expect.objectContaining({
            consoleErrors: ["TypeError: broken"],
          }),
        }),
      );
    });

    it.each([
      ["the live App can render", "mcp-apps", "widget-replay"],
      ["the live App can't render here", null, "frozen-widget-replay"],
    ])(
      "uses an eval run's backup picture only when needed: %s",
      (_label, uiType, shownTestId) => {
        mockDetectUIType.mockReturnValue(uiType);
        render(
          <PartSwitch
            {...defaultProps}
            part={
              {
                type: "tool-invocation",
                toolName: "create_view",
                toolCallId: "call-backup",
                state: "output-available",
                input: {},
                output: { content: "saved" },
              } as any
            }
            toolRenderOverrides={{
              "call-backup": {
                cachedWidgetHtmlUrl: "https://storage.example.com/widget.html",
                fallbackScreenshotUrl: "https://storage.example.com/widget.png",
              },
            }}
          />,
        );
        expect(screen.getByTestId(shownTestId)).toBeInTheDocument();
        const hiddenTestId =
          shownTestId === "widget-replay" ? "frozen-widget-replay" : "widget-replay";
        expect(screen.queryByTestId(hiddenTestId)).not.toBeInTheDocument();
      },
    );

    it("gives a read-only eval replay no tool or message handlers", () => {
      mockDetectUIType.mockReturnValue("mcp-apps");
      render(
        <PartSwitch
          {...defaultProps}
          part={
            {
              type: "tool-invocation",
              toolName: "create_view",
              toolCallId: "call-replay",
              state: "output-available",
              input: {},
              output: { content: "saved" },
            } as any
          }
          toolRenderOverrides={{
            "call-replay": {
              cachedWidgetHtmlUrl: "https://storage.example.com/widget.html",
              fallbackScreenshotUrl: "https://storage.example.com/widget.png",
              readOnly: true,
            },
          }}
        />,
      );
      const rendered = mockWidgetReplay.mock.calls.at(-1)?.[0];
      expect(rendered).toBeDefined();
      expect(rendered.onCallTool).toBeUndefined();
      expect(rendered.onSendFollowUp).toBeUndefined();
      expect(mockToolPart).toHaveBeenCalledWith(
        expect.objectContaining({ keepLiveWidgetDiagnostics: true }),
      );
    });

    // SEP-1865 `ui/notifications/request-teardown`: once the host has
    // honored the widget's teardown request, its toolCallId lands in
    // `tornDownWidgetIds` on the Thread. PartSwitch must
    // short-circuit to the plain ToolPart so the iframe unmounts and
    // MCPAppsRenderer's cleanup runs the graceful
    // `bridge.teardownResource` round-trip.
    describe("SEP-1865 teardown dismissal", () => {
      const dismissedPart = {
        type: "tool-invocation",
        toolName: "create_view",
        toolCallId: "call-1",
        state: "output-available",
        input: { title: "Flow" },
        output: { content: "saved" },
      };
      const widgetMetadata = {
        create_view: {
          ui: { resourceUri: "ui://widget/create-view.html" },
        },
      };

      it("renders ToolPart (not WidgetReplay) when toolCallId is dismissed", () => {
        mockDetectUIType.mockReturnValue("mcp-apps");
        render(
          <PartSwitch
            {...defaultProps}
            part={dismissedPart as any}
            toolsMetadata={widgetMetadata}
            tornDownWidgetIds={new Set(["call-1"])}
          />,
        );
        expect(screen.queryByTestId("widget-replay")).not.toBeInTheDocument();
        expect(screen.getByTestId("tool-part")).toBeInTheDocument();
      });

      it("shows no backup picture for a dismissed eval App", () => {
        mockDetectUIType.mockReturnValue("mcp-apps");
        render(
          <PartSwitch
            {...defaultProps}
            part={dismissedPart as any}
            toolsMetadata={widgetMetadata}
            tornDownWidgetIds={new Set(["call-1"])}
            toolRenderOverrides={{
              "call-1": {
                cachedWidgetHtmlUrl: "https://storage.example.com/widget.html",
                fallbackScreenshotUrl: "https://storage.example.com/widget.png",
              },
            }}
          />,
        );
        expect(screen.queryByTestId("frozen-widget-replay")).not.toBeInTheDocument();
        expect(screen.getByTestId("tool-part")).toBeInTheDocument();
      });

      it("still renders WidgetReplay when the dismissed set does not match", () => {
        mockDetectUIType.mockReturnValue("mcp-apps");
        render(
          <PartSwitch
            {...defaultProps}
            part={dismissedPart as any}
            toolsMetadata={widgetMetadata}
            tornDownWidgetIds={new Set(["other-call"])}
          />,
        );
        expect(screen.getByTestId("widget-replay")).toBeInTheDocument();
      });

      it("forwards onRequestTeardown to WidgetReplay", () => {
        mockDetectUIType.mockReturnValue("mcp-apps");
        const handleTeardown = vi.fn();
        render(
          <PartSwitch
            {...defaultProps}
            part={dismissedPart as any}
            toolsMetadata={widgetMetadata}
            onRequestTeardown={handleTeardown}
          />,
        );
        expect(mockWidgetReplay).toHaveBeenCalledWith(
          expect.objectContaining({ onRequestTeardown: handleTeardown }),
        );
      });
    });
  });
});
