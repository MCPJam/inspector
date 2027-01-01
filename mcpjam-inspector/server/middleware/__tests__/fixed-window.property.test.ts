import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { checkProperty } from "@mcpjam/testing/property";
import { createFixedWindow } from "../fixed-window.js";

const SWEEP_MS = 5 * 60_000;
const KEYS = ["a", "b", "c", "d"];
/** Two budgets in one table, as the poll limiter has. */
const limitFor = (key: string) => (key < "c" ? 2 : 3);

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it("lets each key through up to its limit per window, then says how long to wait", async () => {
  const report = await checkProperty(
    (draw) => {
      vi.clearAllTimers();
      const windowMs = draw.pick([10_000, 1_500, SWEEP_MS]);
      const maxKeys = draw.pick([100, 2]);
      const table = createFixedWindow(windowMs, maxKeys);
      const used = new Map<string, { since: number; count: number }>();
      for (let left = draw.choice(20); left >= 0; left--) {
        const step = draw.pick([0, 1, windowMs / 2, windowMs, 3 * SWEEP_MS]);
        vi.advanceTimersByTime(step);
        const key = draw.pick(KEYS);
        const limit = limitFor(key);
        const now = Date.now();
        const own = used.get(key);
        const open = own && now - own.since < windowMs;
        const wait = table.charge(key, limit);
        draw.note(`+${step} ${key} (${own?.count ?? 0}): ${wait}`);

        if (open) {
          if ((wait === null) !== own.count < limit) {
            return "a key is refused exactly when its budget is spent";
          }
          if (wait === null) own.count++;
          else {
            draw.saw("spent");
            const left = own.since + windowMs - now;
            if (wait * 1000 < left) return "waiting that long is enough";
            if ((wait - 1) * 1000 >= left) return "and no longer than needed";
          }
          continue;
        }
        // Old keys leave some time after two windows, so the count is a range.
        const others = [...used].filter(([other]) => other !== key);
        const within = (ms: number) =>
          others.filter(([, { since }]) => now - since <= ms).length;
        const stays = own && now - own.since <= 2 * windowMs;
        if (wait === null) {
          if (!stays && within(2 * windowMs) >= maxKeys) {
            return "a full table takes no new key";
          }
          used.set(key, { since: now, count: 1 });
        } else {
          draw.saw("full");
          if (stays || within(2 * windowMs + SWEEP_MS) < maxKeys) {
            return "only a full table refuses a key with no open window";
          }
          if (wait * 1000 < windowMs) return "a full table asks for a window";
        }
      }
      table.reset();
      if (KEYS.slice(0, 2).some((key) => table.charge(key, 1) !== null)) {
        return "a reset forgets everyone";
      }
    },
    { runs: 10_000, seed: 20261233 },
  );
  expect(report.saw.spent).toBeGreaterThan(1_000);
  expect(report.saw.full).toBeGreaterThan(1_000);
});
