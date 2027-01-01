import { isDeepStrictEqual } from "node:util";
import { checkProperty, type Draw } from "@mcpjam/testing/property";
import { expect, it } from "vitest";
import type { EvalMatchOptions, Predicate } from "@/shared/eval-matching";
import type { TestStep } from "@/shared/steps";
import {
  addAfterRun,
  addAnything,
  addAssertionAt,
  addCasePredicate,
  chooseNoTool,
  chooseTools,
  nextCasePredicateIndex,
  removeExactOrder,
  setCaseKind,
  setEnvelopeMode,
  type CaseStepsDraft,
} from "../case-steps/case-step-edits";
import { moveAssertionTo } from "../case-steps/case-steps-model";
import { safeResolveMatchOptions } from "../case-scorecard/case-scorecard-model";
import {
  deriveCaseKind,
  matchOptionsForKind,
} from "../simple-case/simple-case-model";
import {
  check,
  interact,
  prompt,
  tool,
  toolAssert,
} from "./case-steps-fixtures";

const STEPS: ((id: string) => TestStep)[] = [
  (id) => prompt(id),
  (id) => toolAssert(id, "search"),
  (id) => check(id),
  (id) => tool(id),
  (id) => interact(id),
  (id) =>
    check(id, {
      type: "toolCalledWith",
      toolName: "audit",
      args: { args: { id }, argumentMatching: "exact" },
      role: "advisory",
    } as Predicate),
];

const drawSteps = (draw: Draw, fewest = 0) =>
  Array.from({ length: fewest + draw.choice(8) }, (_, index) =>
    draw.pick(STEPS)(`s${index}`),
  );

const draftOf = (over: Partial<CaseStepsDraft>): CaseStepsDraft => ({
  title: "Case",
  runs: 1,
  steps: [],
  expectedOutput: "",
  toolsChoice: "tools",
  stashedTools: [],
  ...over,
});

const isToolCheck = (step: TestStep) =>
  step.kind === "assert" &&
  "type" in step.assertion &&
  step.assertion.type === "toolCalledWith";

/** An advisory check is reported and never decides, so it asks for no tool. */
const asksForTool = (step: TestStep) =>
  isToolCheck(step) && !JSON.stringify(step).includes('"role":"advisory"');

const idsOf = (steps: TestStep[]) => steps.map((step) => step.id);

/** The step each check grades: the nearest one above it that is not a check. */
function ownerOf(steps: TestStep[], id: string): string | null {
  const above = steps.slice(0, idsOf(steps).indexOf(id));
  return above.filter((step) => step.kind !== "assert").at(-1)?.id ?? null;
}

it("No tools and back gives the same steps", async () => {
  const report = await checkProperty(
    (draw) => {
      const steps = drawSteps(draw, 1);
      const parked = chooseNoTool(draftOf({ steps }));
      if (parked.steps.some(isToolCheck)) return "a tool check stayed";
      const named = steps.flatMap((step) =>
        isToolCheck(step)
          ? [(step as { assertion: { toolName: string } }).assertion.toolName]
          : [],
      );
      if (
        !isDeepStrictEqual(
          parked.stashedTools.map((parkedTool) => parkedTool.toolName),
          named,
        )
      ) {
        return "a set-aside check lost its tool";
      }
      // With no step left, No tools starts the case with an empty prompt.
      if (
        parked.steps.length > 0 &&
        !isDeepStrictEqual(chooseNoTool(parked), parked)
      ) {
        return "choosing No tools twice changed something";
      }
      const back = chooseTools(parked);
      if (back.toolsChoice !== "tools") return "No tools is still on";
      if (!isDeepStrictEqual(back.steps, steps)) return "other steps came back";
      if (steps.filter(isToolCheck).length > 1) draw.saw("several tool checks");
    },
    { runs: 5000, seed: 141 },
  );
  expect(report.saw["several tool checks"]).toBeGreaterThan(1000);
});

