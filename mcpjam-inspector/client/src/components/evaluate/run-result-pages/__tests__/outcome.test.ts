import { describe, expect, it } from "vitest";
import { iterationOutcome, outcomeLabel } from "../outcome";

describe("iterationOutcome", () => {
  it("calls a case refused over credits Not run, not Failed", () => {
    const result = iterationOutcome({
      status: "failed",
      result: "failed",
      error: "Failed to prepare eval test attempts.",
      errorDetails: 'Uncaught ConvexError: {"code":"PLATFORM_FEE_REQUIRED"}',
    });
    expect(result).toBe("not_run");
    expect(outcomeLabel(result)).toBe("Not run");
  });

  it("keeps an ordinary failure Failed", () => {
    expect(
      iterationOutcome({ status: "failed", result: "failed", error: "boom" }),
    ).toBe("failed");
  });
});
