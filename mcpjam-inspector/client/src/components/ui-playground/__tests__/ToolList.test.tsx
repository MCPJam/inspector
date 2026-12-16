import { makeAppInstance } from "@/test/factories";
import { deriveAppPaneTools } from "@/components/playground/app-pane-tools";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { Tool } from "@modelcontextprotocol/client";
import { ToolList } from "../ToolList";

vi.mock("../../ui/search-input", () => ({
  SearchInput: ({
    value,
    onValueChange,
    placeholder,
  }: {
    value: string;
    onValueChange: (value: string) => void;
    placeholder: string;
  }) => (
    <input
      aria-label="search tools"
      placeholder={placeholder}
      value={value}
      onChange={(e) => onValueChange(e.target.value)}
    />
  ),
}));

const { navigate } = vi.hoisted(() => ({ navigate: vi.fn() }));

vi.mock("@/lib/app-navigation", () => ({
  useAppNavigate: () => navigate,
  routePaths: { servers: "/servers" },
}));

vi.mock("@mcpjam/design-system/tooltip", () => ({
  Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  TooltipTrigger: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
  TooltipContent: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
}));

const makeTool = (name: string, meta?: Record<string, unknown>): Tool =>
  ({
    name,
    description: `${name} description`,
    inputSchema: {
      type: "object",
      properties: {},
    },
    ...(meta ? { _meta: meta } : {}),
  }) as Tool;

const defaultProps = {
  toolNames: [] as string[],
  filteredToolNames: [] as string[],
  tools: {} as Record<string, Tool>,
  selectedToolName: null as string | null,
  fetchingTools: false,
  searchQuery: "",
  onSearchQueryChange: vi.fn(),
  onSelectTool: vi.fn(),
  onCollapseList: vi.fn(),
};

