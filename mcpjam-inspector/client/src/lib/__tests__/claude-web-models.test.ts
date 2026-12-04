/**
 * Claude web's picker rows: claude.ai's own models, offered only on a Claude
 * web client and saved as `account` selections that carry an effort.
 * Evidence: unit.
 */
import { describe, expect, it } from "vitest";
import type { ModelDefinition } from "@/shared/types";
import {
  modelRowKey,
  modelSelectionFromDefinition,
} from "@/components/chat-v2/shared/model-selection";
import { claudeWebModelRows } from "../claude-web-models";
import {
  harnessChoiceRefusalReason,
  harnessPickerModels,
  harnessRowRefusalReason,
} from "../harness-model-locks";
import { reasoningEffortOptions } from "../reasoning-effort-options";
import { setEffortForRow, withReasoningEffort } from "../reasoning-effort-selection";

const API_ROW: ModelDefinition = {
  id: "anthropic/claude-sonnet-4.5",
  name: "Claude Sonnet 4.5",
  provider: "anthropic",
  hosted: true,
};

describe("Claude web model rows", () => {
  it("lists claude.ai's models, and keeps a saved default or retired choice visible", () => {
    const rows = claudeWebModelRows(["claude-web/default", "claude-web/opus-4"]);
    expect(rows.map((row) => row.name)).toEqual([
      "Fable 5.2",
      "Opus 5.5",
      "Sonnet 5.5",
      "Haiku 5.5",
      "Sonnet 5.5 (default)",
      "claude-web/opus-4",
    ]);
    expect(rows.find((row) => row.id === "claude-web/default")?.disabled).toBeUndefined();
    expect(rows.find((row) => row.id === "claude-web/opus-4")?.disabled).toBe(true);
  });

  it("are the only rows a Claude web client offers, and no other client offers them", () => {
    const models = [API_ROW, ...claudeWebModelRows()];
    expect(harnessPickerModels(models, { harnessId: "claude-web" }).map((row) => row.id)).toEqual([
      "claude-web/fable-5.2",
      "claude-web/opus-5.5",
      "claude-web/sonnet-5.5",
      "claude-web/haiku-5.5",
    ]);
    expect(harnessPickerModels(models, null)).toEqual([API_ROW]);
    const opus = claudeWebModelRows()[1]!;
    expect(harnessRowRefusalReason(opus, { harnessId: "codex" }, "chat")).toBe(
      "Choose a Claude web client to use this model.",
    );
    expect(harnessRowRefusalReason(opus, { harnessId: "claude-web" }, "evalTarget")).toBeUndefined();
    expect(harnessRowRefusalReason(API_ROW, { harnessId: "claude-web" }, "chat")).toBe(
      "Choose one of claude.ai's models for this client.",
    );
    expect(
      harnessChoiceRefusalReason({ modelId: "claude-web/opus-5.5" }, null, "chat"),
    ).toBe("Choose a Claude web client to use this model.");
  });

  it("save as an account selection that carries claude.ai's effort levels", () => {
    const opus = claudeWebModelRows()[1]!;
    const selection = modelSelectionFromDefinition(opus, undefined, "evalTarget");
    expect(selection).toEqual({
      modelId: "claude-web/opus-5.5",
      source: "account",
      fallback: { provider: "none", model: "none" },
    });
    expect(withReasoningEffort(selection!, "xhigh")).toMatchObject({
      source: "account",
      settings: { reasoningEffort: "xhigh" },
    });
    expect(
      setEffortForRow({ row: opus, selection: undefined, effort: "high", purpose: "evalTarget" }),
    ).toEqual({
      modelId: "claude-web/opus-5.5",
      selection: { ...selection, settings: { reasoningEffort: "high" } },
    });
    expect(modelRowKey(opus)).toBe("account:anthropic:claude-web/opus-5.5");
    expect(reasoningEffortOptions(opus, "direct", "claude-web")).toEqual([
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
  });
});
