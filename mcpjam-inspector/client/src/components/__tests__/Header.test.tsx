import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/use-inspector-auth", () => ({
  useInspectorAuth: () => ({ user: null, signIn: vi.fn(), signUp: vi.fn() }),
}));
vi.mock("convex/react", () => ({
  useConvexAuth: () => ({ isLoading: false }),
}));
vi.mock("@/components/ui/github-star-button", () => ({
  GitHubStarButton: () => <button type="button">Star</button>,
}));
vi.mock("@/components/mcpjam-agent/AgentSidePanelTrigger", () => ({
  AgentSidePanelTrigger: () => <button type="button">Ask</button>,
}));
vi.mock("@/components/onboard-agent/OnboardAgentButton", () => ({
  OnboardAgentButton: () => <button type="button">Connect your agent</button>,
}));
vi.mock("@/components/ActiveServerSelector", () => ({
  ActiveServerSelector: ({ className }: { className?: string }) => (
    <div data-testid="active-server-selector" className={className} />
  ),
}));
vi.mock("@/components/ui/sidebar", () => ({
  SidebarTrigger: ({
    className,
    "aria-label": ariaLabel,
  }: {
    className?: string;
    "aria-label"?: string;
  }) => (
    <button type="button" className={className} aria-label={ariaLabel}>
      Menu
    </button>
  ),
  useSidebar: () => ({ isMobile: true }),
}));
vi.mock("@/components/ipc/use-header-ipc", () => ({
  useHeaderIpc: () => ({ activeIpc: null, dismissActiveIpc: vi.fn() }),
}));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));

import { Header } from "@/components/Header";

describe("Header layout", () => {
  it("gives the selector a full-width narrow row and keeps actions in row one", () => {
    const { container } = render(
      <Header
        activeServerSelectorProps={{
          serverConfigs: {},
          selectedServer: "none",
          selectedMultipleServers: [],
          isMultiSelectEnabled: false,
          onServerChange: vi.fn(),
          onMultiServerToggle: vi.fn(),
          onConnect: vi.fn(),
        }}
      />,
    );

    const header = container.querySelector("header");
    expect(header).toHaveClass(
      "@container/header",
      "flex",
      "flex-col",
    );
    const headerRow = header?.firstElementChild;
    expect(headerRow).toHaveClass(
      "px-4",
      "lg:px-6",
      "h-12",
      "@max-[650px]/header:grid",
      "@max-[650px]/header:h-auto",
      "@max-[650px]/header:min-h-12",
      "@max-[650px]/header:grid-cols-[auto_minmax(0,1fr)]",
    );
    const menuTrigger = screen.getByRole("button", { name: "Open menu" });
    expect(menuTrigger.parentElement).toHaveClass(
      "@max-[650px]/header:col-start-1",
      "@max-[650px]/header:row-start-1",
    );

    const selector = screen.getByTestId("active-server-selector");
    expect(selector.parentElement).toHaveClass(
      "@max-[650px]/header:col-span-full",
      "@max-[650px]/header:row-start-2",
      "@max-[650px]/header:h-12",
      "@max-[650px]/header:w-full",
    );

    const connect = screen.getByRole("button", { name: "Connect your agent" });
    expect(connect.parentElement).toHaveClass(
      "@max-[650px]/header:col-start-2",
      "@max-[650px]/header:row-start-1",
      "@max-[650px]/header:flex-wrap",
      "@max-[650px]/header:w-full",
    );
    expect(screen.getByRole("button", { name: "Ask" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Create account" }),
    ).toBeInTheDocument();
  });
});
