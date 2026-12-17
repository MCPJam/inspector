import type { EvalSuite } from "../evals/types";

export function selectReviewTargets(
  suite: EvalSuite,
  selected: readonly string[],
): EvalSuite {
  if (selected.length === 0)
    throw new Error("Select at least one client and model.");
  const filtered = suite.environmentIds?.length
    ? {
        ...suite,
        environmentIds: suite.environmentIds.filter((id) =>
          selected.includes(id),
        ),
      }
    : suite.hostAttachments?.length
      ? {
          ...suite,
          hostAttachments: suite.hostAttachments.filter((host) =>
            selected.includes(host.namedHostId),
          ),
        }
      : suite;
  if (
    (suite.environmentIds?.length && !filtered.environmentIds?.length) ||
    (suite.hostAttachments?.length &&
      !suite.environmentIds?.length &&
      !filtered.hostAttachments?.length)
  )
    throw new Error(
      "The selected targets are no longer attached to this suite.",
    );
  return filtered;
}
