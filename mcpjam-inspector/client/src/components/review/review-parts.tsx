import type { ReactNode } from "react";
import type { NormalizedError } from "@mcpjam/sdk/browser";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@mcpjam/design-system/select";
import { FIX_OPTIONS, type FixIn, type NoteAnchor } from "./review-api";

/** A key cap. The design system has no Kbd component. */
export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="inline-flex h-5 min-w-5 items-center justify-center rounded border border-border bg-muted px-1 font-mono text-[11px] font-medium text-foreground">
      {children}
    </kbd>
  );
}

function KeyHint({ keys, label }: { keys: string[]; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-xs text-muted-foreground">
      <span className="inline-flex gap-0.5">
        {keys.map((k) => (
          <Kbd key={k}>{k}</Kbd>
        ))}
      </span>
      {label}
    </span>
  );
}

const QUEUE_KEYS: [string, string][] = [
  ["J", "Next"],
  ["K", "Previous"],
  ["N", "Note"],
  ["X", "Nothing to note"],
  ["S", "Sort notes"],
];
const SORT_KEYS: [string, string][] = [
  ["J", "Next card"],
  ["K", "Previous card"],
  ["W", "Where the fix belongs"],
  ["A", "Accept"],
  ["D", "Dismiss"],
  ["U", "Undo"],
];

export function KeyBar({ step }: { step: "queue" | "sort" | "result" }) {
  const keys = step === "queue" ? QUEUE_KEYS : step === "sort" ? SORT_KEYS : [];
  return (
    <div
      className="flex h-9 shrink-0 items-center gap-5 overflow-x-auto border-t border-border bg-muted/30 px-4"
      data-testid="review-key-bar"
    >
      {keys.map(([k, label]) => (
        <KeyHint key={k} keys={[k]} label={label} />
      ))}
      {step === "result" ? (
        <span className="text-xs text-muted-foreground">Review finished.</span>
      ) : null}
    </div>
  );
}

/** Where the fix belongs, chosen before accepting. It starts at "Not known". */
export function FixSelect({
  id,
  value,
  onChange,
}: {
  id: string;
  value: FixIn;
  onChange: (v: FixIn) => void;
}) {
  return (
    <div className="flex items-center gap-2">
      <span className="text-sm text-muted-foreground">Fix belongs to</span>
      <Select value={value} onValueChange={(v) => onChange(v as FixIn)}>
        <SelectTrigger
          size="sm"
          className="w-[128px]"
          aria-label="Where the fix belongs"
          data-testid={`fix-${id}`}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {FIX_OPTIONS.map((o) => (
            <SelectItem key={o.id} value={o.id}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Kbd>W</Kbd>
    </div>
  );
}

export function anchorLabel(a: NoteAnchor): string {
  switch (a.kind) {
    case "session":
      return "Whole session";
    case "turn":
      return `Turn ${a.promptIndex + 1}`;
    case "tool":
      return a.toolName;
    case "missing":
      return "Missing step";
  }
}

/** An error that says what failed and what to do, for the app's error card. */
export function reviewError(
  what: string,
  next: string,
  cause: unknown,
): NormalizedError {
  return {
    slug: "review/failed",
    title: what,
    oneLine: next,
    likelyCauses: [],
    nextSteps: [next],
    docsAnchor: "#",
    severity: "error",
    rawMessage: cause instanceof Error ? cause.message : String(cause),
  };
}
