import { appToolsEnabled } from "@/shared/app-resource-capability";
import { hostSupportsWidgetRendering } from "@/lib/host-capabilities";
import { UnloadedToolCallsField } from "./UnloadedToolCallsField";
import { ToolResultEvidence } from "../../comparison/ToolResultEvidence";
import { ToolResultStructuredContentField } from "./ToolResultStructuredContentField";
import { effectiveHarnessId } from "@/shared/harness-descriptors";
import { useMemo, useState, type ReactNode } from "react";
import { Info } from "lucide-react";
import { Slider } from "@mcpjam/design-system/slider";
import { Switch } from "@mcpjam/design-system/switch";
import { Textarea } from "@mcpjam/design-system/textarea";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@mcpjam/design-system/toggle-group";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@mcpjam/design-system/tooltip";
import {
  DEFAULT_TEMPERATURE_V2,
  getMcpToolResultImageRenderPlacement,
  isMcpDirectContentImageVisible,
  isMcpDirectContentImageRendered,
  isMcpEmbeddedResourceBlobImageVisible,
  isMcpEmbeddedResourceBlobImageRendered,
  isMcpLinkedResourceBlobImageVisible,
  isMcpLinkedResourceBlobImageRendered,
  setMcpDirectContentImageVisible,
  setMcpDirectContentImageRendered,
  setMcpEmbeddedResourceBlobImageVisible,
  setMcpEmbeddedResourceBlobImageRendered,
  setMcpLinkedResourceBlobImageVisible,
  setMcpLinkedResourceBlobImageRendered,
  setMcpToolResultImageRenderPlacement,
  type HostConfigInputV2,
} from "@/lib/client-config-v2";
import { HOST_MODEL_SELECTION_PURPOSE } from "@/lib/host-model-selection";
import { hostConfigField } from "@/lib/host-config-field-schema";
import {
  ENFORCED_CONTROL,
  harnessControlState,
} from "@/lib/harness-capabilities";
import { useHarnessCapabilities } from "@/hooks/useHarnessCapabilities";
import type { ModelDefinition } from "@/shared/types";
import { ModelSelector } from "@/components/chat-v2/chat-input/model-selector";
import {
  orgKeysDisallowedRow,
  savedModelRow,
} from "@/components/chat-v2/shared/available-models";
import { useAvailableModels } from "@/hooks/use-available-models";
import { isVendorAccountModel } from "@/shared/model-provider";
import { harnessPickerModels } from "@/lib/harness-model-locks";
import { orgKeysSavableRows } from "@/lib/org-keys-model-target";
import {
  FieldRow,
  FocusBlock,
  TRI_SELECTOR_ACTIVE_CLASSES,
} from "./primitives";
import { fieldsWithIssues } from "./useHostDraftValidation";
import type { HostAttentionIssue } from "../types";
import { findModelForStoredChoice } from "@/components/chat-v2/shared/model-selection";
import { SelectionEffortControl } from "@/components/effort/selection-effort-control";
import {
  carryEffortToModel,
  selectionReasoningEffort,
} from "@/lib/reasoning-effort-selection";
import { reasoningEffortLabel } from "@/components/effort/effort-control";
import {
  reasoningEffortOptions,
  reasoningEffortRouteForRow,
} from "@/lib/reasoning-effort-options";

// Tri-state UI ↔ persisted value. The backend treats `undefined` as
// "auto" (orchestrator may still enable progressive mode above the
// catalog/context thresholds), so collapsing it to a two-state Switch
// would let the user see the toggle "off" while progressive discovery
// actually fires. The three buttons map 1:1 to the three persisted
// states; "Auto" preserves `undefined` so the backend dedupe hash
// stays distinct from an explicit on/off override.
type ProgressiveTriState = "auto" | "on" | "off";

function progressiveValueToTri(
  value: boolean | undefined,
): ProgressiveTriState {
  if (value === true) return "on";
  if (value === false) return "off";
  return "auto";
}
function triToProgressiveValue(
  value: ProgressiveTriState,
): boolean | undefined {
  if (value === "on") return true;
  if (value === "off") return false;
  return undefined;
}

