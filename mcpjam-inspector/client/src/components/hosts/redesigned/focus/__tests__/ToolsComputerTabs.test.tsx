import { beforeEach, describe, expect, it, vi } from "vitest";
const flags = vi.hoisted(() => ({ hostedBrowser: true, webClients: true }));
const webClient = vi.hoisted(() => ({ vendor: undefined as "claude" | undefined }));
const toolNotes = vi.hoisted(() => ({
  current: {} as Record<string, string>,
  projectId: undefined as string | null | undefined,
}));
import { fireEvent, render, screen } from "@testing-library/react";
import { emptyHostConfigInputV2 } from "@/lib/client-config-v2";

// The organization AI key policy's notes; the hook reads Convex.
vi.mock("@/hooks/use-built-in-tool-notes", () => ({
  useBuiltInToolNotes: (projectId: string | null | undefined) => {
    toolNotes.projectId = projectId;
    return toolNotes.current;
  },
}));

// Catalog with one GA tool (Web Search) plus a computer-backed tool (Bash),
// so we can exercise both the plain row and the requiresComputer gating.
vi.mock("@/hooks/useBuiltInToolCatalog", () => ({
  useBuiltInToolCatalog: () => [
    {
      id: "browser",
      displayLabel: "Browser",
      description: "Browse",
      category: "code",
      billable: false,
      requiresComputer: false,
    },
    {
      id: "web_search",
      displayLabel: "Web Search",
      description: "Search the web via Exa.",
      category: "search",
      billable: true,
    },
    {
      id: "bash",
      displayLabel: "Bash",
      description: "Run shell commands on your personal computer.",
      category: "code",
      billable: false,
      requiresComputer: true,
    },
  ],
}));
vi.mock("../BrowserProfilePicker", () => ({
  BrowserProfilePicker: ({ projectId, value, onChange, disabled }: any) => (
    <select
      aria-label="Browser profile"
      data-project={projectId}
      value={value ?? ""}
      onChange={(event) => onChange(event.target.value || undefined)}
      disabled={disabled}
    >
      <option value="">Default</option>
      <option value="profile-1">Saved</option>
    </select>
  ),
}));
// Flag on so computer-backed rows (Bash) are visible in the Tools tab.
vi.mock("posthog-js/react", () => ({
  usePostHog: () => ({ capture: vi.fn() }),
  useFeatureFlagEnabled: (key: string) =>
    key === "hosted-browser-enabled"
      ? flags.hostedBrowser
      : key === "web-clients-enabled"
        ? flags.webClients
        : true,
}));
// The tab asks only which web client a draft is.
vi.mock("@/lib/web-accounts/clients", () => ({
  webClientVendorOfHost: () => webClient.vendor,
}));
vi.mock("@/components/web-clients/WebAccountsSettings", () => ({
  WebAccountsSettings: ({
    vendor,
    projectId,
  }: {
    vendor: string;
    projectId: string;
  }) => (
    <p>
      {vendor} accounts for {projectId}
    </p>
  ),
}));
// Harness native built-in tools (read-only). Returns a list only for a harness
// host (non-null harnessId), mirroring the real catalog hook.
vi.mock("@/hooks/useHarnessBuiltinTools", () => ({
  useHarnessBuiltinToolCatalog: (harnessId: string | null) =>
    harnessId
      ? {
          tools: [
            {
              key: "read",
              name: "Read",
              toolUseKind: "readonly",
              description: "Read file contents",
            },
            {
              key: "glob",
              name: "Glob",
              toolUseKind: "readonly",
              description: "Find files by pattern",
            },
          ],
          loading: false,
        }
      : { tools: [], loading: false },
}));

vi.mock("@/hooks/useBrowserEngine", () => ({
  useBrowserEngine: () => ({ toggleVisible: flags.hostedBrowser }),
}));
vi.mock("@/components/browser/BrowserRuntimeControls", () => ({ BrowserRuntimeControls: () => null }));
vi.mock("@/components/browser/BrowserProfilesSettings", () => ({ BrowserProfilesSettings: () => null }));
import { BrowserTab } from "../BrowserTab";
import { ToolsTab } from "../ToolsTab";
import { ComputerTab } from "../ComputerTab";

