import { describe, expect, it } from "vitest";
import { comparisonKey, type ModelSelection } from "@mcpjam/sdk/browser";
import {
  modelEffortTargetKey,
  selectionFromTargetKey,
  targetKeyLabel,
  targetKeyLabels,
  targetKeySuffix,
} from "../eval-target-key";

const SONNET = "anthropic/claude-sonnet-5.5";
const hosted = (effort?: "low" | "high", modelId = SONNET): ModelSelection => ({
  modelId,
  source: "hosted",
  ...(effort ? { settings: { reasoningEffort: effort } } : {}),
  fallback: { provider: "none", model: "none" },
});
const LOW = comparisonKey(hosted("low"));
const HIGH = comparisonKey(hosted("high"));

describe("selectionFromTargetKey", () => {
  it("round-trips a non-default key back to its selection", () => {
    const selection = selectionFromTargetKey(HIGH);
    expect(selection).toEqual(hosted("high"));
    expect(comparisonKey(selection)).toBe(HIGH);
  });

  it("falls back to the bare reading on malformed JSON or a mismatched model", () => {
    expect(comparisonKey(selectionFromTargetKey(`${SONNET}\u0000{nope`))).toBe(
      SONNET,
    );
    const other = comparisonKey(hosted("high", "openai/gpt-5"));
    const spliced = `${SONNET}\u0000${other.split("\u0000")[1]}`;
    expect(comparisonKey(selectionFromTargetKey(spliced))).toBe(SONNET);
  });
});

describe("labels show only what differs", () => {
  it("two efforts of one model read Low / High", () => {
    const labels = targetKeyLabels([LOW, HIGH]);
    expect(labels.get(LOW)).toBe("claude-sonnet-5.5 · Low");
    expect(labels.get(HIGH)).toBe("claude-sonnet-5.5 · High");
  });

  it("a lone effort target still names its effort", () => {
    expect(targetKeyLabel(HIGH, [HIGH, "openai/gpt-5"])).toBe(
      "claude-sonnet-5.5 · High",
    );
    expect(targetKeySuffix(HIGH, [HIGH])).toBe(" · High");
  });

  it("a default run beside an effort run reads Default", () => {
    expect(targetKeyLabel(SONNET, [SONNET, HIGH])).toBe(
      "claude-sonnet-5.5 · Default",
    );
  });

  it("default keys alone are byte-identical to the model label", () => {
    const labels = targetKeyLabels([SONNET, "openai/gpt-5"], (id) => id);
    expect(labels.get(SONNET)).toBe(SONNET);
    expect(labels.get("openai/gpt-5")).toBe("openai/gpt-5");
  });

  it("names usage rows by model × effort", () => {
    expect(modelEffortTargetKey(SONNET, undefined)).toBe(SONNET);
    expect(modelEffortTargetKey(SONNET, "high")).toBe(HIGH);
    const weird = modelEffortTargetKey(SONNET, "turbo");
    expect(targetKeyLabel(weird, [weird, SONNET])).toBe(
      "claude-sonnet-5.5 · turbo",
    );
  });
});
