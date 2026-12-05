import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const trackMock = vi.fn();
const copyMock = vi.fn();

vi.mock("@/lib/analytics", () => ({
  track: (...args: unknown[]) => trackMock(...args),
}));
vi.mock("@/lib/clipboard", () => ({
  copyToClipboard: (text: string) => copyMock(text),
}));

import { OnboardAgentButton } from "../OnboardAgentButton";

describe("OnboardAgentButton", () => {
  beforeEach(() => {
    trackMock.mockReset();
    copyMock.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows the Claude, Codex and Cursor logos on the trigger", () => {
    render(<OnboardAgentButton />);
    const trigger = screen.getByRole("button", {
      name: /Onboard your agent to MCPJam/,
    });
    const logos = Array.from(trigger.querySelectorAll("img")).map((img) =>
      img.getAttribute("alt"),
    );
    expect(logos).toEqual(["Claude", "Codex", "Cursor"]);
    expect(trigger).not.toHaveClass("hidden");
  });

  it("shows the short label at 2xl and the full name in a tooltip", async () => {
    const user = userEvent.setup();
    render(<OnboardAgentButton />);
    const trigger = screen.getByRole("button", {
      name: "Onboard your agent to MCPJam",
    });
    const label = Array.from(trigger.querySelectorAll("span")).find(
      (span) => span.textContent === "Connect your agent",
    );
    expect(label).toHaveClass("hidden", "2xl:inline");

    await user.hover(trigger);
    const tooltip = await screen.findByRole("tooltip");
    expect(tooltip).toHaveTextContent("Onboard your agent to MCPJam");
  });

  it("opens the Home setup instructions instead of the CLI commands", async () => {
    const user = userEvent.setup();
    render(<OnboardAgentButton />);
    await user.click(
      screen.getByRole("button", { name: /Onboard your agent to MCPJam/ }),
    );

    expect(screen.getByText("Add the MCPJam plugin")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Agent: ChatGPT & Codex" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("npm i -g @mcpjam/cli")).toBeNull();
    expect(screen.queryByText("mcpjam cloud login")).toBeNull();
    expect(screen.getByRole("link", { name: "Setup guide" })).toHaveAttribute(
      "href",
      "https://docs.mcpjam.com/hosted/mcp-server",
    );
    expect(trackMock).toHaveBeenCalledWith("onboard_agent_opened", {
      location: "header",
    });
  });

  it(
    "bounds the popover to the available height (classes)",
    async () => {
      const user = userEvent.setup();
      render(<OnboardAgentButton />);
      await user.click(
        screen.getByRole("button", { name: /Onboard your agent to MCPJam/ }),
      );

      expect(screen.getByRole("dialog")).toHaveClass(
        "max-h-[var(--radix-popover-content-available-height)]",
        "overflow-x-hidden",
        "overflow-y-auto",
      );

      await user.click(screen.getByRole("button", { name: /^Agent:/ }));
      await user.click(
        await screen.findByRole("menuitem", { name: "Other" }),
      );
      expect(
        screen.getByText(/www\.mcpjam\.com\/prompt\.md/),
      ).toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: /^Agent:/ }));
      await user.click(
        await screen.findByRole("menuitem", { name: "VS Code" }),
      );
      expect(screen.getByText("One-click setup")).toBeInTheDocument();
      expect(screen.getByText("Or add it by hand")).toBeInTheDocument();
      expect(screen.getByText(/Run MCP: Add Server/)).toBeInTheDocument();
      expect(
        screen.getByText("https://mcp.mcpjam.com/mcp"),
      ).toBeInTheDocument();
    },
  );

  it("opens Claude's connector listing separately from the Claude Code setup", async () => {
    const user = userEvent.setup();
    render(<OnboardAgentButton />);
    await user.click(
      screen.getByRole("button", { name: "Onboard your agent to MCPJam" }),
    );
    await user.click(
      screen.getByRole("button", { name: "Agent: ChatGPT & Codex" }),
    );
    expect(screen.getByRole("menuitem", { name: "Claude Code" })).toBeVisible();
    await user.click(
      screen.getByRole("menuitem", { name: "Claude", exact: true }),
    );

    expect(screen.getByRole("region", { name: "Claude setup" })).toBeVisible();
    const connector = screen.getByRole("link", { name: "Open the connector" });
    expect(connector).toHaveAttribute(
      "href",
      "https://claude.ai/directory/12c9a22d-7565-4fb6-994b-f41a42167e47",
    );
    expect(connector).toHaveAttribute("target", "_blank");
    expect(connector).toHaveAttribute("rel", "noreferrer");
    expect(
      screen.queryByRole("button", { name: "Copy" }),
    ).not.toBeInTheDocument();
  });

  it("copies the selected agent setup and tracks the result", async () => {
    copyMock.mockResolvedValue(true);
    const user = userEvent.setup();
    render(<OnboardAgentButton />);
    await user.click(
      screen.getByRole("button", { name: /Onboard your agent to MCPJam/ }),
    );
    await user.click(screen.getByRole("button", { name: /^Agent:/ }));
    await user.click(
      await screen.findByRole("menuitem", { name: "Claude Code" }),
    );
    expect(
      screen.getByText(/claude mcp add --transport http mcpjam/),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Copy" }));

    expect(copyMock).toHaveBeenCalledWith(
      expect.stringContaining("claude mcp add --transport http mcpjam"),
    );
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Copied" }),
      ).toBeInTheDocument(),
    );
    expect(trackMock).toHaveBeenCalledWith("onboard_agent_setup_copied", {
      location: "header",
      agent: "claude-code",
      copied: true,
    });
    expect(trackMock).toHaveBeenCalledWith("onboard_agent_command_copied", {
      location: "header",
      copied: true,
    });
  });

  it("keeps the Copy label when the clipboard refuses", async () => {
    copyMock.mockResolvedValue(false);
    const user = userEvent.setup();
    render(<OnboardAgentButton />);
    await user.click(
      screen.getByRole("button", { name: /Onboard your agent to MCPJam/ }),
    );
    await user.click(screen.getByRole("button", { name: /^Agent:/ }));
    await user.click(
      await screen.findByRole("menuitem", { name: "Cursor" }),
    );
    const copy = screen.getByRole("button", { name: "Copy" });
    await user.click(copy);

    await waitFor(() =>
      expect(trackMock).toHaveBeenCalledWith("onboard_agent_setup_copied", {
        location: "header",
        agent: "cursor",
        copied: false,
      }),
    );
    expect(trackMock).toHaveBeenCalledWith("onboard_agent_command_copied", {
      location: "header",
      copied: false,
    });
    expect(copy).toHaveTextContent("Copy");
  });

  it("restarts the Copied timer on a repeat copy", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    copyMock.mockResolvedValue(true);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<OnboardAgentButton />);
    await user.click(
      screen.getByRole("button", { name: /Onboard your agent to MCPJam/ }),
    );
    await user.click(screen.getByRole("button", { name: /^Agent:/ }));
    await user.click(
      await screen.findByRole("menuitem", { name: "Claude Code" }),
    );
    const copy = screen.getByRole("button", { name: "Copy" });
    await user.click(copy);
    await waitFor(() => expect(copy).toHaveTextContent("Copied"));
    act(() => vi.advanceTimersByTime(1000));
    await user.click(copy);
    act(() => vi.advanceTimersByTime(600));
    expect(copy).toHaveTextContent("Copied");
    act(() => vi.advanceTimersByTime(1000));
    expect(copy).toHaveTextContent("Copy");
  });
});
