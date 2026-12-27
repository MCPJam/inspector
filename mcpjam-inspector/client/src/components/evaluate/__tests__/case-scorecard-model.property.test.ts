import { isDeepStrictEqual } from "node:util";
import { checkProperty, type Draw } from "@mcpjam/testing/property";
import { USER_VALUE_STAGES } from "@mcpjam/sdk/contract";
import { expect, it } from "vitest";
import type { CasePredicates, Predicate } from "@/shared/eval-matching";
import type { TestStep } from "@/shared/steps";
import {
  appendCaseScorer,
  buildCaseScorecard,
  effectiveCasePredicates,
  removeCaseScorer,
  updateCaseScorer,
  withCaseJudgeSkipped,
  withRunnerChecks,
  type CaseScorecardInput,
} from "../case-scorecard/case-scorecard-model";
import {
  check,
  interact,
  prompt,
  tool,
  toolAssert,
} from "./case-steps-fixtures";

const drawCheck = (draw: Draw): Predicate =>
  draw.pick<Predicate>([
    { type: "noToolErrors" },
    { type: "responseContains", needle: "ok" },
    { type: "tokenBudgetUnder", tokens: 10 },
    { type: "toolCalledWith", toolName: "buy", args: { args: { id: 1 } } },
    {
      type: "responseContains",
      needle: "maybe",
      role: "advisory",
    } as Predicate,
  ]);

const drawEnvelope = (draw: Draw): CasePredicates | undefined =>
  draw.pick([
    undefined,
    {
      mode: draw.pick(["extend", "replace", "inherit"] as const),
      list: draw.list(3, () => drawCheck(draw)),
    },
  ]);

const drawCase = (draw: Draw) =>
  ({
    steps: Array.from({ length: draw.choice(6) }, (_, index) =>
      draw.pick([
        prompt,
        (id: string) => toolAssert(id, "search"),
        (id: string) => check(id, drawCheck(draw)),
        (id: string): TestStep => ({
          id,
          kind: "assert",
          assertion: {
            kind: "elementVisible",
            toolName: "cart",
            locator: { testId: "x" },
          },
        }),
        tool,
        interact,
      ])(`s${index}`),
    ),
    toolsChoice: draw.pick(["unset", "tools", "noTool"] as const),
    predicates: drawEnvelope(draw),
    suiteDefaultPredicates: draw.list(3, () => drawCheck(draw)),
    expectedOutput: draw.pick(["", "a receipt"]),
    numbering: draw.pick(["flat", "action"] as const),
  }) satisfies CaseScorecardInput;

const rowsOf = (card: Pick<ReturnType<typeof buildCaseScorecard>, "groups">) =>
  card.groups.flatMap((group) => group.rows);

const sorted = (values: unknown[]) =>
  values.map((value) => JSON.stringify(value)).sort();

