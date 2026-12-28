import { useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SwarmMcpTrafficNotice } from "../swarm-mcp-traffic-notice";
import {
  SwarmMcpTrafficSettings,
  type SwarmMcpTrafficDraft,
} from "../swarm-mcp-traffic-settings";

function Settings() {
  const [value, setValue] = useState<SwarmMcpTrafficDraft | null>(null);
  return (
    <SwarmMcpTrafficSettings
      value={value}
      onChange={setValue}
      disabled={false}
    />
  );
}

describe("Swarm MCP request limits", () => {
  it("can customize and reset the rate and backoff", () => {
    render(<Settings />);
    expect(
      screen.queryByText("Using defaults for this launch"),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Customize" }));
    const rate = screen.getByRole("textbox", {
      name: /requests per minute per server/i,
    });
    const backoff = screen.getByRole("checkbox", {
      name: /pause on server rate limits/i,
    });
    expect(rate).toHaveValue("120");
    expect(backoff).toBeChecked();

    fireEvent.change(rate, { target: { value: "601" } });
    expect(rate).toHaveAttribute("aria-invalid", "true");
    fireEvent.change(rate, { target: { value: "" } });
    expect(rate).toHaveAttribute("aria-invalid", "false");
    fireEvent.click(backoff);
    expect(backoff).not.toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Reset to defaults" }));
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  });

  it("shows the server cooldown during a run and keeps the upstream 402 visible", () => {
    const servers = [
      {
        serverId: "one",
        serverName: "A",
        resumeAt: Date.now() + 30_000,
        paymentRequired: false,
      },
      { serverId: "two", serverName: "B", resumeAt: 0, paymentRequired: true },
    ];
    const { rerender } = render(
      <SwarmMcpTrafficNotice servers={servers} active />,
    );
    expect(screen.getByText("A rate-limited requests")).toBeInTheDocument();
    expect(screen.getByText("B returned HTTP 402")).toBeInTheDocument();
    rerender(<SwarmMcpTrafficNotice servers={servers} active={false} />);
    expect(
      screen.queryByText("A rate-limited requests"),
    ).not.toBeInTheDocument();
    expect(screen.getByText("B returned HTTP 402")).toBeInTheDocument();
  });

  it("expires server cooldowns without a run update and keeps the upstream 402 visible", () => {
    vi.useFakeTimers();
    const now = Date.now();
    render(
      <SwarmMcpTrafficNotice
        active
        servers={[
          {
            serverId: "one",
            serverName: "A",
            resumeAt: now + 1000,
            paymentRequired: false,
          },
          {
            serverId: "two",
            serverName: "B",
            resumeAt: now + 2000,
            paymentRequired: true,
          },
        ]}
      />,
    );
    expect(screen.getByText("A rate-limited requests")).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.queryByText("A rate-limited requests")).not.toBeInTheDocument();
    expect(screen.getByText("B rate-limited requests")).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.queryByText("B rate-limited requests")).not.toBeInTheDocument();
    expect(screen.getByText("B returned HTTP 402")).toBeInTheDocument();
  });
});
