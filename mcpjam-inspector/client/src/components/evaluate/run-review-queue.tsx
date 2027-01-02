import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@mcpjam/design-system/accordion";
import { CaseAccounts } from "./run-account-facts";
import { Button } from "@mcpjam/design-system/button";
import { ChevronRight, CircleAlert } from "lucide-react";
import type { ComponentProps } from "react";
import type { HostThemeMode } from "@/lib/client-styles";
import { resolveHostLogo } from "@/lib/host-logo";
import { isAccountLimitStoppedIteration } from "@/lib/limit-refusal-adapter";
import { runClientIdentity } from "../evals/helpers";
import type { EvalIteration } from "../evals/types";
import {
  resultCounts,
  type RunResultsMatrixData,
} from "./run-results-matrix-model";
import type { MatrixTarget } from "./run-result-pages/result-page-links";

export type RunCaseLinkProps = (
  caseKey: string,
  target: MatrixTarget,
  iterationId?: string,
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
  onInspectCase: (
    caseKey: string,
    target: MatrixTarget,
    iterationId: string,
  ) => void;
  theme: HostThemeMode;
}) {
  // A row can match the status filter through only one of its targets.
  let totalFailed = 0;
  const cases = rows.flatMap((row) => {
    let count = 0;
    const failures = targets.flatMap((target) => {
      const items = target.cells.get(row.key);
      if (!items || !matchesCellStatus(items)) return [];
      const failed = items.flatMap((item, index) =>
        !isAccountLimitStoppedIteration(item) && resultCounts([item]).failed
          ? [{ id: item._id, number: item.iterationNumber ?? index + 1 }]
          : [],
      );
      count += failed.length;
      return failed.length ? [{ target, failed }] : [];
    });
    totalFailed += count;
    return failures.length ? [{ row, failures, count }] : [];
  });
  if (!cases.length) return null;

  return (
    <aside
      aria-label="Needs review"
      className="min-w-0 rounded-lg border bg-card text-card-foreground"
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b px-3 py-2">
        <CircleAlert className="size-4 shrink-0 text-destructive" aria-hidden />
        <h3 className="text-sm font-semibold">Needs review</h3>
        <p className="text-xs tabular-nums text-foreground">
          {totalFailed} failed {totalFailed === 1 ? "iteration" : "iterations"}
        </p>
      </div>
      <Accordion
        className="max-h-72 overflow-y-auto"
        type="single"
        collapsible
        key={cases.length === 1 ? cases[0].row.key : "multi"}
        defaultValue={cases.length === 1 ? cases[0].row.key : undefined}
      >
        {cases.map(({ row, failures, count }) => (
          <AccordionItem key={row.key} value={row.key}>
            <AccordionTrigger className="items-center gap-2 px-3 py-2.5 hover:bg-muted/30 hover:no-underline">
              <span className="flex-1 [overflow-wrap:anywhere]">
                {row.title}
              </span>
              <span className="text-xs text-muted-foreground">
                {count} failed
              </span>
            </AccordionTrigger>
            <AccordionContent className="mx-3 grid gap-2 border-t pt-2 pb-2.5">
              {failures.map(({ target, failed }) => {
                const label = target.client + " · " + target.model;
                const hostStyle = runClientIdentity(target.run).hostStyle;
                return (
                  <div
                    key={target.key}
                    className="flex min-w-0 flex-wrap items-center gap-2"
                  >
                    <img
                      src={resolveHostLogo(
                        { name: target.client, hostStyle },
                        theme,
                      )}
                      alt=""
                      className="size-4 object-contain"
                    />
                    <span className="truncate" title={label}>
                      {label}
                    </span>
                    <CaseAccounts
                      run={target.run}
                      testCaseId={row.testCaseId}
                    />
                    <div className="ml-auto flex flex-wrap gap-1.5">
                      {failed.map(({ id, number }) => {
                        const link = caseLinkProps?.(row.key, target, id);
                        const content = (
                          <>
                            Iteration {number}
                            <ChevronRight aria-hidden />
                          </>
                        );
                        return (
                          <Button
                            key={id}
                            variant="outline"
                            size="sm"
                            asChild
                            aria-label={`Review ${row.title} on ${label}, iteration ${number}`}
                          >
                            {link ? (
                              <a {...link}>{content}</a>
                            ) : (
                              <button
                                type="button"
                                onClick={() =>
                                  onInspectCase(row.key, target, id)
                                }
                              >
                                {content}
                              </button>
                            )}
                          </Button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </AccordionContent>
          </AccordionItem>
        ))}
      </Accordion>
    </aside>
  );
}
