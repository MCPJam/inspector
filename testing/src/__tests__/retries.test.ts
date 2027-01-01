import { describe, expect, it, vi } from "vitest";
import { followBranches } from "../fuzz";
import {
  checkProperty,
  PropertyFailure,
  type Property,
  type PropertyOptions,
} from "../property";

// A stall costs this long. A busy machine only causes one more retry.
const maxMs = 100;
const follow = followBranches("fixtures/combination-lock");

const MODES = ["seeded", "guided", "everyCase", "replay"] as const;

function optionsFor(mode: (typeof MODES)[number]): PropertyOptions {
  if (mode === "everyCase") return { everyCase: true, maxCases: 100, maxMs };
  if (mode === "replay") return { replay: [1, 2], maxMs };
  return { runs: 4, seed: 1, maxMs, ...(mode === "guided" && { follow }) };
}

/**
 * Every case that ran to its end, and the report. Run number `call` stalls
 * once, before choice number `position`, or after the last one.
 */
async function trace(
  mode: (typeof MODES)[number],
  size: number,
  call = -1,
  position = 0,
) {
  const { turn } = await import("./fixtures/combination-lock");
  const ran: string[] = [];
  let calls = 0;
  const report = await checkProperty((draw) => {
    const stalls = calls++ === call;
    const digits: number[] = [];
    for (let at = 0; at < size; at++) {
      if (stalls && at === position) while (true);
      digits.push(draw.choice(2));
    }
    if (stalls && position === size) while (true);
    turn(digits);
    ran.push(digits.join());
    // A real skip, so that a retry has to keep it one.
    if (digits.at(-1) === 1) draw.skip();
  }, optionsFor(mode));
  const { cases, skipped } = report;
  return { calls, ran, cases, skipped };
}

async function failureOf(property: Property, options: PropertyOptions) {
  const thrown: unknown = await checkProperty(property, options).catch(
    (error: unknown) => error,
  );
  if (!(thrown instanceof PropertyFailure)) {
    throw new Error(`Expected a broken rule, got ${String(thrown)}`);
  }
  return thrown;
}

type Turn = (digits: readonly number[]) => unknown;

const FOLLOWED = ["combination-lock", "one-time-setup"] as const;

/**
 * Every case a guided search ran to its end. Run number `call` stalls once,
 * after the followed code, or inside it while it reads digit `within`.
 */
async function search(
  name: (typeof FOLLOWED)[number],
  call = -1,
  within?: number,
) {
  // Its own, because one that is used again already knows where branches start.
  const follow = followBranches(`fixtures/${name}`);
  // Imported anew, so that code that runs once has not run yet.
  vi.resetModules();
  const { turn } =
    name === "one-time-setup"
      ? await import("./fixtures/one-time-setup")
      : await import("./fixtures/combination-lock");
  const ran: string[] = [];
  let calls = 0;
  const report = await checkProperty(
    (draw) => {
      let stalls = calls++ === call;
      const digits = draw.many(6, () => draw.choice(20));
      const seen = [...digits];
      if (stalls && within !== undefined && within < seen.length) {
        Object.defineProperty(seen, within, {
          get: () => {
            while (true);
          },
        });
        stalls = false;
      }
      turn(seen);
      if (stalls) while (true);
      ran.push(digits.join());
    },
    { runs: 300, seed: 1, maxMs, follow },
  );
  return { ran, followed: report.followed };
}

