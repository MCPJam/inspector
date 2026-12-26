import { expect, test } from "vitest";
import { comparisonKey, type ModelSelection } from "@mcpjam/sdk/browser";
import { checkProperty, type Draw } from "@mcpjam/testing/property";
import {
  iterationSelectionKey,
  iterationTargetKey,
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

test("a run and its iterations name their target by the newest record", async () => {
  await checkProperty(
    (draw) => {
      const high = { reasoningEffort: "high" } as const;
      const model = "openai/gpt-5";
      const chosen: ModelSelection = {
        modelId: model,
        source: "hosted",
        ...draw.pick([{}, { settings: high }]),
        fallback,
      };
      const run = {
        targetKey: draw.pick([undefined, null, "", "run-target"]),
        effectiveModelId: draw.pick([undefined, "", "run-model"]),
      };
      const iteration = {
        targetKey: draw.pick([undefined, null, "", "own-target"]),
        testCaseSnapshot: draw.pick([
          undefined,
          null,
          { model },
          { model: "older", selection: chosen },
          { model, selection: { ...chosen, modelId: "" } },
          { model: "" },
        ]),
      };
      draw.note(JSON.stringify({ run, iteration }));

      const first = (...names: Array<string | null | undefined>) =>
        names.find((name) => name);
      const snapshot = iteration.testCaseSnapshot;
      const selection =
        snapshot && "selection" in snapshot && snapshot.selection;
      const made =
        selection && selection.modelId ? comparisonKey(selection) : "";
      const ofRun = first(run.targetKey, run.effectiveModelId);
      const own = first(iteration.targetKey, made, snapshot?.model);
      if (runTargetKey(run) !== ofRun) return "wrong run target";
      if (iterationTargetKey(iteration) !== own) return "wrong own target";
      // A run with one model names the target of everything in it.
      const together = run.effectiveModelId ? ofRun : own;
      if (runIterationTargetKey(run, iteration) !== together)
        return "the iteration is in another column";
      const key = iterationSelectionKey(iteration);
      const settings = iteration.targetKey
        ? undefined
        : made.split("\u0000")[1];
      if (key !== settings) return "wrong settings key";
    },
    { everyCase: true, maxCases: 576 },
  );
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