it("steps edited under No tools keep their order, and each check its step", async () => {
  const report = await checkProperty(
    (draw) => {
      const steps = drawSteps(draw, 1);
      let edited = chooseNoTool(draftOf({ steps }));
      for (let left = draw.choice(4); left > 0; left--) {
        const { id } = draw.pick(edited.steps);
        const target = draw.pick([null, ...idsOf(edited.steps)]);
        const remove = draw.pick([false, true]) && edited.steps.length > 1;
        draw.note(remove ? `delete ${id}` : `move ${id} to ${target}`);
        edited = {
          ...edited,
          steps: remove
            ? edited.steps.filter((step) => step.id !== id)
            : moveAssertionTo(edited.steps, id, target),
        };
      }
      const back = chooseTools(edited).steps;
      const parked = steps.filter(isToolCheck);
      if (
        !isDeepStrictEqual(
          back.filter((step) => !isToolCheck(step)),
          edited.steps,
        )
      ) {
        return "the other steps changed";
      }
      if (
        !isDeepStrictEqual(
          idsOf(back.filter(isToolCheck)).sort(),
          idsOf(parked).sort(),
        )
      ) {
        return "a tool check was lost or repeated";
      }
      for (const { id } of parked) {
        const owner = ownerOf(steps, id);
        if (owner !== null && !idsOf(edited.steps).includes(owner)) {
          draw.saw("its step was deleted");
        } else if (ownerOf(back, id) !== owner) {
          return "a tool check moved to another step";
        }
      }
    },
    { runs: 5000, seed: 142 },
  );
  expect(report.saw["its step was deleted"]).toBeGreaterThan(300);
});

it("deleting steps under No tools takes nothing else away", async () => {
  const report = await checkProperty(
    (draw) => {
      const steps = drawSteps(draw, 1);
      const parked = chooseNoTool(draftOf({ steps }));
      const gone = parked.steps.filter(() => draw.pick([false, true]));
      if (gone.length === parked.steps.length) return;
      draw.note(`delete ${idsOf(gone).join()}`);
      const left = (step: TestStep) => !idsOf(gone).includes(step.id);
      const back = chooseTools({
        ...parked,
        steps: parked.steps.filter(left),
      });
      // With nothing left above it, a check goes under the first prompt.
      const orphans: TestStep[] = [];
      for (const [index, step] of steps.entries()) {
        const above = steps.slice(0, index);
        const alone = above.every(
          (item) => !left(item) || orphans.includes(item),
        );
        const led = ownerOf(steps, step.id) === null;
        if (isToolCheck(step) && !led && alone) orphans.push(step);
      }
      const firstPrompt = back.steps.find((step) => step.kind === "prompt");
      for (const { id } of firstPrompt ? orphans : []) {
        if (ownerOf(back.steps, id) !== firstPrompt!.id) {
          return "a check left on its own is not under the first prompt";
        }
        draw.saw("nothing left above");
      }
      const others = (list: TestStep[]) =>
        idsOf(list).filter((id) => !idsOf(orphans).includes(id));
      if (!isDeepStrictEqual(others(back.steps), others(steps.filter(left)))) {
        return "the rest came back in another order";
      }
      if (
        steps.some((step) => {
          const owner = isToolCheck(step) && ownerOf(steps, step.id);
          return owner && idsOf(gone).includes(owner);
        })
      ) {
        draw.saw("a check without its step");
      }
    },
    { runs: 5000, seed: 146 },
  );
  expect(report.saw["a check without its step"]).toBeGreaterThan(300);
  expect(report.saw["nothing left above"]).toBeGreaterThan(100);
});

