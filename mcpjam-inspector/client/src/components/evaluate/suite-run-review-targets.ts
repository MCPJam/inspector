import {
  compactModelIdTail,
  trimOrUndefined,
} from "@/lib/environment-label";
import { reasoningEffortLabel } from "@/components/effort/effort-control";
import type { ProjectEnvironmentView } from "@/hooks/useProjectEnvironments";
import type { EvalSuite } from "../evals/types";

export type ReviewEnvironment = Pick<
  ProjectEnvironmentView,
  | "environmentId"
  | "hostId"
  | "modelId"
  | "modelSelection"
  | "name"
  | "serverAttachmentId"
  | "skillSelection"
  | "secretSelection"
  | "computerEnvironmentId"
> &
  Partial<Pick<ProjectEnvironmentView, "revision">>;

export function suiteReviewTargets(
  suite: EvalSuite,
  environments: readonly ReviewEnvironment[],
  names: ReadonlyMap<string, string | null>,
) {
  if (suite.environmentIds?.length)
    return suite.environmentIds.map((id) => {
      const environment = environments.find(
        (item) => item.environmentId === id,
      );
      return {
        id,
        client: environment
          ? (names.get(environment.hostId) ??
            `Client …${environment.hostId.slice(-6)}`)
          : `Environment …${id.slice(-6)}`,
        model: environment?.modelId
          ? `${compactModelIdTail(environment.modelId)}${
              environment.modelSelection?.settings?.reasoningEffort
                ? ` · ${reasoningEffortLabel(environment.modelSelection.settings.reasoningEffort)}`
                : ""
            }`
          : "Client default",
        detail: trimOrUndefined(environment?.name),
      };
    });
  if (suite.hostAttachments?.length)
    return suite.hostAttachments.map((host) => ({
      id: host.namedHostId,
      client:
        names.get(host.namedHostId) ??
        host.hostName ??
        `Client …${host.namedHostId.slice(-6)}`,
      model: "Case models",
      detail: undefined,
    }));
  return [
    {
      // Fallback for older suites; the backend self-heals on launch.
      id: "suite-default",
      client: "Suite configuration",
      model: "Case models",
      detail: undefined,
    },
  ];
}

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
