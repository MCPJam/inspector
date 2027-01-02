import { expect, it, vi } from "vitest";
import { runBoundedJourney } from "../bounded-journey.js";
import {
  journeyFields,
  journeyStepFields,
  type JourneySlot,
} from "../journey-dispatch.js";

type Options = Parameters<typeof runBoundedJourney>[0];
const identity = {
  runId: "run",
  iterationId: "iteration",
  requestKey: "request",
  cellIndex: 0,
  planHash: "plan",
  inputHash: "input",
};
function fixture() {
  const launch = {
    ...identity,
    pins: [{ testCaseId: "case", evalScenarioRevisionId: "revision" }],
    pinIndex: 0,
  };
  const snapshot = {
    revisionId: "revision",
    revision: 1,
    prefix: ["Find a chair"],
    system: "Ask about availability",
    personaModel: "openai/gpt-5.6-luna",
    maxOutputTokens: 1024,
    maxTurns: 1,
    turnMicros: 45,
    totalMicros: 45,
  };
  const caps = { maxSteps: 2, maxOutputTokens: 512 };
  const controller = new AbortController();
  const calls: JourneySlot[] = [];
  const dispatched = new Set<string>();
  const authorizeTurn = vi.fn<Options["authorizeTurn"]>(
    async ({ turn, phase }) => {
      expect(turn).toBe(0);
      return dispatched.has(phase) ? "replay" : "claimed";
    },
  );
  function invoke(slot: JourneySlot, limits: typeof caps) {
    const fields = journeyFields(slot, limits);
    expect(fields).toMatchObject({
      evalRunId: identity.runId,
      evalIterationId: identity.iterationId,
      maxOutputTokens: limits.maxOutputTokens,
    });
    for (let index = 0; index < limits.maxSteps; index++) {
      const request = journeyStepFields(fields, index);
      if (!request) throw Error("Missing dispatch slot");
      dispatched.add(slot.phase);
      calls.push(request.evalAttempt);
      expect(() => journeyStepFields(fields, index)).toThrow();
    }
    expect(() => journeyStepFields(fields, limits.maxSteps)).toThrow();
  }
  const generate = vi.fn<NonNullable<Options["generate"]>>(
    async ({ slot, maxOutputTokens }) => {
      invoke(slot, { maxSteps: 1, maxOutputTokens });
      return { message: "Is it available?", endSession: true };
    },
  );
  const invokeAssistant = vi.fn<Options["invokeAssistant"]>(
    async ({ slot, caps, promptIndex }) => {
      invoke(slot, caps);
      return promptIndex === 0 ? "A chair" : "Yes";
    },
  );
  const options = {
    launch,
    prompts: snapshot.prefix,
    snapshot,
    caps,
    signal: controller.signal,
    authorizeTurn,
    invokeAssistant,
    generate,
  };
  return { calls, options, controller };
}

it("matches the common zero-based first-turn slots, with no extra turn charge", async () => {
  const { calls, options } = fixture();
  expect((await runBoundedJourney(options)).transcript).toEqual([
    { role: "user", content: "Find a chair" },
    { role: "assistant", content: "A chair" },
    { role: "user", content: "Is it available?" },
    { role: "assistant", content: "Yes" },
  ]);
  expect(calls).toEqual([
    { ...identity, phase: "fixed", turn: 0, step: 0 },
    { ...identity, phase: "fixed", turn: 0, step: 1 },
    { ...identity, phase: "simulation", turn: 0, step: 0 },
    { ...identity, phase: "simulation", turn: 0, step: 1 },
    { ...identity, phase: "simulation", turn: 0, step: 2 },
  ]);
  expect(options.authorizeTurn).toHaveBeenCalledTimes(2);
  expect((await runBoundedJourney(options)).reason).toBe("replay");
  expect(calls).toHaveLength(5);
  expect(journeyStepFields({ evalRunId: "ordinary" }, 0)).toBeUndefined();
});

it("starts with the persona for an empty prefix and never repeats its call", async () => {
  const { calls, options } = fixture();
  options.prompts.length = 0;
  await runBoundedJourney(options);
  expect((await runBoundedJourney(options)).reason).toBe("replay");
  expect(calls).toHaveLength(3);
  expect(options.generate).toHaveBeenCalledOnce();
});

it("runs scripted prompts once without a simulated user", async () => {
  const { calls, options } = fixture();
  const fixed = { ...options, snapshot: undefined };
  await runBoundedJourney(fixed);
  await runBoundedJourney(fixed);
  expect(calls).toHaveLength(2);
  expect(options.generate).not.toHaveBeenCalled();
});

it("rejects bad bounds or missing configuration before dispatch and checks cancellation after preflight", async () => {
  const { calls, options, controller } = fixture();
  await expect(
    runBoundedJourney({ ...options, generate: undefined }),
  ).rejects.toThrow();
  await expect(
    runBoundedJourney({ ...options, prompts: ["Changed"] }),
  ).rejects.toThrow();
  await expect(
    runBoundedJourney({ ...options, caps: { ...options.caps, maxSteps: 0 } }),
  ).rejects.toThrow();
  expect(options.authorizeTurn).not.toHaveBeenCalled();
  options.authorizeTurn.mockImplementationOnce(async () => {
    controller.abort();
    return "claimed";
  });
  await expect(runBoundedJourney(options)).rejects.toThrow();
  expect(calls).toHaveLength(0);
});
