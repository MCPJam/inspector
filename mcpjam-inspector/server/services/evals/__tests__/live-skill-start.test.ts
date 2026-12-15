import { ConvexHttpClient } from "convex/browser";
import { getFunctionName } from "convex/server";
import { describe, expect, it, vi } from "vitest";
import { createSuiteRunRecorder } from "../recorder.js";
import { LiveSkillStartError } from "../live-skill-start.js";

describe("live skill iteration start", () => {
  it.each([
    ["beginEvalRuntimeAttempt", "runtime unavailable"],
    ["recordEvalIterationRuntimeStart", "runtime unavailable"],
    ["recordEvalIterationRuntimeStart", "attempt not found"],
    ["recordEvalIterationRuntimeStart", "unauthorized"],
  ])("settles a started row once after %s rejects with %s", async (operation, message) => {
    const convexClient = new ConvexHttpClient("https://fixture.test");
    vi.spyOn(convexClient, "query").mockImplementation(async ref =>
      getFunctionName(ref) === "testSuites:getTestSuiteRunDetails"
        ? { iterations: [{ _id: "iteration", testCaseId: "case", iterationNumber: 1 }] }
        : { status: "running" },
    );
    const mutation = vi.spyOn(convexClient, "mutation").mockImplementation(async ref => {
      if (getFunctionName(ref) === "testSuites:" + operation) throw new Error(message);
    });
    const action = vi.spyOn(convexClient, "action").mockResolvedValue({});
    const recorder = createSuiteRunRecorder({
      convexClient, suiteId: "suite", runId: "run", liveSkillsEnabled: true,
    });
    await recorder.beginExecutionAttempt?.({
      caseCount: 1, repetitionCount: 1, renderConcurrencyLimit: 1, modelIdentifiers: [],
    });

    await expect(recorder.startIteration({
      testCaseId: "case", iterationNumber: 1, startedAt: Date.now(),
    })).rejects.toBeInstanceOf(LiveSkillStartError);
    expect(mutation).toHaveBeenCalledWith("testSuites:startTestIteration", { iterationId: "iteration" });
    const updates = action.mock.calls.filter(([ref]) => getFunctionName(ref) === "testSuites:updateTestIteration");
    expect(updates).toHaveLength(1);
    expect(updates[0]?.[1]).toMatchObject({
      iterationId: "iteration", status: "setup_failed", result: "failed",
      error: expect.stringContaining("confirm the iteration"),
    });
    expect(recorder.executionAttemptIdFor?.("iteration")).toBeUndefined();
    expect(recorder.nativeStartRefusalFor?.("iteration")).toBeUndefined();
    expect(recorder.isRunDeleted?.()).toBe(false);
  });
});
