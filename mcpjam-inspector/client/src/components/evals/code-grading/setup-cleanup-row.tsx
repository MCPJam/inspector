import { useId, useRef, type Dispatch, type ReactNode } from "react";
import { Repeat2, Trash2 } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { cn } from "@mcpjam/design-system/cn";
import { FieldError } from "@mcpjam/design-system/field-error";
import { Textarea } from "@mcpjam/design-system/textarea";
import { CloudUnreachableNotice } from "@/components/computer/CloudUnreachableNotice";
import { HOSTED_MODE } from "@/lib/config";
import { suiteOnMcpjamUrl } from "@/lib/eval-launch-reason";
import {
  SuiteSettingsRow,
  SuiteSettingsUnsavedBadge,
} from "../suite-settings-row";
import type {
  SuiteSettingsAction,
  SuiteSettingsDraft,
} from "../suite-settings-draft";
import type { EvalSuite } from "../types";
import { readOnlyNote, type CodeGradingGate } from "./code-grading-flags";
import { GuidedScriptSetup } from "./guided-script-setup";
import {
  SCRIPT_SLOTS,
  hasScripts,
  scriptSizeHint,
  totalSizeHint,
  withScript,
  type ScriptSlot,
  type SuiteScripts,
} from "./code-grading-values";

const SCRIPT_DESCRIPTION = "Use Bash to prepare test data and clean it up.";
const SCRIPT_ENVIRONMENT = "Scripts run in an MCPJam cloud sandbox.";
const SCRIPT_TIME_LIMITS =
  "Setup scripts have a 5-minute limit. Cleanup scripts have a 2-minute limit.";
const SETUP_CLEANUP_HINT = `${SCRIPT_ENVIRONMENT} ${SCRIPT_TIME_LIMITS}`;

type ScriptSlotDetails = (typeof SCRIPT_SLOTS)[ScriptSlot];

/** Monospace with ligatures off: JetBrains Mono would draw `!=` as one glyph. */
export const SCRIPT_TEXT_CLASS =
  "font-code text-xs leading-relaxed [font-variant-ligatures:none] md:text-xs";

/**
 * All four script slots save as one settings draft value. Without edit access,
 * stored scripts still appear and can be cleared.
 */
export function SetupCleanupRow({
  suite,
  draft,
  dispatch,
  gate,
  locked = false,
  runRefusal,
  accessory,
}: {
  suite: Pick<EvalSuite, "_id">;
  draft: SuiteSettingsDraft;
  dispatch: Dispatch<SuiteSettingsAction>;
  gate: CodeGradingGate;
  locked?: boolean;
  /** Why Run is off for this suite on this Inspector, when it is. */
  runRefusal?: string | null;
  accessory?: ReactNode;
}) {
  const iterationGroupId = useId();
  const scripts = draft.current.scripts;
  const saved = draft.base.scripts;
  const stored = hasScripts(scripts) || hasScripts(saved);
  if (!gate.canEdit && !gate.showEmpty && !stored) return null;

  const edit = (slot: ScriptSlot, text: string | undefined) => {
    dispatch({
      type: "edit",
      key: "scripts",
      value: (previous: SuiteScripts | undefined) =>
        withScript(previous, slot, text),
    });
  };
  const editable = gate.canEdit && !locked;
  const canClear = !gate.canEdit && !locked;
  const note = readOnlyNote(gate, stored ? "scripts" : null, {
    canRemove: canClear,
  });
  // Code evaluators share the cap, as drafted beside these scripts.
  const totalHint = totalSizeHint(scripts, draft.current.codeEvaluators);
  const renderSlot = (key: ScriptSlot) => {
    const slot = SCRIPT_SLOTS[key];
    const text = scripts?.[slot.key];
    const dirty = text !== saved?.[slot.key];
    if (!editable && text === undefined && !dirty) return null;
    return (
      <ScriptSlotEditor
        slot={slot}
        text={text}
        editable={editable}
        canClear={canClear}
        dirty={dirty}
        onChange={(next) => edit(slot.key, next)}
      />
    );
  };
  const iterationSetup = !editable && renderSlot("iterationSetup");
  const iterationCleanup = !editable && renderSlot("iterationCleanup");

  return (
    <SuiteSettingsRow
      settingKey="scripts"
      chained={false}
      data-subsection-id="scripts"
      description={SCRIPT_DESCRIPTION}
      stackedDescription={`${SCRIPT_DESCRIPTION} ${SETUP_CLEANUP_HINT}`}
      hint={SETUP_CLEANUP_HINT}
      accessory={accessory}
      {...(note ? { "data-read-only-reason": note } : {})}
    >
      <div className="min-w-0 space-y-5">
        {note ? <p className="text-sm text-muted-foreground">{note}</p> : null}
        {editable ? (
          <GuidedScriptSetup
            scripts={scripts}
            saved={saved}
            renderSlot={renderSlot}
          />
        ) : (
          <>
            {renderSlot("runSetup")}
            {iterationSetup || iterationCleanup ? (
              <div
                role="group"
                aria-labelledby={iterationGroupId}
                className="space-y-4 border-l-2 border-border pl-3 sm:pl-4"
              >
                <p
                  id={iterationGroupId}
                  className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground"
                >
                  <Repeat2 className="size-3.5 shrink-0" aria-hidden="true" />
                  For each iteration
                </p>
                {iterationSetup}
                {iterationCleanup}
              </div>
            ) : null}
            {renderSlot("runCleanup")}
          </>
        )}
        <FieldError className="text-xs">{totalHint}</FieldError>
        {runRefusal && hasScripts(saved) ? (
          <CloudUnreachableNotice
            data-testid="suite-scripts-cloud-unreachable"
            message={runRefusal}
            detail={
              HOSTED_MODE
                ? "Run all stays off until cloud sandboxes are reachable."
                : "Open the suite on MCPJam to run it. Run all is off here because this inspector can't start these scripts."
            }
            {...(HOSTED_MODE
              ? {}
              : {
                  action: {
                    label: "Open on MCPJam",
                    href: suiteOnMcpjamUrl(suite._id),
                  },
                })}
          />
        ) : null}
      </div>
    </SuiteSettingsRow>
  );
}

