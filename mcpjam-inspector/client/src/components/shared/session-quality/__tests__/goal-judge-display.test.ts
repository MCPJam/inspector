/**
 * The platform decides where an iteration stands with the goal judge; these
 * pin how each answer reads on screen and whether the screen still waits.
 */

import { describe, expect, it } from "vitest";
import type { GoalJudgeResult } from "@mcpjam/sdk/contract";
import { goalJudgeAwaiting, goalJudgeDisplay } from "../goal-judge-display";

const overlay = { gating: false, threshold: 0.7 };

function scored(
  verdict: Partial<
    Extract<GoalJudgeResult, { status: "scored" }>["verdict"]
  > = {},
  stageDelivery: "pending" | "applied" | "abandoned" | null = "applied",
): GoalJudgeResult {
  return {
    status: "scored",
    verdict: {
      score: 0.82,
      passed: true,
      threshold: 0.6,
      model: "judge-model",
      explanation: "Stated the address.",
      gradedAt: 2,
      ...verdict,
    },
    stageDelivery,
  };
}

describe("goalJudgeDisplay", () => {
  it("shows no row when the platform sent no result", () => {
    expect(goalJudgeDisplay(undefined, overlay)).toBeNull();
  });

  it.each<[string, GoalJudgeResult, string]>([
    [
      "a quick run",
      { status: "not_applicable", reason: "quick_run" },
      "quickRun",
    ],
    [
      "a suite with the judge off",
      { status: "not_applicable", reason: "judge_off" },
      "suiteOff",
    ],
    [
      "an iteration that did not complete",
      { status: "not_applicable", reason: "not_completed" },
      "notRun",
    ],
    [
      "an iteration with nothing to grade",
      { status: "not_applicable", reason: "no_anchor" },
      "notRun",
    ],
    [
      "a run that did not complete",
      { status: "not_applicable", reason: "run_not_completed" },
      "notRun",
    ],
    [
      "a session type the judge doesn't grade",
      { status: "not_applicable", reason: "session_type_not_graded" },
      "notRun",
    ],
    [
      "a case that opted out",
      { status: "skipped", reason: "case_opted_out" },
      "skipped",
    ],
    ["grading nobody requested", { status: "not_requested" }, "notRun"],
    [
      "a judge job at its limit",
      { status: "error", errorCode: "judge_job_cap_reached" },
      "jobCapReached",
    ],
    ["grading that has not started", { status: "queued" }, "notRun"],
    ["grading in progress", { status: "running", reason: null }, "judging"],
    ["a re-grade", { status: "running", reason: "regrade" }, "judging"],
    [
      "a judge that failed",
      { status: "error", errorCode: "judge_failed" },
      "failed",
    ],
  ])("reads %s", (_label, result, kind) => {
    expect(goalJudgeDisplay(result, overlay)?.kind).toBe(kind);
  });

  it("carries the verdict, its own threshold and the run's role", () => {
    expect(goalJudgeDisplay(scored(), { ...overlay, gating: true })).toEqual({
      kind: "scored",
      score: 0.82,
      passed: true,
      threshold: 0.6,
      gating: true,
    });
  });

  it("falls back to the screen's threshold for a verdict that saved none", () => {
    expect(
      goalJudgeDisplay(scored({ threshold: null }), overlay),
    ).toMatchObject({ kind: "scored", threshold: 0.7 });
  });

  it("routes a missing organization judge model to settings, with its role", () => {
    expect(
      goalJudgeDisplay(
        { status: "error", errorCode: "org_keys_required" },
        { ...overlay, gating: true },
      ),
    ).toEqual({ kind: "needsOrgModel", gating: true });
  });
});

describe("blind review", () => {
  const hidden = { ...overlay, hidden: true };

  it("withholds a score while a label is being taken", () => {
    // A label recorded as blind beside a visible score is not calibration
    // data, and calibration gates other people's builds.
    expect(goalJudgeDisplay(scored(), hidden)).toEqual({ kind: "withheld" });
  });

  it("withholds nothing when there is no score to leak", () => {
    // The label control that lifts the mask only mounts beside a verdict, so
    // "hidden until you label" would never clear.
    expect(
      goalJudgeDisplay({ status: "error", errorCode: "judge_failed" }, hidden)
        ?.kind,
    ).toBe("failed");
    expect(goalJudgeDisplay({ status: "not_requested" }, hidden)?.kind).toBe(
      "notRun",
    );
    expect(
      goalJudgeDisplay({ status: "skipped", reason: "case_opted_out" }, hidden)
        ?.kind,
    ).toBe("skipped");
  });
});

describe("goalJudgeAwaiting", () => {
  it.each<[string, GoalJudgeResult | undefined, boolean]>([
    ["no result", undefined, false],
    ["grading in progress", { status: "running", reason: null }, true],
    ["a re-grade", { status: "running", reason: "regrade" }, true],
    ["a score on its way to the stage", scored({}, "pending"), true],
    ["a score the stage has", scored({}, "applied"), false],
    ["a score the stage gave up on", scored({}, "abandoned"), false],
    ["a score with no stage", scored({}, null), false],
    [
      "a failure on its way to the stage",
      { status: "error", errorCode: "judge_failed", stageDelivery: "pending" },
      true,
    ],
    [
      "a failure the stage has",
      { status: "error", errorCode: "judge_failed", stageDelivery: "applied" },
      false,
    ],
    [
      // Nothing grades until someone picks a model, so nothing to wait for.
      "a missing organization judge model",
      {
        status: "error",
        errorCode: "org_keys_required",
        stageDelivery: "pending",
      },
      false,
    ],
    ["grading that has not started", { status: "queued" }, false],
    ["grading nobody requested", { status: "not_requested" }, false],
    [
      "a case that opted out",
      { status: "skipped", reason: "case_opted_out" },
      false,
    ],
    [
      "an iteration that did not complete",
      { status: "not_applicable", reason: "not_completed" },
      false,
    ],
  ])("waits for %s: %s", (_label, result, waits) => {
    expect(goalJudgeAwaiting(result)).toBe(waits);
  });
});
