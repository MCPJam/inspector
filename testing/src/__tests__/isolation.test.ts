import { expect, it } from "vitest";
import { followBranches } from "../fuzz";
import { checkProperty } from "../property";
import { withinTime } from "../time-limit";
import { deferred } from "../unit";

it("counts only branches reached by the current property", async () => {
  const follow = followBranches("fixtures/combination-lock");
  const { turn } = await import("./fixtures/combination-lock");
  const options = { runs: 2, seed: 1, follow };
  await expect(checkProperty(() => {}, options)).rejects.toThrow("No code ran");
  const report = await checkProperty((draw) => {
    turn([draw.choice(5)]);
  }, options);
  expect(report.followed?.branches).toBeGreaterThan(0);
  await expect(checkProperty(() => {}, options)).rejects.toThrow("No code ran");
});

it("rejects overlapping followers before they can consume the first case's coverage", async () => {
  const file = "fixtures/combination-lock";
  const follow = followBranches(file);
  const { turn } = await import("./fixtures/combination-lock");
  const gate = deferred();
  const first = checkProperty(
    async () => {
      turn([3]);
      await gate.promise;
    },
    { runs: 1, seed: 1, follow },
  );
  try {
    await expect(
      checkProperty(() => {}, {
        runs: 1,
        seed: 2,
        follow: followBranches(file),
      }),
    ).rejects.toThrow(/overlap/i);
  } finally {
    gate.resolve();
    await first;
  }
});

it("does not count an import inside the rule as testing the code", async () => {
  const follow = followBranches("fixtures/imported-late");
  const rule = async (): Promise<void> => {
    await import("./fixtures/imported-late");
  };
  await expect(
    checkProperty(rule, { runs: 3, seed: 1, follow }),
  ).rejects.toThrow("No code ran");
});

it("starts with fresh saved cases each time a follower is used", async () => {
  const follow = followBranches("fixtures/combination-lock");
  const { turn } = await import("./fixtures/combination-lock");
  const options = { runs: 5, seed: 6, follow };
  await checkProperty((draw) => {
    draw.saw(String(draw.choice(100)));
    turn([3, 14, 7, 11]);
  }, options);
  const report = await checkProperty(() => {
    turn([]);
  }, options);
  expect(report.followed?.savedCases).toBe(1);
});

it.each(["return", "throw", "timeout"])(
  "restores the global hook on %s",
  (exit) => {
    const key = "__mcpjamTimedCall";
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    const run = () =>
      withinTime(40, () => {
        if (exit === "throw") throw new Error("offline");
        if (exit === "timeout") while (true);
        return 42;
      });
    try {
      for (const installed of [false, true]) {
        if (installed) {
          Object.defineProperty(globalThis, key, {
            configurable: true,
            enumerable: true,
            get: () => "previous",
          });
        }
        const before = Object.getOwnPropertyDescriptor(globalThis, key);
        if (exit === "return") expect(run()).toBe(42);
        else
          expect(run).toThrow(exit === "throw" ? "offline" : "finishes within");
        expect(Object.getOwnPropertyDescriptor(globalThis, key)).toEqual(
          before,
        );
      }
    } finally {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else Reflect.deleteProperty(globalThis, key);
    }
  },
);
