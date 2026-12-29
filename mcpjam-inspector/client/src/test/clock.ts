import { it, vi } from "vitest";

// Leave the runner's performance clock and microtask queue alone.
export const itWithClock = it.extend<{
  advance: (ms: number) => Promise<void>;
}>({
  advance: async ({}, use) => {
    vi.useFakeTimers({
      now: Date.UTC(2024, 1, 28, 12),
      toFake: [
        "Date",
        "setTimeout",
        "clearTimeout",
        "setInterval",
        "clearInterval",
      ],
    });
    try {
      await use(async (ms) => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    } finally {
      vi.useRealTimers();
    }
  },
});
