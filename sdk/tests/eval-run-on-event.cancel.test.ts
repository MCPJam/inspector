/**
 * Stopping early with the real iteration payment, not the global mock that
 * ignores the signal: the outcome a caller gets today, pinned so the events
 * and `run()` agree with it.
 */
import { afterEach, expect, it, vi } from "vitest";
vi.unmock("../src/eval-iteration-payment.js");
import { EvalTest } from "../src/EvalTest.js";
import type { EvalRunEvent } from "../src/eval-run-event-types.js";
import type { HostExecutor } from "../src/HostExecutor.js";
import { PromptResult } from "../src/PromptResult.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

function executor(): HostExecutor {
  const create = (): HostExecutor => {
    const history: PromptResult[] = [];
    return {
      run: async (message: string) => {
        const result = PromptResult.from({
          prompt: message,
          messages: [{ role: "user", content: message }],
          text: "ok",
          toolCalls: [],
          usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
          latency: { e2eMs: 1, llmMs: 1, mcpMs: 0 },
        });
        history.push(result);
        return result;
      },
      withOptions: () => create(),
      getPromptHistory: () => [...history],
      resetPromptHistory: () => {
        history.length = 0;
      },
    };
  };
  return create();
}

it("ends with runFinish aborted, then run() rejects with the cancel, as today", async () => {
  const payments: Record<string, unknown>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: unknown, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      payments.push(body);
      return Response.json({
        ok: true,
        runStartId: body.runStartId,
        iterationKey: body.iterationKey,
        billableSteps: body.billableSteps,
        paymentId: `payment-${payments.length}`,
      });
    })
  );
  const controller = new AbortController();
  const events: EvalRunEvent[] = [];
  let iteration = 0;
  const test = new EvalTest({
    id: "c_cancel",
    name: "cancel",
    test: async (agent) => {
      await agent.run(`attempt ${++iteration}`);
      return iteration !== 1;
    },
  });

  await expect(
    test.run(executor(), {
      iterations: 5,
      concurrency: 1,
      signal: controller.signal,
      mcpjam: { enabled: false },
      onEvent: (event) => {
        events.push(event);
        if (event.type === "iterationFinish" && !event.passed)
          controller.abort(new Error("stop early"));
      },
    })
  ).rejects.toThrow("stop early");

  const started = events.filter((event) => event.type === "iterationStart");
  const finished = events.filter((event) => event.type === "iterationFinish");
  expect(finished).toHaveLength(started.length);
  expect(started.length).toBeLessThanOrEqual(2);
  expect(payments).toHaveLength(started.length);
  expect(events.at(-2)).toMatchObject({ type: "caseFinish" });
  expect(events.at(-1)).toMatchObject({
    type: "runFinish",
    termination: "aborted",
    passed: false,
    iterations: { planned: 5, finished: started.length },
    error: "stop early",
  });
});
