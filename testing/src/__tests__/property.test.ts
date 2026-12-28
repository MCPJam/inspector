import { runInThisContext } from "node:vm";
import { describe, expect, it, vi, type MockInstance } from "vitest";
import {
  checkProperty,
  PropertyFailure,
  type Property,
  type PropertyOptions,
} from "../property";

async function failureOf(
  property: Property,
  options: PropertyOptions,
): Promise<PropertyFailure> {
  const error = await checkProperty(property, options).then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  if (!(error instanceof PropertyFailure)) {
    throw new Error(`Expected a broken rule, got ${String(error)}`);
  }
  return error;
}

/** A store with a planted bug: an archived item survives a delete. */
const archivedSurvivesDelete: Property = (draw) => {
  const state = new Map<number, "open" | "archived">();
  let made = 0;
  let broke: string | undefined;
  draw.list(20, () => {
    const action = draw.pick(["create", "read", "archive", "delete"]);
    if (action === "create") {
      state.set(made++, "open");
      return draw.note(`create #${made}`);
    }
    if (made === 0) return;
    const id = draw.choice(made - 1);
    draw.note(`${action} #${id + 1}`);
    if (action === "archive" && state.has(id)) state.set(id, "archived");
    if (action === "delete") {
      if (state.get(id) === "archived") broke = "a deleted item is gone";
      else state.delete(id);
    }
  });
  return broke;
};