describe("ToolList", () => {
  beforeEach(() => {
    navigate.mockClear();
  });

  it("keeps the reference collapsed without hiding the empty server state", () => {
    const onSelectBuiltin = vi.fn();
    render(
      <ToolList
        {...defaultProps}
        hasConnectedServer={false}
        builtinTools={[{ key: "artifact", name: "Artifact" }]}
        onSelectBuiltin={onSelectBuiltin}
      />,
    );

    expect(
      screen.getByRole("button", { name: "Connect a server" }),
    ).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Artifact" }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Agent tool reference" }));
    fireEvent.click(screen.getByRole("button", { name: "Artifact" }));
    expect(onSelectBuiltin).toHaveBeenCalledWith("artifact");
  });

  // ── Selection behavior ──

  it("allows selecting a non-UI tool", () => {
    const onSelectTool = vi.fn();

    render(
      <ToolList
        {...defaultProps}
        tools={{ read_me: makeTool("read_me") }}
        toolNames={["read_me"]}
        filteredToolNames={["read_me"]}
        onSelectTool={onSelectTool}
      />,
    );

    const toolButton = screen.getByRole("button", { name: /read_me/i });
    expect(toolButton).toBeEnabled();

    fireEvent.click(toolButton);
    expect(onSelectTool).toHaveBeenCalledWith("read_me");
  });

  it("allows selecting a UI-capable tool", () => {
    const onSelectTool = vi.fn();

    render(
      <ToolList
        {...defaultProps}
        tools={{
          render_chart: makeTool("render_chart", {
            "openai/outputTemplate": "ui://chart/template.html",
          }),
        }}
        toolNames={["render_chart"]}
        filteredToolNames={["render_chart"]}
        onSelectTool={onSelectTool}
      />,
    );

    const toolButton = screen.getByRole("button", { name: /render_chart/i });
    expect(toolButton).toBeEnabled();

    fireEvent.click(toolButton);
    expect(onSelectTool).toHaveBeenCalledWith("render_chart");
  });

  it("collapses when clicking an already selected tool", () => {
    const onCollapseList = vi.fn();

    render(
      <ToolList
        {...defaultProps}
        tools={{ read_me: makeTool("read_me") }}
        toolNames={["read_me"]}
        filteredToolNames={["read_me"]}
        selectedToolName="read_me"
        onCollapseList={onCollapseList}
      />,
    );

    const toolButton = screen.getByRole("button", { name: /read_me/i });
    fireEvent.click(toolButton);

    expect(onCollapseList).toHaveBeenCalled();
  });

  it("applies selected styling to the active tool", () => {
    render(
      <ToolList
        {...defaultProps}
        tools={{ read_me: makeTool("read_me") }}
        toolNames={["read_me"]}
        filteredToolNames={["read_me"]}
        selectedToolName="read_me"
      />,
    );

    const toolButton = screen.getByRole("button", { name: /read_me/i });
    expect(toolButton.className).toContain("bg-primary/10");
  });

  it("does not apply selected styling to unselected tools", () => {
    render(
      <ToolList
        {...defaultProps}
        tools={{ read_me: makeTool("read_me") }}
        toolNames={["read_me"]}
        filteredToolNames={["read_me"]}
        selectedToolName={null}
      />,
    );

    const toolButton = screen.getByRole("button", { name: /read_me/i });
    expect(toolButton.className).not.toContain("bg-primary/10");
  });

  // ── Disabled tooltip removal ──

  it("does not render disabled tooltip copy for non-UI tools", () => {
    render(
      <ToolList
        {...defaultProps}
        tools={{ read_me: makeTool("read_me") }}
        toolNames={["read_me"]}
        filteredToolNames={["read_me"]}
      />,
    );

    expect(
      screen.queryByText("This tool runs in chat only"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText("This tool doesn't support UI rendering"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText("(No ChatGPT Apps or MCP Apps metadata)"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText("(No UI metadata to render a widget)"),
    ).not.toBeInTheDocument();
  });

  // ── UI type badges ──

  it("shows ChatGPT Apps badge for OpenAI SDK tools", () => {
    render(
      <ToolList
        {...defaultProps}
        tools={{
          my_tool: makeTool("my_tool", {
            "openai/outputTemplate": "ui://widget/template.html",
          }),
        }}
        toolNames={["my_tool"]}
        filteredToolNames={["my_tool"]}
      />,
    );

    expect(screen.getByAltText("ChatGPT Apps")).toBeInTheDocument();
    expect(screen.queryByAltText("MCP Apps")).not.toBeInTheDocument();
  });

  it("shows MCP Apps badge for MCP Apps tools", () => {
    render(
      <ToolList
        {...defaultProps}
        tools={{
          my_tool: makeTool("my_tool", {
            ui: { resourceUri: "ui://app/render.html" },
          }),
        }}
        toolNames={["my_tool"]}
        filteredToolNames={["my_tool"]}
      />,
    );

    expect(screen.getByAltText("MCP Apps")).toBeInTheDocument();
    expect(screen.queryByAltText("ChatGPT Apps")).not.toBeInTheDocument();
  });

  it("shows both badges for tools supporting OpenAI SDK and MCP Apps", () => {
    render(
      <ToolList
        {...defaultProps}
        tools={{
          my_tool: makeTool("my_tool", {
            "openai/outputTemplate": "ui://widget/template.html",
            ui: { resourceUri: "ui://app/render.html" },
          }),
        }}
        toolNames={["my_tool"]}
        filteredToolNames={["my_tool"]}
      />,
    );

    expect(screen.getByAltText("ChatGPT Apps")).toBeInTheDocument();
    expect(screen.getByAltText("MCP Apps")).toBeInTheDocument();
  });

  it("does not show any badges for non-UI tools", () => {
    render(
      <ToolList
        {...defaultProps}
        tools={{ plain: makeTool("plain") }}
        toolNames={["plain"]}
        filteredToolNames={["plain"]}
      />,
    );

    expect(screen.queryByAltText("ChatGPT Apps")).not.toBeInTheDocument();
    expect(screen.queryByAltText("MCP Apps")).not.toBeInTheDocument();
  });

  it("shows SEP-1865 visibility from tool metadata", () => {
    render(
      <ToolList
        {...defaultProps}
        tools={{
          hidden_from_model: makeTool("hidden_from_model", {
            ui: { visibility: ["app"] },
          }),
        }}
        toolNames={["hidden_from_model"]}
        filteredToolNames={["hidden_from_model"]}
      />,
    );

    expect(screen.getByText('visibility: ["app"]')).toBeInTheDocument();
  });

  it("falls back to default visibility for malformed metadata", () => {
    render(
      <ToolList
        {...defaultProps}
        tools={{
          malformed_visibility: makeTool("malformed_visibility", {
            ui: { visibility: "app" },
          }),
        }}
        toolNames={["malformed_visibility"]}
        filteredToolNames={["malformed_visibility"]}
      />,
    );

    expect(
      screen.getByText('visibility: ["model", "app"]'),
    ).toBeInTheDocument();
  });

  // ── Description rendering ──

  it("renders tool description when provided", () => {
    render(
      <ToolList
        {...defaultProps}
        tools={{ read_me: makeTool("read_me") }}
        toolNames={["read_me"]}
        filteredToolNames={["read_me"]}
      />,
    );

    expect(screen.getByText("read_me description")).toBeInTheDocument();
  });

  it("does not render description paragraph when description is absent", () => {
    const toolWithoutDesc = {
      name: "no_desc",
      inputSchema: { type: "object" as const, properties: {} },
    } as Tool;

    render(
      <ToolList
        {...defaultProps}
        tools={{ no_desc: toolWithoutDesc }}
        toolNames={["no_desc"]}
        filteredToolNames={["no_desc"]}
      />,
    );

    const button = screen.getByRole("button", { name: /no_desc/i });
    expect(button.querySelector("p")).toBeNull();
  });

  // ── Empty / loading states ──

  it("shows loading state when fetching tools", () => {
    render(<ToolList {...defaultProps} fetchingTools={true} />);

    expect(screen.getByText("Loading tools...")).toBeInTheDocument();
  });

  it("shows empty message when no tools are available", () => {
    render(
      <ToolList {...defaultProps} toolNames={[]} filteredToolNames={[]} />,
    );

    expect(
      screen.getByText(
        "No tools found. Try refreshing and make sure the server is running.",
      ),
    ).toBeInTheDocument();
  });

  it("names the missing connection when no server is connected", () => {
    render(<ToolList {...defaultProps} hasConnectedServer={false} />);

    expect(
      screen.getByText(
        "No server connected yet. Connect one to load its tools and use them in chat.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(
        "No tools found. Try refreshing and make sure the server is running.",
      ),
    ).not.toBeInTheDocument();
  });

  it("connects in place when the caller can handle it", () => {
    const onAddServerRequested = vi.fn();
    render(
      <ToolList
        {...defaultProps}
        hasConnectedServer={false}
        onAddServerRequested={onAddServerRequested}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /connect a server/i }));

    expect(onAddServerRequested).toHaveBeenCalledTimes(1);
    expect(navigate).not.toHaveBeenCalled();
  });

  it("routes to Servers when the caller cannot connect in place", () => {
    render(<ToolList {...defaultProps} hasConnectedServer={false} />);

    fireEvent.click(screen.getByRole("button", { name: /connect a server/i }));

    expect(navigate).toHaveBeenCalledWith("/servers");
  });

  it("renders the provided server picker instead of the fallback action", () => {
    render(
      <ToolList
        {...defaultProps}
        hasConnectedServer={false}
        connectServerControl={<button>Choose a saved server</button>}
      />,
    );
    expect(
      screen.getByRole("button", { name: "Choose a saved server" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Connect a server" }),
    ).not.toBeInTheDocument();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("offers to connect a server above the harness reference", () => {
    const onAddServerRequested = vi.fn();
    render(
      <ToolList
        {...defaultProps}
        hasConnectedServer={false}
        onAddServerRequested={onAddServerRequested}
        builtinTools={[{ key: "bash", name: "Bash", description: "Run a command" }]}
        onSelectBuiltin={vi.fn()}
      />,
    );

    const prompt = screen.getByText(
      "No server connected yet. Connect one to load its tools and use them in chat.",
    );
    expect(
      prompt.compareDocumentPosition(screen.getByText("Agent tool reference")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /connect a server/i }));
    expect(onAddServerRequested).toHaveBeenCalledTimes(1);

  });

  it("does not offer to connect above the reference once a server is connected", () => {
    render(
      <ToolList
        {...defaultProps}
        builtinTools={[{ key: "bash", name: "Bash", description: "Run a command" }]}
        onSelectBuiltin={vi.fn()}
      />,
    );

    expect(screen.getByText("Agent tool reference")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /connect a server/i }),
    ).not.toBeInTheDocument();
  });

  it("still offers to connect when a search hides the reference and there is no server", () => {
    render(
      <ToolList
        {...defaultProps}
        hasConnectedServer={false}
        builtinTools={[
          { key: "read", name: "Read", description: "Read a file" },
          { key: "bash", name: "Bash", description: "Run a command" },
        ]}
        onSelectBuiltin={vi.fn()}
        searchQuery="zzz"
      />,
    );

    expect(
      screen.getByRole("button", { name: /connect a server/i }),
    ).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Agent tool reference" }),
    ).not.toBeInTheDocument();
  });

  it("prefers the search-miss message over the no-server copy", () => {
    render(
      <ToolList
        {...defaultProps}
        hasConnectedServer={false}
        tools={{ read_me: makeTool("read_me") }}
        toolNames={["read_me"]}
        filteredToolNames={[]}
        searchQuery="xyz"
      />,
    );

    expect(screen.getByText("No tools match your search")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /connect a server/i }),
    ).not.toBeInTheDocument();
  });

  it("shows search-miss message when filter yields no results", () => {
    render(
      <ToolList
        {...defaultProps}
        tools={{ read_me: makeTool("read_me") }}
        toolNames={["read_me"]}
        filteredToolNames={[]}
        searchQuery="xyz"
      />,
    );

    expect(screen.getByText("No tools match your search")).toBeInTheDocument();
  });

  // ── Multiple tools ──

  it("renders all filtered tools", () => {
    const tools = {
      alpha: makeTool("alpha"),
      beta: makeTool("beta"),
      gamma: makeTool("gamma"),
    };

    render(
      <ToolList
        {...defaultProps}
        tools={tools}
        toolNames={["alpha", "beta", "gamma"]}
        filteredToolNames={["alpha", "gamma"]}
      />,
    );

    expect(screen.getByRole("button", { name: /alpha/i })).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /^beta/i }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /gamma/i })).toBeInTheDocument();
  });

  // ── Search input ──

  it("calls onSearchQueryChange when typing in search", () => {
    const onSearchQueryChange = vi.fn();

    render(
      <ToolList {...defaultProps} onSearchQueryChange={onSearchQueryChange} />,
    );

    const input = screen.getByRole("textbox", { name: /search tools/i });
    fireEvent.change(input, { target: { value: "read" } });

    expect(onSearchQueryChange).toHaveBeenCalledWith("read");
  });

  // ── Harness tool reference ──

  const makeBuiltin = (key: string, name: string) => ({
    key,
    name,
    description: `${name} description`,
    toolUseKind: "bash",
    inputSchema: {
      type: "object",
      properties: { command: { type: "string" } },
      required: ["command"],
    } as Record<string, unknown>,
  });

  it("shows the server's empty state separately from the harness reference", () => {
    render(
      <ToolList
        {...defaultProps}
        toolNames={[]}
        filteredToolNames={[]}
        builtinTools={[makeBuiltin("bash", "Bash")]}
        onSelectBuiltin={vi.fn()}
      />,
    );

    expect(screen.getByText("Agent tool reference")).toBeInTheDocument();
    expect(
      screen.getByText(
        "No tools found. Try refreshing and make sure the server is running.",
      ),
    ).toBeVisible();
  });

  it("does not render the built-in section for an emulated host (no built-in tools)", () => {
    render(
      <ToolList
        {...defaultProps}
        tools={{ read_me: makeTool("read_me") }}
        toolNames={["read_me"]}
        filteredToolNames={["read_me"]}
      />,
    );
    expect(screen.queryByText("Agent tool reference")).not.toBeInTheDocument();
    expect(screen.getByText("Servers")).toBeInTheDocument();
  });

  it("does not put a Servers header over a harness-only list", () => {
    render(
      <ToolList
        {...defaultProps}
        toolNames={[]}
        filteredToolNames={[]}
        builtinTools={[makeBuiltin("bash", "Bash")]}
        onSelectBuiltin={vi.fn()}
      />,
    );
    expect(screen.queryByText("Servers")).not.toBeInTheDocument();
    expect(screen.getByText("Agent tool reference")).toBeInTheDocument();
  });

  it("clicking a built-in row selects it via onSelectBuiltin (not onSelectTool)", () => {
    const onSelectTool = vi.fn();
    const onSelectBuiltin = vi.fn();
    render(
      <ToolList
        {...defaultProps}
        toolNames={[]}
        filteredToolNames={[]}
        onSelectTool={onSelectTool}
        builtinTools={[makeBuiltin("bash", "Bash")]}
        onSelectBuiltin={onSelectBuiltin}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Agent tool reference" }));
    fireEvent.click(screen.getByRole("button", { name: /Bash/i }));
    expect(onSelectBuiltin).toHaveBeenCalledWith("bash");
    expect(onSelectTool).not.toHaveBeenCalled();
  });

  it("filters built-in tools with the shared search box", () => {
    render(
      <ToolList
        {...defaultProps}
        toolNames={[]}
        filteredToolNames={[]}
        searchQuery="grep"
        builtinTools={[
          makeBuiltin("bash", "Bash"),
          makeBuiltin("grep", "Grep"),
        ]}
        onSelectBuiltin={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Agent tool reference" }));
    expect(screen.getByText("Grep")).toBeInTheDocument();
    expect(screen.queryByText("Bash")).not.toBeInTheDocument();
  });

  it("does not render a source filter chip bar", () => {
    render(
      <ToolList
        {...defaultProps}
        tools={{ read_me: makeTool("read_me") }}
        toolNames={["read_me"]}
        filteredToolNames={["read_me"]}
        builtinTools={[makeBuiltin("bash", "Bash")]}
        onSelectBuiltin={vi.fn()}
      />,
    );
    expect(screen.queryByText("Source:")).not.toBeInTheDocument();
  });
});

it("keeps catalog recovery visible when there are no server tools", () => {
  const refreshPage = vi.fn();
  render(<ToolList {...defaultProps} browserTools={{
    attached: true, engine: "local", tools: [], page: null,
    catalogError: true, refreshPage,
    invokePage: async () => ({ ok: false, error: "no_browser_session" }),
  }} />);
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(refreshPage).toHaveBeenCalledOnce();
});

it("shows the shared app section without a server and routes stable row keys", () => {
  const instance = makeAppInstance();
  const groups = deriveAppPaneTools({
    offered: [
      {
        instance,
        alias: "app_12345678",
        bridgeId: instance.bridgeId,
        rawName: "make_move",
        readOnly: false,
      },
    ],
    dropped: [],
  });
  const onSelectApp = vi.fn();
  render(
    <ToolList
      {...defaultProps}
      appGroups={groups}
      onSelectApp={onSelectApp}
      hasConnectedServer={false}
    />,
  );
  expect(screen.queryByText(/No server connected/)).toBeNull();
  fireEvent.click(screen.getByText("make_move"));
  expect(onSelectApp).toHaveBeenCalledWith("app:chat-1\0call-1\0make_move");
  expect(screen.queryByText("Servers")).toBeNull();
});

it.each([false, true])(
  "scopes the app tool search miss when a reference is present (%s)",
  (hasReference) => {
    const instance = makeAppInstance();
    const groups = deriveAppPaneTools({
      offered: [
        {
          instance,
          alias: "app_12345678",
          bridgeId: instance.bridgeId,
          rawName: "make_move",
          readOnly: false,
        },
      ],
      dropped: [],
    });
    render(
      <ToolList
        {...defaultProps}
        appGroups={groups}
        onSelectApp={vi.fn()}
        searchQuery="grep"
        hasConnectedServer={false}
        builtinTools={hasReference ? [{ key: "grep", name: "Grep" }] : []}
        onSelectBuiltin={vi.fn()}
      />,
    );
    if (hasReference) {
      fireEvent.click(
        screen.getByRole("button", { name: "Agent tool reference" }),
      );
      expect(screen.getByRole("button", { name: "Grep" })).toBeVisible();
    }
    expect(
      screen.getByText(
        hasReference
          ? "No server, app, or browser tools match your search."
          : "No tools match your search",
      ),
    ).toBeVisible();
    expect(screen.queryByTestId("app-tools-section")).toBeNull();
  },
);
