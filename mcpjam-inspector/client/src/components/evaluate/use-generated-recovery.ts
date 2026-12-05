import { useEffect } from "react";
import { useConvexAuth, useMutation, useQuery } from "convex/react";
import { useDbUserReady } from "@/contexts/db-user-ready-context";
import { toast } from "@/lib/toast";
import {
  dismissGeneratedRef,
  pendingGeneratedRef,
  restoreGeneratedRef,
  type PendingGenerated,
} from "@/lib/evals/generated-recovery-api";
import {
  dropGeneratedDrafts,
  hydrateGeneratedDrafts,
} from "@/lib/mcpjam-agent/eval-generated-recovery";
import { followAuthoringJob } from "@/lib/mcpjam-agent/eval-workspace";

type Scope = { projectId: string; suiteId: string };

/** Live list of the suite's waiting generated tests; undefined while loading. */
export function usePendingGenerated(suiteId: string, enabled = true) {
  const { isAuthenticated } = useConvexAuth();
  const ready = useDbUserReady();
  return useQuery(
    pendingGeneratedRef,
    enabled && isAuthenticated && ready ? { suiteId } : "skip",
  );
}

function testsLabel(count: number) {
  return count === 1 ? "1 generated test" : `${count} generated tests`;
}

/**
 * Dismiss waiting generated tests, with an Undo toast. With no ids it clears
 * every waiting test for the suite and stops a generation still running.
 * Resolves to false when the server refused, so a caller can keep its state.
 */
export function useGeneratedDismissal(scope: Scope) {
  const dismissMutation = useMutation(dismissGeneratedRef);
  const restoreMutation = useMutation(restoreGeneratedRef);
  const undo = (draftIds: string[]) =>
    restoreMutation({ suiteId: scope.suiteId, draftIds }).then(
      ({ restoredIds }) =>
        toast.success(`Restored ${testsLabel(restoredIds.length)}.`),
      () =>
        toast.error(
          "Couldn't restore the generated tests. Generate again to get new ones.",
        ),
    );
  return async (draftIds?: string[]): Promise<boolean> => {
    try {
      const { dismissedIds } = await dismissMutation({
        suiteId: scope.suiteId,
        ...(draftIds ? { draftIds } : {}),
      });
      dropGeneratedDrafts(scope, dismissedIds);
      if (dismissedIds.length)
        toast(`Dismissed ${testsLabel(dismissedIds.length)}.`, {
          duration: 8000,
          action: { label: "Undo", onClick: () => void undo(dismissedIds) },
        });
      return true;
    } catch {
      toast.error("Couldn't dismiss the generated tests. Try again.");
      return false;
    }
  };
}

/**
 * Keep the review list in step with the server: stage waiting tests, drop the
 * ones added or dismissed anywhere, and follow a generation still running.
 * Never starts a generation.
 */
export function useSyncedGeneratedDrafts(scope: Scope) {
  const pending = usePendingGenerated(scope.suiteId);
  const { projectId, suiteId } = scope;
  useEffect(() => {
    if (!pending) return;
    hydrateGeneratedDrafts({ projectId, suiteId }, pending);
    for (const group of pending.groups)
      if (group.running)
        void followAuthoringJob({ projectId, suiteId }, group.jobId, {
          source: "generation",
        });
  }, [pending, projectId, suiteId]);
  return pending;
}

const groupTime = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  hour: "numeric",
  minute: "2-digit",
});

/** "Generated Tue 2:14 PM by Priya", shown only when there are two or more. */
export function generationGroupLabels(pending: PendingGenerated | undefined) {
  const labels = new Map<string, string>();
  if (!pending || pending.groups.length < 2) return labels;
  for (const group of pending.groups)
    labels.set(
      group.jobId,
      `Generated ${groupTime.format(group.createdAt)}${
        group.createdBy ? ` by ${group.createdBy.name}` : ""
      }`,
    );
  return labels;
}
