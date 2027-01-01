import { lazy, Suspense, useId, useRef, useState, type ReactNode } from "react";
import { Bot, Info, Trash2 } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { cn } from "@mcpjam/design-system/cn";
import { FieldError } from "@mcpjam/design-system/field-error";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@mcpjam/design-system/tooltip";
import { SuiteSettingsUnsavedBadge } from "../suite-settings-row";
import {
  SCRIPT_SLOTS,
  SCRIPT_SLOTS_IN_RUN_ORDER,
  scriptSizeHint,
  type ScriptSlot,
  type SuiteScripts,
} from "./code-grading-values";
import type { ScriptEditorHandle } from "./script-editor";

const ScriptEditor = lazy(() => import("./script-editor"));

const PANEL = "overflow-hidden rounded-lg border border-border";

/**
 * The run as a map, with a script slot at each point one can run. The picked
 * slot opens below. Without edit access every stored script shows instead,
 * since a locked suite disables the buttons that would reach the others.
 */
export function ScriptRunMap({
  scripts,
  saved,
  editable,
  canRemove,
  onChange,
}: {
  scripts: SuiteScripts | undefined;
  saved: SuiteScripts | undefined;
  editable: boolean;
  canRemove: boolean;
  onChange: (slot: ScriptSlot, text: string | undefined) => void;
}) {
  const [picked, setPicked] = useState<ScriptSlot>(
    () =>
      SCRIPT_SLOTS_IN_RUN_ORDER.find(({ key }) => scripts?.[key])?.key ??
      "iterationSetup",
  );
  const panel = (key: ScriptSlot) => (
    <ScriptPanel
      key={key}
      slot={SCRIPT_SLOTS[key]}
      text={scripts?.[key]}
      savedText={saved?.[key]}
      editable={editable}
      canRemove={canRemove}
      onChange={(text) => onChange(key, text)}
    />
  );
  if (!editable) {
    return (
      <div className={cn(PANEL, "divide-y divide-border")}>
        {SCRIPT_SLOTS_IN_RUN_ORDER.filter(
          ({ key }) => scripts?.[key] ?? saved?.[key],
        ).map(({ key }) => panel(key))}
      </div>
    );
  }

  const point = (key: ScriptSlot) => (
    <MapPoint
      slot={SCRIPT_SLOTS[key]}
      text={scripts?.[key]}
      dirty={scripts?.[key] !== saved?.[key]}
      picked={picked === key}
      onPick={() => setPicked(key)}
    />
  );
  return (
    <div className={PANEL}>
      <div
        role="group"
        aria-label="Scripts in the order they run"
        className="grid divide-y divide-border border-b border-border sm:grid-cols-5 sm:divide-x sm:divide-y-0"
      >
        <MapStage title="Run starts">{point("runSetup")}</MapStage>
        <MapStage title="Every iteration" className="sm:col-span-3">
          <div className="grid grid-cols-3 divide-x divide-border">
            {point("iterationSetup")}
            <span className="flex h-12 items-center justify-center gap-2 text-sm text-muted-foreground">
              <Bot className="size-4" aria-hidden="true" />
              Agent
            </span>
            {point("iterationCleanup")}
          </div>
        </MapStage>
        <MapStage title="Run ends">{point("runCleanup")}</MapStage>
      </div>
      {panel(picked)}
    </div>
  );
}

function MapStage({
  title,
  className,
  children,
}: {
  title: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn("min-w-0", className)}>
      <p className="border-b border-border bg-muted/50 px-2 py-2 text-center text-sm text-muted-foreground">
        {title}
      </p>
      {children}
    </div>
  );
}

function MapPoint({
  slot,
  text,
  dirty,
  picked,
  onPick,
}: {
  slot: (typeof SCRIPT_SLOTS)[ScriptSlot];
  text: string | undefined;
  dirty: boolean;
  picked: boolean;
  onPick: () => void;
}) {
  const filled = Boolean(text?.trim());
  const tooLarge = Boolean(scriptSizeHint(text));
  // The dot says this to people who can see it.
  const state = [
    tooLarge ? "script too large" : filled ? "has a script" : "no script",
    dirty && "unsaved",
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <button
      type="button"
      aria-pressed={picked}
      aria-label={`${slot.title}, ${state}`}
      onClick={onPick}
      className={cn(
        "relative flex h-12 w-full min-w-0 cursor-pointer items-center justify-center gap-2 px-2 text-sm outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        picked
          ? "font-medium text-foreground after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:bg-primary"
          : "text-muted-foreground",
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          "size-2 shrink-0 rounded-full border",
          tooLarge
            ? "border-destructive bg-destructive"
            : filled
              ? "border-primary bg-primary"
              : "border-input",
        )}
      />
      {slot.action}
    </button>
  );
}

