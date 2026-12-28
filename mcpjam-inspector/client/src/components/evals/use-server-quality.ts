import { useInsight } from "./use-insight";
import type { EvalSuiteRun } from "./types";

/**
 * Read saved tool reports and share the Findings request lifecycle. Omitting
 * mode on this mutation would still request the legacy report.
 */
export function useServerQuality(run: EvalSuiteRun | null) {
  const hook = useInsight(
    run,
    {
      getStatus: (r) => r.serverQualityStatus,
      getResult: (r) => r.serverQuality,
      requestMutation: "serverQuality:requestServerQuality",
      cancelMutation: "serverQuality:cancelServerQuality",
    },
    { autoRequest: false },
  );

  const requestFindings: (force: boolean, args: { mode: "findings" }) => void =
    hook.requestInsight;
  return {
    canRequest: hook.canRequest,
    error: hook.error,
    unavailable: hook.unavailable,
    requestFindings,
    pending: hook.pending,
    failedGeneration: hook.failedGeneration,
    result: hook.result,
  };
}
