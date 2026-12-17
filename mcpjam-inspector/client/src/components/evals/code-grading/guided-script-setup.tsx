import { useCallback, useRef, useState, type ReactNode } from "react";
import { Button } from "@mcpjam/design-system/button";
import { cn } from "@mcpjam/design-system/cn";
import { FieldError } from "@mcpjam/design-system/field-error";
import {
  SCRIPT_SLOTS_IN_RUN_ORDER,
  scriptSizeHint,
  type ScriptSlot,
  type SuiteScripts,
} from "./code-grading-values";

const REVIEW_STEP = SCRIPT_SLOTS_IN_RUN_ORDER.length;
const STEP_LABELS = [
  ...SCRIPT_SLOTS_IN_RUN_ORDER.map((slot) => slot.shortTitle),
  "Review",
];

export function GuidedScriptSetup({
  scripts,
  saved,
  renderSlot,
}: {
  scripts: SuiteScripts | undefined;
  saved: SuiteScripts | undefined;
  renderSlot: (key: ScriptSlot) => ReactNode;
}) {
  const [step, setStep] = useState(0);
  const pendingFocus = useRef(false);
  const slot = SCRIPT_SLOTS_IN_RUN_ORDER[step];

  function goToStep(next: number) {
    if (step === next) return;
    pendingFocus.current = true;
    setStep(next);
  }

  const focusPanel = useCallback((panel: HTMLDivElement | null) => {
    if (!panel || !pendingFocus.current) return;
    pendingFocus.current = false;
    panel.focus();
  }, []);

  return (
    <div className="space-y-3">
      <ol
        aria-label="Script setup steps"
        className="grid grid-cols-2 gap-2 sm:grid-cols-5"
      >
        {STEP_LABELS.map((label, index) => (
          <li key={label} className="min-w-0">
            <Button
              type="button"
              size="sm"
              variant="outline"
              aria-current={step === index ? "step" : undefined}
              className={cn(
                "h-auto min-h-12 w-full flex-col gap-0 px-1.5 py-1.5 text-center whitespace-normal",
                step === index && "border-primary bg-primary/10 font-semibold",
              )}
              onClick={() => goToStep(index)}
            >
              <span aria-hidden="true" className="text-xs text-muted-foreground">
                {index + 1}
              </span>
              {label}
            </Button>
          </li>
        ))}
      </ol>

      <div
        key={step}
        ref={focusPanel}
        tabIndex={-1}
        role="group"
        aria-label={slot?.title ?? "Review scripts"}
        className="min-w-0 space-y-4 rounded-lg border border-border p-3 focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none sm:p-4"
      >
        {slot ? (
          renderSlot(slot.key)
        ) : (
          <div className="space-y-2">
            <h4 className="text-sm font-medium">Review scripts</h4>
            <ul className="divide-y divide-border">
              {SCRIPT_SLOTS_IN_RUN_ORDER.map(({ key, title }, index) => {
                const text = scripts?.[key];
                return (
                  <li key={key} className="py-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-x-3">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-auto min-h-8 justify-start px-1 text-left whitespace-normal"
                        aria-label={`Edit script: ${title}`}
                        onClick={() => goToStep(index)}
                      >
                        {title}
                      </Button>
                      <span className="px-1 text-xs text-muted-foreground">
                        {text?.trim() ? "Configured" : "No script"}
                      </span>
                    </div>
                    <FieldError className="px-1 text-xs">
                      {scriptSizeHint(text)}
                    </FieldError>
                  </li>
                );
              })}
            </ul>
            {SCRIPT_SLOTS_IN_RUN_ORDER.some(
              ({ key }) => scripts?.[key] !== saved?.[key],
            ) ? (
              <p className="text-xs text-muted-foreground">
                Select Save settings in the suite header to apply your changes.
              </p>
            ) : null}
          </div>
        )}

        <div className="flex items-center justify-between gap-2 border-t border-border pt-3">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={step === 0}
            onClick={() => goToStep(step - 1)}
          >
            Back
          </Button>
          {slot ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => goToStep(step + 1)}
            >
              {step === REVIEW_STEP - 1 ? "Review scripts" : "Next step"}
            </Button>
          ) : null}
        </div>
      </div>
      <p className="text-xs text-muted-foreground">
        Leave a step blank to skip its script.
      </p>
    </div>
  );
}