it("a chosen kind is what the case then runs with", async () => {
  const report = await checkProperty(
    (draw) => {
      const options = (): EvalMatchOptions | undefined =>
        draw.pick([
          undefined,
          {
            toolCallOrder: draw.pick([undefined, "any", "superset", "strict"]),
            argumentMatching: draw.pick([undefined, "partial", "exact"]),
            maxExtraToolCalls: draw.pick([undefined, 0, 2]),
          } as EvalMatchOptions,
        ]);
      const suite = options();
      const before = options();
      const kind = draw.pick(["capability", "regression"] as const);
      const next = setCaseKind(draftOf({ matchOptions: before }), kind, suite);
      const runsWith = safeResolveMatchOptions(suite, next.matchOptions);
      const wanted = matchOptionsForKind(
        kind,
        safeResolveMatchOptions(suite, before),
      );
      if (deriveCaseKind(runsWith) !== kind) return "it runs as the other kind";
      if (
        !isDeepStrictEqual(runsWith, safeResolveMatchOptions(undefined, wanted))
      ) {
        return "it runs with other options";
      }
      if (
        runsWith.argumentMatching !==
        safeResolveMatchOptions(suite, before).argumentMatching
      ) {
        return "arguments are compared another way";
      }
      const suiteAlone = safeResolveMatchOptions(suite, undefined);
      const inherits = next.matchOptions === undefined;
      if (inherits !== isDeepStrictEqual(suiteAlone, runsWith)) {
        return "an override the suite already gives";
      }
      if (next.kind !== (inherits ? undefined : kind))
        return "wrong kind saved";
      if (inherits) draw.saw("inherits");
    },
    { runs: 5000, seed: 143 },
  );
  expect(report.saw.inherits).toBeGreaterThan(300);
});

it("exact order asks for a tool, and taking it off gives the steps back", async () => {
  const report = await checkProperty(
    (draw) => {
      const steps = drawSteps(draw);
      const suite = draw.pick([undefined, matchOptionsForKind("regression")]);
      const toolsChoice = draw.pick(["tools", "unset", "noTool"] as const);
      const open = draftOf({ steps, toolsChoice });
      const before =
        toolsChoice === "noTool" ? chooseNoTool(draftOf({ steps })) : open;
      const added = addAfterRun(
        { kind: "route-check", routeKind: "exactOrder" },
        suite,
        0,
      );
      if (added?.openKey !== "route") return "the route row stays closed";
      const strict = added.edit(before);
      const runsAs = (draft: CaseStepsDraft) =>
        deriveCaseKind(safeResolveMatchOptions(suite, draft.matchOptions));
      if (runsAs(strict) !== "regression") return "the order is not graded";

      // The tool checks No tools set aside come back.
      const mine = chooseTools(before).steps;
      const first = mine.find((step) => step.kind !== "assert");
      const extra = strict.steps.filter(
        (step) => !idsOf(mine).includes(step.id),
      );
      const hasTool = mine.some(asksForTool);
      draw.note(
        JSON.stringify({ mine: idsOf(mine), strict: idsOf(strict.steps) }),
      );
      if (extra.length !== (hasTool || !first ? 0 : 1))
        return "wrong new checks";
      for (const { id } of extra) {
        if (id !== added.routeToolId) return "opens another check";
        if (ownerOf(strict.steps, id) !== first?.id) return "wrong step";
        draw.saw("asks for a tool");
      }

      const off = removeExactOrder(strict, suite);
      if (runsAs(off) !== "capability") return "the order is still graded";
      if (!isDeepStrictEqual(off.steps, mine)) return "other steps came back";
      if (extra.length > 0 && off.toolsChoice !== "unset")
        return "tools stay on with no tool";
    },
    { runs: 4000, seed: 145 },
  );
  expect(report.saw["asks for a tool"]).toBeGreaterThan(300);
});

