import { useId, type Dispatch, type ReactNode } from "react";
import { Trash2 } from "lucide-react";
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
import {
  SCRIPT_SLOTS,
  hasScripts,
  scriptSizeHint,
  totalSizeHint,
  withScript,
  type ScriptSlot,
  type SuiteScripts,
} from "./code-grading-values";

const SCRIPT_EXAMPLE =
  "For example, create a test account before each iteration and remove it afterward, or set it up once for the whole run.";
const SCRIPT_TIME_LIMITS =
  "Setup can run for up to 5 minutes and cleanup for up to 2.";
const SETUP_CLEANUP_HINT = `Bash that runs in an MCPJam cloud sandbox, never on this machine. ${SCRIPT_TIME_LIMITS}`;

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
  runRefusal,
  accessory,
}: {
  suite: Pick<EvalSuite, "_id">;
  draft: SuiteSettingsDraft;
  dispatch: Dispatch<SuiteSettingsAction>;
  gate: CodeGradingGate;
  /** Why Run is off for this suite on this Inspector, when it is. */
  runRefusal?: string | null;
  accessory?: ReactNode;
}) {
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
  const note = readOnlyNote(gate, stored ? "scripts" : null);
  // Code evaluators share the cap, as drafted beside these scripts.
  const totalHint = totalSizeHint(scripts, draft.current.codeEvaluators);

  return (
    <SuiteSettingsRow
      settingKey="scripts"
      chained={false}
      data-subsection-id="scripts"
      description={`Give each test a fresh starting point. ${SCRIPT_EXAMPLE}`}
      stackedDescription={`Give each test run a fresh starting point with Bash scripts that run in an MCPJam cloud sandbox, never on your machine. ${SCRIPT_EXAMPLE} ${SCRIPT_TIME_LIMITS}`}
      hint={SETUP_CLEANUP_HINT}
      accessory={accessory}
      {...(note ? { "data-read-only-reason": note } : {})}
    >
      <div className="space-y-4">
        {note ? <p className="text-sm text-muted-foreground">{note}</p> : null}
        {SCRIPT_SLOTS.map((slot) => {
          const text = scripts?.[slot.key];
          const dirty = text !== saved?.[slot.key];
          if (!gate.canEdit && text === undefined && !dirty) return null;
          return (
            <ScriptSlotEditor
              key={slot.key}
              slot={slot}
              text={text}
              editable={gate.canEdit}
              dirty={dirty}
              onChange={(next) => edit(slot.key, next)}
            />
          );
        })}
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
  dirty,
  onChange,
}: {
  slot: (typeof SCRIPT_SLOTS)[number];
  text: string | undefined;
  editable: boolean;
  dirty: boolean;
  onChange: (text: string | undefined) => void;
}) {
  const fieldId = useId();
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
        {!editable && showField ? (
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
    </div>
  );
}
