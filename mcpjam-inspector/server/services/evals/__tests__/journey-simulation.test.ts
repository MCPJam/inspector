import { expect, it, vi } from "vitest";
import { runJourneySimulation } from "../journey-simulation.js";

type Options = Parameters<typeof runJourneySimulation>[0];
type Claim = Parameters<Options["authorizeTurn"]>[0];

function fixture(prefix: string[] = [], hold = 40) {
  const controller = new AbortController();
  const snapshot = {
    revisionId: "rev",
    revision: 4,
    prefix,
    system: "Find available items",
    personaModel: "hosted",
    temperature: 0.9,
    maxOutputTokens: 1024,
    maxTurns: 2,
    turnMicros: 20,
    totalMicros: 40,
  };
  const launch = {
    runId: "run",
    inputHash: "input",
    planHash: "plan",
    iterationId: "attempt",
    pins: [
      { testCaseId: "other", evalScenarioRevisionId: "first" },
      { testCaseId: "case", evalScenarioRevisionId: "rev" },
    ],
    pinIndex: 1,
  };
  const claimed = new Set<number>();
  const authorizeTurn = vi.fn<Options["authorizeTurn"]>(async (turn) => {
    expect(turn).toMatchObject({ ...launch, revisionId: "rev" });
    if (claimed.has(turn.turn)) return "replay";
    if (hold < turn.turnMicros) return "denied";
    hold -= turn.turnMicros;
    claimed.add(turn.turn);
    return "claimed";
  });
  const generate = vi.fn<Options["generate"]>(async ({ turn }) => ({
    message: "request " + turn.turn,
    endSession: false,
  }));
  const sendTurn = vi.fn(
    async (turn: Claim, message: string) =>
      "reply to " + message + " at " + turn.turn,
  );
  const transcript = prefix.flatMap<Options["transcript"][number]>(
    (content) => [
      { role: "user", content },
      { role: "assistant", content: "found" },
    ],
  );
  return {
    controller,
    remaining: () => hold,
    options: {
      snapshot,
      launch,
      transcript,
      signal: controller.signal,
      authorizeTurn,
      generate,
      sendTurn,
    },
  };
}

it.each([0, 1, 3])(
  "continues %i actual prompts within the exact hold, without restarting on retry",
  async (count) => {
    const prefix = Array.from(
      { length: count },
      (_, index) => "fixed " + index,
    );
    const { options, remaining } = fixture(prefix);
    const result = await runJourneySimulation(options);
    expect(result).toEqual({
      reason: "limit",
      transcript: [
        ...options.transcript,
        { role: "user", content: "request 1" },
        { role: "assistant", content: "reply to request 1 at 1" },
        { role: "user", content: "request 2" },
        { role: "assistant", content: "reply to request 2 at 2" },
      ],
    });
    expect(options.generate.mock.calls[0][0]).toMatchObject({
      model: "hosted",
      system: "Find available items",
      maxRetries: 0,
      temperature: 0.9,
      maxOutputTokens: 1024,
      messages: count
        ? prefix.flatMap((content) => [
            { role: "assistant", content },
            { role: "user", content: "found" },
          ])
        : [{ role: "user", content: "Send your first message." }],
    });
    expect(options.generate.mock.calls[1][0].messages.at(-1)).toEqual({
      role: "user",
      content: "reply to request 1 at 1",
    });
    expect(remaining()).toBe(0);
    expect((await runJourneySimulation(options)).reason).toBe("replay");
    expect(options.generate).toHaveBeenCalledTimes(2);
    expect(options.sendTurn).toHaveBeenCalledTimes(2);
    expect(remaining()).toBe(0);
  },
);

it("stops before the first unfunded provider call", async () => {
  const { options, remaining } = fixture([], 39);
  await expect(runJourneySimulation(options)).rejects.toThrow(/allowance/);
  expect(options.generate).toHaveBeenCalledTimes(1);
  expect(options.sendTurn).toHaveBeenCalledTimes(1);
  expect(remaining()).toBe(19);
});

it("checks cancellation after claiming and after generation", async () => {
  for (const stage of ["claim", "generation"]) {
    const { controller, options } = fixture();
    if (stage === "claim")
      options.authorizeTurn.mockImplementationOnce(async () => {
        controller.abort();
        return "claimed";
      });
    else
      options.generate.mockImplementationOnce(async () => {
        controller.abort();
        return { message: "stale", endSession: false };
      });
    await expect(runJourneySimulation(options)).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(options.generate).toHaveBeenCalledTimes(stage === "claim" ? 0 : 1);
    expect(options.sendTurn).not.toHaveBeenCalled();
  }
});

it("rejects missing model, unbounded allowance, stale pins and divergent prefixes before claiming", async () => {
  for (const change of [
    { personaModel: "" },
    { temperature: NaN },
    { turnMicros: 0 },
    { totalMicros: Infinity },
    { revisionId: "old" },
    { prefix: ["different"] },
  ]) {
    const { options } = fixture(["fixed"]);
    Object.assign(options.snapshot, change);
    await expect(runJourneySimulation(options)).rejects.toThrow();
    expect(options.authorizeTurn).not.toHaveBeenCalled();
  }
});

it("stops on the persona decision and refuses an empty opening", async () => {
  const { options } = fixture();
  options.generate.mockResolvedValue({ message: "", endSession: true });
  await expect(runJourneySimulation(options)).rejects.toThrow(/message/);
  const after = fixture(["list"]).options;
  after.generate.mockResolvedValue({ message: "", endSession: true });
  expect(await runJourneySimulation(after)).toEqual({
    reason: "finished",
    transcript: after.transcript,
  });
  expect(after.sendTurn).not.toHaveBeenCalled();
});
