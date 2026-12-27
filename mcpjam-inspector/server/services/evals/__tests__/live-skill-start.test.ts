import { ConvexHttpClient } from "convex/browser";
import { getFunctionName } from "convex/server";
import { describe, expect, it, vi } from "vitest";
import { createSuiteRunRecorder } from "../recorder.js";
import { LiveSkillStartError } from "../live-skill-start.js";

describe("live skill iteration start", () => {
  it.each([
    ["startTestIteration", "response lost"],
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

  it.each(["lookup", "start", "finalization"])("preserves an iteration completed at %s", async phase => {
    const client = new ConvexHttpClient("https://fixture.test");
    const row = { _id: "iteration", testCaseId: "case", iterationNumber: 1 };
    vi.spyOn(client, "query").mockImplementation(async ref =>
      getFunctionName(ref) === "testSuites:getTestSuiteRunDetails"
        ? { iterations: [{ ...row, status: phase === "lookup" ? "completed" : "pending" }] }
        : { status: "completed" },
    );
    const mutation = vi.spyOn(client, "mutation").mockImplementation(async () => {
      if (phase === "finalization") throw new Error("response lost");
      return { ...row, status: "completed" };
    });
    const action = vi.spyOn(client, "action").mockResolvedValue({});
    const recorder = createSuiteRunRecorder({
      convexClient: client, suiteId: "suite", runId: "run", liveSkillsEnabled: true,
    });
    await expect(recorder.startIteration({
      testCaseId: "case", iterationNumber: 1, startedAt: Date.now(),
    })).rejects.toBeInstanceOf(LiveSkillStartError);
    expect(mutation).toHaveBeenCalledTimes(phase === "lookup" ? 0 : 1);
    expect(action).not.toHaveBeenCalled();
  });

  it.each(["not found", "unauthorized"])("skips a deleted or denied row when start says %s", async message => {
    const client = new ConvexHttpClient("https://fixture.test");
    vi.spyOn(client, "query").mockResolvedValue({
      iterations: [{ _id: "iteration", testCaseId: "case", iterationNumber: 1 }],
    });
    const mutation = vi.spyOn(client, "mutation").mockRejectedValue(new Error(message));
    const action = vi.spyOn(client, "action").mockResolvedValue({});
    const recorder = createSuiteRunRecorder({
      convexClient: client, suiteId: "suite", runId: "run", liveSkillsEnabled: true,
    });
    await expect(recorder.startIteration({
      testCaseId: "case", iterationNumber: 1, startedAt: Date.now(),
    })).resolves.toBeUndefined();
    expect(mutation).toHaveBeenCalledExactlyOnceWith("testSuites:startTestIteration", { iterationId: "iteration" });
    expect(action).not.toHaveBeenCalled();
    expect(recorder.isRunDeleted?.()).toBe(true);
  });
});