describe("retries after maxMs", () => {
  it("run the same cases wherever one run stalls", async () => {
    for (const mode of MODES) {
      // Two choices, except for an exact replay, which has its own length.
      for (const size of mode === "replay" ? [2] : [1, 2]) {
        const control = await trace(mode, size);
        for (let call = 0; call < Math.min(control.calls, 6); call++) {
          for (let position = 0; position <= size; position++) {
            const stalled = await trace(mode, size, call, position);
            expect(
              { ...stalled, calls: stalled.calls - 1 },
              `${mode}, ${size} choices, run ${call}, position ${position}`,
            ).toEqual(control);
          }
        }
      }
    }
  }, 120_000);

  it.each(FOLLOWED)(
    "keep a guided search of %s the same after followed code ran, or say it cannot",
    async (name) => {
      const control = await search(name);
      for (const call of [0, 1, 5, 20]) {
        for (const within of [undefined, 0, 1]) {
          const where = `run ${call}, stalled ${within === undefined ? "after the code" : `at digit ${within}`}`;
          const stalled = search(name, call, within);
          // Only the first run sets code up, and its retry cannot do it again.
          if (name === "one-time-setup" && call === 0) {
            await expect(stalled, where).rejects.toThrow("not deterministic");
          } else expect(await stalled, where).toEqual(control);
        }
      }
    },
    120_000,
  );

  it.each<[string, (turn: Turn, call: number) => void]>([
    [
      "fewer times than the first try",
      (turn, call) => {
        turn([1]);
        if (call > 0) return;
        turn([1]);
        while (true);
      },
    ],
    [
      "another way than the first try",
      (turn, call) => {
        turn(call ? [3] : [1]);
        if (call === 0) while (true);
      },
    ],
    [
      "fewer times than a later try",
      (turn, call) => {
        if (call === 0) while (true);
        turn([1]);
        if (call > 1) return;
        turn([1]);
        while (true);
      },
    ],
  ])("refuse a retry that runs followed code %s", async (_, change) => {
    const follow = followBranches("fixtures/combination-lock");
    vi.resetModules();
    const { turn } = await import("./fixtures/combination-lock");
    let calls = 0;
    await expect(
      checkProperty(() => change(turn, calls++), {
        runs: 1,
        seed: 1,
        maxMs,
        follow,
      }),
    ).rejects.toThrow("not deterministic");
  });

  it("leave a guided search of code set up once as it was", async () => {
    const follow = followBranches("fixtures/one-time-setup");
    vi.resetModules();
    const { turn } = await import("./fixtures/one-time-setup");
    const failure = await failureOf(
      (draw) => {
        const digits = draw.many(6, () => draw.choice(20));
        turn(digits);
        if (digits.length === 1) draw.skip();
        return digits.join() === "15,15,17,4,1,12" ? "hit" : undefined;
      },
      { runs: 100, seed: 1, follow, maxMs: 10_000 },
    );
    // What the search found before retries changed.
    expect(failure.replay).toEqual([1, 15, 1, 15, 1, 17, 1, 4, 1, 1, 1, 12]);
  }, 120_000);

  it.each<[number, number, number[]]>([
    [1, -1, [94]],
    [1, 0, [94]],
    [2, -1, [94, 74]],
    [2, 0, [94, 74]],
    [2, 1, [94, 74]],
  ])(
    "still fail with %i choices and a stall at %i (-1: none)",
    async (size, position, replay) => {
      let stalled = position < 0;
      const failure = await failureOf(
        (draw) => {
          let last = 0;
          for (let at = 0; at < size; at++) {
            if (!stalled && at === position) {
              stalled = true;
              while (true);
            }
            last = draw.choice(100);
          }
          return last ? "the last choice is 0" : undefined;
        },
        { runs: 1, seed: 1, maxMs: 250, shrinkBudget: 0 },
      );
      expect(failure.replay).toEqual(replay);
    },
  );

  it("draw the same number when stopped before recording it", async () => {
    let stalled = false;
    const spies: { mockRestore(): void }[] = [];
    const failure = await failureOf(
      (draw) => {
        if (!stalled) {
          stalled = true;
          // `choice` clamps a number after drawing and before recording it.
          spies.push(
            vi.spyOn(Math, "min").mockImplementationOnce(() => {
              while (true);
            }),
          );
        }
        return draw.choice(100) ? "is 0" : undefined;
      },
      { runs: 1, seed: 1, maxMs, shrinkBudget: 0 },
    );
    for (const spy of spies) spy.mockRestore();
    expect(failure.replay).toEqual([94]);
  });

  it.each<[string, (first: boolean) => [max: number, skips: boolean]]>([
    ["another limit", (first) => [first ? 5 : 7, false]],
    ["a skip after another limit", (first) => [first ? 5 : 7, !first]],
  ])("refuse a retry that makes %s", async (_, change) => {
    let calls = 0;
    const result = checkProperty(
      (draw) => {
        const first = calls++ === 0;
        const [max, skips] = change(first);
        // With a limit of 0, the number cannot be the one seed 1 draws first.
        draw.choice(max);
        if (first) while (true);
        if (skips) draw.skip();
      },
      { runs: 1, seed: 1, maxMs },
    );
    await expect(result).rejects.toThrow("not deterministic");
  });

  it("refuse a retry that changes only a number", async () => {
    let calls = 0;
    await expect(
      checkProperty(
        (draw) => {
          // Both record a limit of 1. A list goes on for two of three, so the
          // first number of seed 5 means 1 there and 0 as a choice.
          if (calls++ === 0) {
            draw.list(1, () => {
              while (true);
            });
          }
          draw.choice(1);
        },
        { runs: 1, seed: 5, maxMs },
      ),
    ).rejects.toThrow("not deterministic");
  });

  it("refuse a retry that changes only a limit", async () => {
    let calls = 0;
    await expect(
      checkProperty(
        (draw) => {
          // The first of every case is 0, whatever its limit.
          draw.choice(calls === 0 ? 5 : 7);
          if (calls++ === 0) while (true);
        },
        { everyCase: true, maxCases: 10, maxMs },
      ),
    ).rejects.toThrow("not deterministic");
  });

  it("compare a completed retry with every stopped try", async () => {
    let calls = 0;
    await expect(
      checkProperty(
        (draw) => {
          const call = calls++;
          // Only the first try draws another limit.
          draw.choice(call === 0 ? 5 : 7);
          if (call < 2) while (true);
        },
        { everyCase: true, maxCases: 10, maxMs },
      ),
    ).rejects.toThrow("not deterministic");
  });

  it.each([[[]], [[1, 2]], [[6]]])(
    "still refuse the stale replay %j",
    async (replay) => {
      let stalled = false;
      await expect(
        checkProperty(
          (draw) => {
            if (!stalled) {
              stalled = true;
              while (true);
            }
            draw.choice(5);
          },
          { replay, maxMs },
        ),
      ).rejects.toThrow(/^Invalid replay/);
    },
  );

  it("refuse a long replay that only finished after the retries", async () => {
    let calls = 0;
    await expect(
      checkProperty(
        (draw) => {
          if (calls++ < 3) while (true);
          draw.choice(5);
        },
        { replay: [1, 2], maxMs },
      ),
    ).rejects.toThrow(/^Invalid replay/);
  });
});

describe("a case that stays too slow", () => {
  const options = { runs: 1, seed: 1, maxMs, shrinkBudget: 0 };

  /** Stalls `times` runs between two choices, then runs `after`. */
  function stallsThen(
    times: number,
    after: (second: number) => void = () => {},
  ): Property {
    let calls = 0;
    return (draw) => {
      draw.choice(100);
      if (calls++ < times) while (true);
      after(draw.choice(100));
    };
  }

  it("prints a replay that reproduces it, with all its choices", async () => {
    const slow = (second: number) => {
      while (second);
    };
    const failure = await failureOf(stallsThen(3, slow), options);
    expect(failure.replay).toEqual([94, 74]);
    expect(failure.message).not.toContain("incomplete");
    const again = await failureOf(stallsThen(0, slow), {
      replay: failure.replay,
      maxMs,
    });
    expect(again.rule).toBe(failure.rule);
  });

  it.each([3, 4])(
    "says the replay is incomplete when %i stalls do not repeat",
    async (times) => {
      const failure = await failureOf(stallsThen(times), options);
      expect(failure.rule).toBe(`finishes within ${maxMs} ms`);
      expect(failure.message).toContain("This replay is incomplete");
    },
  );
});
