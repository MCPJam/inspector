import { type Dispatch, type ReactNode } from "react";
import { FieldError } from "@mcpjam/design-system/field-error";
import { CloudUnreachableNotice } from "@/components/computer/CloudUnreachableNotice";
import { HOSTED_MODE } from "@/lib/config";
import { suiteOnMcpjamUrl } from "@/lib/eval-launch-reason";
import { SuiteSettingsRow } from "../suite-settings-row";
import type {
  SuiteSettingsAction,
  SuiteSettingsDraft,
} from "../suite-settings-draft";
import type { EvalSuite } from "../types";
import { readOnlyNote, type CodeGradingGate } from "./code-grading-flags";
import { ScriptRunMap } from "./script-run-map";
import {
  hasScripts,
  totalSizeHint,
  withScript,
  type ScriptSlot,
  type SuiteScripts,
} from "./code-grading-values";

const SCRIPT_DESCRIPTION =
  "Bash scripts that create test data and delete it afterward.";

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
  const note = readOnlyNote(gate, stored ? "scripts" : null, {
    canRemove: !locked,
  });
  // Code evaluators share the cap, as drafted beside these scripts.
  const totalHint = totalSizeHint(scripts, draft.current.codeEvaluators);

  return (
    <SuiteSettingsRow
      settingKey="scripts"
      chained={false}
      data-subsection-id="scripts"
      description={SCRIPT_DESCRIPTION}
      accessory={accessory}
      {...(note ? { "data-read-only-reason": note } : {})}
    >
      <div className="min-w-0 space-y-5">
        {note ? <p className="text-sm text-muted-foreground">{note}</p> : null}
        {editable || stored ? (
          <ScriptRunMap
            scripts={scripts}
            saved={saved}
            editable={editable}
            canRemove={!locked}
            onChange={edit}
          />
        ) : null}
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
