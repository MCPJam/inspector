import { describe, expect, it } from "vitest";
import {
  quickRunUnavailableIteration,
  summarizeQuickRunIterations,
} from "../quick-run-response";

describe("quick-run unavailable outcomes", () => {
  it.each([
    ["infrastructure errors", { infraError: { message: "proxy failed" } }, "failed", "failed"],
    ["left recordings", { leftRecording: true }, "left_recording", "left_recording"],
    ["timeouts", { timedOut: true }, "timed_out", "timed_out"],
    ["credit-skipped iterations", { skipped: true }, "skipped", "failed"],
    ["native trial refusals", { nativeHarnessTrialRefusal: "trial limit" }, "setup_failed", "failed"],
  ])("maps %s to a terminal status", (_label, marker, status, result) => {
    expect(
      quickRunUnavailableIteration({
        evaluation: { passed: false },
        ...marker,
      }),
    ).toEqual({ status, result });
  });

  it("keeps an unlocatable false verdict unavailable", () => {
    expect(
      quickRunUnavailableIteration({ evaluation: { passed: false } }),
    ).toEqual({ status: "unavailable", result: "unavailable" });
  });

  it("counts skipped and unavailable attempts separately from failures", () => {
    expect(
      summarizeQuickRunIterations([
        { status: "completed", result: "passed" },
        { status: "timed_out", result: "timed_out" },
        { status: "left_recording", result: "left_recording" },
        { status: "skipped", result: "failed" },
        { status: "unavailable", result: "unavailable" },
      ]),
    ).toMatchObject({
      total: 5,
      completed: 1,
      failed: 2,
      skipped: 1,
      unavailable: 1,
      inProgress: 0,
      iterations: [
        { status: "completed" },
        { status: "timed_out" },
        { status: "left_recording" },
        { status: "skipped" },
        { status: "unavailable" },
      ],
    });
  });
});
