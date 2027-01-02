import { defineConfig } from "vitest/config";
import client from "./vitest.config";

// Existing suites keep their paths for CI filters and saved commands. New
// suites opt in by name. Keep components and storage tests in jsdom.
export const nodeTests = [
  "**/__tests__/**/*.node.test.ts",
  ...[
    "build-suite-run-plans",
    "case-name-utils",
    "case-save-payload",
    "cell-metric-strip-data",
    "compare-playground-helpers",
    "compare-playground-helpers.property",
    "count-suite-run-plans",
    "eval-cost",
    "eval-stream-reducer",
    "eval-stream-reducer.property",
    "filter-options",
    "group-case-iterations",
    "group-runs-by-commit",
    "helpers-commit-groups",
    "helpers-explore-sort",
    "helpers-generation-environment",
    "helpers-percentiles",
    "helpers-run-metric-source",
    "helpers-sandbox-pin",
    "helpers-status-border",
    "iteration-token-usage",
    "metric-strip-data",
    "pass-criteria-match-options",
    "pass-rate-trend",
    "projected-trace-ranges",
    "replay-eligibility",
    "run-chart-data",
    "run-metrics",
    "run-pass-rate-changes",
    "spec-preview-trace.property",
    "suite-grading-model",
    "suite-scorer-table-model",
    "suite-settings-draft",
    "turn-trace-spans",
  ].map((name) => `src/components/evals/__tests__/${name}.test.ts`),
  ...[
    "billing-checkout-intent-guard",
    "billing-entitlements",
    "billing-entitlements.property",
    "billing-staff-plan",
    "eval-route-url",
    "eval-route-url.property",
  ].map((name) => `src/lib/__tests__/${name}.test.ts`),
];

export default defineConfig({
  ...client,
  test: {
    ...client.test,
    include: nodeTests,
    environment: "node",
    setupFiles: [],
    clearMocks: true,
  },
});
