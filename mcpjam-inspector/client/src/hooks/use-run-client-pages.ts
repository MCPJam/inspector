import { useMemo } from "react";
import { useQueries } from "convex/react";
import type { FunctionReference } from "convex/server";
import {
  runClientPage,
  type RecordedRun,
  type RunClientPage,
} from "@/lib/client-page-labels";

/** A by-id read whose answer is the run document, record and all. */
export type RunRecordQuery = FunctionReference<
  "query",
  "public",
  { runId: string },
  RecordedRun | null
>;

function isRecord(value: unknown): value is RecordedRun {
  return typeof value === "object" && value !== null && !(value instanceof Error);
}

/**
 * The client page each of `runIds` used, for a page that holds no record of
 * them, through the by-id read its own surface already makes, so Convex shares
 * the subscription with that surface. Undefined until every run has answered:
 * a label from some of them would pass those off as all of them.
 */
export function useRunClientPages(
  query: RunRecordQuery,
  runIds: readonly string[],
): ReadonlyMap<string, RunClientPage> | undefined {
  const key = [...new Set(runIds)].sort().join(",");
  // Convex keys its subscriptions by this object's identity; rebuild it only
  // when the requested runs change.
  const queries = useMemo(
    () =>
      Object.fromEntries(
        (key ? key.split(",") : []).map((runId) => [
          runId,
          { query, args: { runId } },
        ]),
      ),
    [query, key],
  );
  const results = useQueries(queries);
  return useMemo(() => {
    const pages = new Map<string, RunClientPage>();
    for (const runId of key ? key.split(",") : []) {
      const run: unknown = results[runId];
      if (!isRecord(run)) return undefined;
      pages.set(runId, runClientPage(run));
    }
    return pages;
  }, [key, results]);
}
