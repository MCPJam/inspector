import type { RunTestCaseRequest } from "@/lib/apis/evals-api";
import type { EvalIteration } from "./types";

type RetryTarget = NonNullable<RunTestCaseRequest["retryTarget"]>;

export type QuickCompareRetryTarget = RetryTarget &
  ({ environmentId: string } | { namedHostId: string });

export function quickCompareRetryTarget(
  iteration: EvalIteration | null | undefined,
  suiteRunHostId?: string,
): QuickCompareRetryTarget | null {
  if (!iteration?.executionVenue) return null;

  const {
    environmentRef,
    quickRunEnvironment,
    testCaseSnapshot,
    metadata,
    executionVenue: venue,
  } = iteration;
  if (environmentRef || quickRunEnvironment) {
    const environmentId = environmentRef?.environmentId;
    const hostId = quickRunEnvironment?.hostId;
    const modelId = quickRunEnvironment?.effectiveModelId;
    if (!environmentId || !hostId || !modelId) return null;
    return { environmentId, revision: environmentRef.revision, hostId, modelId, venue };
  }

  const hostId =
    typeof metadata?.quickRunNamedHostId === "string"
      ? metadata.quickRunNamedHostId
      : suiteRunHostId;
  if (!hostId || !testCaseSnapshot?.provider || !testCaseSnapshot.model) {
    return null;
  }
  return {
    namedHostId: hostId,
    hostId,
    modelId: `${testCaseSnapshot.provider}/${testCaseSnapshot.model}`,
    venue,
  };
}
