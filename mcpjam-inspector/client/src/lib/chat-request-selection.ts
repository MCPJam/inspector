import { isRuntimeAccountModel } from "@/shared/model-provider";
import { isClaudeWebModelId } from "@/shared/claude-web-models";
import {
  isLegacySelection,
  validateModelSelection,
  type ModelReasoningEffort,
  type RequestedModelSelection,
} from "@mcpjam/sdk/browser";
import type { ModelDefinition } from "@/shared/types";
import type { OrgVisibleConfig } from "@/components/chat-v2/shared/model-helpers";
import { compareSelectionForRow, resolveCompareSelectionRow } from "./compare-cards";
import { withReasoningEffort } from "./reasoning-effort-selection";

type ChatRequestSelection =
  | { kind: "picked"; selection: RequestedModelSelection }
  | { kind: "inherit" }
  | { kind: "blocked"; reason: string };

/** Resolve request intent without replacing a saved connection or fallback. */
export function chatRequestSelection(args: {
  intent: "picked" | "inherit";
  selection?: RequestedModelSelection | null;
  model: ModelDefinition;
  orgConfig?: OrgVisibleConfig;
  allowLocal: boolean;
  harnessId?: string | null;
  /** Undefined preserves saved settings; null explicitly clears effort. */
  effort?: ModelReasoningEffort | null;
  temperature?: number;
  effortLevels?: readonly ModelReasoningEffort[];
}): ChatRequestSelection {
  if (args.intent === "inherit") return { kind: "inherit" };
  // Only the compatibility/new-pick boundary may derive from a row. A Claude
  // web client saved before its model was a structured choice names a
  // claude.ai model by bare id, which hosted refuses as a local key; its row's
  // own selection is the claude.ai account the server runs it on.
  const saved = args.selection && isLegacySelection(args.selection) &&
    isClaudeWebModelId(args.selection.modelId) ? null : args.selection;
  const candidate = saved ?? compareSelectionForRow(args.model, args.orgConfig);
  const blocked = (reason: string): ChatRequestSelection => ({ kind: "blocked", reason });
  if (!candidate) return blocked("Choose an available model before sending.");
  let selection: RequestedModelSelection;
  if (isLegacySelection(candidate)) {
    selection = candidate;
  } else {
    const validated = validateModelSelection(candidate);
    if (!validated.ok) return blocked("The saved model choice is invalid. Choose a model again.");
    selection = validated.selection;
  }
  const accountModel = args.harnessId === "cursor" && selection.source === "legacy" && isRuntimeAccountModel(selection.modelId);
  if (!args.allowLocal && !accountModel && (selection.source === "local" || selection.source === "legacy")) {
    return blocked("Choose a model available in this workspace before sending.");
  }
  const row = resolveCompareSelectionRow(selection, [args.model], args.orgConfig);
  const rowSelection = row && compareSelectionForRow(row, args.orgConfig);
  if (!row || row.disabled || (selection.source !== "legacy" &&
      selection.nativeModelId && rowSelection?.source !== "legacy" &&
      selection.nativeModelId !== (rowSelection?.nativeModelId ?? rowSelection?.modelId))) {
    return blocked("The saved model or connection is unavailable. Choose a model again.");
  }
  const picked = selection.source !== "legacy" && args.effort !== undefined
      ? withReasoningEffort(selection, args.effort ?? undefined)
      : selection;
  if (picked.source === "legacy") return { kind: "picked", selection: picked };
  const effort = picked.settings?.reasoningEffort;
  if (effort && args.effortLevels && !args.effortLevels.includes(effort)) {
    return blocked("The saved reasoning effort is unavailable for this model. Choose a supported effort or another model.");
  }
  return { kind: "picked", selection: args.temperature !== undefined && !effort
    ? { ...picked, settings: { ...picked.settings, temperature: args.temperature } }
    : picked };
}
