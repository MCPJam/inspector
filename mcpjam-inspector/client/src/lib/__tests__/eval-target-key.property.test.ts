import { expect, test } from "vitest";
import { comparisonKey, type ModelSelection } from "@mcpjam/sdk/browser";
import { checkProperty, type Draw } from "@mcpjam/testing/property";
import {
  iterationSelectionKey,
  modelEffortTargetKey,
  modelIdFromTargetKey,
  runIterationTargetKey,
  runTargetKey,
  sameRunTarget,
  selectionFromTargetKey,
  targetKeyLabels,
} from "../eval-target-key";

const fallback = { provider: "none", model: "none" } as const;

/** Any way a run can name its model: a connection, an effort, a temperature. */
function drawSelection(draw: Draw): ModelSelection {
  const effort = draw.pick([undefined, "low", "high"] as const);
  const temperature = draw.pick([undefined, 0, 0.2]);
  return {
    modelId: draw.pick(["anthropic/claude-sonnet-5.5", "openai/gpt-5"]),
    ...draw.pick([
      { source: "hosted" } as const,
      {
        source: "org",
        connectionRef: { kind: "orgProvider", id: "key-1" },
      } as const,
      {
        source: "local",
        connectionRef: { kind: "localProvider", providerKey: "anthropic" },
      } as const,
    ]),
    nativeModelId: draw.pick([undefined, "sonnet-native"]),
    settings: { reasoningEffort: effort, temperature },
    fallback,
  };
}

test("a target key reads back as the choice it was made from", async () => {
  await checkProperty(
    (draw) => {
      const selection = drawSelection(draw);
      const key = comparisonKey(selection);
      draw.note(key);
      if (modelIdFromTargetKey(key) !== selection.modelId) return "wrong model";
      const back = selectionFromTargetKey(key);
      if (comparisonKey(back) !== key) return "another choice";
      if (back.source !== selection.source) return "wrong connection";
      // A damaged key still names its model, and nothing throws.
      const damaged = key.slice(0, draw.choice(key.length));
      const model = modelIdFromTargetKey(damaged);
      if (selectionFromTargetKey(damaged).modelId !== model)
        return "wrong damaged model";
    },
    { runs: 2000, seed: 101 },
  );
});

/** One iteration that ran `chosen`, as any version of the backend recorded it. */
function drawIteration(draw: Draw, chosen: ModelSelection) {
  const key = comparisonKey(chosen);
  const model = chosen.modelId;
  return draw.pick([
    { targetKey: key, testCaseSnapshot: draw.pick([undefined, null, { model }]) },
    {
      targetKey: draw.pick([undefined, null, ""]),
      testCaseSnapshot: { model: "older", selection: chosen },
    },
    // Before choices were recorded there was only the model.
    ...(key === model
      ? [
          { testCaseSnapshot: { model } },
          { testCaseSnapshot: { model, selection: { ...chosen, modelId: "" } } },
        ]
      : []),
  ]);
}

test("an iteration is in its run's column, and two targets never share one", async () => {
  const report = await checkProperty(
    (draw) => {
      const a = drawSelection(draw);
      const b = draw.choice(1) === 0 ? a : drawSelection(draw);
      const same = JSON.stringify(a) === JSON.stringify(b);
      const [first, second] = [drawIteration(draw, a), drawIteration(draw, b)];
      draw.note(JSON.stringify([first, second]));
      draw.saw(same ? "one target" : "two targets");

      // A run of several models leaves each iteration to name its own target.
      const several = draw.pick([undefined, {}, { effectiveModelId: "" }]);
      const column = runIterationTargetKey(several, first);
      if (!column) return "an iteration has no column";
      if ((column === runIterationTargetKey(several, second)) !== same)
        return same ? "one target has two columns" : "two targets share one";
      if (iterationSelectionKey(first) !== comparisonKey(a).split("\u0000")[1])
        return "wrong settings key";

      // A run of one model holds all its iterations, whatever they recorded.
      const run = { targetKey: comparisonKey(a), effectiveModelId: a.modelId };
      if (runTargetKey(run) !== column) return "the run is in another column";
      const older = { ...run, targetKey: draw.pick([undefined, null, ""]) };
      if (runTargetKey(older) !== a.modelId) return "an older run has no column";
      for (const one of [run, older])
        if (runIterationTargetKey(one, second) !== runTargetKey(one))
          return "an iteration left its run's column";
    },
    { runs: 3000, seed: 103 },
  );
  expect(report.saw["two targets"]).toBeGreaterThan(500);
});

test("two runs share a baseline when their targets, or older models, agree", async () => {
  await checkProperty(
    (draw) => {
      const drawRun = () => ({
        targetKey: draw.pick([undefined, null, "", "low", "high"]),
        effectiveModelId: draw.pick([undefined, "one", "two"]),
      });
      const a = drawRun();
      const b = drawRun();
      draw.note(JSON.stringify([a, b]));
      const same =
        a.targetKey && b.targetKey
          ? a.targetKey === b.targetKey
          : a.effectiveModelId === b.effectiveModelId;
      if (sameRunTarget(a, b) !== same) return "wrong answer";
      if (sameRunTarget(b, a) !== same) return "the order matters";
    },
    { everyCase: true, maxCases: 225 },
  );
});

test("columns with different targets have different names", async () => {
  const report = await checkProperty(
    (draw) => {
      const keys = Array.from({ length: 1 + draw.choice(4) }, () =>
        draw.choice(4) === 0
          ? modelEffortTargetKey(
              "openai/gpt-5",
              draw.pick([undefined, "high", "turbo"]),
            )
          : comparisonKey(drawSelection(draw)),
      );
      draw.note(JSON.stringify(keys));
      const labels = targetKeyLabels(keys);
      if (labels.size !== new Set(keys).size) return "a target has no name";
      if (new Set(labels.values()).size !== labels.size)
        return "two columns read the same";
      if (labels.size > 2) draw.saw("several");
    },
    { runs: 4000, seed: 102 },
  );
  expect(report.saw.several).toBeGreaterThan(500);
});

// Known failure: every org connection is labelled "Org key", so one model run on
// two of them makes two columns with one name. The label comes from the SDK.
test.fails("two org connections of one model have different names", () => {
  const keys = ["key-1", "key-2"].map((id) =>
    comparisonKey({
      modelId: "openai/gpt-5",
      source: "org",
      connectionRef: { kind: "orgProvider", id },
      fallback,
    }),
  );
  const labels = targetKeyLabels(keys);
  expect(new Set(labels.values()).size).toBe(2);
});
