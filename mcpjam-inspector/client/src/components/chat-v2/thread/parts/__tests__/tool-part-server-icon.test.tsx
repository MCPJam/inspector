import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render as renderBare } from "@testing-library/react";

/**
 * The tool-call header shows the connected server's own MCP icon, picked for
 * the host theme in view, and the generic MCP mark when the server declares
 * none or its icon fails to load. Mock stack mirrors
 * tool-part-harness-label.test.tsx.
 */
vi.mock("lucide-react", () => {
  const s = (props: any) => <div {...props} />;
  return {
    BookOpen: s,
    CircleAlert: s,
    FileText: s,
    List: s,
    Search: s,
    Wrench: s,
    Box: s,
    Check: s,
    ChevronDown: s,
    Database: s,
    Loader2: s,
    Maximize2: s,
    MessageCircle: s,
    Pencil: s,
    PictureInPicture2: s,
    Play: s,
    RotateCcw: s,
    Shield: s,
    ShieldCheck: s,
    ShieldX: s,
    Terminal: s,
    X: s,
  };
});

const theme = vi.hoisted(() => ({ mode: "light" as "light" | "dark" }));
vi.mock("@/stores/preferences/preferences-provider", () => ({
  usePreferencesStore: (selector: any) => selector({ themeMode: theme.mode }),
}));

// The connected servers, by name, as their `initialize` reported them.
const appState = vi.hoisted(() => ({
  servers: {} as Record<string, unknown>,
}));
vi.mock("@/state/app-state-context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/state/app-state-context")>()),
  useOptionalSharedAppState: () => ({ servers: appState.servers }),
}));

vi.mock("@/stores/widget-debug-store", () => ({
  useWidgetDebugStore: (selector: any) => selector({ widgets: new Map() }),
}));

const toolNameState = vi.hoisted(() => ({ name: "search_docs" }));
vi.mock("@/hooks/use-local-computer-enabled", () => ({
  useLocalComputerEnabled: () => true,
}));
// `importOriginal` rather than a bare factory: this module re-exports the
// package's graph-free `@mcpjam/chat-ui/thread-helpers` subpath, and the parts
// this file does not care about (notably `readTraceDisplayText`, which decides
// whether a readable tool result is shown at all) have to behave like the real
// thing rather than be re-stubbed in every test file that shadows one helper.
vi.mock("../../thread-helpers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../thread-helpers")>()),
  getToolNameFromType: () => toolNameState.name,
  getToolStateMeta: () => ({
    Icon: (props: any) => <div data-testid="status-icon" {...props} />,
    className: "",
  }),
  safeStringify: (v: any) => JSON.stringify(v),
  isDynamicTool: () => false,
}));

vi.mock("@/lib/mcp-ui/mcp-apps-utils", () => ({
  UIType: { MCP_APPS: "mcp-apps", OPENAI_SDK: "openai-apps" },
}));

vi.mock("@mcpjam/design-system/tooltip", () => ({
  Tooltip: ({ children }: any) => <>{children}</>,
  TooltipTrigger: ({ children }: any) => <>{children}</>,
  TooltipContent: ({ children }: any) => <span>{children}</span>,
}));

vi.mock("@mcpjam/design-system/badge", () => ({
  Badge: ({ children, ...props }: any) => <span {...props}>{children}</span>,
}));

vi.mock("../../sandbox-debug-panel", () => ({
  SandboxDebugPanel: () => null,
}));

vi.mock("@/components/ui/json-editor", () => ({
  JsonEditor: ({ value }: any) => (
    <pre data-testid="json-editor">{JSON.stringify(value)}</pre>
  ),
}));

vi.mock("../text-part", () => ({
  TextPart: ({ text }: { text: string }) => (
    <div data-testid="text-part">{text}</div>
  ),
}));

import { ToolPart } from "../tool-part";
import { InspectorPageServices } from "@/test/inspector-page-services";

// The Inspector's services, which read the stores this test drives.
const render = (ui: ReactElement) =>
  renderBare(ui, { wrapper: InspectorPageServices });

const part = {
  type: "tool-invocation",
  toolCallId: "call-1",
  state: "output-available",
  input: {},
  output: {},
} as any;

const connected = (icons: unknown) => ({
  connectionStatus: "connected",
  initializationInfo: { serverVersion: { name: "docs", version: "1", icons } },
});
const headerIcon = () =>
  document.querySelector("[aria-expanded] img") as HTMLImageElement | null;

afterEach(() => {
  appState.servers = {};
  theme.mode = "light";
});

describe("ToolPart header icon", () => {
  it("shows the connected server's icon instead of the MCP mark", () => {
    appState.servers = {
      docs: connected([{ src: "https://cdn.test/docs.png" }]),
    };
    render(<ToolPart part={part} serverId="docs" />);
    const icon = headerIcon();
    expect(icon).toHaveAttribute("src", "https://cdn.test/docs.png");
    expect(icon).toHaveAttribute("referrerpolicy", "no-referrer");
    expect(icon?.className).not.toContain("invert");
  });

  it("picks the icon tagged for the host theme", () => {
    theme.mode = "dark";
    appState.servers = {
      docs: connected([
        { src: "https://cdn.test/light.png", theme: "light" },
        { src: "https://cdn.test/dark.png", theme: "dark" },
      ]),
    };
    render(<ToolPart part={part} serverId="docs" />);
    expect(headerIcon()).toHaveAttribute("src", "https://cdn.test/dark.png");
  });

  it("keeps the MCP mark when the server declares no icon", () => {
    appState.servers = { docs: connected(undefined) };
    render(<ToolPart part={part} serverId="docs" />);
    expect(headerIcon()).toHaveAttribute("src", "/mcp.svg");
  });

  it("keeps the MCP mark for a call with no server", () => {
    render(<ToolPart part={part} />);
    expect(headerIcon()).toHaveAttribute("src", "/mcp.svg");
  });

  it("falls back to the inverted MCP mark when the server icon fails in dark mode", () => {
    theme.mode = "dark";
    appState.servers = {
      docs: connected([{ src: "https://cdn.test/broken.png" }]),
    };
    render(<ToolPart part={part} serverId="docs" />);
    fireEvent.error(headerIcon()!);
    expect(headerIcon()).toHaveAttribute("src", "/mcp.svg");
    expect(headerIcon()?.className).toContain("invert");
  });
});
