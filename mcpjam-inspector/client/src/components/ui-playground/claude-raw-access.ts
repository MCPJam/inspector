import type { ChatHistoryDetailSession } from "@/lib/apis/web/chat-history-api";
import type { ProjectMembershipRole } from "@/hooks/useProjects";

type Viewer = {
  actorId?: string;
  projectId: string | null;
  role?: ProjectMembershipRole;
  visibility: "private" | "project";
};

export function claudeRawViewer({
  actorId,
  projectId,
  role,
  visibility,
  rowId,
  hostId,
}: Viewer & { rowId?: string | null; hostId?: string | null }) {
  if (!actorId) return null;
  if (projectId) {
    if (role !== "member" && role !== "admin" && role !== "owner") return null;
  } else if (visibility !== "private") return null;
  return JSON.stringify([actorId, projectId, role, visibility, rowId, hostId]);
}

// During a history switch the selected row can advance before its transcript.
export function matchesClaudeHistory(
  row: Pick<
    ChatHistoryDetailSession,
    | "_id"
    | "chatSessionId"
    | "projectId"
    | "directVisibility"
    | "userId"
    | "origin"
  >,
  target: Omit<Viewer, "role"> & { sessionId: string; chatSessionId: string },
) {
  return (
    row._id === target.sessionId &&
    row.chatSessionId === target.chatSessionId &&
    row.origin !== "api" &&
    (row.projectId ?? null) === target.projectId &&
    row.directVisibility === target.visibility &&
    (row.directVisibility === "project" || row.userId === target.actorId)
  );
}