function InfoHoverLabel({
  label,
  tooltip,
  aboutLabel,
}: {
  label: ReactNode;
  tooltip?: ReactNode;
  aboutLabel?: string;
}) {
  if (!tooltip) return <>{label}</>;

  return (
    <span className="inline-flex items-center gap-1.5">
      {label}
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            aria-label={`About ${aboutLabel ?? String(label)}`}
            className="inline-flex h-3.5 w-3.5 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            <Info className="h-3 w-3" />
          </button>
        </TooltipTrigger>
        <TooltipContent
          variant="muted"
          side="top"
          sideOffset={4}
          className="max-w-[260px] leading-snug"
        >
          {tooltip}
        </TooltipContent>
      </Tooltip>
    </span>
  );
}

function ImagePolicyRow({
  sourceLabel,
  sourceDescription,
  sourceTooltip,
  modelLabel,
  renderLabel,
  modelChecked,
  renderChecked,
  onModelChange,
  onRenderChange,
  disabled,
  renderDisabled,
}: {
  sourceLabel: string;
  sourceDescription: ReactNode;
  sourceTooltip: ReactNode;
  modelLabel: string;
  renderLabel: string;
  modelChecked: boolean;
  renderChecked: boolean;
  onModelChange: (checked: boolean) => void;
  onRenderChange: (checked: boolean) => void;
  disabled: boolean;
  renderDisabled: boolean;
}) {
  return (
    <>
      <div className="min-w-0 py-1.5">
        <div className="text-[12px] font-medium">
          <InfoHoverLabel label={sourceLabel} tooltip={sourceTooltip} />
        </div>
        <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">
          {sourceDescription}
        </p>
      </div>
      <div className="flex justify-end py-1.5">
        <Switch
          checked={modelChecked}
          onCheckedChange={onModelChange}
          aria-label={modelLabel}
          disabled={disabled}
        />
      </div>
      <div className="flex justify-end py-1.5">
        <Switch
          checked={modelChecked && renderChecked}
          onCheckedChange={onRenderChange}
          aria-label={renderLabel}
          disabled={disabled || renderDisabled || !modelChecked}
        />
      </div>
    </>
  );
}

interface BehaviorTabProps {
  draft: HostConfigInputV2;
  onDraftChange: (
    updater: (prev: HostConfigInputV2) => HostConfigInputV2,
  ) => void;
  attention: ReadonlyArray<HostAttentionIssue>;
  /**
   * When true, all controls render disabled. Used by the attachment
   * editor when surfacing the client's profile in a context where the
   * user shouldn't be editing it inline (edits flow through the owning
   * Client surface instead).
   */
  readOnly?: boolean;
}

