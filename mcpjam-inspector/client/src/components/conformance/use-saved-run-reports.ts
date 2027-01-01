/**
 * The suite reports of a saved conformance run, read once per page and shared
 * by the advice section and the suite rows.
 */
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import { fetchArtifact } from "@/lib/artifact-urls";
import { reportAdviceGroups } from "./ConformanceAdvice";

/** One check of a saved suite, as its report stores it. */
export type SavedReportCase = {
  aiAutofilled?: boolean;
  id: string;
  title: string;
  status: string;
  skipReason?: string;
  description?: string;
  durationMs?: number;
  error?: string;
  details?: unknown;
  /** Left out of the score: a profile's pending check or an unscored OAuth step. */
  pending?: boolean;
};

/** A saved suite report, as far as the run page reads it. */
export type SavedReportJson = {
  groups?: Array<{ cases?: SavedReportCase[] }>;
  advisories?: unknown;
  passedAdvisories?: unknown;
};

/** Read one suite's report from its link, once per suite. */
export type LoadReport = (
  suiteKind: string,
  url: string,
) => Promise<SavedReportJson>;

/**
 * Each saved suite's report, fetched once and shared by the advice section
 * and the suite's checks. Read on page load, not when a suite opens: the
 * advice count is one of the first things the page shows.
 */
export function useSavedRunReports(
  runId: string,
  reports: ReadonlyArray<{
    suiteKind: string;
    reportUrl?: string | null;
    revision?: string;
  }>,
) {
  // Keyed by run too: the page can move to another run without remounting.
  const cache = useRef(new Map<string, Promise<SavedReportJson>>());
  const [cases, setCases] = useState<Record<string, SavedReportCase[]>>({});
  const [advisories, setAdvisories] = useState<
    Record<string, Pick<SavedReportJson, "advisories" | "passedAdvisories">>
  >({});
  // Signed URLs rotate even when the report is unchanged. Checkpoints
  // change the report hash, so readers only reload for new evidence.
  const eventsRevision = reports.find(
    (r) => r.suiteKind === "events",
  )?.revision;
  const keyFor = useCallback(
    (suite: string) =>
      JSON.stringify([
        runId,
        suite,
        suite === "events" ? eventsRevision : null,
      ]),
    [runId, eventsRevision],
  );
  const loadReport = useCallback<LoadReport>(
    (suiteKind, url) => {
      const key = keyFor(suiteKind);
      const cached = cache.current.get(key);
      if (cached) return cached;
      const pending = fetchArtifact(url).then((response) => {
        // An expired link answers with an error body; never show that as the
        // report. `fetchArtifact` renews the link and retries once.
        if (!response.ok) {
          throw new Error(
            "Saved report did not load. Try again or pick another run.",
          );
        }
        return response.json() as Promise<SavedReportJson>;
      });
      cache.current.set(key, pending);
      pending.then(
        // Whichever caller loads it, page or suite row, the advice shows.
        (json) => {
          setAdvisories((current) => ({
            ...current,
            [key]: {
              advisories: json.advisories,
              passedAdvisories: json.passedAdvisories,
            },
          }));
          setCases((current) => ({
            ...current,
            [key]: (json.groups ?? []).flatMap((group) => group.cases ?? []),
          }));
        },
        // A failure is not kept: opening the suite later tries again.
        () => {
          if (cache.current.get(key) === pending) cache.current.delete(key);
        },
      );
      return pending;
    },
    [keyFor],
  );

  // Reread when a report arrives or changes, independent of link renewal.
  const withReport = reports
    .filter((r) => r.reportUrl)
    .map((r) => keyFor(r.suiteKind))
    .join(",");
  const fetchReports = useEffectEvent(() => {
    for (const { suiteKind, reportUrl } of reports) {
      if (reportUrl)
        void loadReport(suiteKind, reportUrl).catch(() => {
          // The suite row offers another attempt when opened.
        });
    }
  });
  useEffect(() => {
    fetchReports();
  }, [withReport]);

  const advice = reportAdviceGroups(
    reports.map((report) => ({
      suiteKind: report.suiteKind,
      ...advisories[keyFor(report.suiteKind)],
    })),
  );
  return {
    advice,
    loadReport,
    cases: reports
      .filter(
        (report) =>
          report.suiteKind === "protocol" || report.suiteKind === "oauth",
      )
      .flatMap((report) => cases[keyFor(report.suiteKind)] ?? []),
  };
}
