/**
 * The decision lists checkpoints 1 and 2 open with: each item that needs a
 * person's call, with a one-click answer. Decided, an item folds to one line
 * that keeps the answer and a way to change it.
 */
import type { ReactNode } from "react";
import { CircleCheck, Undo2 } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@mcpjam/design-system/toggle-group";
import { PreflightNotice } from "@/components/evaluate/preflight-notice";

/** A checkpoint group: a heading with a count, then its items. */
export function CheckpointGroup({
  title,
  count,
  hint,
  children,
  testId,
}: {
  title: string;
  count?: number;
  hint?: ReactNode;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <section className="space-y-3" data-testid={testId}>
      <header className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 className="text-sm font-semibold text-foreground">
          {title}
          {count !== undefined ? (
            <span className="ml-1.5 font-normal tabular-nums text-muted-foreground">
              {count}
            </span>
          ) : null}
        </h3>
        {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
      </header>
      {children}
    </section>
  );
}

export type ChoiceOption<T extends string> = { value: T; label: string };

/** A one-click answer: two or three options side by side. */
export function Choice<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T | undefined;
  options: readonly ChoiceOption<T>[];
  onChange: (value: T) => void;
  label: string;
}) {
  return (
    <ToggleGroup
      type="single"
      variant="outline"
      size="sm"
      aria-label={label}
      value={value ?? ""}
      onValueChange={(next) => {
        if (next) onChange(next as T);
      }}
      className="bg-background"
    >
      {options.map((option) => (
        <ToggleGroupItem
          key={option.value}
          value={option.value}
          className="flex-auto px-3 text-xs"
        >
          {option.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

/** One item that needs a decision, or the line it folds to once decided. */
export function DecisionItem<T extends string>({
  title,
  label,
  children,
  value,
  options,
  onChange,
  decidedText,
  testId,
}: {
  title: ReactNode;
  /** The answer group's accessible name, when the title isn't plain text. */
  label?: string;
  children?: ReactNode;
  value: T | undefined;
  options: readonly ChoiceOption<T>[];
  onChange: (value: T | undefined) => void;
  /** The folded line once decided, such as "Kept in the inventory". */
  decidedText: (value: T) => ReactNode;
  testId?: string;
}) {
  const name = label ?? (typeof title === "string" ? title : "Decision");
  if (value !== undefined) {
    // A question folds to "Is it a test account? Yes", a plain title to "Export to PDF. Kept".
    const separator =
      typeof title === "string" && /[?!.]$/.test(title) ? " " : ". ";
    return (
      <div
        className="flex items-start gap-3 rounded-lg border border-border bg-card px-3 py-2.5 text-sm"
        data-testid={testId}
        data-decided="true"
      >
        <CircleCheck
          className="mt-0.5 size-4 shrink-0 text-success"
          aria-hidden
        />
        <p className="min-w-0 flex-1">
          <span className="font-medium text-foreground">{title}</span>
          <span className="text-muted-foreground">
            {separator}
            {decidedText(value)}
          </span>
        </p>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 shrink-0 text-muted-foreground"
          aria-label={`Change: ${name}`}
          onClick={() => onChange(undefined)}
        >
          <Undo2 aria-hidden />
          Change
        </Button>
      </div>
    );
  }
  return (
    <div data-testid={testId}>
      <PreflightNotice
        tone="warning"
        action={
          <Choice
            value={value}
            options={options}
            onChange={onChange}
            label={name}
          />
        }
      >
        <p className="font-medium text-foreground">{title}</p>
        {children ? (
          <div className="text-muted-foreground">{children}</div>
        ) : null}
      </PreflightNotice>
    </div>
  );
}
