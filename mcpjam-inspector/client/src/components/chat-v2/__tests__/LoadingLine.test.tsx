import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { formatElapsed, LoadingLine } from "../shared/loading-line";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it("counts seconds and keeps the count when the label changes", () => {
  const { rerender } = render(<LoadingLine label="Starting your computer…" />);
  expect(screen.queryByText("0s")).not.toBeInTheDocument();
  act(() => vi.advanceTimersByTime(3000));
  rerender(<LoadingLine label="Starting your agent…" />);
  expect(screen.getByText("Starting your agent…")).toBeInTheDocument();
  expect(screen.getByText("3s")).toBeInTheDocument();
});

it("keeps the ticking count out of the status a screen reader announces", () => {
  render(<LoadingLine label="Starting your computer…" />);
  act(() => vi.advanceTimersByTime(2000));
  expect(screen.getByText("2s")).toHaveAttribute("aria-hidden", "true");
  expect(screen.getByRole("status")).toBeInTheDocument();
});

it("switches to minutes after a minute", () => {
  expect(formatElapsed(59_900)).toBe("59s");
  expect(formatElapsed(75_000)).toBe("1m 15s");
});
