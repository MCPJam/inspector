import { afterEach, describe, expect, it, vi } from "vitest";
import { EvalSuite } from "../src/EvalSuite.js";
import { EvalTest } from "../src/EvalTest.js";
import type { HostExecutor } from "../src/HostExecutor.js";
import { PromptResult } from "../src/PromptResult.js";
import {
  EvalBillingError,
  payEvalIteration,
} from "../src/eval-iteration-payment.js";
import { EvalEventQueue, scrubStrings } from "../src/eval-run-event-queue.js";
import type { EvalRunEvent } from "../src/eval-run-event-types.js";
import { EvalObserverErrors, EvalRunEvents } from "../src/eval-run-events.js";
import type { MCPClientManager } from "../src/mcp-client-manager/MCPClientManager.js";
import { PlatformApiClient } from "../src/platform/client.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(payEvalIteration).mockReset();
  vi.mocked(payEvalIteration).mockResolvedValue("test-payment");
});

function promptResult(prompt: string, content: unknown = "done"): PromptResult {
  return PromptResult.from({
    prompt,
    messages: [
      { role: "user", content: prompt },
      { role: "assistant", content },
    ],
    text: "done",
    toolCalls: [],
    usage: { inputTokens: 5, outputTokens: 7, totalTokens: 12 },
    latency: { e2eMs: 10, llmMs: 8, mcpMs: 2 },
  } as Parameters<typeof PromptResult.from>[0]);
}

/** Answers every prompt; `content` makes the assistant's reply. */
function executor(content?: () => unknown): HostExecutor {
  const create = (): HostExecutor => {
    let history: PromptResult[] = [];
    return {
      run: async (message: string) => {
        const result = promptResult(message, content?.());
        history.push(result);
        return result;
      },
      withOptions: () => create(),
      getPromptHistory: () => [...history],
      resetPromptHistory: () => {
        history = [];
      },
    };
  };
  return create();
}

/** Fails the iterations whose 1-based number is listed. */
function evalCase(id: string, failing: number[] = []) {
  let iteration = 0;
  return new EvalTest({
    id,
    name: id,
    test: async (agent) => {
      const number = ++iteration;
      await agent.run(`${id} ${number}`);
      return !failing.includes(number);
    },
  });
}

function recorder() {
  const events: EvalRunEvent[] = [];
  return { events, onEvent: (event: EvalRunEvent) => void events.push(event) };
}

const types = (events: EvalRunEvent[]) => events.map((event) => event.type);

/**
 * Every started iteration has a start, one execution per attempt and one
 * finish, in that order; every started case and the run finish once.
 */
function expectPaired(events: EvalRunEvent[], attempts: number | "any" = 1) {
  const byIteration = new Map<string, string[]>();
  for (const event of events) {
    if (!("iterationNumber" in event)) continue;
    const key = `${event.client ?? ""}/${event.caseId}/${event.iterationNumber}`;
    byIteration.set(key, [...(byIteration.get(key) ?? []), event.type]);
  }
  for (const sequence of byIteration.values()) {
    const executions = sequence.slice(1, -1);
    expect(sequence[0]).toBe("iterationStart");
    expect(sequence.at(-1)).toBe("iterationFinish");
    expect(new Set(executions)).toEqual(
      new Set(executions.length ? ["executionFinish"] : [])
    );
    if (attempts !== "any") expect(executions).toHaveLength(attempts);
  }
  const starts = events.filter((event) => event.type === "caseStart").length;
  const finishes = events.filter((event) => event.type === "caseFinish").length;
  expect(finishes).toBe(starts);
  expect(events[0]?.type).toBe("runStart");
  expect(events.at(-1)?.type).toBe("runFinish");
  expect(new Set(events.map((event) => event.runId)).size).toBe(1);
  return byIteration.size;
}