function ScriptPanel({
  slot,
  text,
  savedText,
  editable,
  canRemove,
  onChange,
}: {
  slot: (typeof SCRIPT_SLOTS)[ScriptSlot];
  text: string | undefined;
  savedText: string | undefined;
  editable: boolean;
  canRemove: boolean;
  onChange: (text: string | undefined) => void;
}) {
  const id = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<ScriptEditorHandle>(null);
  // Undo gives back what Remove took, edits included.
  const [removed, setRemoved] = useState<string>();
  const undoText = removed ?? savedText;
  const dirty = text !== savedText;
  const sizeHint = scriptSizeHint(text);
  // What the editor holds. A draft that differs changed somewhere else, such
  // as Discard, so a new key loads it.
  const [held, setHeld] = useState({ text, key: 0 });
  if (held.text !== text) setHeld({ text, key: held.key + 1 });
  const edit = (next: string | undefined) => {
    setHeld({ text: next, key: held.key });
    onChange(next);
  };
  // The button just used goes away, so focus moves to what it changed.
  const replace = (next: string | undefined) => {
    if (editable && editorRef.current) {
      editorRef.current.replace(next ?? "");
      return;
    }
    onChange(next);
    panelRef.current?.focus();
  };

  return (
    <div
      ref={panelRef}
      tabIndex={-1}
      data-script-slot={slot.key}
      className="outline-none"
    >
      <div className="flex min-h-14 items-center justify-between gap-2 py-2 pr-2 pl-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h4 id={`${id}-title`} className="text-sm font-medium">
              {slot.title}
            </h4>
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  aria-label={`About the script: ${slot.title}`}
                  className="inline-flex text-muted-foreground hover:text-foreground"
                >
                  <Info className="size-3.5" aria-hidden="true" />
                </button>
              </TooltipTrigger>
              <TooltipContent className="max-w-xs text-sm">
                {slot.about}
              </TooltipContent>
            </Tooltip>
            {dirty ? <SuiteSettingsUnsavedBadge id={`${id}-unsaved`} /> : null}
          </div>
          <p id={`${id}-note`} className="text-sm text-muted-foreground">
            {slot.onFailure}
          </p>
        </div>
        <div className="flex shrink-0 items-center">
          {!text && undoText ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-sm"
              aria-label={`Undo removing the script: ${slot.title}`}
              onClick={() => replace(undoText)}
            >
              Undo
            </Button>
          ) : !text && editable ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-sm"
              onClick={() => replace(slot.example)}
            >
              Use an example
            </Button>
          ) : null}
          {canRemove ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              // Keeps its place while hidden, so a double click on the button
              // beside it can't land here.
              className={cn("text-muted-foreground", !text && "invisible")}
              aria-label={`Remove script: ${slot.title}`}
              onClick={() => {
                setRemoved(text);
                replace(undefined);
              }}
            >
              <Trash2 aria-hidden="true" />
            </Button>
          ) : null}
        </div>
      </div>
      {editable || text !== undefined ? (
        <div className="border-t border-border bg-[var(--code-bg)]">
          <Suspense fallback={<div className="h-40" />}>
            <ScriptEditor
              key={held.key}
              ref={editorRef}
              initialText={text ?? ""}
              readOnly={!editable}
              isInvalid={(script) => Boolean(scriptSizeHint(script))}
              labelledBy={`${id}-title`}
              describedBy={`${id}-note ${id}-unsaved ${id}-size`}
              onChange={(next) => edit(next || undefined)}
            />
          </Suspense>
        </div>
      ) : null}
      <FieldError id={`${id}-size`} className="border-t border-border px-4 py-3 text-sm">
        {sizeHint}
      </FieldError>
    </div>
  );
}
