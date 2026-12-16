import { Link } from "react-router";
import { Badge } from "@mcpjam/design-system/badge";
import { Button } from "@mcpjam/design-system/button";
import { buildProjectPath } from "@/lib/project-route";

export type PreviewTab =
  "benchmarks" | "personas" | "coverage" | "experiments" | "journeys";

const tabs = [
  { id: "benchmarks", label: "Benchmarks", path: "/evaluate/preview" },
  { id: "personas", label: "Personas", path: "/evaluate/preview/personas" },
  { id: "coverage", label: "Coverage", path: "/evaluate/preview?tab=coverage" },
  {
    id: "experiments",
    label: "Experiments",
    path: "/evaluate/preview?tab=experiments",
  },
] as const;

export function PreviewNavigation({
  projectId,
  activeTab,
  personaCount,
  showExperiments = false,
  benchmarkId,
}: {
  projectId: string;
  activeTab: PreviewTab;
  personaCount?: number;
  showExperiments?: boolean;
  benchmarkId?: string | null;
}) {
  return (
    <nav
      aria-label="Evals Preview"
      className="flex flex-wrap gap-2 border-b pb-3"
    >
      {tabs
        .filter(({ id }) => id !== "experiments" || showExperiments === true)
        .map(({ id, label, path }) => (
          <Button
            key={id}
            variant={activeTab === id ? "secondary" : "ghost"}
            size="sm"
            asChild
          >
            <Link
              to={buildProjectPath(
                projectId,
                benchmarkId && id !== "experiments"
                  ? `${path}${path.includes("?") ? "&" : "?"}${new URLSearchParams({ benchmark: benchmarkId })}`
                  : path,
              )}
              aria-current={activeTab === id ? "page" : undefined}
            >
              {label}{" "}
              {id === "personas" && personaCount !== undefined && (
                <Badge variant="outline">{personaCount}</Badge>
              )}
            </Link>
          </Button>
        ))}
    </nav>
  );
}

/** Editor links retain their panel's filters and origin without accepting a return URL. */
export function previewEditorSearch(
  search: URLSearchParams,
  goalId: string,
  revisionId?: string,
) {
  const next = new URLSearchParams(search);
  next.set("goal", goalId);
  if (revisionId) next.set("revision", revisionId);
  else next.delete("revision");
  return next;
}

export function previewPanelSearch(search: URLSearchParams) {
  const next = new URLSearchParams(search);
  next.delete("goal");
  next.delete("revision");
  next.delete("case");
  return next;
}
