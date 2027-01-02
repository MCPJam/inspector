import { fireEvent, render, screen } from "@testing-library/react";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MCPSidebar } from "@/components/mcp-sidebar";

const mockUseConvexAuth = vi.fn();
const mockUseAuth = vi.fn();
const mockShareProjectDialog = vi.fn();
let sidebarState = "expanded";
let sidebarIsMobile = false;
const mockFeatureFlags: Record<string, boolean | undefined> = {};

beforeEach(() => {
  sidebarState = "expanded";
  sidebarIsMobile = false;
});

// The guest invite CTA only exists on hosted deployments — a local/self-hosted
// install has no WorkOS to sign up through — so these tests run hosted.
vi.mock("@/lib/config", async () => {
  const actual =
    await vi.importActual<typeof import("@/lib/config")>("@/lib/config");
  return { ...actual, HOSTED_MODE: true };
});

vi.mock("convex/react", () => ({
  useConvexAuth: (...args: unknown[]) => mockUseConvexAuth(...args),
  useQuery: () => undefined,
  // Soft reads (billing status, credits, quota, notifications): nothing yet.
  useQueries: () => ({}),
}));

vi.mock("@workos-inc/authkit-react", () => ({
  useAuth: (...args: unknown[]) => mockUseAuth(...args),
}));

vi.mock("posthog-js/react", () => ({
  usePostHog: () => ({
    capture: vi.fn(),
  }),
  useFeatureFlagEnabled: (flag: string) => mockFeatureFlags[flag] ?? false,
}));

vi.mock("@/lib/analytics", () => ({
  track: vi.fn(),
}));

vi.mock("@/stores/preferences/preferences-provider", () => ({
  usePreferencesStore: (selector: (state: { themeMode: string }) => unknown) =>
    selector({ themeMode: "light" }),
}));

// Mutable so the update-pill tests below can drive the status without a
// second copy of this file's mock stack.
const mockUpdateState: {
  status: { kind: string; [key: string]: unknown };
  restartAndInstall: ReturnType<typeof vi.fn>;
  showUpdateError: ReturnType<typeof vi.fn>;
  retryUpdate: ReturnType<typeof vi.fn>;
} = {
  status: { kind: "idle" },
  restartAndInstall: vi.fn(),
  showUpdateError: vi.fn(),
  retryUpdate: vi.fn(),
};

vi.mock("@/hooks/useUpdateNotification", () => ({
  useUpdateNotification: () => ({
    status: mockUpdateState.status,
    restartRequested: false,
    restartAndInstall: mockUpdateState.restartAndInstall,
    showUpdateError: mockUpdateState.showUpdateError,
    retryUpdate: mockUpdateState.retryUpdate,
    simulateUpdate: vi.fn(),
  }),
}));

vi.mock("@/hooks/use-learn-more", () => ({
  useLearnMore: () => ({
    expandedTabId: null,
    sourceRect: null,
    openExpandedModal: vi.fn(),
    closeExpandedModal: vi.fn(),
  }),
}));

vi.mock("@/components/learn-more/LearnMoreExpandedPanel", () => ({
  LearnMoreExpandedPanel: () => null,
}));

vi.mock("@/components/sidebar/nav-main", () => ({
  NavMain: () => <div data-testid="nav-main" />,
}));

vi.mock("@/components/sidebar/sidebar-credits", () => ({
  SidebarCredits: ({ isGuest }: { isGuest?: boolean }) => (
    <button
      data-testid="sidebar-see-credits"
      data-guest={String(Boolean(isGuest))}
    >
      Credits
    </button>
  ),
}));

vi.mock("@/components/sidebar/sidebar-user", () => ({
  SidebarUser: () => <div data-testid="sidebar-user" />,
}));

vi.mock("@/components/sidebar/sidebar-context-switcher", () => ({
  SidebarContextSwitcher: () => <div data-testid="context-switcher" />,
}));

