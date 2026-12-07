/**
 * Claude web's picker rows: claude.ai's own models, offered only on a Claude
 * web client and saved as `account` selections that carry an effort.
 * Evidence: unit.
 */
import { describe, expect, it } from "vitest";
import type { ModelDefinition } from "@/shared/types";
import { CLAUDE_WEB_ORG_KEYS_REASON } from "@/shared/claude-web-models";
import {
  isOrgKeysDisallowedRow,
  withSavedSelectionLocks,
} from "@/components/chat-v2/shared/available-models";
import {
  modelRowKey,
  modelSelectionFromDefinition,
} from "@/components/chat-v2/shared/model-selection";
import { claudeWebModelRows, withClaudeWebRows } from "../claude-web-models";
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

  it("stay listed but refused, with the reason, while the organization requires its own keys", () => {
    const policy = { requireOrgKeys: true };
    const rows = harnessPickerModels(claudeWebModelRows(), { harnessId: "claude-web" }, policy);
    expect(rows).toHaveLength(4);
    for (const row of rows) {
      expect(row).toMatchObject({ disabled: true, disabledReason: CLAUDE_WEB_ORG_KEYS_REASON });
    }
    const opus = claudeWebModelRows()[1] ?? API_ROW;
    expect(harnessRowRefusalReason(opus, { harnessId: "claude-web" }, "chat", policy)).toBe(
      CLAUDE_WEB_ORG_KEYS_REASON,
    );
    expect(
      harnessPickerModels(claudeWebModelRows(), { harnessId: "claude-web" }, { requireOrgKeys: false })
        .some((row) => row.disabled),
    ).toBe(false);
  });

  it("resolve a saved choice to claude.ai's row, not the key policy's placeholder for it", () => {
    const saved = ["claude-web/opus-5.5", "openai/gpt-5"];
    const base = withSavedSelectionLocks([API_ROW], saved, () => []);
    const models = withClaudeWebRows(base, claudeWebModelRows(saved));
    const opus = models.find((row) => row.id === "claude-web/opus-5.5");
    expect(opus).toMatchObject({ name: "Opus 5.5" });
    expect(isOrgKeysDisallowedRow(opus)).toBe(false);
    expect(models.filter((row) => row.id === "claude-web/opus-5.5")).toHaveLength(1);
    // A saved id no account row supplies keeps its placeholder.
    expect(isOrgKeysDisallowedRow(models.find((row) => row.id === "openai/gpt-5"))).toBe(true);
  });
});
