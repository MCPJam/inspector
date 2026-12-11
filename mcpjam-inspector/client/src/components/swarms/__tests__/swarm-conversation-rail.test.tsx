import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { deriveSwarmSessionVerdict } from "@mcpjam/sdk/contract";
import { describe, expect, it, vi } from "vitest";
import { SwarmConversationRail } from "../swarm-conversation-rail";
import type { sessionStatusPresentation } from "../swarm-verdict-presentation";

type Outcome = Parameters<typeof sessionStatusPresentation>[0];
const slot = {
  personaId: "persona-1",
  personaName: "Weekend traveler",
  sessionIndex: 0,
};

describe("SwarmConversationRail", () => {
  it.each<{
    outcome: Outcome;
    errorCode?: string;
    label: string;
    rail: string;
  }>([
    { outcome: "pending", label: "Pending", rail: "border-l-border" },
    { outcome: "queued", label: "Pending", rail: "border-l-border" },
    { outcome: "running", label: "Running", rail: "border-l-primary" },
    { outcome: "succeeded", label: "Finished", rail: "border-l-border" },
    { outcome: "failed", label: "Execution failed", rail: "border-l-destructive" },
    { outcome: "rate_limited", label: "Rate limited", rail: "border-l-warning" },
    { outcome: "failed", errorCode: "canceled", label: "Canceled", rail: "border-l-border" },
    { outcome: "failed", errorCode: "stale_runner", label: "Stopped", rail: "border-l-border" },
  ])("shows $label as execution state", ({ outcome, errorCode, label, rail }) => {
    render(
      <SwarmConversationRail
        slot={{ ...slot, view: { outcome, errorCode } }}
        column={{ label: "Claude", detail: "Sonnet" }}
        hostLabel="Claude" selected={false} onSelect={() => {}}
      />,
    );
    expect(screen.getByText(label)).toBeInTheDocument();
    expect(screen.getByRole("button")).toHaveClass(rail);
    expect(screen.getByText("Weekend traveler")).toBeInTheDocument();
    expect(screen.getByText("Sonnet")).toBeInTheDocument();
  });

  it("keeps a missed goal separate from finished execution and opens the selected conversation", async () => {
    const verdict = deriveSwarmSessionVerdict({
      attempt: { status: "succeeded" }, hasTranscript: true,
      rubric: [], criteria: null,
      goalScore: { status: "completed", passed: false },
      judge: { automatic: true, role: "advisory" },
      grading: { state: "settled" },
    });
    const onSelect = vi.fn();
    render(
      <SwarmConversationRail
        slot={{ ...slot, view: { outcome: "succeeded", verdict } }}
        column={{ label: "Claude" }}
        hostLabel="Claude" selected onSelect={onSelect}
      />,
    );
    const rail = screen.getByRole("button");
    expect(rail).toHaveAttribute("aria-pressed", "true");
    expect(rail).toHaveClass("border-l-border");
    expect(rail).toHaveAccessibleName(/Finished.*Goal not met/);
    expect(screen.getByText("Goal not met")).toBeInTheDocument();
    await userEvent.click(rail);
    expect(onSelect).toHaveBeenCalledOnce();
  });
});
