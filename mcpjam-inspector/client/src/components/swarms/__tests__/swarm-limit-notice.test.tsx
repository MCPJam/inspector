import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { FindingsLaunchReason } from "../findings/findings-summary-card";
import { swarmRunningTitle } from "../new-swarm-running-step";

const { navigateAppMock } = vi.hoisted(() => ({ navigateAppMock: vi.fn() }));
vi.mock("@/lib/app-navigation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/app-navigation")>();
  return { ...actual, navigateApp: navigateAppMock };
});

describe("Swarms LimitNotice live wiring", () => {
  it("renders LimitNotice with Upgrade and working Switch to MCPJam Harness CTAs (no BYOK)", () => {
    navigateAppMock.mockClear();
    render(
      <FindingsLaunchReason
        reason="This organization has used its 20 free native harness turns."
      />,
    );
    expect(
      screen.getByText("Native harness trial finished"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Upgrade to Pro" }),
    ).toBeInTheDocument();
    const switchBtn = screen.getByRole("button", {
      name: "Switch to MCPJam Harness",
    });
    fireEvent.click(switchBtn);
    expect(navigateAppMock).toHaveBeenCalledWith("/swarms/new?harness=mcpjam");
    expect(
      screen.queryByRole("button", { name: "Use own API key" }),
    ).not.toBeInTheDocument();
  });

  it("formats limit-stopped Swarm title as Swarm stopped after X of Y sessions", () => {
    expect(
      swarmRunningTitle({
        allTerminal: true,
        succeeded: 6,
        rateLimited: 4,
        done: 10,
        total: 10,
        limitStopped: true,
      }),
    ).toBe("Swarm stopped after 6 of 10 sessions");
  });

  it("renders LimitNotice with Contact support and View usage on spend cap refusal (never Out of MCPJam credits or BYOK)", () => {
    render(
      <FindingsLaunchReason
        reason="An owner or admin must raise the organization spend budget."
      />,
    );
    expect(
      screen.getByText("Organization spend limit reached"),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/Out of MCPJam credits/i),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Contact support" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "View usage" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Use own API key" }),
    ).not.toBeInTheDocument();
  });
});
