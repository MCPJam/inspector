import { useIsMemberActor } from "./use-is-member-actor";
import { useSoftQuery } from "./use-soft-query";
import { shouldQueryProjectId } from "./useProjects";

/** Only an explicit `true` offers preview. `undefined` means the answer is pending. */
export function useEvalsPreview(
  projectId: string | null | undefined,
  liveSkills = false,
): boolean | undefined {
  return useEvalsPreviewStatus(projectId, liveSkills).enabled;
}

export function useEvalsPreviewStatus(
  projectId: string | null | undefined,
  liveSkills = false,
) {
  const isMember = useIsMemberActor();
  const hasProject = !!projectId && shouldQueryProjectId(projectId);
  const { data, error } = useSoftQuery<boolean>(
    "featureAvailability:getProjectEvalsPreview",
    hasProject && isMember === true
      ? { projectId, ...(liveSkills ? { liveSkills } : {}) }
      : "skip",
  );

  if (!hasProject || isMember === false) return { enabled: false };
  if (error) return { enabled: false, error };
  return { enabled: isMember === undefined || data === undefined ? undefined : data === true };
}

/** The sidebar and old Climb links must agree on the destination. */
export function usePreviewNavigation(
  projectId: string | null | undefined,
  evalsBillingDenied?: boolean,
  evalsBillingPending?: boolean,
) {
  const built = import.meta.env.VITE_MCPJAM_PRIVATE_EVAL_AUTHORING === "true";
  const enabled = useEvalsPreview(built ? projectId : null);
  const preview = built && enabled;
  const experiments = preview && (evalsBillingPending ? undefined : !evalsBillingDenied);
  return { preview, experiments };
}