describe("EvalTest onEvent", () => {
  it("sends the run, the case and each iteration in order", async () => {
    const { events, onEvent } = recorder();
    const result = await evalCase("c_order", [2]).run(executor(), {
      iterations: 3,
      concurrency: 1,
      mcpjam: { enabled: false },
      onEvent,
    });
    expect(types(events)).toEqual([
      "runStart",
      "caseStart",
      ...Array(3)
        .fill(["iterationStart", "executionFinish", "iterationFinish"])
        .flat(),
      "caseFinish",
      "runFinish",
    ]);
    expectPaired(events);
    const [runStart, caseStart] = events;
    expect(runStart).toMatchObject({
      type: "runStart",
      surface: "sdk",
      plannedCases: 1,
      plannedIterations: 3,
    });
    expect(caseStart).toMatchObject({
      caseId: "c_order",
      index: 0,
      total: 1,
      iterations: 3,
    });
    expect(Date.parse(runStart!.time)).not.toBeNaN();
    const execution = events.find((event) => event.type === "executionFinish");
    expect(execution).toMatchObject({
      caseId: "c_order",
      iterationNumber: 1,
      status: "completed",
      attempt: 1,
      tokens: { input: 5, output: 7, total: 12 },
      trace: {
        messages: [
          { role: "user", content: "c_order 1" },
          { role: "assistant", content: "done" },
        ],
      },
    });
    const finishes = events.filter((event) => event.type === "iterationFinish");
    expect(
      finishes.map((event) => [event.iterationNumber, event.passed])
    ).toEqual([
      [1, true],
      [2, false],
      [3, true],
    ]);
    expect(finishes[1]!.evaluatorResults).toEqual(
      result.iterationDetails[1]!.evaluatorResults
    );
    expect(finishes.map((event) => event.completed)).toEqual([1, 2, 3]);
    expect(events.at(-2)).toEqual(
      expect.objectContaining({ type: "caseFinish", state: "completed" })
    );
    expect(events.at(-2)).not.toHaveProperty("passed");
    expect(events.at(-1)).toMatchObject({
      type: "runFinish",
      termination: "completed",
      passed: false,
      iterations: { planned: 3, finished: 3, passed: 2, failed: 1 },
    });
    expect(result.observerErrors).toEqual([]);
  });

  it("keeps each iteration's events in order when five run at once", async () => {
    const { events, onEvent } = recorder();
    await evalCase("c_parallel").run(executor(), {
      iterations: 5,
      concurrency: 5,
      mcpjam: { enabled: false },
      onEvent,
    });
    expect(expectPaired(events)).toBe(5);
    expect(events.at(-1)).toMatchObject({
      termination: "completed",
      passed: true,
      iterations: { planned: 5, finished: 5, passed: 5, failed: 0 },
    });
  });

  it("sends the same calls to onProgress and onFailure as without it", async () => {
    const calls: string[] = [];
    const run = (onEvent?: (event: EvalRunEvent) => void) =>
      evalCase("c_legacy", [1]).run(executor(), {
        iterations: 2,
        concurrency: 1,
        mcpjam: { enabled: false },
        onProgress: (completed, total) =>
          calls.push(`progress ${completed}/${total}`),
        onFailure: () => calls.push("failure"),
        onEvent,
      });
    await run();
    const without = calls.splice(0);
    await run(() => {});
    expect(calls).toEqual(without);
  });

  describe("finishes everything it starts", () => {
    it("when the agent throws", async () => {
      const { events, onEvent } = recorder();
      const test = new EvalTest({
        id: "c_throws",
        name: "throws",
        test: async () => {
          throw new Error("agent broke");
        },
      });
      await test.run(executor(), {
        iterations: 2,
        concurrency: 1,
        mcpjam: { enabled: false },
        onEvent,
      });
      expectPaired(events);
      expect(
        events.filter((event) => event.type === "executionFinish")
      ).toEqual([
        expect.objectContaining({ status: "failed", error: "agent broke" }),
        expect.objectContaining({ status: "failed", error: "agent broke" }),
      ]);
    });

    it("once per attempt when the run retries", async () => {
      const { events, onEvent } = recorder();
      let calls = 0;
      const test = new EvalTest({
        id: "c_retry",
        name: "retry",
        test: async (agent) => {
          await agent.run("try");
          if (++calls === 1) throw new Error("first attempt broke");
          return true;
        },
      });
      const result = await test.run(executor(), {
        iterations: 1,
        retries: 1,
        mcpjam: { enabled: false },
        onEvent,
      });
      expect(result.successes).toBe(1);
      expectPaired(events, 2);
      expect(
        events
          .filter((event) => event.type === "executionFinish")
          .map(
            (event) =>
              event.type === "executionFinish" && [event.attempt, event.status]
          )
      ).toEqual([
        [1, "failed"],
        [2, "completed"],
      ]);
    });

    it("without the attempt before's trace when a retry's agent can't be made", async () => {
      const { events, onEvent } = recorder();
      const base = executor();
      let made = 0;
      const agent: HostExecutor = {
        ...base,
        withOptions: (options) => {
          if (++made === 2) throw new Error("no agent for attempt 2");
          return base.withOptions(options);
        },
      };
      const test = new EvalTest({
        id: "c_retry_setup",
        name: "retry setup",
        test: async (attemptAgent) => {
          await attemptAgent.run("try");
          throw new Error("attempt 1 broke");
        },
      });
      await test.run(agent, {
        iterations: 1,
        retries: 1,
        mcpjam: { enabled: false },
        onEvent,
      });
      expectPaired(events, 2);
      const executions = events.flatMap((event) =>
        event.type === "executionFinish" ? [event] : []
      );
      expect(
        executions.map((event) => [event.attempt, event.tokens.total])
      ).toEqual([
        [1, 12],
        [2, 0],
      ]);
      expect(JSON.stringify(executions[1]?.trace ?? {})).not.toContain("try");
    });

    it("once per attempt when grading throws and the agent runs again", async () => {
      const scoring = EvalTest.prototype as unknown as {
        scoreIteration: (...args: unknown[]) => Promise<unknown>;
      };
      const score = scoring.scoreIteration;
      let graded = 0;
      vi.spyOn(scoring, "scoreIteration").mockImplementation(function (
        this: unknown,
        ...args: unknown[]
      ) {
        if (++graded === 1) return Promise.reject(new Error("grader broke"));
        return score.apply(this, args);
      });
      const { events, onEvent } = recorder();
      const result = await evalCase("c_regrade").run(executor(), {
        iterations: 1,
        retries: 1,
        mcpjam: { enabled: false },
        onEvent,
      });
      expect(result.successes).toBe(1);
      expectPaired(events, 2);
      expect(
        events
          .filter((event) => event.type === "executionFinish")
          .map((event) => event.type === "executionFinish" && event.attempt)
      ).toEqual([1, 2]);
    });

    it("when an iteration times out", async () => {
      const { events, onEvent } = recorder();
      const waiting: HostExecutor = {
        run: (_message, options) =>
          new Promise((_, reject) =>
            options?.abortSignal?.addEventListener("abort", () =>
              reject(options.abortSignal!.reason)
            )
          ),
        withOptions: () => waiting,
        getPromptHistory: () => [],
        resetPromptHistory: () => {},
      };
      const test = new EvalTest({
        id: "c_timeout",
        name: "timeout",
        test: async (agent) => {
          await agent.run("wait");
          return true;
        },
      });
      await test.run(waiting, {
        iterations: 1,
        timeoutMs: 20,
        mcpjam: { enabled: false },
        onEvent,
      });
      expectPaired(events);
      expect(
        events.find((event) => event.type === "iterationFinish")
      ).toMatchObject({ status: "timed_out", passed: false });
    });

    it("when an iteration passes the capture limit", async () => {
      const { events, onEvent } = recorder();
      const result = await evalCase("c_capture").run(executor(), {
        iterations: 1,
        maxCapturedBytes: 10,
        mcpjam: { enabled: false },
        onEvent,
      });
      expect(result.iterationDetails[0]!.captureError).toBeDefined();
      expectPaired(events);
      const execution = events.find(
        (event) => event.type === "executionFinish"
      );
      expect(execution).toMatchObject({ status: "failed" });
      expect(execution).not.toHaveProperty("trace");
    });

    it("when MCPJam refuses to pay for an iteration", async () => {
      vi.mocked(payEvalIteration)
        .mockResolvedValueOnce("paid")
        .mockRejectedValueOnce(
          new EvalBillingError("Add credits.", "PLATFORM_FEE_REQUIRED")
        );
      const { events, onEvent } = recorder();
      await expect(
        evalCase("c_billing").run(executor(), {
          iterations: 3,
          concurrency: 1,
          onEvent,
        })
      ).rejects.toThrow(/Add credits/);
      expect(expectPaired(events)).toBe(1);
      expect(events.at(-2)).toMatchObject({
        type: "caseFinish",
        state: "interrupted",
      });
      expect(events.at(-1)).toMatchObject({
        termination: "stopped",
        iterations: { planned: 3, finished: 1 },
        error: expect.stringContaining("Add credits."),
      });
    });

    it("stops admitting iterations once the caller cancels from onEvent", async () => {
      vi.mocked(payEvalIteration).mockImplementation(
        async (_context, _request, signal) => {
          signal?.throwIfAborted();
          return "paid";
        }
      );
      const controller = new AbortController();
      const events: EvalRunEvent[] = [];
      await expect(
        evalCase("c_stop", [1]).run(executor(), {
          iterations: 5,
          concurrency: 1,
          signal: controller.signal,
          onEvent: (event) => {
            events.push(event);
            if (event.type === "iterationFinish" && !event.passed)
              controller.abort(new Error("stop early"));
          },
        })
      ).rejects.toThrow(/stop early/);
      // onEvent hears of the failure a moment later, so one more iteration
      // may already be paid for; it is cancelled, and none starts after it.
      const started = expectPaired(events, "any");
      expect(started).toBeLessThanOrEqual(2);
      expect(vi.mocked(payEvalIteration)).toHaveBeenCalledTimes(started + 1);
      const finishes = events.filter(
        (event) => event.type === "iterationFinish"
      );
      expect(
        finishes.slice(1).every((event) => event.status === "cancelled")
      ).toBe(true);
      expect(events.at(-1)).toMatchObject({
        termination: "aborted",
        iterations: { planned: 5, finished: started },
      });
    });

    it("sends run and case events when reporting setup fails", async () => {
      const { events, onEvent } = recorder();
      await expect(
        evalCase("c_setup").run(executor(), {
          iterations: 2,
          mcpjam: { expectedIterations: 3 },
          onEvent,
        })
      ).rejects.toThrow("expectedIterations");
      expect(types(events)).toEqual([
        "runStart",
        "caseStart",
        "caseFinish",
        "runFinish",
      ]);
      expect(events.at(-1)).toMatchObject({
        termination: "errored",
        iterations: { planned: 2, finished: 0 },
      });
    });

    it("sends only run and case events when cancelled before it starts", async () => {
      const { events, onEvent } = recorder();
      const progress: number[] = [];
      const result = await evalCase("c_cancelled").run(executor(), {
        iterations: 2,
        signal: AbortSignal.abort(new Error("cancelled")),
        onProgress: (completed) => progress.push(completed),
        onEvent,
      });
      expect(result.iterationDetails.map((row) => row.status)).toEqual([
        "cancelled",
        "cancelled",
      ]);
      expect(progress).toEqual([1, 2]);
      expect(types(events)).toEqual([
        "runStart",
        "caseStart",
        "caseFinish",
        "runFinish",
      ]);
      expect(events.at(-1)).toMatchObject({
        termination: "aborted",
        passed: false,
        iterations: { planned: 2, finished: 0 },
      });
    });
  });

  it("gives the callback copies, so editing them changes no result", async () => {
    const test = new EvalTest({
      id: "c_copies",
      name: "copies",
      test: async (agent) => {
        await agent.run("hello");
        return true;
      },
      predicates: [{ type: "finalAssistantMessageNonEmpty" }],
    });
    const result = await test.run(executor(), {
      iterations: 2,
      concurrency: 1,
      mcpjam: { enabled: false },
      onEvent: (event) => {
        if (event.type === "executionFinish" && event.trace) {
          const trace = event.trace as { messages: unknown[] };
          trace.messages.length = 0;
        }
        if (event.type === "iterationFinish") {
          for (const row of event.evaluatorResults) row.passed = false;
          event.evaluatorResults.length = 0;
        }
      },
    });
    expect(result.successes).toBe(2);
    for (const iteration of result.iterationDetails) {
      expect(iteration.prompts?.[0]?.getMessages()).toHaveLength(2);
      expect(iteration.evaluatorResults?.length).toBeGreaterThan(0);
      expect(
        iteration.evaluatorResults?.every((row) => row.passed !== false)
      ).toBe(true);
    }
  });

  it("records one warning for a callback that always throws, and one that rejects", async () => {
    for (const onEvent of [
      () => {
        throw new Error("broken");
      },
      async () => {
        throw new Error("broken");
      },
    ]) {
      const result = await evalCase("c_broken", [1]).run(executor(), {
        iterations: 2,
        concurrency: 1,
        mcpjam: { enabled: false },
        onEvent,
      });
      expect(result.failures).toBe(1);
      expect(result.observerErrors).toEqual([
        { callback: "onEvent", message: "onEvent callback failed" },
      ]);
    }
  });

  it("never waits for a slow callback while iterations run", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    // Lets a runner that waits for onEvent fail rather than hang.
    const fallback = setTimeout(() => release(), 2_000);
    const received: string[] = [];
    let heldWhenSecondRan = false;
    let iteration = 0;
    const test = new EvalTest({
      id: "c_slow",
      name: "c_slow",
      test: async (agent) => {
        if (++iteration === 2) {
          heldWhenSecondRan = received.length === 0;
          release();
        }
        await agent.run("slow");
        return true;
      },
    });
    const result = await test.run(executor(), {
      iterations: 2,
      concurrency: 1,
      mcpjam: { enabled: false },
      onEvent: async (event) => {
        if (event.type === "runStart") await held;
        received.push(event.type);
      },
    });
    clearTimeout(fallback);
    expect(heldWhenSecondRan).toBe(true);
    expect(result.iterationDetails.map((row) => row.status)).toEqual([
      "completed",
      "completed",
    ]);
    expect(received[0]).toBe("runStart");
    expect(received.at(-1)).toBe("runFinish");
    expect(result.observerErrors).toEqual([]);
  });

  it("sends an event without a trace it cannot copy, with one warning", async () => {
    const { events, onEvent } = recorder();
    const result = await evalCase("c_uncopyable").run(
      executor(() => ({ big: 1n })),
      { iterations: 1, mcpjam: { enabled: false }, onEvent }
    );
    expect(result.successes).toBe(1);
    expectPaired(events);
    expect(
      events.find((event) => event.type === "executionFinish")
    ).not.toHaveProperty("trace");
    expect(result.observerErrors).toEqual([
      {
        callback: "onEvent",
        message:
          "The trace of attempt 1 of iteration 1 of c_uncopyable could not be copied; onEvent received the event without it.",
      },
    ]);
  });
});

