export const ITERATION_TABS = [
  "scorecard",
  "steps",
  "chat",
  "tools",
  "trace",
  "replay",
  "raw",
] as const;
export type IterationTab = (typeof ITERATION_TABS)[number];

/** A result page under a run: `caseKey` is the grid row key (`matrixCaseKey`). */
export type RunResultPageRoute = {
  caseKey: string;
  target?: string;
  iterationId?: string;
  tab?: IterationTab;
};

export type SuiteOverviewView =
  "runs" | "test-cases" | "executions" | "cross-host";

/**
 * Unified eval routes for both Evaluate modes: Suites (`/evals`) and Runs
 * (`/evals/runs`). Runs-only shapes (`commit-detail`, `fromCommit`) are
 * omitted from Suites URLs at runtime.
 */

/** The Suite settings tabs that have their own address. */
export type SuiteSettingsTab = "settings" | "evaluators";

export type EvalRoute =
  | {
      type: "list";
      /** The Runs tab at `?view=runs`; read only when `eval-suites-landing` is on. */
      view?: "runs";
    }
  | { type: "create" }
  /** Frontend-first preview of suites we'd generate from a connected server. */
  | { type: "eval-server"; serverId: string }
  | {
      type: "suite-overview";
      suiteId: string;
      view?: SuiteOverviewView;
      /** CI: commit sidebar when drilling from Group by commit */
      fromCommit?: string;
      /**
       * Open the import review on one authoring job's drafts.
       *
       * How an API import hands its unfinished cases back to a person: the
       * reply's `reviewUrl` carries this, and the drafts are read from the
       * job rather than from whatever this browser happens to remember.
       */
      importJob?: string;
    }
  | {
      type: "run-detail";
      suiteId: string;
      runId: string;
      iteration?: string;
      /** Drill into a test case's iterations within this run. */
      testCaseId?: string;
      insightsFocus?: boolean;
      compareToRunId?: string;
      comparison?: boolean;
      resultPage?: RunResultPageRoute;
    }
  | { type: "test-detail"; suiteId: string; testId: string; iteration?: string }
  | {
      type: "test-edit";
      suiteId: string;
      testId: string;
      /** Deep-link: open compare run surface (same as View results) when iterations exist. */
      openCompare?: boolean;
      checks?: boolean;
      /** Deep-link: prefer the clicked iteration/session when hydrating compare results. */
      iteration?: string;
      /** Return to the Eval my server first-run preview after editing. */
      fromEvalServer?: string;
    }
  | {
      type: "suite-edit";
      suiteId: string;
      fromCaseChecks?: string;
      /** Suite settings tab; absent means Settings. */
      tab?: SuiteSettingsTab;
    }
  | {
      type: "commit-detail";
      commitSha: string;
      suite?: string;
      iteration?: string;
    };
