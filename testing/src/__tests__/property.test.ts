import { describe, expect, it } from "vitest";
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
  it("shortens a long random failure to the steps that matter", async () => {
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
    }
  });

  it("lowers a number to the smallest one that breaks", async () => {
    const failure = await failureOf(
      (draw) => {
        const size = draw.choice(1_000_000);
        draw.note(`size ${size}`);
        return size >= 4_097 ? "fits in one page" : undefined;
      },
      { runs: 100, seed: 1 },
    );
    expect(failure.steps).toEqual(["size 4097"]);
  });

  it("reruns the case a failure printed", async () => {
    const first = await failureOf(archivedSurvivesDelete, {
      runs: 2_000,
      seed: 3,
    });
    const again = await failureOf(archivedSurvivesDelete, {
      replay: first.replay,
    });
    expect(again.steps).toEqual(first.steps);
    expect(first.message).toContain(`{ replay: [${first.replay.join(", ")}] }`);
  });

  it("keeps the rule that broke while shortening", async () => {
    const failure = await failureOf(
      (draw) => {
        const value = draw.choice(1_000_000);
        if (value >= 500) return "large";
        return value >= 1 ? "small" : undefined;
      },
      // Nearly every case is "large"; shortening must not slide into "small".
      { runs: 100, seed: 2 },
    );
    expect(failure.rule).toBe("large");
    expect(failure.replay).toEqual([500]);
  });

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

  it("refuses to call a partial visit a pass", async () => {
    await expect(
      checkProperty((draw) => void draw.choice(100), {
        everyCase: true,
        maxCases: 50,
      }),
    ).rejects.toThrow("More than 50 cases");
  });

  it("refuses to visit every case of a property that varies between runs", async () => {
    let run = 0;
    await expect(
      checkProperty((draw) => void draw.choice(run++ === 0 ? 5 : 0), {
        everyCase: true,
        maxCases: 50,
      }),
    ).rejects.toThrow("made different choices");
  });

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

  it("reports a crash in the code under test as a broken rule", async () => {
    const failure = await failureOf(
      (draw) => {
        if (draw.choice(10) > 3) throw new TypeError("no such field");
      },
      { runs: 100, seed: 1 },
    );
    expect(failure.rule).toBe("threw TypeError");
    expect(failure.steps).toEqual(["threw no such field"]);
    expect(failure.replay).toEqual([4]);
  });
});
