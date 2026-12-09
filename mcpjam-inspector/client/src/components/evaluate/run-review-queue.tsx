import { ChevronRight } from "lucide-react";
import type { ComponentProps } from "react";
import type { HostThemeMode } from "@/lib/client-styles";
import { resolveHostLogoByName } from "@/lib/host-logo";
import { runClientLogo } from "../evals/helpers";
import { resultCounts, type RunResultsMatrixData } from "./run-results-matrix-model";
import type { MatrixTarget } from "./run-result-pages/result-page-links";

export type RunCaseLinkProps = (
  caseKey: string,
  target: MatrixTarget,
) => Pick<ComponentProps<"a">, "href" | "onClick">;

export function RunReviewQueue({
  rows,
  targets,
  caseLinkProps,
  onInspectCase,
  theme,
}: {
  rows: RunResultsMatrixData["rows"];
  targets: readonly MatrixTarget[];
  caseLinkProps?: RunCaseLinkProps;
  onInspectCase: (caseKey: string, target: MatrixTarget) => void;
  theme: HostThemeMode;
}) {
  // Search, status, client and model have already scoped the visible matrix.
  const cases = rows.flatMap((row) => {
    const failures = targets.flatMap((target) => {
      const items = target.cells.get(row.key);
      const failed = items ? resultCounts(items).failed : 0;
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
      className="min-w-0 rounded-lg border bg-card p-3 text-card-foreground"
    >
      <h3 className="text-sm font-semibold">Needs review</h3>
      <p className="mt-0.5 text-xs text-muted-foreground">
        {failed} failed {failed === 1 ? "iteration" : "iterations"}
      </p>
      <ul className="mt-3 max-h-72 divide-y overflow-y-auto rounded-md border">
        {cases.map(({ row, failures }) => (
          <li key={row.key}>
            <h4 className="break-words px-2.5 py-2 text-xs font-semibold">
              {row.title}
            </h4>
            <ul>
              {failures.map(({ target, failed }) => {
                const props = {
                  "aria-label": `Review ${row.title} on ${target.client} · ${target.model}`,
                  className:
                    "flex w-full min-w-0 items-center gap-2 border-t px-2.5 py-2 text-left text-xs transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                };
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
                    <span className="min-w-0 flex-1 break-words">
                      <span className="block font-medium">{target.client}</span>
                      <span className="block text-muted-foreground">{target.model}</span>
                    </span>
                    <span className="shrink-0 tabular-nums text-muted-foreground">
                      {failed} failed
                    </span>
                    <ChevronRight
                      className="size-3.5 shrink-0 text-muted-foreground"
                      aria-hidden
                    />
                  </>
                );
                return (
                  <li key={target.key}>
                    {caseLinkProps ? (
                      <a {...props} {...caseLinkProps(row.key, target)}>
                        {content}
                      </a>
                    ) : (
                      <button
                        {...props}
                        type="button"
                        onClick={() => onInspectCase(row.key, target)}
                      >
                        {content}
                      </button>
                    )}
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