it("a case's inactive checks never turn on, and its own are kept", async () => {
  await checkProperty(
    (draw) => {
      const stored: Predicate[] = draw.pick([
        [],
        [{ type: "noToolErrors" }],
        [{ type: "responseContains", needle: "earlier" }],
      ]);
      const mode = draw.pick([
        undefined,
        "inherit",
        "extend",
        "replace",
      ] as const);
      const before = draftOf(
        mode ? { predicates: { mode, list: stored } } : {},
      );
      const own = mode === "extend" || mode === "replace" ? stored : [];
      const check: Predicate = { type: "responseContains", needle: "ok" };
      draw.note(`${mode} ${stored.length}`);
      const added = addCasePredicate(before, check).predicates;
      if (
        !isDeepStrictEqual(added, {
          mode: mode === "replace" ? "replace" : "extend",
          list: [...own, check],
        })
      ) {
        return "wrong checks after adding one";
      }
      if (added?.list[nextCasePredicateIndex(before)] !== check)
        return "opens another check";
      const next = draw.pick(["extend", "replace"] as const);
      const switched = setEnvelopeMode(before, next).predicates;
      if (!isDeepStrictEqual(switched, { mode: next, list: own }))
        return "wrong checks after switching";
    },
    { everyCase: true, maxCases: 24 },
  );
});

it("adding puts one new step under the last step and moves nothing", async () => {
  const report = await checkProperty(
    (draw) => {
      const steps = drawSteps(draw);
      const last =
        steps.filter((step) => step.kind !== "assert").at(-1)?.id ?? null;
      const result = addAnything(
        draw.pick([
          { kind: "step", stepKind: "toolCall" },
          { kind: "step", stepKind: "prompt" },
          { kind: "check", predicateKind: "noToolErrors" },
          { kind: "check", predicateKind: "toolCalledWith" },
          { kind: "check", predicateKind: "tokenBudgetUnder" },
        ] as const),
        {
          lastActionId: last,
          suiteServers: ["shop"],
          viewTool: "",
          suiteDefaultMatchOptions: undefined,
          nextCaseIndex: 0,
        },
      );
      if (!result) return "nothing to add";
      const next = result.edit(draftOf({ steps }));
      const added = next.steps.filter((step) => !steps.includes(step));
      if (
        !isDeepStrictEqual(
          next.steps.filter((step) => steps.includes(step)),
          steps,
        )
      ) {
        return "the other steps changed";
      }
      if (result.openKey === "case:0") {
        draw.saw("whole run");
        if (added.length > 0) return "a whole-run check became a step";
        return next.predicates?.list.length === 1 ? undefined : "not added";
      }
      if (added.length !== 1) return "not one new step";
      if (added[0]!.kind === "assert") {
        if (result.openKey !== `check:${added[0]!.id}`) return "opens another";
        if (ownerOf(next.steps, added[0]!.id) !== last) return "wrong step";
      } else if (next.steps.at(-1) !== added[0]) return "the step is not last";
    },
    { runs: 3000, seed: 144 },
  );
  expect(report.saw["whole run"]).toBeGreaterThan(300);
});

it("a check added under a step goes after that step's other checks", async () => {
  const report = await checkProperty(
    (draw) => {
      const steps = [prompt("first"), ...drawSteps(draw)];
      const owner = draw.pick(steps.filter((step) => step.kind !== "assert"));
      const result = addAssertionAt(
        owner.id,
        { kind: "check", predicateKind: "noToolErrors" },
        "",
      );
      if (!result) return "nothing to add";
      const next = result.edit(draftOf({ steps })).steps;
      const added = next.filter((step) => !steps.includes(step));
      if (added.length !== 1) return "not one new check";
      if (result.openKey !== `check:${added[0]!.id}`) return "opens another";
      if (
        !isDeepStrictEqual(
          next.filter((step) => step !== added[0]),
          steps,
        )
      ) {
        return "the other steps changed";
      }
      const below = next[next.indexOf(added[0]!) + 1];
      if (ownerOf(next, added[0]!.id) !== owner.id) return "wrong step";
      if (below?.kind === "assert") return "not after the step's other checks";
      if (below) draw.saw("in the middle");
    },
    { runs: 2000, seed: 147 },
  );
  expect(report.saw["in the middle"]).toBeGreaterThan(300);
});
