// The run page's script, with its stylesheet inlined, is pushed into the
// browser of every swarm and eval run. The budget is set from the measured
// size with some headroom. Raise it on purpose, in the PR that needs it.
export const PAGE_BUNDLE_BUDGET_BYTES = 4352 * 1024;

// The run page on the client page (`client-page-swarms`), pushed in its place:
// the conversation, the composer and the MCP Apps renderer. HARN-266's tracer
// measured 8,552.0 KiB; the budget leaves the page's 10% of headroom.
export const CLIENT_PAGE_BUNDLE_BUDGET_BYTES = 9408 * 1024;

/** The message the build fails with when a page is over its budget, else null. */
export function pageBundleOverBudget(
  bytes,
  budget = PAGE_BUNDLE_BUDGET_BYTES,
  budgetName = "PAGE_BUNDLE_BUDGET_BYTES",
) {
  if (bytes <= budget) return null;
  const kib = (n) => `${(n / 1024).toFixed(1)} KiB`;
  return (
    `The browser harness page is ${kib(bytes)}, over its ${kib(budget)} budget. ` +
    `Every run's browser loads it: shrink it, or raise ${budgetName} ` +
    "in scripts/browser-harness-budget.mjs on purpose."
  );
}

export function clientPageBundleOverBudget(
  bytes,
  budget = CLIENT_PAGE_BUNDLE_BUDGET_BYTES,
) {
  return pageBundleOverBudget(bytes, budget, "CLIENT_PAGE_BUNDLE_BUDGET_BYTES");
}
