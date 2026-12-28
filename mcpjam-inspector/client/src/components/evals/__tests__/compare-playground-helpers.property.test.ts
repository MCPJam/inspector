import { isDeepStrictEqual } from "node:util";
import { checkProperty, type Draw } from "@mcpjam/testing/property";
import type { ModelSelection } from "@mcpjam/sdk/browser";
import { describe, expect, it } from "vitest";
import {
  buildCompareRunRecord,
  buildHistoricalCompareRunRecords,
  caseModelEntriesForCompareValues,
  caseModelEntriesUnchanged,
  defaultCaseEntryValue,
  quickRunKey,
  quickRunModelValue,
  resolveInitialCompareModelValues,
} from "../compare-playground-helpers";
import type { CompareRunRecord, EvalIteration } from "../types";

const MODELS = ["openai/a", "openai/b", "anthropic/claude/c"];

/** One saved run: `at` is its age, and a run has at most one group. */
function savedRun(
  draw: Draw,
  at: number,
): Pick<EvalIteration, "_id"> & { value: string; group: string } {
  return {
    _id: `run-${at}`,
    value: draw.pick(MODELS),
    group: draw.pick(["quick-1", "quick-2", "", "suite-1", "suite-2"]),
  };
}

function iterationOf(
  run: ReturnType<typeof savedRun>,
  at: number,
): EvalIteration {
  const [provider, ...model] = run.value.split("/");
  return {
    _id: run._id,
    createdBy: "user",
    // The start time decides, so the other two run backwards.
    createdAt: 100 - at,
    updatedAt: 200 - at,
    startedAt: at,
    iterationNumber: 1,
    status: "completed",
    result: "passed",
    resultSource: "reported",
    actualToolCalls: [],
    tokensUsed: 1,
    testCaseSnapshot: {
      title: "Case",
      query: "ask",
      provider: provider!,
      model: model.join("/"),
      expectedToolCalls: [],
    },
    ...(run.group.startsWith("suite") ? { suiteRunId: run.group } : {}),
    ...(run.group.startsWith("quick")
      ? { metadata: { compareRunId: run.group } }
      : {}),
  };
}

it("fills each model's column with its newest run from one group", async () => {
  const report = await checkProperty(
    (draw) => {
      const runs = Array.from({ length: draw.choice(7) }, (_, index) =>
        savedRun(draw, index + 1),
      );
      const iterations = runs.map((run, index) => iterationOf(run, index + 1));
      const selected = MODELS.filter(() => draw.pick([true, false]));
      const picked = draw.pick([null, ...iterations]);
      // The list holds only recent runs, and an older one can be picked.
      const recent =
        picked && draw.choice(3) === 3
          ? iterations.filter((iteration) => iteration !== picked)
          : iterations;
      // A column whose run is under way, or was stopped, is not filled.
      const liveStatus = draw.pick([
        undefined,
        "cancelled",
        "running",
      ] as const);
      const live: CompareRunRecord | undefined = liveStatus && {
        ...buildCompareRunRecord({
          modelValue: MODELS[0]!,
          modelLabel: "A",
          iteration: null,
        }),
        status: liveStatus,
      };
      draw.note(JSON.stringify({ runs, selected, picked: picked?._id }));
      const build = (
        list: EvalIteration[],
        existingRecords: Record<string, CompareRunRecord> = live
          ? { [MODELS[0]!]: live }
          : {},
      ) =>
        buildHistoricalCompareRunRecords({
          selectedModelValues: selected,
          modelLabelByValue: {},
          iterations: list,
          preferredIteration: picked,
          existingRecords,
        });
      const records = build(recent);
      // The editor builds these in an effect that stores the result.
      if (build(recent, records) !== records) return "never settles";
      if (!isDeepStrictEqual(build([...recent].reverse()), records)) {
        return "the order runs arrive in matters";
      }
      if (selected.length === 0) return;
      if (Object.keys(records).some((key) => !selected.includes(key))) {
        return "a column for a model that is not selected";
      }

      const isRecent = (run: { _id: string }) =>
        recent.some((iteration) => iteration._id === run._id);
      const newestFirst = runs.filter(isRecent).reverse();
      const quick = newestFirst.filter((run) => !run.group.startsWith("suite"));
      const pickedRun = runs.find((run) => run._id === picked?._id);
      const latestGroup = quick.find((run) => run.group)?.group;
      const group = newestFirst.filter(
        (run) => run.group && run.group === pickedRun?.group,
      );
      const shown = group.length
        ? group
        : pickedRun
          ? [pickedRun, ...quick]
          : latestGroup
            ? quick.filter((run) => run.group === latestGroup)
            : quick.length > 0
              ? quick
              : newestFirst;
      for (const model of selected) {
        const record = records[model];
        if (live && model === MODELS[0]) {
          if (record?.status !== liveStatus || record.iteration) {
            return `a ${liveStatus} run was replaced`;
          }
          draw.saw(liveStatus);
          continue;
        }
        const expected = shown.find((run) => run.value === model)?._id;
        if (record?.iteration?._id !== expected)
          return `wrong run for ${model}`;
      }
      if (pickedRun) draw.saw("picked from history");
      if (pickedRun && !isRecent(pickedRun)) draw.saw("picked an old run");
    },
    { runs: 5000, seed: 161 },
  );
  expect(report.saw.cancelled).toBeGreaterThan(500);
  expect(report.saw.running).toBeGreaterThan(500);
  expect(report.saw["picked from history"]).toBeGreaterThan(1000);
  expect(report.saw["picked an old run"]).toBeGreaterThan(500);
});

