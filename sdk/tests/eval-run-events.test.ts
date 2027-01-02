import { describe, expect, it, vi } from "vitest";
import {
  EvalObserverErrors,
  EvalRunEvents,
  callObserver,
  caseProgress,
  runProgress,
  suiteFileProgress,
  type EvalRunEvent,
} from "../src/eval-run-events.js";
import { EvalTest } from "../src/EvalTest.js";
import type { HostExecutor } from "../src/HostExecutor.js";

const finished = (caseId: string, completed: number, total = 2) =>
  ({ type: "iterationFinish", caseId, completed, total }) as const;

describe("callObserver", () => {
  it("reports a throw and a rejection, and nothing for a plain return", async () => {
    const failed = vi.fn();
    callObserver(() => 1, failed);
    callObserver(() => {
      throw new Error("sync");
    }, failed);
    expect(failed).toHaveBeenCalledTimes(1);
    callObserver(() => Promise.reject(new Error("async")), failed);
    await Promise.resolve();
    await Promise.resolve();
    expect(failed).toHaveBeenCalledTimes(2);
  });

  it("does not wait for an observer's promise", () => {
    let settled = false;
    callObserver(
      () =>
        new Promise<void>((resolve) =>
          setTimeout(() => {
            settled = true;
            resolve();
          }, 50)
        ),
      () => {}
    );
    expect(settled).toBe(false);
  });
});

describe("EvalObserverErrors", () => {
  it("names the callback, and records nothing once sealed", () => {
    const errors = new EvalObserverErrors();
    errors.record("onProgress");
    errors.seal();
    errors.record("onFailure");
    expect(errors.errors).toEqual([
      { callback: "onProgress", message: "onProgress callback failed" },
    ]);
  });
});

describe("EvalRunEvents", () => {
  it("is unobserved without listeners, and emitting to it is a no-op", () => {
    const events = new EvalRunEvents();
    expect(events.observed).toBe(false);
    expect(() => events.emit(finished("c", 1))).not.toThrow();
  });

  it("delivers each event to every listener before returning", () => {
    const seen: string[] = [];
    const events = new EvalRunEvents([
      caseProgress((completed, total) =>
        seen.push(`case ${completed}/${total}`)
      ),
      runProgress(
        (completed, total) => seen.push(`run ${completed}/${total}`),
        4
      ),
    ]);
    events.emit({
      type: "caseStart",
      caseId: "a",
      index: 0,
      total: 2,
      iterations: 2,
    });
    events.emit(finished("a", 1));
    events.emit(finished("a", 2));
    events.emit(finished("b", 1));
    expect(events.observed).toBe(true);
    expect(seen).toEqual([
      "case 1/2",
      "run 1/4",
      "case 2/2",
      "run 2/4",
      "case 1/2",
      "run 3/4",
    ]);
  });

  it("records a failing listener on the run that emitted the event", async () => {
    const first = new EvalObserverErrors();
    const second = new EvalObserverErrors();
    const events = new EvalRunEvents([
      runProgress(async (completed) => {
        if (completed === 2) throw new Error("observer");
      }, 2),
    ]);
    events.emit(finished("a", 1), first);
    events.emit(finished("b", 1), second);
    await Promise.resolve();
    await Promise.resolve();
    expect(first.errors).toEqual([]);
    expect(second.errors).toEqual([
      { callback: "onProgress", message: "onProgress callback failed" },
    ]);
  });
});

describe("suiteFileProgress", () => {
  it("sends the suite-file shapes, and warns once however often it fails", () => {
    const sent: unknown[] = [];
    const warnings: string[] = [];
    const events = new EvalRunEvents([
      suiteFileProgress((event) => {
        sent.push(event);
        throw new Error("observer");
      }, warnings),
    ]);
    const stream: EvalRunEvent[] = [
      { type: "setup", stage: "lease", model: "anthropic/claude-haiku-4.5" },
      finished("c_one", 1, 1),
      { type: "caseFinish", caseId: "c_one", state: "interrupted" },
      { type: "caseNotStarted", caseId: "c_two" },
    ];
    for (const event of stream) events.emit(event, new EvalObserverErrors());
    expect(sent).toEqual([
      { type: "setup", stage: "lease", model: "anthropic/claude-haiku-4.5" },
      { type: "iteration", caseId: "c_one", completed: 1, total: 1 },
      { type: "caseFinish", caseId: "c_one", state: "interrupted" },
      { type: "caseFinish", caseId: "c_two", state: "notStarted" },
    ]);
    expect(warnings).toEqual([
      "An onProgress observer failed; its failure was ignored.",
    ]);
  });
});

describe("observer errors on a returned result", () => {
  it("are final when run() resolves; a later rejection is not added", async () => {
    let reject!: (error: Error) => void;
    const late = new Promise<void>((_, rejectLater) => {
      reject = rejectLater;
    });
    const executor: HostExecutor = {
      run: vi.fn(),
      withOptions: () => executor,
      getPromptHistory: () => [],
      resetPromptHistory: () => {},
    };
    const result = await new EvalTest({
      id: "c_late",
      name: "late",
      test: () => true,
    }).run(executor, {
      iterations: 1,
      mcpjam: { enabled: false },
      onProgress: () => late,
    });
    expect(result.observerErrors).toEqual([]);
    reject(new Error("too late"));
    await late.catch(() => "rejected");
    await Promise.resolve();
    expect(result.observerErrors).toEqual([]);
  });
});
