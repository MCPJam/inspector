import { checkProperty, type Draw } from "@mcpjam/testing/property";
import {
  aggregateEvaluationConfigHash,
  allGatingScorersPassed,
  buildEvaluationConfigSnapshot,
  definitionHash,
  errorScoreResult,
  evaluationConfigHash,
  finalizeScoreResult,
  notApplicableScoreResult,
  resolveScoreDefinition,
  skippedScoreResult,
} from "../src/contract/derive";
import {
  type ResolvedScoreDefinition,
  type ScoreDefinition,
  type ScoreResult,
} from "../src/contract/types";

const ROLES = ["required", "gating", "advisory"] as const;
const THRESHOLDS = [0, 0.5, 0.7, 1];

function drawDefinition(draw: Draw, scorerId: string): ScoreDefinition {
  const policy = () => draw.pick([undefined, "fail", "ignore"] as const);
  const onError = policy();
  const onSkipped = policy();
  return {
    scorerId,
    idSource: "explicit",
    scorerVersion: "1",
    implementationHash: "hash",
    deterministic: true,
    passThreshold: draw.pick(THRESHOLDS),
    role: draw.pick(ROLES),
    ...(onError && { onError }),
    ...(onSkipped && { onSkipped }),
  };
}

/** What one stored row says about its gate. */
type Says = "yes" | "no" | "nothing" | "does not apply";

function drawRow(
  draw: Draw,
  definition: ResolvedScoreDefinition,
): { row: ScoreResult; says: Says } {
  const kind = draw.pick(["scored", "error", "skipped", "n/a"] as const);
  if (kind === "n/a")
    return {
      row: notApplicableScoreResult(definition),
      says: "does not apply",
    };
  if (kind === "error")
    return {
      row: errorScoreResult(definition, new Error("down")),
      says: definition.onError === "fail" ? "nothing" : "yes",
    };
  if (kind === "skipped")
    return {
      row: skippedScoreResult(definition),
      says: definition.onSkipped === "fail" ? "nothing" : "yes",
    };
  const value = draw.pick([1, 0.7, 0.69, 0.5, 0]);
  const row = finalizeScoreResult(definition, { kind: "scored", value });
  // A row that lies about its bar or its verdict must not open the gate.
  const lie = draw.pick([
    "none",
    "lower bar",
    "says failed",
    "no value",
  ] as const);
  if (lie === "lower bar")
    return {
      row: { ...row, passThreshold: 0, passed: true },
      says: value >= definition.passThreshold ? "yes" : "no",
    };
  if (lie === "says failed")
    return { row: { ...row, passed: false }, says: "no" };
  if (lie === "no value") {
    const { value: _dropped, ...rest } = row;
    return { row: { ...rest, passed: true }, says: "no" };
  }
  return { row, says: value >= definition.passThreshold ? "yes" : "no" };
}

describe("allGatingScorersPassed", () => {
  it("passes exactly when every required scorer has an answer and none says no", async () => {
    const report = await checkProperty(
      (draw) => {
        const config = buildEvaluationConfigSnapshot(
          draw.list(3, (index) => drawDefinition(draw, `scorer-${index}`)),
        );
        const rows: ScoreResult[] = [];
        const no: string[] = [];
        const silent: string[] = [];
        for (const definition of config.definitions) {
          const drawn = draw.list(3, () => drawRow(draw, definition));
          rows.push(...drawn.map(({ row }) => row));
          const says = drawn.map((entry) => entry.says);
          draw.note(`${definition.role} ${definition.scorerId}: ${says}`);
          if (definition.role === "advisory") {
            if (says.includes("no")) draw.saw("advisory no");
          } else if (says.includes("no")) no.push(definition.scorerId);
          else if (says.length === 0 || says.includes("nothing"))
            silent.push(definition.scorerId);
        }
        // Rows of another run's definition join nothing.
        if (draw.choice(1))
          rows.push({
            ...drawRow(
              draw,
              resolveScoreDefinition(drawDefinition(draw, "scorer-0")),
            ).row,
            definitionHash: "other",
          });
        if (draw.choice(1)) rows.reverse();

        const result = allGatingScorersPassed(rows, config);
        if (result.disagreeingScorerIds.join() !== no.join())
          return "names every gate that said no";
        if (result.unresolvedScorerIds.join() !== silent.join())
          return "names every gate with no answer";
        if (result.passed !== (no.length + silent.length === 0))
          return "passes only when every gate held";
        draw.saw(result.passed ? "passed" : "failed");
        if (
          result.passed &&
          config.definitions.some(({ role }) => role !== "advisory")
        )
          draw.saw("passed with a gate");
      },
      { runs: 5_000, seed: 1 },
    );
    expect(report.saw["passed with a gate"]).toBeGreaterThan(200);
    expect(report.saw["failed"]).toBeGreaterThan(1_000);
    expect(report.saw["advisory no"]).toBeGreaterThan(300);
  });
});