describe("EvalEventQueue", () => {
  it("delivers in order, one at a time", async () => {
    const seen: number[] = [];
    let running = 0;
    const queue = new EvalEventQueue<number>(
      async (value) => {
        running += 1;
        expect(running).toBe(1);
        await new Promise((resolve) => setTimeout(resolve, 5 - value));
        seen.push(value);
        running -= 1;
      },
      new EvalObserverErrors(),
      (value) => value
    );
    for (const value of [1, 2, 3]) queue.push(value);
    await queue.close();
    expect(seen).toEqual([1, 2, 3]);
  });

  it("stops waiting at the limit, counts what is left, and drops it", async () => {
    const errors = new EvalObserverErrors();
    const seen: number[] = [];
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const queue = new EvalEventQueue<number>(
      async (value) => {
        seen.push(value);
        await held;
      },
      errors,
      (value) => value
    );
    for (const value of [1, 2, 3]) queue.push(value);
    await queue.close(20);
    expect(seen).toEqual([1]);
    expect(errors.errors).toEqual([
      {
        callback: "onEvent",
        message:
          "onEvent was still handling 3 events 0.02 seconds after the run ended; the run stopped waiting for them.",
      },
    ]);
    // The call that was running ends; the two queued behind it never start.
    release();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(seen).toEqual([1]);
    queue.push(4);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(seen).toEqual([1]);
  });
});