describe("ToolsTab", () => {
  beforeEach(() => {
    flags.hostedBrowser = true;
    flags.webClients = true;
    webClient.vendor = undefined;
  });

  it("lists a web client's accounts on its Browser tab while the flag is on", () => {
    webClient.vendor = "claude";
    const { unmount } = render(
      <BrowserTab
        projectId="project-1"
        hostId="host-1"
        draft={emptyHostConfigInputV2()}
        onDraftChange={vi.fn()}
      />,
    );
    expect(screen.getByText("claude accounts for project-1")).toBeInTheDocument();
    unmount();
    flags.webClients = false;
    render(
      <BrowserTab
        projectId="project-1"
        hostId="host-1"
        draft={emptyHostConfigInputV2()}
        onDraftChange={vi.fn()}
      />,
    );
    expect(screen.queryByText(/accounts for/)).toBeNull();
  });

  it("enables Browser without a computer and edits its profile from Browser", () => {
    const onDraftChange = vi.fn();
    const draft = emptyHostConfigInputV2({ builtInToolIds: ["browser"] });
    render(
      <BrowserTab
        projectId="project-1"
        draft={draft}
        onDraftChange={onDraftChange}
      />,
    );
    expect(screen.getByRole("switch", { name: "Browser" })).toBeEnabled();
    const picker = screen.getByRole("combobox", { name: "Browser profile" });
    expect(picker).toHaveAttribute("data-project", "project-1");
    fireEvent.change(picker, { target: { value: "profile-1" } });
    const updated = onDraftChange.mock.calls[0][0](draft);
    expect(updated.browserProfileId).toBe("profile-1");
    expect(updated.computer).toBeUndefined();
    expect(
      screen.getByText(/browser location, device permission/),
    ).toBeInTheDocument();
  });

  it("hides Cloud location copy when hosted browser is flagged off", () => {
    flags.hostedBrowser = false;
    render(
      <BrowserTab
        projectId="project-1"
        draft={emptyHostConfigInputV2({ builtInToolIds: ["browser"] })}
        onDraftChange={vi.fn()}
      />,
    );
    expect(screen.queryByText(/browser location/)).toBeNull();
    expect(
      screen.getByText(/device permission and saved profiles/),
    ).toBeInTheDocument();
  });

  it("disables the profile picker for read-only hosts", () => {
    render(
      <BrowserTab
        projectId="project-1"
        draft={emptyHostConfigInputV2({ builtInToolIds: ["browser"] })}
        onDraftChange={vi.fn()}
        readOnly
      />,
    );
    expect(
      screen.getByRole("combobox", { name: "Browser profile" }),
    ).toBeDisabled();
  });
  it("keeps personal browser settings available while client settings are read-only", () => {
    render(
      <BrowserTab
        projectId="project-1"
        draft={emptyHostConfigInputV2({ builtInToolIds: ["browser"] })}
        onDraftChange={vi.fn()}
        readOnly
        showPersonalSettings
      />,
    );
    expect(screen.getByRole("switch", { name: "Browser" })).toBeDisabled();
    expect(screen.getByText("Your browser")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open Playground" })).toBeEnabled();
  });
  it("removes inherited local Browser without changing hosted tools", () => {
    const draft = { ...emptyHostConfigInputV2({ builtInToolIds: ["browser", "web_search"] }), localBrowserEnabled: true };
    const onDraftChange = vi.fn();
    render(<BrowserTab projectId="project-1" draft={draft} onDraftChange={onDraftChange} />);
    expect(screen.getByRole("switch", { name: "Browser" })).toBeChecked();
    fireEvent.click(screen.getByRole("switch", { name: "Browser" }));
    const updated = onDraftChange.mock.calls[0][0](draft);
    expect(updated.localBrowserEnabled).toBe(false);
    expect(updated.builtInToolIds).toEqual(["browser", "web_search"]);
  });
  it("renders system tools as minimal switch rows", () => {
    render(
      <ToolsTab draft={emptyHostConfigInputV2()} onDraftChange={vi.fn()} />,
    );
    expect(screen.getByText("System tools")).toBeInTheDocument();
    expect(
      screen.getByText("First-party capabilities beyond MCP servers."),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("switch", { name: "Web Search" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Bash" })).toBeInTheDocument();
    expect(screen.queryByText(/Search the web via Exa/i)).toBeNull();
    expect(screen.queryByText("Attached")).toBeNull();
  });

  it("shows the project's web search note without blocking the switch", () => {
    toolNotes.current = {
      web_search:
        "Off while your organization requires its own AI keys. Web search can't run on them yet.",
    };
    try {
      render(
        <ToolsTab
          projectId="project-1"
          draft={emptyHostConfigInputV2()}
          onDraftChange={vi.fn()}
        />,
      );
      expect(toolNotes.projectId).toBe("project-1");
      expect(
        screen.getByTestId("built-in-tool-note-web_search"),
      ).toHaveTextContent("Web search can't run on them yet.");
      expect(
        screen.getByRole("switch", { name: "Web Search" }),
      ).not.toBeDisabled();
    } finally {
      toolNotes.current = {};
    }
  });

  it("points the Bash block reason at the Computer tab when no computer is attached", () => {
    render(
      <ToolsTab draft={emptyHostConfigInputV2()} onDraftChange={vi.fn()} />,
    );
    expect(
      screen.getByText(/attach it in the Computer tab/i),
    ).toBeInTheDocument();
  });

  it("lists the harness's native built-in tools (read-only) for a harness host", () => {
    render(
      <ToolsTab
        draft={{ ...emptyHostConfigInputV2(), harness: "claude-code" }}
        onDraftChange={vi.fn()}
      />,
    );
    expect(screen.getByText("Built-in agent tools")).toBeInTheDocument();
    expect(screen.getByText("Read")).toBeInTheDocument();
    expect(screen.getByText("Glob")).toBeInTheDocument();
    expect(screen.getByText("Read file contents")).toBeInTheDocument();
    // Read-only: no switch/checkbox for these (unlike the System tools rows).
    expect(screen.queryByRole("switch", { name: "Read" })).toBeNull();
  });

  it("hides the agent built-in tools block for a non-harness (emulated) host", () => {
    render(
      <ToolsTab draft={emptyHostConfigInputV2()} onDraftChange={vi.fn()} />,
    );
    expect(screen.queryByText("Built-in agent tools")).toBeNull();
  });
});

describe("ComputerTab", () => {
  it("renders the Personal computer attach toggle, off by default", () => {
    render(
      <ComputerTab draft={emptyHostConfigInputV2()} onDraftChange={vi.fn()} />,
    );
    const toggle = screen.getByRole("switch", { name: "Personal computer" });
    expect(toggle).toBeInTheDocument();
    expect(toggle).not.toBeChecked();
  });

  it("reflects an attached computer as checked", () => {
    const draft = {
      ...emptyHostConfigInputV2(),
      computer: { kind: "personal" as const },
    };
    render(<ComputerTab draft={draft} onDraftChange={vi.fn()} />);
    expect(
      screen.getByRole("switch", { name: "Personal computer" }),
    ).toBeChecked();
  });

  it("locks the toggle when a harness depends on the computer", () => {
    const draft = {
      ...emptyHostConfigInputV2(),
      computer: { kind: "personal" as const },
      harness: "claude-code" as const,
    };
    render(<ComputerTab draft={draft} onDraftChange={vi.fn()} />);
    const toggle = screen.getByRole("switch", { name: "Personal computer" });
    expect(toggle).toBeChecked();
    expect(toggle).toBeDisabled();
  });
});
