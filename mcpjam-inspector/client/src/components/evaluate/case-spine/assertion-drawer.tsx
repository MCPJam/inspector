import { createContext, useRef, useState } from "react";
import { Plus } from "lucide-react";
import { useFeatureFlagEnabled } from "@/lib/feature-flags";
import { ROLE_LEGEND } from "@/components/evals/suite-scorer-table-model";
import { useEvalRecordedCasesEnabled } from "@/hooks/use-decision-recording";
import { Button } from "@mcpjam/design-system/button";
import { Input } from "@mcpjam/design-system/input";
import {
  Sheet,
  SheetTrigger,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@mcpjam/design-system/sheet";
import {
  SYNTHETIC_MONITOR_KINDS,
  type PredicateKind,
} from "@/shared/predicate-kinds";
import {
  ADD_SECTIONS,
  EVAL_ADD_CATALOG,
  isRecordedCaseEntry,
  type EvalAddChoice,
  type EvalAddEntry,
} from "@/components/evals/eval-add-catalog";
export const AssertionDrawerContainer = createContext<HTMLElement | null>(null);

type EvalAddChoicesProps = {
  onSelect: (choice: EvalAddChoice) => void;
  authorableKinds?: readonly PredicateKind[];
  kinds?: readonly PredicateKind[];
  wholeRunOnly?: boolean;
  allowWidgetChecks?: boolean;
  allowRouteChecks?: boolean;
  /** Narrows the catalog to what one section accepts. */
  filter?: (entry: EvalAddEntry) => boolean;
  /** Offers the Agent step; only the steps editor places one. */
  agentSteps?: boolean;
  searchLabel?: string;
};

export function EvalAddDrawer({
  onSelect,
  className,
  triggerLabel = "Add",
  primary = false,
  onOutcomeFocus,
  onPromptFocus,
  title = "Add actions or assertions",
  description = "Choose what happens next or what this test verifies.",
  ariaLabel,
  ...choices
}: EvalAddChoicesProps & {
  className?: string;
  triggerLabel?: string;
  primary?: boolean;
  onOutcomeFocus?: () => void;
  onPromptFocus?: () => void;
  /** Replaces "Add actions or assertions". */
  title?: string;
  /** Replaces "Choose what happens next or what this test verifies." */
  description?: string;
  /** Trigger aria-label; triggerLabel when absent. */
  ariaLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const outcomeSelected = useRef(false);
  const promptSelected = useRef(false);
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button
          type="button"
          variant={primary ? "default" : "outline"}
          size="sm"
          className={`gap-1.5 ${primary ? "" : "border-dashed"} ${className ?? ""}`}
          aria-label={ariaLabel ?? triggerLabel}
        >
          <Plus className="size-3.5" aria-hidden />
          {triggerLabel}
        </Button>
      </SheetTrigger>
      <SheetContent
        side="right"
        className="w-full gap-0 bg-popover text-popover-foreground sm:max-w-lg"
        onCloseAutoFocus={(event) => {
          if (outcomeSelected.current) {
            event.preventDefault();
            outcomeSelected.current = false;
            onOutcomeFocus?.();
          } else if (promptSelected.current && onPromptFocus) {
            event.preventDefault();
            promptSelected.current = false;
            onPromptFocus();
          }
        }}
      >
        <SheetHeader className="shrink-0 pr-12">
          <SheetTitle>{title}</SheetTitle>
          <SheetDescription>{description}</SheetDescription>
        </SheetHeader>
        <EvalAddChoices
          {...choices}
          onSelect={({ choice }) => {
            outcomeSelected.current = choice.kind === "outcome";
            promptSelected.current =
              choice.kind === "step" && choice.stepKind === "prompt";
            setOpen(false);
            if (!outcomeSelected.current) onSelect(choice);
          }}
        />
      </SheetContent>
    </Sheet>
  );
}

export function EvalAddChoices({
  onSelect,
  authorableKinds,
  kinds,
  wholeRunOnly = false,
  allowWidgetChecks = true,
  allowRouteChecks = false,
  filter,
  agentSteps = false,
  searchLabel,
  placementGroups,
}: Omit<EvalAddChoicesProps, "onSelect"> & {
  onSelect: (entry: EvalAddEntry) => void;
  placementGroups?: { inline: string; "whole-run": string };
}) {
  const [search, setSearch] = useState("");
  const monitors = useFeatureFlagEnabled("synthetic-monitors");
  const recordedCases = useEvalRecordedCasesEnabled();
  const reason = (item: EvalAddEntry) => {
    if (item.choice.kind !== "check") return undefined;
    if (SYNTHETIC_MONITOR_KINDS.has(item.choice.predicateKind) && !monitors)
      return "Requires synthetic monitors";
    return undefined;
  };
  const sectionOf = (item: EvalAddEntry) =>
    placementGroups && item.scope !== "outcome"
      ? placementGroups[item.scope]
      : item.section;
  const sections = placementGroups
    ? [placementGroups.inline, placementGroups["whole-run"]]
    : ADD_SECTIONS;
  const entries = EVAL_ADD_CATALOG.filter((item) => {
    if (item.choice.kind === "route-check" && !allowRouteChecks) return false;
    if (isRecordedCaseEntry(item) && !recordedCases) return false;
    if (item.choice.kind === "step" && item.choice.stepKind === "agent" && !agentSteps)
      return false;
    if (filter && !filter(item)) return false;
    if (
      wholeRunOnly &&
      item.choice.kind !== "check" &&
      !(allowWidgetChecks && item.choice.kind === "widget-check")
    )
      return false;
    if (
      kinds &&
      item.choice.kind === "check" &&
      !kinds.includes(item.choice.predicateKind)
    )
      return false;
    return `${item.label} ${item.section} ${sectionOf(item)} ${item.key} ${item.scope === "whole-run" || wholeRunOnly ? "After the run" : "After this action"} ${item.advisory ? ROLE_LEGEND.advisory.label : ""} ${reason(item) ?? ""}`
      .toLowerCase()
      .includes(search.trim().toLowerCase());
  });
  return (
    <div className="flex min-h-0 flex-col">
      <div className="px-4 pb-3">
        <Input
          autoFocus={!placementGroups}
          aria-label={searchLabel ?? "Filter steps and assertions"}
          placeholder={
            searchLabel ? `${searchLabel}…` : "Search all actions or assertions…"
          }
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          className="bg-popover"
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain space-y-5 px-4 pb-4">
        {sections.map((section) => {
          const items = entries.filter((entry) => sectionOf(entry) === section);
          if (!items.length) return null;
          return (
            <section key={section} aria-label={section}>
              <h3 className="mb-1 text-xs font-semibold text-muted-foreground">
                {section}
              </h3>
              <div className="space-y-1">
                {items.map((item) => {
                  const disabledReason = reason(item);
                  return (
                    <div key={item.key}>
                      <button
                        type="button"
                        disabled={
                          !!disabledReason ||
                          (item.choice.kind === "check" &&
                            !!authorableKinds &&
                            !authorableKinds.includes(
                              item.choice.predicateKind,
                            ))
                        }
                        data-testid={`add-step-item-${item.key}`}
                        onClick={() => onSelect(item)}
                        className="flex w-full items-start gap-3 rounded-md px-2 py-2 text-left hover:bg-accent focus-visible:outline-ring disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        <item.Icon
                          className={`mt-0.5 size-4 shrink-0 ${item.choice.kind === "step" ? "text-info" : "text-success"}`}
                          aria-hidden
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block text-sm font-medium">
                            {item.label}
                          </span>
                          <span className="block text-xs text-muted-foreground">
                            {disabledReason ??
                              (item.scope === "outcome"
                                ? "Edit the existing expected outcome"
                                : item.choice.kind === "step"
                                  ? "After an action"
                                  : item.choice.kind === "widget-check"
                                    ? "Check the live view at this point"
                                    : wholeRunOnly ||
                                        item.scope === "whole-run"
                                      ? "After the run"
                                      : "After this action")}
                            {item.advisory ? ` · ${ROLE_LEGEND.advisory.label}` : ""}
                          </span>
                        </span>
                      </button>
                    </div>
                  );
                })}
              </div>
            </section>
          );
        })}
        {!entries.length && (
          <p className="py-4 text-sm text-muted-foreground">
            {searchLabel ? "No matches." : "No matching actions or assertions."}
          </p>
        )}
      </div>
    </div>
  );
}
