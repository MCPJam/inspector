import { PAGE_HEADER_TAB_CLASSNAME } from "@/components/shared/landing-page-header";
import { ViewModeSelector } from "@/components/shared/view-mode-selector";

export type RunPageTab = "results" | "review";

const TABS = [
  { value: "results", label: "Results" },
  { value: "review", label: "Review" },
] as const;

/** Results | Review under the run header. The tab lives in the URL (`?view=review`). */
export function RunPageTabs({
  value,
  onChange,
}: {
  value: RunPageTab;
  onChange: (tab: RunPageTab) => void;
}) {
  return (
    <div className="shrink-0 border-b border-border" data-testid="run-page-tabs">
      <ViewModeSelector<RunPageTab>
        className={PAGE_HEADER_TAB_CLASSNAME}
        ariaLabel="Run view"
        indicatorId="run-page-tabs"
        value={value}
        onChange={onChange}
        options={TABS}
      />
    </div>
  );
}
