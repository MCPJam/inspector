import { beforeAll, describe, expect, it } from "vitest";
import { followBranches } from "../fuzz";
import { checkProperty, PropertyFailure, type Property } from "../property";

const LOCK = "fixtures/combination-lock";
const runs = 5_000;

async function staysShut(): Promise<Property> {
  const { turn } = await import("./fixtures/combination-lock");
  return (draw) => {
    const digits = draw.list(6, () => draw.choice(15));
    if (turn(digits) === "open") return "the lock stays shut";
  };
}

async function guided(seed: number): Promise<PropertyFailure> {
  const follow = followBranches(LOCK);
  const rule = await staysShut();
  const thrown: unknown = await checkProperty(rule, {
    runs,
    seed,
    follow,
  }).catch((error: unknown) => error);
  if (!(thrown instanceof PropertyFailure)) {
    throw new Error(`Expected a broken rule, got ${String(thrown)}`);
  }
  return thrown;
}

describe("followBranches", () => {
  // Runs the engine once before anything is followed, for the last test.
  beforeAll(() => checkProperty(() => {}, { runs: 1, seed: 1 }));

  it("finds a bug behind several conditions that random cases miss", async () => {
    for (const seed of [2, 6]) {
      expect((await guided(seed)).replay, `seed ${seed}`).toEqual([
        1, 3, 1, 14, 1, 7, 1, 11, 0,
      ]);
      const random = await checkProperty(await staysShut(), { runs, seed });
      expect(random.cases).toBe(runs);
    }
  });

  it("finds the same case again from the same seed", async () => {
    expect((await guided(2)).message).toBe((await guided(2)).message);
  });

  it("refuses to follow code that already ran, or that never runs", async () => {
    await expect(
      checkProperty(() => {}, {
        runs: 1,
        seed: 1,
        follow: followBranches("testing/src/property.ts"),
      }),
    ).rejects.toThrow("Call followBranches first");
    await expect(
      checkProperty(() => {}, {
        runs: 1,
        seed: 1,
        follow: followBranches("no-such-file"),
      }),
    ).rejects.toThrow("No code ran in: no-such-file");
  });
});

describe("maxMs", () => {
  const limit = { runs: 100, seed: 1, maxMs: 40 };

  it("stops a case that would never end, and prints a short one", async () => {
    const loops: Property = (draw) => {
      const size = draw.choice(100);
      draw.note(`size ${size}`);
      while (size >= 7);
    };
    const thrown: unknown = await checkProperty(loops, limit).catch(
      (error: unknown) => error,
    );
    expect(thrown).toMatchObject({
      rule: "finishes within 40 ms",
      steps: ["size 7"],
      // Without its limit, the printed case would hang whoever reruns it.
      message: expect.stringContaining("{ replay: [7], maxMs: 40 }"),
    });
  });

  it("leaves quick cases and other failures alone", async () => {
    const report = await checkProperty((draw) => void draw.choice(9), limit);
    expect(report.cases).toBe(100);
    await expect(
      checkProperty(async (draw) => {
        if (draw.choice(9) > 4) return "stays small";
      }, limit),
    ).rejects.toMatchObject({ rule: "stays small", replay: [5] });
  });
});