describe("EvalRunEvents", () => {
  it("removes known secrets from what onEvent receives", async () => {
    const { events, onEvent } = recorder();
    const stream = new EvalRunEvents([], {
      onEvent,
      redact: (text) => text.replaceAll("sk-secret", "[redacted]"),
    });
    stream.startRun("sdk", 1, 1);
    await stream.finishRun({
      aborted: false,
      failure: { error: new Error("key sk-secret was rejected") },
    });
    expect(events.at(-1)).toMatchObject({
      termination: "errored",
      error: "key [redacted] was rejected",
    });
  });

  it("finishes a run whose failure has no text", async () => {
    const { events, onEvent } = recorder();
    const stream = new EvalRunEvents([], { onEvent });
    stream.startRun("sdk", 1, 1);
    await stream.finishRun({
      aborted: true,
      failure: { error: Object.create(null) },
    });
    expect(events.at(-1)).toMatchObject({
      type: "runFinish",
      termination: "aborted",
      error: "An error that has no text",
    });
  });
});

describe("scrubStrings", () => {
  it("scrubs keys as well as values", () => {
    expect(
      scrubStrings({ "sk-secret": ["sk-secret", 1] }, (text) =>
        text.replaceAll("sk-secret", "[redacted]")
      )
    ).toEqual({ "[redacted]": ["[redacted]", 1] });
  });
});

