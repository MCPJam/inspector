// The run page's script, with its stylesheet inlined, is pushed into the
// browser of every swarm and eval run. The budget is set from the measured
// size with some headroom. Raise it on purpose, in the PR that needs it.
export const PAGE_BUNDLE_BUDGET_BYTES = 4352 * 1024;

/** The message the build fails with when the page is over budget, else null. */
export function pageBundleOverBudget(bytes, budget = PAGE_BUNDLE_BUDGET_BYTES) {
  if (bytes <= budget) return null;
  const kib = (n) => `${(n / 1024).toFixed(1)} KiB`;
  return (
    `The browser harness page is ${kib(bytes)}, over its ${kib(budget)} budget. ` +
    "Every run's browser loads it: shrink it, or raise PAGE_BUNDLE_BUDGET_BYTES " +
    "in scripts/browser-harness-budget.mjs on purpose."
  );
}
