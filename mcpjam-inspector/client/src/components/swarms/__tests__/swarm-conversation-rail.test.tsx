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
    tone: string;
  }>([
    { outcome: "pending", label: "Pending", tone: "bg-pending/15" },
    { outcome: "queued", label: "Pending", tone: "bg-pending/15" },
    { outcome: "running", label: "Running", tone: "bg-info/15" },
    { outcome: "succeeded", label: "Finished", tone: "bg-muted" },
    { outcome: "failed", label: "Execution failed", tone: "bg-destructive/15" },
    { outcome: "rate_limited", label: "Rate limited", tone: "bg-warning/25" },
    { outcome: "failed", errorCode: "canceled", label: "Canceled", tone: "bg-destructive/15" },
    { outcome: "failed", errorCode: "stale_runner", label: "Stopped", tone: "bg-muted" },
  ])("shows $label as execution state", ({ outcome, errorCode, label, tone }) => {
    render(
      <SwarmConversationRail
        slot={{ ...slot, view: { outcome, errorCode } }}
        column={{ label: "Claude · Sonnet", detail: "Sonnet" }}
        hostLabel="Claude" selected={false} onSelect={() => {}}
      />,
    );
    expect(screen.getByText(label)).toHaveClass(tone);
    expect(screen.getByRole("button").className).not.toMatch(/\bborder-l-/);
    expect(screen.getByText("Weekend traveler")).toBeInTheDocument();
    expect(screen.getByText("Claude")).toBeInTheDocument();
    expect(screen.getByText("Sonnet").closest("[data-slot=badge]")).toBeInTheDocument();
  });

  it("shows a recorded pass alongside a later execution failure", () => {
    const verdict = deriveSwarmSessionVerdict({
      attempt: { status: "failed" }, hasTranscript: true,
      rubric: [], criteria: null,
      goalScore: { status: "completed", passed: true },
      judge: { automatic: true, role: "advisory" },
      grading: { state: "settled" },
    });
    render(
      <SwarmConversationRail
        slot={{ ...slot, view: { outcome: "failed", verdict } }}
        column={{ label: "Claude" }}
        hostLabel="Claude" onSelect={() => {}}
      />,
    );
    expect(screen.getByText("Execution failed")).toHaveClass("bg-destructive/15");
    expect(screen.getByText("Goal met")).toHaveClass("bg-success/15");
    expect(screen.getByRole("button")).toHaveAccessibleName(/Execution failed.*Goal met/);
  });

  it("uses a red badge when grading fails after execution finishes", () => {
    const verdict = deriveSwarmSessionVerdict({
      attempt: { status: "succeeded" }, hasTranscript: true,
      rubric: [], criteria: null,
      goalScore: { status: "failed" },
      judge: { automatic: true, role: "advisory" },
      grading: { state: "settled" },
    });
    render(
      <SwarmConversationRail
        slot={{ ...slot, view: { outcome: "succeeded", verdict } }}
        column={{ label: "Claude" }}
        hostLabel="Claude" selected={false} onSelect={() => {}}
      />,
    );
    expect(screen.getByText("Grading failed")).toHaveClass("bg-destructive/15");
    expect(screen.getByRole("button")).toHaveAccessibleName(/Finished.*Grading failed/);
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
    expect(rail).toHaveAccessibleName(/Finished.*Goal not met/);
    expect(screen.getByText("Goal not met")).toHaveClass("bg-warning/25");
    await userEvent.click(rail);
    expect(onSelect).toHaveBeenCalledOnce();
  });
});