describe("EvalSuite onEvent", () => {
  it("sends one run with a start and a finish around each case", async () => {
    const { events, onEvent } = recorder();
    const suite = new EvalSuite({ mcpjam: { enabled: false } });
    suite.add(evalCase("c_first", [1]));
    suite.add(evalCase("c_second"));
    const result = await suite.run(executor(), {
      iterations: 2,
      concurrency: 1,
      onEvent,
    });
    expect(expectPaired(events)).toBe(4);
    expect(
      events
        .filter((event) => event.type.startsWith("case"))
        .map((event) => ({ ...event, runId: undefined, time: undefined }))
    ).toEqual([
      expect.objectContaining({
        type: "caseStart",
        caseId: "c_first",
        index: 0,
        total: 2,
      }),
      expect.objectContaining({
        type: "caseFinish",
        caseId: "c_first",
        state: "completed",
      }),
      expect.objectContaining({
        type: "caseStart",
        caseId: "c_second",
        index: 1,
        total: 2,
      }),
      expect.objectContaining({
        type: "caseFinish",
        caseId: "c_second",
        state: "completed",
      }),
    ]);
    expect(events[0]).toMatchObject({ plannedCases: 2, plannedIterations: 4 });
    expect(events.at(-1)).toMatchObject({
      termination: "completed",
      passed: false,
      iterations: { planned: 4, finished: 4, passed: 3, failed: 1 },
    });
    expect(result.observerErrors).toEqual([]);
  });

  it("records a failing callback on the suite's result", async () => {
    const suite = new EvalSuite({ mcpjam: { enabled: false } });
    suite.add(evalCase("c_only"));
    const result = await suite.run(executor(), {
      iterations: 1,
      onEvent: () => {
        throw new Error("broken");
      },
    });
    expect(result.aggregate.successes).toBe(1);
    expect(result.observerErrors).toEqual([
      { callback: "onEvent", message: "onEvent callback failed" },
    ]);
  });

  it("keeps onEvent's warnings on the result when reporting fails", async () => {
    const suite = new EvalSuite({ mcpjam: { enabled: false } });
    suite.add(evalCase("c_only"));
    vi.spyOn(
      EvalSuite.prototype as unknown as {
        autoSaveSuiteRunIfConfigured: () => Promise<void>;
      },
      "autoSaveSuiteRunIfConfigured"
    ).mockRejectedValue(new Error("upload failed"));
    await expect(
      suite.run(executor(), {
        iterations: 1,
        onEvent: () => {
          throw new Error("broken");
        },
      })
    ).rejects.toThrow("upload failed");
    expect(suite.getResults()?.observerErrors).toEqual([
      { callback: "onEvent", message: "onEvent callback failed" },
    ]);
  });

  it("names the client on every case and iteration event across saved clients", async () => {
    vi.spyOn(PlatformApiClient.prototype, "getClient").mockImplementation(
      async ({ client }) => ({
        id: client.toLowerCase(),
        name: client,
        configId: `${client}-config`,
        versionId: `${client}-v1`,
        versionNumber: 1,
        ownerScope: null,
        config: {
          hostStyle: "claude",
          modelId: "anthropic/claude-haiku-4.5",
          systemPrompt: "prompt",
          temperature: 0,
          requireToolApproval: false,
          respectToolVisibility: true,
          serverIds: [],
          clientCapabilities: {},
          hostContext: {},
          connectionDefaults: {},
        },
      })
    );
    const suite = new EvalSuite({ mcpjam: { enabled: false } });
    suite.add(
      new EvalTest({ id: "c_client", name: "case", test: async () => true })
    );
    const { events, onEvent } = recorder();
    const progress: number[] = [];
    await suite.runWithClient(
      {
        client: ["Claude", "Astra"],
        projectId: "project1",
        apiKey: "sk_test",
        manager: {
          listServers: () => [],
          getConnectionStatus: () => "connected",
          getToolsForAiSdk: async () => ({}),
          getServerReplayConfigs: () => [],
        } as unknown as MCPClientManager,
      },
      {
        iterations: 2,
        concurrency: 1,
        onEvent,
        onProgress: (completed) => progress.push(completed),
      }
    );
    expect(expectPaired(events)).toBe(4);
    expect(types(events).filter((type) => type === "runStart")).toHaveLength(1);
    expect(events[0]).toMatchObject({ plannedCases: 2, plannedIterations: 4 });
    const labelled = events.filter(
      (event) => event.type !== "runStart" && event.type !== "runFinish"
    );
    expect(
      new Set(
        labelled.map((event) => ("client" in event ? event.client : undefined))
      )
    ).toEqual(new Set(["Claude", "Astra"]));
    for (const client of ["Claude", "Astra"]) {
      const finishes = events.filter(
        (event) => event.type === "iterationFinish" && event.client === client
      );
      expect(
        finishes.map(
          (event) => event.type === "iterationFinish" && event.completed
        )
      ).toEqual([1, 2]);
    }
    expect(progress).toEqual([1, 2, 3, 4]);
    expect(events.at(-1)).toMatchObject({
      termination: "completed",
      iterations: { planned: 4, finished: 4, passed: 4 },
    });
  });
});
