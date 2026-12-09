import { Button } from "@mcpjam/design-system/button";
import { ChevronRight, CircleAlert } from "lucide-react";
import type { ComponentProps } from "react";
import type { HostThemeMode } from "@/lib/client-styles";
import { resolveHostLogoByName } from "@/lib/host-logo";
import { runClientLogo } from "../evals/helpers";
import type { EvalIteration } from "../evals/types";
import {
  resultCounts,
  type RunResultsMatrixData,
} from "./run-results-matrix-model";
import type { MatrixTarget } from "./run-result-pages/result-page-links";

export type RunCaseLinkProps = (
  caseKey: string,
  target: MatrixTarget,
) => Pick<ComponentProps<"a">, "href" | "onClick">;

export function RunReviewQueue({
  rows,
  targets,
  matchesCellStatus,
  caseLinkProps,
  onInspectCase,
  theme,
}: {
  rows: RunResultsMatrixData["rows"];
  targets: readonly MatrixTarget[];
  matchesCellStatus: (items: readonly EvalIteration[]) => boolean;
  caseLinkProps?: RunCaseLinkProps;
  onInspectCase: (caseKey: string, target: MatrixTarget) => void;
  theme: HostThemeMode;
}) {
  // A row can match the status filter through only one of its targets.
  const cases = rows.flatMap((row) => {
    const failures = targets.flatMap((target) => {
      const items = target.cells.get(row.key);
      if (!items || !matchesCellStatus(items)) return [];
      const failed = resultCounts(items).failed;
      return failed ? [{ target, failed }] : [];
    });
    return failures.length ? [{ row, failures }] : [];
  });
  if (!cases.length) return null;

  const failed = cases.reduce(
    (total, entry) =>
      total + entry.failures.reduce((sum, cell) => sum + cell.failed, 0),
    0,
  );

  return (
    <aside
      aria-label="Needs review"
      className="min-w-0 rounded-lg border bg-card text-card-foreground"
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b px-3 py-2">
        <CircleAlert className="size-4 shrink-0 text-destructive" aria-hidden />
        <h3 className="text-sm font-semibold">Needs review</h3>
        <p className="text-xs tabular-nums text-foreground">
          {failed} failed {failed === 1 ? "iteration" : "iterations"}
        </p>
      </div>
      <ul className="max-h-40 divide-y overflow-y-auto px-3">
        {cases.map(({ row, failures }) => (
          <li
            key={row.key}
            className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 py-2"
          >
            <h4 className="min-w-0 flex-[1_1_9rem] text-sm font-medium [overflow-wrap:anywhere]">
              {row.title}
            </h4>
            <ul className="flex min-w-0 max-w-full flex-wrap gap-1.5">
              {failures.map(({ target, failed }) => {
                const label = `${target.client} · ${target.model}`;
                const content = (
                  <>
                    <img
                      src={
                        runClientLogo(target.run, theme) ??
                        resolveHostLogoByName(target.client, theme)
                      }
                      alt=""
                      className="size-4 shrink-0 object-contain"
                    />
                    <span className="min-w-0 truncate" title={label}>
                      {label}
                    </span>
                    <span className="shrink-0 border-l pl-1.5 tabular-nums">
                      {failed} failed
                    </span>
                    <ChevronRight
                      className="size-3.5 shrink-0 text-muted-foreground"
                      aria-hidden
                    />
                  </>
                );
                return (
                  <li key={target.key} className="max-w-full">
                    <Button
                      variant="outline"
                      size="sm"
                      className="max-w-full justify-start shadow-none focus-visible:ring-inset"
                      aria-label={`Review ${row.title} on ${label}`}
                      asChild={Boolean(caseLinkProps)}
                      {...(!caseLinkProps
                        ? {
                            type: "button",
                            onClick: () => onInspectCase(row.key, target),
                          }
                        : {})}
                    >
                      {caseLinkProps ? (
                        <a {...caseLinkProps(row.key, target)}>{content}</a>
                      ) : (
                        content
                      )}
                    </Button>
                  </li>
                );
              })}
            </ul>
          </li>
        ))}
      </ul>
    </aside>
  );
}
