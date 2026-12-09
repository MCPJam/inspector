import { describe, expect, it } from "vitest";
import { formatResetClock, formatResetDistance } from "@/lib/reset-time";

const HOUR = 60 * 60 * 1000;
const NOW = Date.UTC(2026, 10, 28, 16, 0);

describe("formatResetDistance", () => {
  it("says minutes under an hour, never zero", () => {
    expect(formatResetDistance(NOW + 20_000, NOW)).toBe("about 1 minute");
    expect(formatResetDistance(NOW + 25 * 60_000, NOW)).toBe("about 25 minutes");
  });

  it("says hours up to a day and a half, then days", () => {
    expect(formatResetDistance(NOW + HOUR, NOW)).toBe("about 1 hour");
    expect(formatResetDistance(NOW + 8 * HOUR, NOW)).toBe("about 8 hours");
    expect(formatResetDistance(NOW + 35 * HOUR, NOW)).toBe("about 35 hours");
    expect(formatResetDistance(NOW + 72 * HOUR, NOW)).toBe("about 3 days");
  });

  it("is null once the time has passed", () => {
    expect(formatResetDistance(NOW, NOW)).toBeNull();
    expect(formatResetDistance(NOW - HOUR, NOW)).toBeNull();
  });

  it("reads the clock now when no time is given", () => {
    expect(formatResetDistance(Date.now() + 5 * HOUR)).toBe("about 5 hours");
  });
});

describe("formatResetClock", () => {
  it("gives the clock time of the day, in the viewer's locale", () => {
    const at = new Date(2026, 10, 28, 19, 0).getTime();
    expect(formatResetClock(at)).toBe(
      new Intl.DateTimeFormat(undefined, {
        hour: "numeric",
        minute: "2-digit",
      }).format(at),
    );
  });
});
