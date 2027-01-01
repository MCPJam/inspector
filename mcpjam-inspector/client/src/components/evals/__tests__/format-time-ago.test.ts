import { afterEach, expect, it, vi } from "vitest";
import { formatTimeAgo } from "../format-time-ago";

afterEach(() => vi.useRealTimers());

it.each([
  [-5_000, "just now"],
  [59_999, "just now"],
  [60_000, "1m ago"],
  [3_599_999, "59m ago"],
  [3_600_000, "1h ago"],
  [86_399_999, "23h ago"],
  [86_400_000, "1d ago"],
  [40 * 86_400_000, "40d ago"],
])("%i ms ago reads as %s", (elapsed, text) => {
  vi.useFakeTimers({ now: 1_800_000_000_000 });
  expect(formatTimeAgo(Date.now() - elapsed)).toBe(text);
});