vi.mock("@/components/organization/InviteTeamMembersDialog", () => ({
  InviteTeamMembersDialog: (props: unknown) => mockShareProjectDialog(props),
}));

vi.mock("@/components/sidebar/sidebar-upgrade-prompt", () => ({
  SidebarUpgradePrompt: ({ isGuest }: { isGuest: boolean }) => (
    <div data-testid="sidebar-upgrade-prompt" data-guest={String(isGuest)} />
  ),
}));

vi.mock("@/components/ui/sidebar", () => ({
  Sidebar: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  SidebarContent: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  SidebarFooter: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  SidebarGroup: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  SidebarGroupContent: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  SidebarHeader: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  SidebarMenu: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  SidebarMenuItem: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  SidebarMenuButton: ({
    children,
    tooltip: _tooltip,
    isActive: _isActive,
    ...props
  }: ButtonHTMLAttributes<HTMLButtonElement> & {
    isActive?: boolean;
    tooltip?: string;
  }) => (
    <button type="button" {...props}>
      {children}
    </button>
  ),
  SidebarMenuSub: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  SidebarMenuSubButton: ({
    children,
    isActive: _isActive,
    ...props
  }: ButtonHTMLAttributes<HTMLButtonElement> & { isActive?: boolean }) => (
    <button type="button" {...props}>
      {children}
    </button>
  ),
  SidebarMenuSubItem: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  SidebarTrigger: () => null,
  useSidebar: () => ({
    isMobile: sidebarIsMobile,
    state: sidebarState,
  }),
}));

vi.mock("@mcpjam/design-system/tooltip", () => ({
  Tooltip: ({ children }: { children: ReactNode }) => <>{children}</>,
  TooltipTrigger: ({ children }: { children: ReactNode }) => <>{children}</>,
  TooltipContent: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
}));

function makeProject(id: string, name: string) {
  return {
    id,
    name,
    servers: {},
    createdAt: new Date(),
    updatedAt: new Date(),
    sharedProjectId: id,
    organizationId: "org-1",
    visibility: "public" as const,
  };
}

function renderSidebar(
  overrides: Partial<React.ComponentProps<typeof MCPSidebar>> = {},
) {
  return render(
    <MCPSidebar
      projects={{
        "project-a": makeProject("project-a", "Acme"),
        "project-b": makeProject("project-b", "Beta"),
      }}
      activeProjectId="project-a"
      activeOrganizationId="org-1"
      onSwitchProject={vi.fn()}
      onCreateProject={vi.fn(async () => "project-created")}
      onDeleteProject={vi.fn()}
      {...overrides}
    />,
  );
}