describe("definition hashes", () => {
  const base: ScoreDefinition = {
    scorerId: "a",
    idSource: "explicit",
    scorerVersion: "1",
    implementationHash: "hash",
    deterministic: true,
    passThreshold: 1,
    role: "gating",
  };

  it("ignore what does not grade, and change with everything that does", () => {
    const hash = (change: Partial<ScoreDefinition> & { extra?: string }) =>
      definitionHash(resolveScoreDefinition({ ...base, ...change }));
    const same = [
      { label: "Nice" },
      { role: "required" },
      { onError: "fail" },
      { onSkipped: "fail" },
      { extra: "x" },
    ] as const;
    for (const change of same)
      expect(hash(change), JSON.stringify(change)).toBe(hash({}));
    const different = [
      { scorerId: "b" },
      { idSource: "platform" },
      { scorerVersion: "2" },
      { implementationHash: "other" },
      { deterministic: false },
      { passThreshold: 0.5 },
      { role: "advisory" },
      { onError: "ignore" },
      { onSkipped: "ignore" },
      { model: "m" },
      { scope: { kind: "turn", promptIndex: 0 } },
    ] as const;
    expect(new Set([hash({}), ...different.map(hash)]).size).toBe(
      different.length + 1,
    );
  });

  it("change with the set of definitions, and with how many cases share it", () => {
    const one = resolveScoreDefinition(base);
    const other = resolveScoreDefinition({ ...base, passThreshold: 0.5 });
    const second = resolveScoreDefinition({ ...base, scorerId: "b" });
    const hashes = [[one], [other], [second], [one, second], []].map(
      evaluationConfigHash,
    );
    expect(new Set(hashes).size).toBe(hashes.length);

    const [x, y] = [hashes[0]!, hashes[1]!];
    expect(aggregateEvaluationConfigHash([x, y])).toBe(
      aggregateEvaluationConfigHash([y, x]),
    );
    const runs = [[x], [y], [x, x], [x, y]].map(aggregateEvaluationConfigHash);
    expect(new Set(runs).size).toBe(runs.length);
  });

  it("do not depend on order, and refuse one id with two meanings", async () => {
    const report = await checkProperty(
      (draw) => {
        const authored = draw.list(4, () =>
          drawDefinition(draw, draw.pick(["a", "b", "c"])),
        );
        const meanings = new Map<string, Set<string>>();
        for (const definition of authored) {
          const hashes = meanings.get(definition.scorerId) ?? new Set();
          meanings.set(
            definition.scorerId,
            hashes.add(definitionHash(resolveScoreDefinition(definition))),
          );
        }
        const clash = [...meanings.values()].some((hashes) => hashes.size > 1);
        try {
          const snapshot = buildEvaluationConfigSnapshot(authored);
          if (clash) return "one id cannot mean two things";
          if (snapshot.definitions.length !== meanings.size)
            return "a repeated definition is listed once";
          if (
            snapshot.definitions.map((d) => d.scorerId).join() !==
            [...meanings.keys()].join()
          )
            return "definitions stay in the order they were written";
          if (snapshot.definitions.length < authored.length) draw.saw("repeat");
          if (
            snapshot.hash !==
            evaluationConfigHash([...snapshot.definitions].reverse())
          )
            return "order does not matter";
        } catch (error) {
          draw.saw("refused");
          if (
            !clash ||
            !(error instanceof Error) ||
            !error.message.includes("Duplicate scorerId")
          )
            return "only a clash is refused";
        }
      },
      { runs: 5_000, seed: 3 },
    );
    expect(report.saw["refused"]).toBeGreaterThan(500);
    expect(report.saw["repeat"]).toBeGreaterThan(20);
  });
});
