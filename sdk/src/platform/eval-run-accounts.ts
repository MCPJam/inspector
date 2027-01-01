import type { PlatformEvalRun, PlatformEvalRunAccount } from "./types.js";

/**
 * The accounts a run used because its launch chose them with `accounts`. A
 * case's, the suite's or a server's default choice is read again by the next
 * run; these are not, so repeating or resuming the run has to name them.
 */
export function accountsChosenForRun(
  run: Pick<PlatformEvalRun, "accounts">,
): PlatformEvalRunAccount[] {
  return (run.accounts ?? []).filter((account) =>
    account.cases?.some((entry) => entry.source === "run"),
  );
}
