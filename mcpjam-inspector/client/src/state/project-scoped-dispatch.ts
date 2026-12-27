import { useRef, type Dispatch, type RefObject } from "react";
import type { AppAction } from "./app-types";

/** The project the running servers belong to. A new object means a new project. */
type OpenProject = { projectId: string | null };

/**
 * Tracks the open project. `projectId` is null while it is still loading: work
 * started then belongs to the first project that opens, so learning its id is
 * not a switch.
 */
export function useOpenProjectRef(
  projectId: string | null,
): RefObject<OpenProject> {
  const ref = useRef<OpenProject>({ projectId: null });
  // An empty list at startup has no previous project. Later, "none"
  // closes the previous project and invalidates its outstanding replies.
  if (projectId === "none" && ref.current.projectId === null) return ref;
  if (projectId !== null && projectId !== ref.current.projectId) {
    if (ref.current.projectId === null) ref.current.projectId = projectId;
    else ref.current = { projectId };
  }
  return ref;
}

/**
 * A dispatch for work started in `startedIn`. Server actions name a server but
 * not its project, and the reducer writes them to the open one. Two projects
 * can use the same server name, so a result that arrives after the user opened
 * another project is dropped.
 *
 * Actions that name their project still go through. The one exception is a
 * removal when signed in: every cloud project shares one local project, so it
 * would clear the server that is running now.
 */
export function projectScopedDispatch(
  dispatch: Dispatch<AppAction>,
  startedIn: OpenProject,
  openRef: RefObject<OpenProject>,
  localProjectIdRef: RefObject<string>,
): Dispatch<AppAction> {
  return (action) => {
    const stillOpen = openRef.current === startedIn;
    const namesItsProject =
      "projectId" in action &&
      (action.type !== "REMOVE_SERVER" ||
        action.projectId !== localProjectIdRef.current);
    if (stillOpen || namesItsProject) dispatch(action);
  };
}