describe("checkProperty", () => {
  it("draws long lists with many, and still drops what does not matter", async () => {
    const lengths: number[] = [];
    await checkProperty(
      (draw) => void lengths.push(draw.many(40, () => draw.choice(9)).length),
      { runs: 1_000, seed: 1 },
    );
    expect(lengths.filter((length) => length > 20).length).toBeGreaterThan(500);
    expect([Math.min(...lengths), Math.max(...lengths)]).toEqual([0, 40]);

    const failure = await failureOf(
      (draw) => {
        const digits = draw.many(40, () => draw.choice(9));
        draw.note(digits.sort().join());
        return digits.includes(7) && digits.length > 2 ? "long" : undefined;
      },
      { runs: 1_000, seed: 1 },
    );
    expect(failure.steps).toEqual(["0,0,7"]);
  });

  it("shortens a long random failure and replays the steps it prints", async () => {
    for (let seed = 0; seed < 50; seed++) {
      const failure = await failureOf(archivedSurvivesDelete, {
        runs: 2_000,
        seed,
      });
      expect(failure.steps, `seed ${seed}`).toEqual([
        "create #1",
        "archive #1",
        "delete #1",
      ]);
      const again = await failureOf(archivedSurvivesDelete, {
        replay: failure.replay,
      });
      expect(again.steps).toEqual(failure.steps);
      expect(failure.message).toContain(
        `{ replay: [${failure.replay.join(", ")}] }`,
      );
    }
  });

  it("varies both the high and low bits of wide choices", async () => {
    const { saw } = await checkProperty(
      (draw) => {
        for (let bits = 33; bits <= 53; bits++) {
          const max = 2 ** bits - 1;
          const n = draw.choice(max);
          if (!Number.isSafeInteger(n) || n < 0 || n > max) return "in range";
          draw.saw(`${bits}/${n > max / 2}/${n % 2}`);
        }
      },
      { runs: 64, seed: 1 },
    );
    // Both even and odd numbers in each half of every range.
    expect(Object.keys(saw)).toHaveLength(21 * 4);
  });

  it("rejects invalid choice and list bounds before generating a case", async () => {
    for (const max of [-1, 0.5, NaN, Infinity, 2 ** 53]) {
      for (const method of ["choice", "list", "many"] as const) {
        await expect(
          checkProperty((draw) => void draw[method](max, () => 0), {
            runs: 1,
            seed: 1,
          }),
        ).rejects.toThrow(RangeError);
      }
    }
  });

  it("requires an exact replay even when the next bound depends on the first choice", async () => {
    const rule: Property = (draw) =>
      draw.saw(String(draw.choice(draw.choice(4))));
    await checkProperty(
      async (draw) => {
        const max = draw.choice(4);
        const n = draw.choice(max);
        const report = await checkProperty(rule, { replay: [max, n] });
        expect(report.saw).toEqual({ [n]: 1 });
        for (const replay of [
          [max],
          [max, n, 0],
          [max, max + 1],
          [max, -1],
          [max, n + 0.5],
          [max, NaN],
        ]) {
          const result = checkProperty(rule, { replay });
          await expect(result).rejects.toThrow(RangeError);
          await expect(result).rejects.toThrow(/^Invalid replay/);
        }
      },
      { everyCase: true, maxCases: 15 },
    );
  });

  it("lowers a number to the first value that breaks the original rule", async () => {
    const failure = await failureOf(
      (draw) => {
        const size = draw.choice(1_000_000);
        draw.note(`size ${size}`);
        if (size >= 4_097) return "fits in one page";
        if (size > 0) return "small";
      },
      { runs: 100, seed: 1 },
    );
    expect(failure.rule).toBe("fits in one page");
    expect(failure.steps).toEqual(["size 4097"]);
    expect(failure.replay).toEqual([4_097]);
  });

  it("shrinks and replays the same caller of a shared assertion helper", async () => {
    // A helper can even have the same name as the runner.
    const runCase = (message: string) => {
      throw new TypeError(message);
    };
    const rule: Property = (draw) => {
      const n = draw.choice(100);
      if (n >= 5) runCase(`bad\n    at item ${n}`);
      if (n === 0) runCase("unrelated");
    };
    const failure = await failureOf(rule, { runs: 10, seed: 1 });
    expect(failure.rule).toBe("threw TypeError");
    expect(failure.replay).toEqual([5]);
    expect(failure.steps).toEqual(["threw bad\n    at item 5"]);
    expect(failure.cause).toBeInstanceOf(TypeError);
    const replayed = await failureOf(rule, { replay: failure.replay });
    expect(failure.cause).toEqual(replayed.cause);
    expect(replayed.steps).toEqual(failure.steps);
  });

  it.each<[string, () => void, () => void]>([
    [
      "a thrown string",
      () => {
        throw "original";
      },
      () => {
        throw "unrelated";
      },
    ],
    ["a built-in", () => JSON.parse("{"), () => JSON.parse("[")],
    [
      "an assertion",
      () => expect("original").toBe(""),
      () => expect("unrelated").toBe(""),
    ],
  ])(
    "does not swap one failure of %s for another",
    async (_, original, other) => {
      const failure = await failureOf(
        (draw) => {
          const n = draw.choice(100);
          if (n >= 5) original();
          if (n === 0) other();
        },
        { runs: 10, seed: 1 },
      );
      expect(failure.replay).toEqual([5]);
    },
  );

  it("does not swap two failures of a library called from one line", async () => {
    const parse: (n: number) => void = runInThisContext(
      `(n) => {
        if (n >= 5) throw new Error("original");
        if (n === 0) throw new Error("unrelated");
      }`,
      { filename: "/app/node_modules/library/index.js" },
    );
    const failure = await failureOf((draw) => parse(draw.choice(100)), {
      runs: 10,
      seed: 1,
    });
    expect(failure.replay).toEqual([5]);
  });

  it.each([1, 2, 3])(
    "stops building candidates after %i retries",
    async (budget) => {
      let calls = 0;
      let original: number[];
      const copies: MockInstance[] = [];
      await failureOf(
        (draw) => {
          const n = draw.choice(1_000_000);
          // Exhaust the budget during deletion, lowering to zero, or binary search.
          if (budget === 1) for (let i = 0; i < 64; i++) draw.choice(0);
          if (calls++ === 0) original = draw.taken;
          if (calls === budget + 1) {
            // Count candidate copies after the last retry, independent of CPU speed.
            for (const values of [original, draw.taken]) {
              copies.push(vi.spyOn(values, "slice"), vi.spyOn(values, "map"));
            }
          }
          if (n > 0) return "positive";
        },
        { runs: 10, seed: 1, shrinkBudget: budget },
      );
      expect(calls).toBe(budget + 1);
      for (const copy of copies) expect(copy).not.toHaveBeenCalled();
    },
  );

  it("visits every case exactly once", async () => {
    const visited: string[] = [];
    const report = await checkProperty(
      (draw) => {
        const first = draw.pick(["a", "b"]);
        // The second question depends on the first answer.
        visited.push(first === "a" ? first : first + draw.pick([1, 2, 3]));
      },
      { everyCase: true, maxCases: 10 },
    );
    expect(visited).toEqual(["a", "b1", "b2", "b3"]);
    expect(report.cases).toBe(4);
  });

  it.each([1, 2, 3])(
    "visits each list over %i symbols once within the exact budget",
    async (size) => {
      const symbols = "abc".slice(0, size).split("");
      const expected = [
        "",
        ...symbols,
        ...symbols.flatMap((a) => symbols.map((b) => a + b)),
      ];
      const visited: string[] = [];
      const report = await checkProperty(
        (draw) => {
          visited.push(draw.list(2, () => draw.pick(symbols)).join(""));
        },
        { everyCase: true, maxCases: expected.length },
      );
      expect(visited.sort()).toEqual(expected.sort());
      expect(report.cases).toBe(expected.length);
    },
  );

  it("refuses to call a partial visit a pass", async () => {
    await expect(
      checkProperty((draw) => void draw.choice(100), {
        everyCase: true,
        maxCases: 50,
      }),
    ).rejects.toThrow("More than 50 cases");
  });

  it.each([0, 1, 6])(
    "rejects a changed upper bound from 5 to %i",
    async (bound) => {
      let run = 0;
      await expect(
        checkProperty((draw) => void draw.choice(run++ === 0 ? 5 : bound), {
          everyCase: true,
          maxCases: 50,
        }),
      ).rejects.toThrow("made different choices");
    },
  );

  it("counts skipped cases apart from held ones, and never passes on skips alone", async () => {
    const report = await checkProperty(
      (draw) => {
        if (draw.choice(3) === 0) draw.skip();
        draw.saw("applied");
        draw.saw("constructor");
      },
      { everyCase: true, maxCases: 10 },
    );
    expect(report).toEqual({
      cases: 3,
      skipped: 1,
      saw: { applied: 3, constructor: 3 },
    });
    await expect(
      checkProperty((draw) => draw.skip(), { everyCase: true, maxCases: 10 }),
    ).rejects.toThrow("Not tested");
    await expect(
      checkProperty((draw) => draw.skip(), { runs: 10, seed: 1 }),
    ).rejects.toThrow("Gave up");
  });

  it.each([undefined, 500])(
    "never retries a property error resembling a timeout (maxMs %s)",
    async (maxMs) => {
      const problem = Object.assign(new Error("offline"), {
        name: "TooSlow",
        code: "ERR_SCRIPT_EXECUTION_TIMEOUT",
      });
      let calls = 0;
      const failure = await failureOf(
        () => {
          if (calls++ === 0) throw problem;
        },
        { runs: 1, seed: 1, maxMs, shrinkBudget: 0 },
      );
      expect(failure.cause).toBe(problem);
      expect(calls).toBe(1);
    },
  );
});