describe("sidebar invite CTA", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.keys(mockFeatureFlags).forEach((flag) => {
      delete mockFeatureFlags[flag];
    });
    mockUseConvexAuth.mockReturnValue({
      isAuthenticated: true,
      isLoading: false,
    });
    mockUseAuth.mockReturnValue({
      user: {
        id: "owner",
        email: "owner@example.com",
        firstName: "Owner",
        lastName: "Example",
      },
    });
    mockShareProjectDialog.mockImplementation(
      ({ organizationId }: { organizationId: string }) => (
        <div data-testid="share-project-dialog">
          Invite dialog for {organizationId}
        </div>
      ),
    );
    sessionStorage.clear();
    localStorage.clear();
  });

  it("renders no launch announcement", () => {
    renderSidebar();
    expect(
      screen.queryByRole("region", { name: "Platform launch" }),
    ).toBeNull();
  });

  it("replaces the guest invite row with the create-account card", () => {
    mockUseConvexAuth.mockReturnValue({
      isAuthenticated: false,
      isLoading: false,
    });
    mockUseAuth.mockReturnValue({
      user: null,
    });

    renderSidebar();

    expect(
      screen.queryByRole("button", { name: "Invite team members" }),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("sidebar-upgrade-prompt")).toHaveAttribute(
      "data-guest",
      "true",
    );
  });

  it("hides the guest card while auth is still resolving, so it never flashes for signed-in users", () => {
    mockUseConvexAuth.mockReturnValue({
      isAuthenticated: false,
      isLoading: true,
    });
    mockUseAuth.mockReturnValue({
      user: null,
      isLoading: true,
    });

    renderSidebar();

    expect(
      screen.queryByTestId("sidebar-upgrade-prompt"),
    ).not.toBeInTheDocument();
  });

  it("shows the signed-in upgrade card above the profile menu", () => {
    renderSidebar();

    const prompt = screen.getByTestId("sidebar-upgrade-prompt");
    expect(prompt).toHaveAttribute("data-guest", "false");
    expect(
      prompt.compareDocumentPosition(screen.getByTestId("sidebar-user")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("shows the CTA for signed-in users and keeps the collapsed text class", () => {
    renderSidebar();

    expect(
      screen.getByRole("button", { name: "Invite team members" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Invite team members")).toHaveClass(
      "group-data-[collapsible=icon]:hidden",
    );
  });

  it("orders the signed-in footer Credits, invite CTA, then the profile menu", () => {
    renderSidebar();

    const inviteButton = screen.getByRole("button", {
      name: "Invite team members",
    });
    const seeCredits = screen.getByTestId("sidebar-see-credits");
    const sidebarUser = screen.getByTestId("sidebar-user");

    expect(
      seeCredits.compareDocumentPosition(inviteButton) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      inviteButton.compareDocumentPosition(sidebarUser) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("renders guest Credits for hosted guests and hides it while auth resolves", () => {
    mockUseConvexAuth.mockReturnValue({
      isAuthenticated: false,
      isLoading: false,
    });
    mockUseAuth.mockReturnValue({
      user: null,
    });

    // The organization stays set so this isolates the auth half of the gate:
    // hosted guests mount SidebarCredits in guest mode (no org billing) rather
    // than the signed-in organization mode.
    const { unmount } = renderSidebar();

    expect(screen.getByTestId("sidebar-see-credits")).toHaveAttribute(
      "data-guest",
      "true",
    );

    unmount();
    mockUseConvexAuth.mockReturnValue({
      isAuthenticated: false,
      isLoading: true,
    });
    renderSidebar();

    expect(screen.queryByTestId("sidebar-see-credits")).not.toBeInTheDocument();
  });

  it("signed-in footer has no utility strip (everything lives in the account menu)", () => {
    renderSidebar();

    expect(
      screen.queryByRole("button", { name: "Support" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Settings" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "API Keys" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Notifications/ }),
    ).not.toBeInTheDocument();
  });

  it("signed-out footer strip offers Support and Settings icons (no account menu to host them)", () => {
    mockUseConvexAuth.mockReturnValue({
      isAuthenticated: false,
      isLoading: false,
    });
    mockUseAuth.mockReturnValue({
      user: null,
    });

    renderSidebar();

    expect(screen.getByRole("button", { name: "Support" })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Settings" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "API Keys" }),
    ).not.toBeInTheDocument();
  });

  it("opens the team invite dialog for the active organization", () => {
    renderSidebar();

    fireEvent.click(
      screen.getByRole("button", { name: "Invite team members" }),
    );

    expect(screen.getByTestId("share-project-dialog")).toHaveTextContent(
      "Invite dialog for org-1",
    );
  });

  it("keeps the CTA visible when the active project changes", () => {
    const { rerender } = renderSidebar();

    rerender(
      <MCPSidebar
        projects={{
          "project-a": makeProject("project-a", "Acme"),
          "project-b": makeProject("project-b", "Beta"),
        }}
        activeProjectId="project-b"
        activeOrganizationId="org-1"
        onSwitchProject={vi.fn()}
        onCreateProject={vi.fn(async () => "project-created")}
        onDeleteProject={vi.fn()}
      />,
    );

    expect(
      screen.getByRole("button", { name: "Invite team members" }),
    ).toBeInTheDocument();
  });
});

/**
 * The rail's left margin. Reported twice as looking off, so it is pinned:
 * jsdom has no layout, so the classes are the only observable, and the measured
 * intent lives in the comments beside them.
 */
describe("MCPSidebar — one left margin down the rail", () => {
  // Its own setup: the nav renders a skeleton with no group labels while auth
  // is still resolving, and this block sits outside the suite above's beforeEach.
  beforeEach(() => {
    vi.clearAllMocks();
    Object.keys(mockFeatureFlags).forEach((flag) => {
      delete mockFeatureFlags[flag];
    });
    mockUseConvexAuth.mockReturnValue({
      isAuthenticated: true,
      isLoading: false,
    });
    mockUseAuth.mockReturnValue({
      user: {
        email: "owner@example.com",
        firstName: "Owner",
        lastName: "Example",
      },
    });
  });

  it("left-aligns the logo instead of centring it", () => {
    renderSidebar();

    const logo = screen.getByAltText("MCP Jam");
    const button = logo.closest("button");
    // Centred, the mark landed at 63px while every nav row started at 16px.
    expect(button?.className).toContain("justify-start");
    expect(button?.className).not.toContain("justify-center");
    // The collapse control's slot is still reserved, so a wider logo can never
    // slide under its hit target.
    expect(button?.className).toContain("pr-10");
  });
});

function stubDesktop() {
  vi.stubGlobal("isElectron", true);
}

describe("sidebar update pill", () => {
  beforeEach(stubDesktop);
  afterEach(() => vi.unstubAllGlobals());

  it("keeps the desktop update status out of the web sidebar", () => {
    vi.stubGlobal("isElectron", false);
    renderSidebar();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mockUpdateState.status = { kind: "idle" };
    mockUseConvexAuth.mockReturnValue({
      isAuthenticated: true,
      isLoading: false,
    });
    mockUseAuth.mockReturnValue({
      user: { id: "user-1", email: "sophie@mcpjam.com" },
      isLoading: false,
    });
  });

  it("shows a tray icon without overflowing text on collapsed desktop", () => {
    sidebarState = "collapsed";
    mockUpdateState.status = { kind: "downloaded", version: "3.12.0" };

    renderSidebar();

    expect(screen.getByRole("status")).toHaveTextContent("Update ready.");
    const button = screen.getByRole("button", { name: "Relaunch to update" });
    expect(button.textContent).toBe("");
    expect(button).toHaveAttribute("title", "Relaunch to update");
    expect(button).toHaveClass("size-8", "p-0");
    expect(button.querySelector("svg.lucide-download")).toHaveAttribute(
      "aria-hidden",
      "true",
    );
    fireEvent.click(button);
    expect(mockUpdateState.restartAndInstall).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])("keeps the full label on mobile=%s", (isMobile) => {
    sidebarIsMobile = isMobile;
    sidebarState = isMobile ? "collapsed" : "expanded";
    mockUpdateState.status = { kind: "downloaded", version: "3.12.0" };

    renderSidebar();

    expect(screen.getByRole("status")).toHaveTextContent("Update ready.");
    const button = screen.getByRole("button", { name: "Relaunch to update" });
    expect(button).toHaveTextContent("Relaunch to update");
    expect(button).toHaveClass("w-full");
  });

  it.each([
    ["pending", "Downloading…"],
    ["retry-waiting", "Retrying download…"],
    ["recovering", "Restarting to retry update…"],
  ])("keeps collapsed %s updates disabled with a spinner", (kind, label) => {
    sidebarState = "collapsed";
    mockUpdateState.status = { kind };

    renderSidebar();

    const button = screen.getByRole("button", { name: label });
    expect(button).toBeDisabled();
    expect(button.textContent).toBe("");
    expect(button).toHaveAttribute("title", label);
    expect(button.querySelector("svg")).toHaveClass("animate-spin", "size-4");
    fireEvent.click(button);
    expect(mockUpdateState.restartAndInstall).not.toHaveBeenCalled();
    expect(mockUpdateState.retryUpdate).not.toHaveBeenCalled();
  });

  it("does not offer installation before a download finishes", () => {
    mockUpdateState.status = { kind: "pending", installRequested: false };

    renderSidebar();

    fireEvent.click(screen.getByRole("button", { name: "Downloading…" }));

    expect(mockUpdateState.restartAndInstall).not.toHaveBeenCalled();
    expect(mockUpdateState.showUpdateError).not.toHaveBeenCalled();
  });

  it.each([
    ["instructions", "Show recovery steps"],
    ["retry-download", "Retry download"],
    ["relaunch-retry", "Relaunch to retry"],
  ])("preserves collapsed failure action %s", (action, label) => {
    sidebarState = "collapsed";
    mockUpdateState.status = { kind: "failed", action };

    renderSidebar();

    const button = screen.getByRole("button", { name: label });
    expect(button.textContent).toBe("");
    expect(button).toHaveAttribute("title", label);
    fireEvent.click(button);
    expect(
      action === "instructions"
        ? mockUpdateState.showUpdateError
        : mockUpdateState.retryUpdate,
    ).toHaveBeenCalledTimes(1);
    expect(mockUpdateState.restartAndInstall).not.toHaveBeenCalled();
  });

  it("reopens the failure message instead of sending the user to GitHub", () => {
    mockUpdateState.status = {
      kind: "failed",
      version: "3.5.2",
      action: "instructions",
    };

    renderSidebar();

    fireEvent.click(screen.getByRole("button", { name: /Show recovery steps/ }));

    expect(mockUpdateState.showUpdateError).toHaveBeenCalledTimes(1);
    expect(mockUpdateState.restartAndInstall).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Update" })).toBeNull();
  });
});

describe("sidebar update recovery", () => {
  beforeEach(stubDesktop);
  afterEach(() => vi.unstubAllGlobals());

  it("shows recovery without allowing another update click", () => {
    mockUpdateState.status = { kind: "recovering", attemptId: "attempt-1" };
    mockUpdateState.restartAndInstall.mockClear();
    renderSidebar();
    const button = screen.getByRole("button", {
      name: "Restarting to retry update…",
    });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(mockUpdateState.restartAndInstall).not.toHaveBeenCalled();
  });
});

describe("sidebar download actions", () => {
  beforeEach(stubDesktop);
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ["retry-download", "Retry download"],
    ["relaunch-retry", "Relaunch to retry"],
  ])("offers %s", (action, label) => {
    vi.clearAllMocks();
    mockUpdateState.status = { kind: "failed", action };
    renderSidebar();
    fireEvent.click(screen.getByRole("button", { name: label }));
    expect(mockUpdateState.retryUpdate).toHaveBeenCalledTimes(1);
    expect(mockUpdateState.restartAndInstall).not.toHaveBeenCalled();
  });
  it("offers relaunch only when the download is ready", () => {
    vi.clearAllMocks();
    mockUpdateState.status = { kind: "downloaded", version: "3.12.0" };
    renderSidebar();
    fireEvent.click(screen.getByRole("button", { name: "Relaunch to update" }));
    expect(mockUpdateState.restartAndInstall).toHaveBeenCalledTimes(1);
  });
  it("disables clicks during automatic retry backoff", () => {
    vi.clearAllMocks();
    mockUpdateState.status = { kind: "retry-waiting", retry: 1 };
    renderSidebar();
    const button = screen.getByRole("button", { name: "Retrying download…" });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(mockUpdateState.retryUpdate).not.toHaveBeenCalled();
  });
});
