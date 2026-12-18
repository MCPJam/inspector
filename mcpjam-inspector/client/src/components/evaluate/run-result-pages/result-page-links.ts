import { createContext, useContext, useMemo, useState, type MouseEvent } from "react";
import { previewResultOrigin, withPreviewResultOrigin } from "../authoring/preview-result-navigation";
import { UNSAFE_LocationContext } from "react-router";
import {
  buildEvaluatePath,
  navigateApp,
  scopeNavigationTarget,
  useCurrentLocationState,
} from "@/lib/app-navigation";
import type { RunResultPageRoute } from "@/lib/eval-route-types";
import { useRunResultPagesEnabled } from "@/hooks/use-run-result-pages-enabled";
import type { RunResultsMatrixData } from "../run-results-matrix-model";
import type { IterationVia } from "./run-view-events";
import { forgetRunView } from "./run-view-memory";

export type MatrixTarget = RunResultsMatrixData["targets"][number];
export type RunRef = {
  suiteId: string;
  runId: string;
  origin?: ReturnType<typeof previewResultOrigin>;
};

export const PreviewResultSearch = createContext("");

export function useResultRunRef(suiteId: string, runId: string): RunRef {
  const search = useContext(PreviewResultSearch);
  return useMemo(() => ({
    suiteId,
    runId,
    origin: search ? previewResultOrigin(search, suiteId) : null,
  }), [suiteId, runId, search]);
}

export const FROM_GRID_STATE = { runResultVia: "grid" } as const;
export const FROM_PAGER_STATE = { runResultVia: "pager" } as const;
/** Back to the grid from a result page's breadcrumb, which keeps its state. */
export const BACK_TO_GRID_STATE = { restoreRunView: true } as const;

/** A history entry keeps its state, so `via` is fixed for the whole view. */
export function viaFromState(state: unknown): IterationVia {
  const via =
    typeof state === "object" && state !== null && "runResultVia" in state
      ? state.runResultVia
      : undefined;
  return via === "grid" || via === "pager" ? via : "link";
}

/** Sibling runs can share a target key, so the run id names the column too. */
export function targetParam(target: MatrixTarget): string {
  return `${target.run._id}~${target.targetKey}`;
}

export function findTarget(
  targets: readonly MatrixTarget[],
  param: string,
): MatrixTarget | undefined {
  const split = param.indexOf("~");
  if (split < 0) return undefined;
  const runId = param.slice(0, split);
  const targetKey = param.slice(split + 1);
  return targets.find(
    (target) => target.run._id === runId && target.targetKey === targetKey,
  );
}

export function resultPath(run: RunRef, resultPage?: RunResultPageRoute): string {
  const { suiteId, runId, origin } = run;
  const path = buildEvaluatePath({ type: "run-detail", suiteId, runId, resultPage });
  return origin ? withPreviewResultOrigin(path, origin) : path;
}

export function resultHref(run: RunRef, resultPage?: RunResultPageRoute) {
  return scopeNavigationTarget(resultPath(run, resultPage));
}

export function openResult(
  run: RunRef,
  resultPage?: RunResultPageRoute,
  options?: { replace?: boolean; state?: unknown },
): void {
  navigateApp(resultPath(run, resultPage), options);
}

/** Modified and middle clicks stay with the browser, so results open in new tabs. */
export function followLink(
  event: MouseEvent<HTMLAnchorElement>,
  go: () => void,
): void {
  if (
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  )
    return;
  event.preventDefault();
  go();
}

export function useCaseResultLinks(run: { suiteId: string; _id: string }) {
  const ref = useResultRunRef(run.suiteId, run._id);
  const enabled = useRunResultPagesEnabled();
  const navigationType = useContext(UNSAFE_LocationContext)?.navigationType;
  const state = useCurrentLocationState();
  // Grid memory is for Back, Forward and the result page's crumb; any other
  // arrival, such as opening the run from the runs list, starts clean.
  useState(() => {
    const returning =
      navigationType === "POP" ||
      (typeof state === "object" &&
        state !== null &&
        "restoreRunView" in state);
    if (!returning) forgetRunView(run._id);
    return null;
  });
  if (enabled !== true) return {};
  const page = (caseKey: string, target: MatrixTarget | null, iterationId?: string) => ({
    caseKey,
    iterationId,
    ...(target ? { target: targetParam(target) } : {}),
  });
  return {
    caseResultHref: (caseKey: string, target: MatrixTarget | null, iterationId?: string) =>
      resultHref(ref, page(caseKey, target, iterationId)),
    onOpenCaseResult: (caseKey: string, target: MatrixTarget | null, iterationId?: string) =>
      openResult(ref, page(caseKey, target, iterationId), { state: FROM_GRID_STATE }),
    // The pages read back what the grid showed, so only they keep it.
    viewMemoryRunId: run._id,
  };
}
