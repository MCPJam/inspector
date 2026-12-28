import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { TraceViewModeTabs } from "../trace-view-mode-tabs";

describe("TraceViewModeTabs", () => {
  it("uses accent active styling for the selected tab (default)", () => {
    render(
      <TraceViewModeTabs
        mode="chat"
        onModeChange={vi.fn()}
        showToolsTab={false}
      />,
    );

    expect(screen.getByRole("button", { name: "Chat" })).toHaveClass(
      "bg-accent",
      "text-accent-foreground",
    );
  });

  it("matches the same active styling in fullWidth layout", () => {
    render(
      <TraceViewModeTabs
        mode="chat"
        onModeChange={vi.fn()}
        showToolsTab={false}
        layout="fullWidth"
      />,
    );

    expect(screen.getByRole("button", { name: "Chat" })).toHaveClass(
      "bg-accent",
      "text-accent-foreground",
    );
  });

  it("leads with Chat in fullWidth order, then Trace then Raw", () => {
    render(
      <TraceViewModeTabs
        mode="chat"
        onModeChange={vi.fn()}
        showToolsTab={false}
        layout="fullWidth"
      />,
    );

    const order = screen
      .getAllByRole("button")
      .map((btn) => btn.textContent?.trim());
    expect(order).toEqual(["Chat", "Trace", "Raw"]);
  });

  it("keeps Chat leading in fullWidth even when the Tool Calls tab is shown", () => {
    // Guards the PUR-14 intent: `chatTab` must sit ahead of the optional
    // `toolsTab`/`browserTab` in the array, not merely appear first because
    // consumers happen to pass showToolsTab={false} today.
    render(
      <TraceViewModeTabs
        mode="chat"
        onModeChange={vi.fn()}
        showToolsTab
        showBrowserTab
        layout="fullWidth"
      />,
    );

    const order = screen
      .getAllByRole("button")
      .map((btn) => btn.textContent?.trim());
    expect(order).toEqual(["Chat", "Tool Calls", "Trace", "Replay", "Raw"]);
  });

  it("hides the Replay tab by default", () => {
    render(
      <TraceViewModeTabs
        mode="timeline"
        onModeChange={vi.fn()}
        showToolsTab={false}
      />,
    );
    expect(screen.queryByRole("button", { name: "Replay" })).toBeNull();
  });

  it("shows the Replay tab when showBrowserTab is set", () => {
    render(
      <TraceViewModeTabs
        mode="timeline"
        onModeChange={vi.fn()}
        showToolsTab={false}
        showBrowserTab
      />,
    );
    expect(
      screen.getByRole("button", { name: "Replay" }),
    ).toBeInTheDocument();
  });

  it("uses segment styling when appearance is segment", () => {
    render(
      <TraceViewModeTabs
        mode="chat"
        onModeChange={vi.fn()}
        showToolsTab={false}
        appearance="segment"
      />,
    );

    expect(screen.getByRole("button", { name: "Chat" })).toHaveClass(
      "bg-background",
      "ring-inset",
    );
  });

  it("applies active styling to the Replay tab when browserActive is set", () => {
    render(
      <TraceViewModeTabs
        mode="timeline"
        onModeChange={vi.fn()}
        showToolsTab={false}
        showBrowserTab
        browserActive
      />,
    );
    expect(screen.getByRole("button", { name: "Replay" })).toHaveClass(
      "bg-accent",
      "text-accent-foreground",
    );
    // With Replay active, no standard tab is highlighted.
    expect(screen.getByRole("button", { name: "Trace" })).not.toHaveClass(
      "bg-accent",
    );
  });
});

