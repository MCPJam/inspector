import { useIsMemberActor } from "./use-is-member-actor";
import { useSoftQuery } from "./use-soft-query";
import { shouldQueryProjectId } from "./useProjects";

/** Only an explicit `true` offers preview. `undefined` means the answer is pending. */
export function useEvalsPreview(
  projectId: string | null | undefined,
  liveSkills = false,
): boolean | undefined {
  const isMember = useIsMemberActor();
  const hasProject = !!projectId && shouldQueryProjectId(projectId);
  const { data, error } = useSoftQuery<boolean>(
    "featureAvailability:getProjectEvalsPreview",
    hasProject && isMember === true
      ? { projectId, ...(liveSkills ? { liveSkills } : {}) }
      : "skip",
  );

  if (!hasProject || isMember === false) return false;
  if (error) return undefined;
  if (isMember === undefined || data === undefined) return undefined;
  return data === true;
}