describe("columns that already show a run", () => {
  const run = (id: string, model: string, at: number, group: string) =>
    iterationOf({ _id: id, value: model, group }, at);
  const [A, B] = [MODELS[0]!, MODELS[1]!];
  const first = [run("a1", A, 1, "quick-1"), run("b1", B, 1, "quick-1")];
  const second = [run("a2", A, 2, "quick-2"), run("b2", B, 2, "quick-2")];
  const build = (
    selectedModelValues: string[],
    iterations: EvalIteration[],
    existingRecords: Record<string, CompareRunRecord> = {},
    preferredIteration: EvalIteration | null = null,
  ) =>
    buildHistoricalCompareRunRecords({
      selectedModelValues,
      modelLabelByValue: {},
      iterations,
      existingRecords,
      preferredIteration,
    });
  const shown = (records: Record<string, CompareRunRecord>) =>
    Object.values(records).map((record) => record.iteration?._id);

  it("all move to the group picked from history", () => {
    const both = [...first, ...second];
    const records = build([A, B], first);
    expect(shown(records)).toEqual(["a1", "b1"]);
    expect(shown(build([A, B], both, records, second[1]))).toEqual([
      "a2",
      "b2",
    ]);
  });

  // Known failures (PP-447): a column that shows a run is never filled again.
  it.fails("follow that run until it ends", () => {
    const live = {
      ...first[0]!,
      status: "running",
      result: "pending",
    } as const;
    const records = build([A], [live]);
    expect(build([A], [first[0]!], records)[A]?.status).toBe("completed");
  });

  it.fails("never sit beside a column from another group", () => {
    const records = build([A], first);
    const ids = shown(build([A, B], [...first, ...second], records));
    expect([
      ["a1", "b1"],
      ["a2", "b2"],
    ]).toContainEqual(ids);
  });
});

type Entry = { provider: string; model: string; selection?: ModelSelection };

/** One model saved on a case. */
function entryOf(value: string, reasoningEffort?: "low" | "high"): Entry {
  const [provider = "", ...rest] = value.split("/");
  const model = rest.join("/");
  if (!reasoningEffort) return { provider, model };
  const selection: ModelSelection = {
    modelId: model,
    source: "hosted",
    settings: { reasoningEffort },
    fallback: { provider: "none", model: "none" },
  };
  return { provider, model, selection };
}

const drawEntry = (draw: Draw) =>
  entryOf(draw.pick(MODELS), draw.pick([undefined, "low", "high"] as const));

it("saving the models already shown changes nothing", async () => {
  await checkProperty(
    (draw) => {
      const entries = draw
        .list(5, () => drawEntry(draw))
        // Entries of one model side by side; the known failure below is why.
        .sort(
          (a, b) =>
            MODELS.indexOf(defaultCaseEntryValue(a)) -
            MODELS.indexOf(defaultCaseEntryValue(b)),
        );
      const values = [...new Set(entries.map(defaultCaseEntryValue))];
      const saved = caseModelEntriesForCompareValues(values, entries, () => {
        throw new Error("built a model the case already has");
      });
      if (!isDeepStrictEqual(saved, entries)) return "other models were saved";
      if (!caseModelEntriesUnchanged(entries, structuredClone(entries))) {
        return "the same models count as a change";
      }
      const other = draw.list(5, () => drawEntry(draw));
      if (
        caseModelEntriesUnchanged(entries, other) !==
        caseModelEntriesUnchanged(other, entries)
      ) {
        return "a change one way only";
      }
      if (
        caseModelEntriesUnchanged(entries, other) !==
        isDeepStrictEqual(entries, other)
      ) {
        return "a change was missed";
      }
    },
    { runs: 3000, seed: 162 },
  );
});

describe("running a case", () => {
  /** What Run saves for a case opened and run with no edits. */
  const savedByRun = (models: Entry[], offered: Entry[]) =>
    caseModelEntriesForCompareValues(
      resolveInitialCompareModelValues({
        testCase: { models },
        modelOptions: offered.map((option) => ({
          value: defaultCaseEntryValue(option),
        })),
      }),
      models,
      () => {
        throw new Error("built a model the case already has");
      },
    );
  const [a, b, c, d] = ["a", "b", "c", "d"].map((id) =>
    entryOf(`openai/${id}`),
  );
  const all = [a!, b!, c!, d!];

  it("keeps up to three models as they were saved", () => {
    expect(savedByRun([c!, a!, b!], all)).toEqual([c, a, b]);
  });

  it("finds a saved model by the name the picker gives it", () => {
    const pickerName = ({ model }: Entry) => `org:${model}`;
    const build = () => entryOf("openai/built");
    expect(
      caseModelEntriesForCompareValues(["org:b"], all, build, pickerName),
    ).toEqual([b]);
  });

  // Known failures (PP-447): Run saves only the models shown as columns.
  it.fails("keeps a fourth model", () => {
    expect(savedByRun(all, all)).toEqual(all);
  });

  it.fails("keeps a model the picker no longer offers", () => {
    expect(savedByRun([a!, b!], [a!])).toEqual([a, b]);
  });

  it.fails("keeps the order of two entries of one model", () => {
    const models = [b!, a!, entryOf("openai/b", "low")];
    expect(savedByRun(models, all)).toEqual(models);
  });
});

it("each pick has its own key, which gives its model back", async () => {
  await checkProperty(
    (draw) => {
      const [a, b] = [drawEntry(draw), drawEntry(draw)];
      const keyOf = (entry: Entry) =>
        quickRunKey(defaultCaseEntryValue(entry), entry.selection);
      if (quickRunModelValue(keyOf(a)) !== defaultCaseEntryValue(a)) {
        return "the key lost its model";
      }
      if ((keyOf(a) === keyOf(b)) !== isDeepStrictEqual(a, b)) {
        return "two picks share a key";
      }
    },
    { runs: 1000, seed: 163 },
  );
});