export function BehaviorTab({
  draft,
  onDraftChange,
  attention,
  readOnly = false,
}: BehaviorTabProps) {
  const issues = fieldsWithIssues(attention, "behavior");
  const selectedHarness = effectiveHarnessId(draft);

  // Same model source as the Playground picker (org providers in hosted
  // mode, local keys otherwise) so org-only providers like Bedrock and
  // OpenRouter are selectable here too.
  const {
    availableModels: catalogModels,
    modelSelectionsSupported,
    requireOrgKeys,
    onManageOrgProviders,
    onAddProvider,
  } = useAvailableModels({
    harnessTargets: selectedHarness ? [{ harnessId: selectedHarness }] : [],
    savedModelIds: [draft.modelId],
  });
  // A harness client lists only what its runtime can run — the same filter as
  // the Playground picker, so a Codex client cannot be saved on a Claude model.
  // Under the organization's key policy that is only organization models on
  // connections that serve the harness's API, saved with their selection.
  const availableModels = useMemo(
    () =>
      orgKeysSavableRows(
        harnessPickerModels(
          catalogModels,
          selectedHarness ? { harnessId: selectedHarness } : null,
          { requireOrgKeys },
        ),
        requireOrgKeys,
        HOST_MODEL_SELECTION_PURPOSE,
      ),
    [catalogModels, selectedHarness, requireOrgKeys],
  );
  const modelHarnessScope = useMemo(
    () => ({
      targets: [selectedHarness ? { harnessId: selectedHarness } : null],
      purpose: "chat" as const,
    }),
    [selectedHarness],
  );
  // Under the policy a pick must save an organization selection, which a
  // deployment without stored selections cannot keep.
  const modelPickBlocked = requireOrgKeys && !modelSelectionsSupported;
  // The row a saved selection names (under the policy, only that exact row).
  const resolvedModelRow = useMemo(
    () =>
      findModelForStoredChoice(
        { modelId: draft.modelId, selection: draft.modelSelection },
        availableModels,
        undefined,
        { exactSelection: requireOrgKeys },
      ),
    [availableModels, draft.modelId, draft.modelSelection, requireOrgKeys],
  );
  const currentModel = useMemo<ModelDefinition>(() => {
    const match = resolvedModelRow;
    if (match) return match;
    // A saved model the organization's AI key policy no longer allows: the
    // trigger warns, by its catalog name, and the menu offers org models.
    if (
      requireOrgKeys &&
      draft.modelId &&
      !isVendorAccountModel(draft.modelId)
    ) {
      return orgKeysDisallowedRow(savedModelRow(draft.modelId));
    }
    // Stale or org-revoked id (or an empty/still-loading draft): keep the
    // raw id visible in the trigger instead of silently coercing to an
    // available model. Empty provider → ProviderLogo renders no icon.
    return {
      id: draft.modelId,
      name: draft.modelId || "Select model",
      provider: "" as ModelDefinition["provider"],
    };
  }, [resolvedModelRow, draft.modelId, requireOrgKeys]);

  const update = (patch: Partial<HostConfigInputV2>) =>
    onDraftChange((prev) => ({ ...prev, ...patch }));

  // Labels and descriptions are sourced from the shared field schema so
  // the focus tab and the cross-host comparison matrix stay in sync.
  // Changing a label here would otherwise drift; lookups throw on a typo
  // so renames fail loudly at the first render.
  const fModel = hostConfigField("modelId");
  const fTemp = hostConfigField("temperature");
  const fApproval = hostConfigField("requireToolApproval");
  const fVisibility = hostConfigField("respectToolVisibility");
  const fWidgetVisibility = hostConfigField("blockModelOnlyCalls");
  const widgetCallsEnabled =
    hostSupportsWidgetRendering(draft.clientCapabilities, {
      hostStyle: draft.hostStyle,
    }) && appToolsEnabled(draft);
  const fDirectImages = hostConfigField(
    "modelVisibleMcpToolResults.directContent.image",
  );
  const fEmbeddedImages = hostConfigField(
    "modelVisibleMcpToolResults.embeddedResources.blob.image",
  );
  const fLinkedImages = hostConfigField(
    "modelVisibleMcpToolResults.linkedResources.blob.image",
  );
  const fRenderImages = hostConfigField("mcpToolResultImageRendering");
  const fRenderDirectImages = hostConfigField(
    "mcpToolResultImageRendering.directContent.image",
  );
  const fRenderEmbeddedImages = hostConfigField(
    "mcpToolResultImageRendering.embeddedResources.blob.image",
  );
  const fRenderLinkedImages = hostConfigField(
    "mcpToolResultImageRendering.linkedResources.blob.image",
  );
  const fProgressive = hostConfigField("progressiveToolDiscovery");
  const fSystemPrompt = hostConfigField("systemPrompt");
  const imageRenderPlacement = getMcpToolResultImageRenderPlacement(
    draft.mcpToolResultImageRendering,
  );
  const imageRenderSourcesDisabled =
    readOnly || imageRenderPlacement === "none";

  // A real harness (e.g. Claude Code) runs its own loop, so some knobs don't
  // cross into its runtime until the MCP proxy mediates them — and a few never
  // can. Gray those out per-control (the system prompt always applies, so it
  // stays enabled) with an honest note, instead of letting the control look
  // live while doing nothing. Un-graying is a one-line change in
  // `harness-capabilities.ts` as each proxy phase lands.
  //
  // The MODEL is gated too, for one harness: Cursor authenticates with the
  // customer's own Cursor account and that account picks the model, so a
  // selection would persist onto the host and reach nothing.
  const modelState = harnessControlState(draft.agentLoop ?? draft.harness, "modelId");
  const tempState = harnessControlState(draft.agentLoop ?? draft.harness, "temperature");
  const effortState = harnessControlState(draft.agentLoop ?? draft.harness, "reasoningEffort");
  // The row shows only when there is something to pick or a saved value to
  // see or clear (a harness that refuses efforts still shows, and lets the
  // user clear, one that was saved before).
  const savedEffort = selectionReasoningEffort(draft.modelSelection);
  const hasEffortRow =
    savedEffort !== undefined ||
    (resolvedModelRow !== undefined &&
      reasoningEffortOptions(
        resolvedModelRow,
        reasoningEffortRouteForRow(resolvedModelRow),
        draft.agentLoop ?? draft.harness,
      ).length > 0);
  const [effortNotice, setEffortNotice] = useState<string | null>(null);
  /*
   * Tool approval is the one control whose answer is NOT a property of the
   * harness name.
   *
   * Codex has two transports and only the app-server one can pause, so whether
   * this switch should be available depends on what the deployment enabled —
   * something a static map cannot know. The server is asked, and its answer
   * wins when it arrives; the static map stays the fallback for a slow or
   * unreachable endpoint, which keeps the pre-existing behaviour rather than
   * guessing in either direction.
   *
   * The direction of the override matters: `enforced` may only be turned ON by
   * a server that says the runtime really can pause. A server answer never
   * takes a control away that the static map allowed.
   */
  const { capabilities: harnessCapabilities } = useHarnessCapabilities(
    draft.agentLoop ?? draft.harness ?? null,
  );
  const staticApprovalState = harnessControlState(
    draft.agentLoop ?? draft.harness,
    "requireToolApproval",
  );
  const approvalState =
    !staticApprovalState.enforced &&
    harnessCapabilities?.supportsNativeToolApproval === true
      ? ENFORCED_CONTROL
      : staticApprovalState;
  const visibilityState = harnessControlState(
    draft.agentLoop ?? draft.harness,
    "respectToolVisibility",
  );
  const progressiveState = harnessControlState(
    draft.agentLoop ?? draft.harness,
    "progressiveToolDiscovery",
  );
  const progressiveTriValue = progressiveState.enforced
    ? progressiveValueToTri(draft.progressiveToolDiscovery)
    : "off";

  return (
    <div className="flex flex-col gap-4">
      <FocusBlock title="Agent tooling">
        <FieldRow
          label={fModel.label}
          description={
            modelState.enforced
              ? fModel.description
              : `${fModel.description} ${modelState.note}`
          }
          control={
            <div
              className={
                issues.has("modelId")
                  ? "rounded-full ring-1 ring-amber-500"
                  : undefined
              }
            >
              <ModelSelector
                currentModel={currentModel}
                availableModels={availableModels}
                harnessScope={modelHarnessScope}
                requireOrgKeys={requireOrgKeys}
                onManageOrgProviders={onManageOrgProviders}
                onAddProvider={onAddProvider}
                onModelChange={(model) => {
                  if (modelPickBlocked) return;
                  // Always written with the id: a selection left over from
                  // the previous model would disagree with it. Only where the
                  // deployment stores selections; else the legacy id alone,
                  // which every deployment accepts. A saved effort follows
                  // the pick only when the new model supports it.
                  const carried = carryEffortToModel({
                    row: model,
                    previousEffort: selectionReasoningEffort(
                      draft.modelSelection,
                    ),
                    purpose: HOST_MODEL_SELECTION_PURPOSE,
                    selectionsSupported: modelSelectionsSupported,
                    harness: draft.harness,
                  });
                  setEffortNotice(
                    carried.dropped
                      ? `${reasoningEffortLabel(carried.dropped)} effort was cleared: ${model.name} doesn't support it.`
                      : carried.kept
                        ? `Kept ${reasoningEffortLabel(carried.kept)} effort.`
                        : null,
                  );
                  update({
                    modelId: carried.modelId,
                    modelSelection: carried.selection,
                  });
                }}
                disabled={readOnly || !modelState.enforced || modelPickBlocked}
                align="end"
                analyticsLocation="client_builder"
                workload="host"
              />
            </div>
          }
        />

        {hasEffortRow ? (
          <FieldRow
            label="Reasoning effort"
            description={
              effortNotice ?? "How hard the model thinks before answering."
            }
            control={
              <SelectionEffortControl
                variant="buttons"
                row={resolvedModelRow}
                selection={draft.modelSelection}
                purpose={HOST_MODEL_SELECTION_PURPOSE}
                selectionsSupported={modelSelectionsSupported}
                harness={draft.harness}
                bareIds="canonicalize"
                disabled={readOnly}
                disabledReason="This host is read-only."
                onChange={(write) => {
                  setEffortNotice(null);
                  update({
                    modelId: write.modelId,
                    modelSelection: write.selection,
                  });
                }}
              />
            }
          />
        ) : null}
        {savedEffort && !effortState.enforced ? (
          <p className="text-[11px] text-muted-foreground">
            {effortState.note}
          </p>
        ) : null}

        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between">
            <span className="text-[12px] font-medium">{fTemp.label}</span>
            <span className="font-mono text-[11px] text-muted-foreground">
              {draft.temperature.toFixed(2)}
            </span>
          </div>
          <Slider
            value={[draft.temperature]}
            min={0}
            max={1}
            step={0.05}
            onValueChange={(values) =>
              update({
                temperature: values[0] ?? DEFAULT_TEMPERATURE_V2,
              })
            }
            aria-label={fTemp.label}
            disabled={readOnly || !tempState.enforced}
          />
          {!tempState.enforced ? (
            <p className="text-[11px] text-muted-foreground">
              {tempState.note}
            </p>
          ) : null}
        </div>

        <FieldRow
          label={fApproval.label}
          description={
            approvalState.enforced
              ? fApproval.description
              : `${fApproval.description} ${approvalState.note}`
          }
          control={
            <Switch
              checked={draft.requireToolApproval}
              onCheckedChange={(checked) =>
                update({ requireToolApproval: checked })
              }
              aria-label={fApproval.label}
              disabled={readOnly || !approvalState.enforced}
            />
          }
        />

        <FieldRow
          label={fVisibility.label}
          description={
            visibilityState.enforced
              ? fVisibility.description
              : `${fVisibility.description} ${visibilityState.note}`
          }
          control={
            <Switch
              checked={draft.respectToolVisibility}
              onCheckedChange={(checked) =>
                update({ respectToolVisibility: checked })
              }
              aria-label={fVisibility.label}
              disabled={readOnly || !visibilityState.enforced}
            />
          }
        />

        <FieldRow
          label={fWidgetVisibility.label}
          description={
            widgetCallsEnabled
              ? fWidgetVisibility.description
              : "Enable MCP Apps and server tools to allow widget tool calls."
          }
          control={
            <Switch
              checked={draft.mcpProfile?.apps?.blockModelOnlyCalls ?? true}
              onCheckedChange={(checked) =>
                onDraftChange((prev) => ({
                  ...prev,
                  mcpProfile: {
                    profileVersion: 1,
                    ...prev.mcpProfile,
                    apps: {
                      ...prev.mcpProfile?.apps,
                      blockModelOnlyCalls: checked,
                    },
                  },
                }))
              }
              aria-label={fWidgetVisibility.label}
              disabled={readOnly || !widgetCallsEnabled}
            />
          }
        />

        <FieldRow
          label={
            <span className="inline-flex items-center gap-1.5">
              {fProgressive.label}
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    aria-label="About progressive tool discovery"
                    className="inline-flex h-3.5 w-3.5 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  >
                    <Info className="h-3 w-3" />
                  </button>
                </TooltipTrigger>
                <TooltipContent
                  variant="muted"
                  side="top"
                  sideOffset={4}
                  className="max-w-[260px] leading-snug"
                >
                  Auto lets the chat orchestrator hide the catalog behind{" "}
                  <code>search_mcp_tools</code> / <code>load_mcp_tools</code>{" "}
                  once the host crosses ~30 tools, 10k tool tokens, or 3% of the
                  model's context window. On forces it always, Off never.
                </TooltipContent>
              </Tooltip>
            </span>
          }
          description={
            progressiveState.enforced ? undefined : progressiveState.note
          }
          /**
           * 3-state, not 2-state: the backend reads `undefined` as
           * "auto" and may enable progressive discovery above catalog/
           * context thresholds even with no user opt-in. A Switch would
           * hide that, so "Auto" makes the auto-policy state explicit.
           */
          control={
            <ToggleGroup
              type="single"
              size="sm"
              variant="outline"
              value={progressiveTriValue}
              onValueChange={(value) => {
                // Radix calls onValueChange("") when the user
                // re-clicks the active item. Treat that as no-op so
                // there's always exactly one selected state.
                if (!value) return;
                update({
                  progressiveToolDiscovery: triToProgressiveValue(
                    value as ProgressiveTriState,
                  ),
                });
              }}
              aria-label="Progressive MCP tool discovery"
              disabled={readOnly || !progressiveState.enforced}
            >
              <ToggleGroupItem
                value="auto"
                aria-label="Auto (default)"
                className={`h-7 px-2 text-xs ${TRI_SELECTOR_ACTIVE_CLASSES}`}
              >
                Auto
              </ToggleGroupItem>
              <ToggleGroupItem
                value="on"
                aria-label="On"
                className={`h-7 px-2 text-xs ${TRI_SELECTOR_ACTIVE_CLASSES}`}
              >
                On
              </ToggleGroupItem>
              <ToggleGroupItem
                value="off"
                aria-label="Off"
                className={`h-7 px-2 text-xs ${TRI_SELECTOR_ACTIVE_CLASSES}`}
              >
                Off
              </ToggleGroupItem>
            </ToggleGroup>
          }
        />

        {progressiveState.enforced && (
          <UnloadedToolCallsField
            value={draft.runUnloadedToolCalls ?? true}
            disabled={readOnly || progressiveTriValue === "off"}
            discoveryOff={progressiveTriValue === "off"}
            onChange={(value) => update({ runUnloadedToolCalls: value })}
          />
        )}

        <details className="border-t border-border/60 pt-2.5">
          <summary className="cursor-pointer text-xs font-medium">Model visibility and output limits</summary>
          <p className="my-2 text-xs text-muted-foreground">
            Reference measurements for the client style. Custom settings can change what reaches the model.
          </p>
          <ToolResultEvidence clients={[{ id: draft.hostStyle, name: draft.hostStyle }]} />
        </details>
        {/* Harness runs drop this rule and let the real CLI apply its own. */}
        {selectedHarness ? null : (
          <ToolResultStructuredContentField
            policy={draft.modelVisibleMcpToolResults}
            disabled={readOnly}
            onChange={(next) => update({ modelVisibleMcpToolResults: next })}
          />
        )}

        <div className="space-y-2.5 border-t border-border/60 pt-2.5">
          <div className="min-w-0">
            <div className="text-[12px] font-medium">
              <InfoHoverLabel
                label="MCP tool-result images"
                tooltip="Controls which MCP tool-returned image shapes the model can see and which ones the UI renders."
              />
            </div>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              Configure model visibility and UI rendering by MCP result shape.
            </p>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="min-w-0">
              <div className="text-[12px] font-medium">
                <InfoHoverLabel
                  label="UI placement"
                  aboutLabel={fRenderImages.label}
                  tooltip="Controls where enabled MCP tool-returned image previews appear in the UI."
                />
              </div>
              <p className="mt-0.5 text-[11px] text-muted-foreground">
                Choose where enabled image previews appear.
              </p>
            </div>
            <div className="shrink-0">
              <ToggleGroup
                type="single"
                size="sm"
                variant="outline"
                value={imageRenderPlacement}
                onValueChange={(value) => {
                  if (!value) return;
                  if (
                    value === "none" ||
                    value === "collapsed" ||
                    value === "inline"
                  ) {
                    update({
                      mcpToolResultImageRendering:
                        setMcpToolResultImageRenderPlacement(
                          draft.mcpToolResultImageRendering,
                          value,
                        ),
                    });
                  }
                }}
                disabled={readOnly}
                aria-label={fRenderImages.label}
              >
                <ToggleGroupItem
                  value="none"
                  aria-label="Do not render images"
                  className={`h-7 min-w-[4.25rem] px-3 text-xs ${TRI_SELECTOR_ACTIVE_CLASSES}`}
                >
                  None
                </ToggleGroupItem>
                <ToggleGroupItem
                  value="collapsed"
                  aria-label="Render images in collapsed tool cards"
                  className={`h-7 min-w-[5.75rem] px-3 text-xs ${TRI_SELECTOR_ACTIVE_CLASSES}`}
                >
                  Collapsed
                </ToggleGroupItem>
                <ToggleGroupItem
                  value="inline"
                  aria-label="Render images inline"
                  className={`h-7 min-w-[4.25rem] px-3 text-xs ${TRI_SELECTOR_ACTIVE_CLASSES}`}
                >
                  Inline
                </ToggleGroupItem>
              </ToggleGroup>
            </div>
          </div>

          <div className="grid grid-cols-[minmax(0,1fr)_minmax(4.5rem,auto)_minmax(4.5rem,auto)] items-center gap-x-4 gap-y-1">
            <div className="text-[10px] font-medium uppercase text-muted-foreground">
              Source
            </div>
            <div className="justify-self-end text-[10px] font-medium uppercase text-muted-foreground">
              Model sees
            </div>
            <div className="justify-self-end text-[10px] font-medium uppercase text-muted-foreground">
              UI shows
            </div>

            <ImagePolicyRow
              sourceLabel="Tool image content"
              sourceDescription="Direct MCP image blocks returned by tools."
              sourceTooltip={
                <>
                  Uses{" "}
                  <a
                    href="https://modelcontextprotocol.io/specification/2025-11-25/server/tools#image-content"
                    target="_blank"
                    rel="noreferrer"
                    className="underline underline-offset-2 hover:text-foreground"
                  >
                    direct image blocks
                  </a>{" "}
                  in MCP tool results.
                </>
              }
              modelLabel={fDirectImages.label}
              renderLabel={fRenderDirectImages.label}
              modelChecked={isMcpDirectContentImageVisible(
                draft.modelVisibleMcpToolResults,
              )}
              renderChecked={isMcpDirectContentImageRendered(
                draft.mcpToolResultImageRendering,
              )}
              onModelChange={(checked) =>
                update({
                  modelVisibleMcpToolResults: setMcpDirectContentImageVisible(
                    draft.modelVisibleMcpToolResults,
                    checked,
                  ),
                  ...(checked
                    ? {}
                    : {
                        mcpToolResultImageRendering:
                          setMcpDirectContentImageRendered(
                            draft.mcpToolResultImageRendering,
                            false,
                          ),
                      }),
                })
              }
              onRenderChange={(checked) =>
                update({
                  mcpToolResultImageRendering: setMcpDirectContentImageRendered(
                    draft.mcpToolResultImageRendering,
                    checked,
                  ),
                })
              }
              disabled={readOnly}
              renderDisabled={imageRenderSourcesDisabled}
            />

            <ImagePolicyRow
              sourceLabel="Embedded resource images"
              sourceDescription="Image blobs embedded inside MCP resources."
              sourceTooltip={
                <>
                  Uses{" "}
                  <a
                    href="https://modelcontextprotocol.io/specification/2025-11-25/server/tools#embedded-resources"
                    target="_blank"
                    rel="noreferrer"
                    className="underline underline-offset-2 hover:text-foreground"
                  >
                    embedded resource blobs
                  </a>{" "}
                  with image MIME types.
                </>
              }
              modelLabel={fEmbeddedImages.label}
              renderLabel={fRenderEmbeddedImages.label}
              modelChecked={isMcpEmbeddedResourceBlobImageVisible(
                draft.modelVisibleMcpToolResults,
              )}
              renderChecked={isMcpEmbeddedResourceBlobImageRendered(
                draft.mcpToolResultImageRendering,
              )}
              onModelChange={(checked) =>
                update({
                  modelVisibleMcpToolResults:
                    setMcpEmbeddedResourceBlobImageVisible(
                      draft.modelVisibleMcpToolResults,
                      checked,
                    ),
                  ...(checked
                    ? {}
                    : {
                        mcpToolResultImageRendering:
                          setMcpEmbeddedResourceBlobImageRendered(
                            draft.mcpToolResultImageRendering,
                            false,
                          ),
                      }),
                })
              }
              onRenderChange={(checked) =>
                update({
                  mcpToolResultImageRendering:
                    setMcpEmbeddedResourceBlobImageRendered(
                      draft.mcpToolResultImageRendering,
                      checked,
                    ),
                })
              }
              disabled={readOnly}
              renderDisabled={imageRenderSourcesDisabled}
            />

            <ImagePolicyRow
              sourceLabel="Resource link images"
              sourceDescription="Image links resolved through MCP resources/read."
              sourceTooltip={
                <>
                  Uses{" "}
                  <a
                    href="https://modelcontextprotocol.io/specification/2025-11-25/server/tools#resource-links"
                    target="_blank"
                    rel="noreferrer"
                    className="underline underline-offset-2 hover:text-foreground"
                  >
                    resource links
                  </a>{" "}
                  resolved through MCP <code>resources/read</code>.
                </>
              }
              modelLabel={fLinkedImages.label}
              renderLabel={fRenderLinkedImages.label}
              modelChecked={isMcpLinkedResourceBlobImageVisible(
                draft.modelVisibleMcpToolResults,
              )}
              renderChecked={isMcpLinkedResourceBlobImageRendered(
                draft.mcpToolResultImageRendering,
              )}
              onModelChange={(checked) =>
                update({
                  modelVisibleMcpToolResults:
                    setMcpLinkedResourceBlobImageVisible(
                      draft.modelVisibleMcpToolResults,
                      checked,
                    ),
                  ...(checked
                    ? {}
                    : {
                        mcpToolResultImageRendering:
                          setMcpLinkedResourceBlobImageRendered(
                            draft.mcpToolResultImageRendering,
                            false,
                          ),
                      }),
                })
              }
              onRenderChange={(checked) =>
                update({
                  mcpToolResultImageRendering:
                    setMcpLinkedResourceBlobImageRendered(
                      draft.mcpToolResultImageRendering,
                      checked,
                    ),
                })
              }
              disabled={readOnly}
              renderDisabled={imageRenderSourcesDisabled}
            />
          </div>
        </div>
      </FocusBlock>

      <FocusBlock title={fSystemPrompt.label}>
        <div className="space-y-2">
          <Textarea
            aria-label={fSystemPrompt.label}
            rows={10}
            value={draft.systemPrompt}
            onChange={(e) =>
              update({
                systemPrompt: e.target.value,
                systemPromptDefault: undefined,
              })
            }
            placeholder="You are a helpful assistant…"
            disabled={readOnly}
          />
          <p className="text-xs text-muted-foreground">
            {draft.systemPrompt && draft.systemPromptDefault?.source ? (
              <>
                Source:{" "}
                {draft.systemPromptDefault.source.publisher ?? "Not recorded"} ·{" "}
                {draft.systemPromptDefault.source.revision.split(":")[0]}
              </>
            ) : draft.systemPrompt ? (
              "Source: Saved custom text"
            ) : (
              "No saved prompt text. The runtime uses its default instructions."
            )}
          </p>
        </div>
      </FocusBlock>
    </div>
  );
}