function ScriptSlotEditor({
  slot,
  text,
  editable,
  canClear,
  dirty,
  onChange,
}: {
  slot: ScriptSlotDetails;
  text: string | undefined;
  editable: boolean;
  canClear: boolean;
  dirty: boolean;
  onChange: (text: string | undefined) => void;
}) {
  const fieldId = useId();
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const sizeHint = scriptSizeHint(text);
  const showField = editable || text !== undefined;
  const describedBy = [
    `${fieldId}-note`,
    dirty && `${fieldId}-unsaved`,
    sizeHint && `${fieldId}-hint`,
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <div className="space-y-2" data-script-slot={slot.key}>
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {showField ? (
              <label
                htmlFor={fieldId}
                className="text-sm font-medium text-foreground"
              >
                {slot.title}
              </label>
            ) : (
              <span className="text-sm font-medium text-foreground">
                {slot.title}
              </span>
            )}
            {dirty ? (
              <SuiteSettingsUnsavedBadge id={`${fieldId}-unsaved`} />
            ) : null}
          </div>
          {showField ? (
            <p id={`${fieldId}-note`} className="text-xs text-muted-foreground">
              {slot.note}
            </p>
          ) : null}
        </div>
        {canClear && showField ? (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-8 shrink-0 text-muted-foreground"
            aria-label={`Clear script: ${slot.title}`}
            onClick={() => onChange(undefined)}
          >
            <Trash2 aria-hidden="true" />
          </Button>
        ) : null}
      </div>
      {showField ? (
        <>
          <Textarea
            ref={editorRef}
            id={fieldId}
            value={text ?? ""}
            placeholder={editable ? slot.placeholder : undefined}
            readOnly={!editable}
            spellCheck={false}
            aria-invalid={sizeHint ? true : undefined}
            aria-describedby={describedBy}
            onChange={(event) => onChange(event.target.value || undefined)}
            className={cn(SCRIPT_TEXT_CLASS, "resize-y")}
          />
          <FieldError id={`${fieldId}-hint`} className="text-xs">
            {sizeHint}
          </FieldError>
        </>
      ) : null}
      {editable ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-muted/30 px-3 py-2">
          <div className="min-w-0 space-y-0.5">
            <p className="text-xs text-muted-foreground">Bash example</p>
            <code className={SCRIPT_TEXT_CLASS}>{slot.example}</code>
          </div>
          {!text ? (
            <Button
              size="sm"
              type="button"
              variant="outline"
              onClick={() => {
                editorRef.current?.focus();
                onChange(slot.example);
              }}
            >
              Insert example
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
