import { useCallback, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { makeFunctionReference } from "convex/server";
import type { Organization } from "@/hooks/useOrganizations";

export type ProjectMoveStatus =
  "running" | "done" | "failed" | "moving_back" | "moved_back";

/** Null unless the caller owns both organizations. Without `projectIds`, every project is selected. */
export type ProjectMovePreview = {
  from: { organizationId: string; name: string };
  /** `domain` drops "the Work organization for {domain}" from the description when missing. */
  to: { organizationId: string; name: string; domain?: string };
  projects: { projectId: string; name: string; selected: boolean }[];
  /** People other than the caller on the selected projects. */
  collaborators: { members: number; guests: number; guestEmails: string[] };
  /** Projects left in `from` after the move. */
  remainingProjects: number;
  /** A move or move back for `from` is running. */
  running: boolean;
};

/** The latest move the caller started from or to an organization. */
export type ProjectMove = {
  moveId: string;
  status: ProjectMoveStatus;
  fromOrganizationId: string;
  toOrganizationId: string;
  projects: { projectId: string; name: string }[];
  remainingProjects: number;
  /** Set when done; Move back shows while now < moveBackUntil. */
  moveBackUntil: number | null;
  /** User-facing, when failed. */
  failureMessage: string | null;
};

export const previewProjectMoveRef = makeFunctionReference<
  "query",
  {
    fromOrganizationId: string;
    toOrganizationId: string;
    projectIds?: string[];
  },
  ProjectMovePreview | null
>("projectMoves:preview");
export const latestProjectMoveRef = makeFunctionReference<
  "query",
  { organizationId: string },
  ProjectMove | null
>("projectMoves:latestForOrganization");
/** Throws MOVE_UNAVAILABLE, MOVE_ALREADY_RUNNING or MOVE_NO_PROJECTS. */
export const startProjectMoveRef = makeFunctionReference<
  "mutation",
  {
    fromOrganizationId: string;
    toOrganizationId: string;
    projectIds?: string[];
  },
  { moveId: string }
>("projectMoves:start");
/** Throws MOVE_BACK_UNAVAILABLE. */
export const moveProjectsBackRef = makeFunctionReference<
  "mutation",
  { moveId: string },
  { ok: true }
>("projectMoves:moveBack");

/**
 * The Work organization the viewer may move `current` into: they own
 * `current`, it is Personal, and they own a Work organization. Else null.
 */
export function moveTargetOf(
  organizations: readonly Organization[],
  current: Organization,
): Organization | null {
  if (current.kind !== "personal" || current.myRole !== "owner") return null;
  return (
    organizations.find(
      (org) =>
        org.kind === "work" &&
        org.myRole === "owner" &&
        org._id !== current._id,
    ) ?? null
  );
}

export type MoveView =
  "default" | "failed" | "moving" | "done" | "moving_back" | "moved_back";

/**
 * What General settings shows for the latest move. Move back hides once
 * `moveBackUntil` passes; Moved back shows only right after Move back was
 * clicked in this view (`backClicked`), so a later visit can move again.
 */
export function moveViewOf(
  latest: ProjectMove | null,
  now: number,
  backClicked: string | null,
): MoveView {
  if (!latest) return "default";
  switch (latest.status) {
    case "running":
      return "moving";
    case "done":
      return latest.moveBackUntil !== null && now < latest.moveBackUntil
        ? "done"
        : "default";
    case "moved_back":
      return backClicked === latest.moveId ? "moved_back" : "default";
    default:
      return latest.status;
  }
}

/** The dialog's counts: nothing ticked needs no answer, and all ticked is `preview` itself. */
export function countsFor(
  preview: ProjectMovePreview,
  ticked: string[],
  previewFor?: (projectIds: string[]) => ProjectMovePreview | null | undefined,
): ProjectMovePreview | null | undefined {
  const nobody = { members: 0, guests: 0, guestEmails: [] };
  const all = preview.projects.length;
  if (ticked.length === 0) {
    return { ...preview, collaborators: nobody, remainingProjects: all };
  }
  return ticked.length === all || !previewFor ? preview : previewFor(ticked);
}

/** A null `toOrganizationId` skips both queries. */
export function useProjectMoves({
  fromOrganizationId,
  toOrganizationId,
}: {
  fromOrganizationId: string;
  toOrganizationId: string | null;
}) {
  const preview = useQuery(
    previewProjectMoveRef,
    toOrganizationId ? { fromOrganizationId, toOrganizationId } : "skip",
  );
  const latest = useQuery(
    latestProjectMoveRef,
    toOrganizationId ? { organizationId: fromOrganizationId } : "skip",
  );
  const startMove = useMutation(startProjectMoveRef);
  const moveProjectsBack = useMutation(moveProjectsBackRef);

  const start = useCallback(
    async (projectIds: string[]) => {
      if (!toOrganizationId) {
        throw new Error("No Work organization to move the projects into");
      }
      const { moveId } = await startMove({
        fromOrganizationId,
        toOrganizationId,
        projectIds,
      });
      return moveId;
    },
    [fromOrganizationId, toOrganizationId, startMove],
  );
  const moveBack = useCallback(
    async (moveId: string) => {
      await moveProjectsBack({ moveId });
    },
    [moveProjectsBack],
  );

  return { preview, latest, start, moveBack };
}

/** The preview for the ticked ids, keeping the last answer while a new one loads. */
export function useMovePreviewFor({
  fromOrganizationId,
  toOrganizationId,
  projectIds,
  enabled,
}: {
  fromOrganizationId: string;
  toOrganizationId: string;
  projectIds: string[];
  enabled: boolean;
}): ProjectMovePreview | null | undefined {
  const answer = useQuery(
    previewProjectMoveRef,
    enabled ? { fromOrganizationId, toOrganizationId, projectIds } : "skip",
  );
  // Keep the last answer while the next selection's answer loads.
  const [last, setLast] = useState<ProjectMovePreview | null | undefined>();
  if (answer !== undefined && answer !== last) setLast(answer);
  return answer === undefined ? last : answer;
}