describe("TraceViewModeTabs — the Scorecard tab", () => {
  it("uses the larger outlined style for full iteration result pages", () => {
    render(
      <TraceViewModeTabs
        mode="chat"
        onModeChange={() => {}}
        showToolsTab
        showScorecardTab
        scorecardActive
        appearance="result"
      />,
    );
    const scorecard = screen.getByRole("button", { name: "Scorecard" });
    expect(scorecard).toHaveClass(
      "min-h-12",
      "text-base",
      "gap-3",
      "px-4",
      "py-2",
      "rounded-lg",
      "bg-muted/50",
      "border-border",
    );
    expect(scorecard.querySelector("svg")).toHaveClass("h-5", "w-5");
    expect(screen.getByRole("button", { name: "Chat" })).toHaveClass(
      "min-h-12",
      "text-base",
    );
    expect(screen.getByRole("button", { name: "Chat" })).not.toHaveClass(
      "bg-muted/50",
    );
  });

  it("exposes pressed state in a labeled group and supports keyboard selection", async () => {
    const user = userEvent.setup();
    const onModeChange = vi.fn();
    const props = {
      mode: "chat" as const,
      onModeChange,
      showToolsTab: true,
      showStepsTab: true,
      showScorecardTab: true,
      scorecardActive: true,
      showBrowserTab: true,
      appearance: "result" as const,
    };
    const view = render(<TraceViewModeTabs {...props} />);
    const group = screen.getByRole("group", { name: "Iteration result views" });
    const scorecard = within(group).getByRole("button", { name: "Scorecard" });
    const chat = within(group).getByRole("button", { name: "Chat" });

    expect(group).toHaveClass("overflow-x-auto", "shrink-0");
    expect(scorecard).toHaveAttribute("aria-pressed", "true");
    for (const button of within(group).getAllByRole("button")) {
      expect(button).toHaveClass("shrink-0");
      expect(button.textContent?.trim()).not.toBe("");
      if (button !== scorecard) {
        expect(button).toHaveAttribute("aria-pressed", "false");
      }
    }
    expect(chat).toHaveClass("focus-visible:ring-2");
    chat.focus();
    await user.keyboard("{Enter}");
    expect(onModeChange).toHaveBeenCalledWith("chat");

    view.rerender(<TraceViewModeTabs {...props} scorecardActive={false} />);
    expect(chat).toHaveAttribute("aria-pressed", "true");
    expect(scorecard).toHaveAttribute("aria-pressed", "false");
  });

  it("stays absent unless the surface offers one", () => {
    render(
      <TraceViewModeTabs
        mode="chat"
        onModeChange={() => {}}
        showToolsTab={false}
        showStepsTab
      />,
    );
    expect(
      screen.queryByTestId("trace-viewer-scorecard-tab"),
    ).not.toBeInTheDocument();
  });

  it("leads, and moves Steps after Trace", () => {
    // The scorecard answers "did this case's scorers hold", which is the
    // question; Steps answers "in what order did it run", the follow-up.
    render(
      <TraceViewModeTabs
        mode="chat"
        onModeChange={() => {}}
        showToolsTab
        showStepsTab
        showScorecardTab
        onSelectScorecard={() => {}}
      />,
    );
    const labels = screen
      .getAllByRole("button")
      .map((button) => button.textContent?.trim());
    expect(labels).toEqual([
      "Scorecard",
      "Chat",
      "Tool Calls",
      "Trace",
      "Steps",
      "Raw",
    ]);
  });

  it("reports its own selection", () => {
    const onSelectScorecard = vi.fn();
    render(
      <TraceViewModeTabs
        mode="chat"
        onModeChange={() => {}}
        showToolsTab={false}
        showScorecardTab
        onSelectScorecard={onSelectScorecard}
      />,
    );
    fireEvent.click(screen.getByTestId("trace-viewer-scorecard-tab"));
    expect(onSelectScorecard).toHaveBeenCalled();
  });
});

it("does not highlight Chat while the Scorecard tab is selected", () => {
  render(
    <TraceViewModeTabs
      mode="chat"
      onModeChange={vi.fn()}
      showScorecardTab
      scorecardActive
    />,
  );
  expect(screen.getByRole("button", { name: "Scorecard" })).toHaveClass(
    "bg-accent",
  );
  expect(screen.getByRole("button", { name: "Chat" })).not.toHaveClass(
    "bg-accent",
  );
});

it("wraps default-layout segment tabs without shrinking labels", () => {
  const { container } = render(
    <TraceViewModeTabs
      mode="tools"
      onModeChange={vi.fn()}
      showToolsTab
      showStepsTab
      showScorecardTab
      appearance="segment"
    />,
  );
  expect(container.firstElementChild).toHaveClass("flex-wrap");
  for (const button of screen.getAllByRole("button")) {
    expect(button).toHaveClass("shrink-0");
  }
});
