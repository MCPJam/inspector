import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ReasoningBlock,
  splitReasoningSteps,
  thoughtLabel,
} from "../reasoning-block";

const TEXT = "**Finding the loop**\nThree issues.\n\nPlain step.";

afterEach(() => vi.useRealTimers());

describe("splitReasoningSteps", () => {
  it("titles a step that opens with a bold line", () => {
    expect(splitReasoningSteps(TEXT)).toEqual([
      { title: "Finding the loop", body: "Three issues." },
      { body: "Plain step." },
    ]);
  });

  it("keeps inline bold as body text", () => {
    expect(splitReasoningSteps("**Safari** drops the cookie.")).toEqual([
      { body: "**Safari** drops the cookie." },
    ]);
  });
});

it("labels finished thinking", () => {
  expect(thoughtLabel(undefined)).toBe("Thought");
  expect(thoughtLabel(0)).toBe("Thought for a moment");
  expect(thoughtLabel(7)).toBe("Thought for 7s");
});

it("counts seconds while thinking and shows the latest step", () => {
  vi.useFakeTimers();
  vi.setSystemTime(10_000);
  render(<ReasoningBlock text={TEXT} state="streaming" startedAt={8_000} />);
  expect(screen.getByText("Thinking 2s")).toBeInTheDocument();
  expect(screen.getByText("Plain step.")).toBeInTheDocument();
  act(() => vi.advanceTimersByTime(1000));
  expect(screen.getByText("Thinking 3s")).toBeInTheDocument();
  expect(screen.getByRole("button")).toBeDisabled();
});

it("folds when done and opens to every step", () => {
  render(<ReasoningBlock text={TEXT} state="done" durationMs={7200} />);
  const toggle = screen.getByRole("button", { name: "Thought for 7s" });
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  expect(toggle.className).not.toMatch(/muted-foreground/);
  expect(screen.queryByText("Finding the loop")).toBeNull();
  fireEvent.click(toggle);
  expect(screen.getByText("Finding the loop")).toBeVisible();
  expect(screen.getByText("Plain step.")).toBeVisible();
});
