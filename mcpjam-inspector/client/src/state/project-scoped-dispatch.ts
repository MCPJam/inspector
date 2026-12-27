import { useCallback, useState, type Dispatch } from "react";
import { useLatestCommitted } from "@/hooks/use-latest-committed";
import type { AppAction } from "./app-types";

/**
 * A suspended render of B must leave A's callbacks valid until B commits.
 * React discards the candidate state with an abandoned render. Publish only
 * the committed visit, so returning to A cannot revive its earlier requests.
 */
export function useIsProjectStillOpen(projectId: string | null) {
  const [visit, setVisit] = useState(() => ({
    projectId: projectId === "none" ? null : projectId,
    id: Symbol(),
  }));
  const initialEmpty = visit.projectId === null && projectId === "none";
  if (projectId !== null && !initialEmpty && projectId !== visit.projectId) {
    // Work started during hydration belongs to the first resolved project.
    setVisit({ projectId, id: visit.projectId === null ? visit.id : Symbol() });
  }

  const committed = useLatestCommitted(visit.id);
  return useCallback(() => committed.current === visit.id, [committed, visit.id]);
}

/**
 * Only local projects have independent reducer entries. A local removal
 * names its target even after a round trip to another project. A cloud
 * removal uses the shared runtime entry and must stay in its original visit.
 */
export function projectScopedDispatch(
  dispatch: Dispatch<AppAction>,
  isProjectStillOpen: () => boolean,
): Dispatch<AppAction> {
  return (action) => {
    if (isProjectStillOpen() || ("projectId" in action && action.projectId)) {
      dispatch(action);
    }
  };
}
