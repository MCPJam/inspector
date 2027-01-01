import { checkProperty } from "@mcpjam/testing/property";
import {
  assertValidMatchOptions,
  evaluateToolCalls,
  resolveMatchOptions,
  type EvalMatchOptions,
} from "../src/matchers";

const show = (value: unknown) => JSON.stringify(value);

describe("match options", () => {
  const LAYERS: (EvalMatchOptions | undefined)[] = [
    undefined,
    {},
    { toolCallOrder: "strict" },
    { argumentMatching: "exact" },
    { maxExtraToolCalls: null },
    { maxExtraToolCalls: 0 },
    { maxExtraToolCalls: 3 },
    { allowExtraToolCalls: true },
    { allowExtraToolCalls: false },
    { maxExtraToolCalls: 2, allowExtraToolCalls: false },
    {
      toolCallOrder: "superset",
      argumentMatching: "ignore",
      maxExtraToolCalls: 1,
    },
  ];

  it("takes each setting from the last layer that sets it", async () => {
    const report = await checkProperty(
      (draw) => {
        const layers = [0, 1, 2].map(() => draw.pick(LAYERS));
        draw.note(show(layers));
        const got = resolveMatchOptions(layers[0], layers[1], layers[2]);
        const last = <T>(
          read: (layer: EvalMatchOptions) => T | undefined,
          otherwise: T,
        ) =>
          layers.reduce<T>((value, layer) => {
            const set = layer && read(layer);
            return set === undefined ? value : set;
          }, otherwise);
        const cap = last<number | "none">((layer) => {
          if (layer.maxExtraToolCalls !== undefined)
            return layer.maxExtraToolCalls ?? "none";
          if (layer.allowExtraToolCalls === undefined) return undefined;
          return layer.allowExtraToolCalls ? "none" : 0;
        }, "none");
        if (
          got.toolCallOrder !== last((layer) => layer.toolCallOrder, "ignore")
        )
          return "order";
        if (
          got.argumentMatching !==
          last((layer) => layer.argumentMatching, "partial")
        )
          return "arguments";
        if (got.maxExtraToolCalls !== (cap === "none" ? null : cap))
          return "extras";

        // The matcher reads one layer the same way as the merge does.
        const calls = [0, 1, 2, 3].map(() => ({
          toolName: "read",
          arguments: {},
        }));
        for (let count = 1; count <= calls.length; count++) {
          const { passed } = evaluateToolCalls(
            [],
            calls.slice(0, count),
            layers[0],
          );
          const { maxExtraToolCalls: limit } = resolveMatchOptions(layers[0]);
          if (passed !== (limit === null || count <= limit))
            return "the matcher and the merge agree on extras";
        }
      },
      { everyCase: true, maxCases: LAYERS.length ** 3 },
    );
    expect(report.cases).toBe(LAYERS.length ** 3);
  });

  it("refuses values the matcher cannot honor, and accepts the rest", () => {
    for (const bad of [
      { maxExtraToolCalls: -1 },
      { maxExtraToolCalls: 0.5 },
      { maxExtraToolCalls: Number.NaN },
      { maxExtraToolCalls: Number.POSITIVE_INFINITY },
      JSON.parse('{ "toolCallOrder": "sideways" }'),
      JSON.parse('{ "argumentMatching": "fuzzy" }'),
    ]) {
      expect(() => assertValidMatchOptions(bad), show(bad)).toThrow("Invalid");
      expect(() => resolveMatchOptions(undefined, bad), show(bad)).toThrow(
        "Invalid",
      );
    }
    for (const good of LAYERS) assertValidMatchOptions(good ?? {});
  });
});
