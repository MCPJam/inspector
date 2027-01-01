import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LiveReasoningBlock } from "../live-reasoning-block";

describe("LiveReasoningBlock", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
  });
  afterEach(() => vi.useRealTimers());

  it("counts while streaming and folds to how long it thought", () => {
    const { rerender } = render(
      <LiveReasoningBlock text="" state="streaming" />,
    );
    expect(screen.getByText("Thinking 0s")).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(screen.getByText("Thinking 3s")).toBeInTheDocument();

    rerender(
      <LiveReasoningBlock
        text={"**Plan**\nCheck the docs"}
        state="streaming"
      />,
    );
    expect(screen.getByText("Plan")).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    rerender(
      <LiveReasoningBlock text={"**Plan**\nCheck the docs"} state="done" />,
    );
    expect(screen.getByText("Thought for 4s")).toBeInTheDocument();
  });

  it("hides empty or redacted reasoning from a reloaded chat", () => {
    const { container } = render(
      <LiveReasoningBlock text="[REDACTED]" state="done" />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("shows reloaded reasoning without a duration", () => {
    render(<LiveReasoningBlock text="Looked it up" state="done" />);
    expect(screen.getByText("Thought")).toBeInTheDocument();
  });
});
