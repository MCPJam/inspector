import { useState } from "react";
import { ArrowLeft, Plus } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { Input } from "@mcpjam/design-system/input";
import { cn } from "@mcpjam/design-system/cn";
import { useEvalRecordedCasesEnabled } from "@/hooks/use-decision-recording";
import { useFeatureFlagEnabled } from "@/lib/feature-flags";
import {
  PREDICATE_KIND_LABELS,
  rolesForPredicateKind,
  SYNTHETIC_MONITOR_KINDS,
  type PredicateKind,
} from "@/shared/predicate-kinds";
import { DECISION_CHECK_KINDS } from "../decision-check-fields";
import {
  ROLE_LEGEND,
  scorerLibraryCategories,
  type ScorerLibraryCategoryId,
} from "../suite-scorer-table-model";

export function useAssertionPickerKinds() {
  const monitors = useFeatureFlagEnabled("synthetic-monitors");
  const recordedCases = useEvalRecordedCasesEnabled();
  const categories = scorerLibraryCategories()
    .map((category) => ({
      ...category,
      kinds: category.kinds.filter(
        (kind) => recordedCases || !DECISION_CHECK_KINDS.has(kind),
      ),
    }))
    .filter(({ kinds }) => kinds.length > 0);
  return {
    categories,
    canAdd: (kind: PredicateKind) =>
      monitors || !SYNTHETIC_MONITOR_KINDS.has(kind),
  };
}

export function AssertionPicker({
  catalog,
  kinds,
  onSelect,
  onBack,
}: {
  catalog: ReturnType<typeof useAssertionPickerKinds>;
  kinds: readonly PredicateKind[];
  onSelect: (kind: PredicateKind) => void;
  onBack?: () => void;
}) {
  const [category, setCategory] = useState<ScorerLibraryCategoryId | "all">(
    "all",
  );
  const [search, setSearch] = useState("");
  const query = search.trim().toLowerCase();
  const matches = catalog.categories
    .filter(({ id }) => category === "all" || id === category)
    .map((group) => ({
      ...group,
      kinds: group.kinds.filter((kind) =>
        `${PREDICATE_KIND_LABELS[kind]} ${group.label}`
          .toLowerCase()
          .includes(query),
      ),
    }))
    .filter((group) => group.kinds.length > 0);

  return (
    <div className="space-y-3">
      {onBack ? (
        <Button type="button" size="sm" variant="ghost" onClick={onBack}>
          <ArrowLeft aria-hidden />
          Back to selected assertions
        </Button>
      ) : null}
      <div className="grid min-w-0 gap-4 sm:grid-cols-[10rem_minmax(0,1fr)]">
        <div
          role="group"
          aria-label="Assertion categories"
          className="flex flex-wrap content-start gap-1 sm:flex-col sm:border-r sm:border-border sm:pr-3"
        >
          {(
            [
              { id: "all", label: "All assertions" },
              ...catalog.categories,
            ] as const
          ).map(({ id, label }) => (
            <Button
              key={id}
              type="button"
              size="sm"
              variant="ghost"
              aria-pressed={category === id}
              onClick={() => setCategory(id)}
              className={cn(
                "justify-start",
                category === id && "bg-accent text-accent-foreground",
              )}
            >
              {label}
            </Button>
          ))}
        </div>
        <div className="min-w-0 space-y-4">
          <Input
            aria-label="Search assertions"
            placeholder="Search assertions…"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          {matches.map(({ id, label, kinds: entries }) => (
            <section key={id} aria-label={label}>
              <h3 className="mb-1 text-xs font-semibold text-muted-foreground">
                {label}
              </h3>
              <ul className="divide-y divide-border rounded-md border border-border">
                {entries.map((kind) => {
                  const reason = !catalog.canAdd(kind)
                    ? "Requires synthetic monitors"
                    : !kinds.includes(kind)
                      ? "Unavailable on this deployment"
                      : rolesForPredicateKind(kind).length === 1
                        ? ROLE_LEGEND.advisory.label
                        : null;
                  return (
                    <li key={kind}>
                      <button
                        type="button"
                        disabled={
                          !catalog.canAdd(kind) || !kinds.includes(kind)
                        }
                        onClick={() => onSelect(kind)}
                        className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-60"
                      >
                        <span className="min-w-0 flex-1">
                          {PREDICATE_KIND_LABELS[kind]}
                          {reason ? (
                            <span className="block text-xs text-muted-foreground">
                              {reason}
                            </span>
                          ) : null}
                        </span>
                        <Plus
                          className="size-3.5 shrink-0 text-muted-foreground"
                          aria-hidden
                        />
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
          {!matches.length ? (
            <p role="status" className="text-sm text-muted-foreground">
              No assertions match your search.
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}