it("shows each check that will run once, in its own stage", async () => {
  const report = await checkProperty(
    (draw) => {
      const input = drawCase(draw);
      draw.note(JSON.stringify(input));
      const card = buildCaseScorecard(input);
      const rows = rowsOf(card);
      if (new Set(rows.map((row) => row.key)).size !== rows.length) {
        return "two rows share a key";
      }
      const order = card.groups.map((group) =>
        USER_VALUE_STAGES.indexOf(group.stage),
      );
      if (
        order.some((stage, index) => index > 0 && stage <= order[index - 1]!)
      ) {
        return "stages out of order";
      }
      if (
        card.groups.some((group) =>
          group.rows.some((row) => row.stage !== group.stage),
        )
      ) {
        return "a row under another stage";
      }
      const listed = rows.filter((row) =>
        ["case", "suite"].includes(row.provenance),
      );
      if (
        !isDeepStrictEqual(
          sorted(listed.map((row) => row.predicate)),
          sorted(effectiveCasePredicates(input)),
        )
      ) {
        return "not the checks that run";
      }
      const routed = input.steps.filter(
        (step) =>
          step.kind === "assert" &&
          "type" in step.assertion &&
          step.assertion.type === "toolCalledWith",
      );
      const inSteps = rows.flatMap((row) =>
        row.provenance === "step" ? [row.stepId] : [],
      );
      const wanted = input.steps.filter(
        (step) => step.kind === "assert" && !routed.includes(step),
      );
      if (
        !isDeepStrictEqual(sorted(inSteps), sorted(wanted.map((s) => s.id)))
      ) {
        return "a step's check is missing";
      }
      if (card.hiddenSuiteCount > 0) draw.saw("suite checks hidden");
      if (card.negativeContradiction) draw.saw("contradiction");
      const stages = draw.list(3, () => draw.pick(USER_VALUE_STAGES));
      const full = withRunnerChecks(card.groups, stages);
      if (!isDeepStrictEqual(withRunnerChecks(full, stages), full)) {
        return "adding runner checks twice adds more";
      }
      if (rows.some((row) => !rowsOf({ groups: full }).includes(row))) {
        return "adding runner checks dropped a row";
      }
    },
    { runs: 5000, seed: 151 },
  );
  expect(report.saw["suite checks hidden"]).toBeGreaterThan(300);
  expect(report.saw.contradiction).toBeGreaterThan(100);
});

const editOneCheck = (stored: (draw: Draw) => CasePredicates | undefined) =>
  checkProperty(
    (draw) => {
      const suite = draw.list(2, () => drawCheck(draw));
      const before = stored(draw);
      const added: Predicate = { type: "responseContains", needle: "added" };
      const runs = (predicates: CasePredicates | undefined) =>
        effectiveCasePredicates({ predicates, suiteDefaultPredicates: suite });
      const more = appendCaseScorer(before, added);
      if (!isDeepStrictEqual(runs(more), [...runs(before), added])) {
        return "adding one check changed others";
      }
      const last = more.list.length - 1;
      if (
        !isDeepStrictEqual(runs(removeCaseScorer(more, last)), runs(before))
      ) {
        return "removing it did not go back";
      }
      const at = draw.choice(more.list.length);
      const changed: Predicate = {
        type: "responseContains",
        needle: "changed",
      };
      const others = more.list.filter((_, index) => index !== at);
      const edited = updateCaseScorer(more, at, changed);
      if (
        !isDeepStrictEqual(edited, {
          mode: more.mode,
          list: [
            ...more.list.slice(0, at),
            changed,
            ...more.list.slice(at + 1),
          ],
        })
      ) {
        return "editing one check changed others";
      }
      if (!isDeepStrictEqual(removeCaseScorer(more, at)?.list ?? [], others)) {
        return "removing one check changed others";
      }
    },
    { runs: 3000, seed: 152 },
  );

const drawActiveChecks = (draw: Draw) => {
  const stored = drawEnvelope(draw);
  return stored?.mode === "inherit" ? undefined : stored;
};

it("editing the case's checks changes only the one edited", async () => {
  await editOneCheck(drawActiveChecks);
});

// PP-447: adding a check also turns on the checks the case had switched off.
it.fails("the same holds when the case has inactive checks", async () => {
  await editOneCheck(drawEnvelope);
});

it("skipping the judge and undoing it leaves the rest of the override", async () => {
  await checkProperty(
    (draw) => {
      const before = draw.pick([
        undefined,
        { goalCompletion: { note: "x" } },
        { other: 1 },
        { other: 1, goalCompletion: { note: "x" } },
      ]) as Parameters<typeof withCaseJudgeSkipped>[0];
      if (!isDeepStrictEqual(withCaseJudgeSkipped(before, false), before)) {
        return "it changed a judge that wasn't skipped";
      }
      const skipped = withCaseJudgeSkipped(before, true);
      if (skipped?.goalCompletion?.enabled !== false) return "not skipped";
      if (!isDeepStrictEqual(withCaseJudgeSkipped(skipped, false), before)) {
        return "undoing it changed the override";
      }
    },
    { runs: 100, seed: 153 },
  );
});
