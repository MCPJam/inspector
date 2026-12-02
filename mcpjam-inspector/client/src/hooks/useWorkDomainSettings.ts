import { useCallback } from "react";
import { useMutation } from "convex/react";
import { getFunctionName, makeFunctionReference } from "convex/server";
import { useSoftQuery } from "@/hooks/use-soft-query";

/** A Work organization's Email domain settings, for its owner and admins. */
export type WorkDomainSettingsAnswer = {
  organizationId: string;
  domain: string;
  discoverable: boolean;
  joinWithoutApproval: boolean;
  /** Sent back on save; the server refuses a stale one. */
  revision: number;
  /** The owner only; admins view (D21). */
  canEdit: boolean;
  /** The owner's name, else their email; null when the server has neither. */
  ownerName: string | null;
};

export type WorkDomainDraft = {
  discoverable: boolean;
  joinWithoutApproval: boolean;
};

export const getDomainSettingsRef = makeFunctionReference<
  "query",
  { organizationId: string },
  WorkDomainSettingsAnswer | null
>("workOrganizations:getDomainSettings");
export const updateDomainSettingsRef = makeFunctionReference<
  "mutation",
  {
    organizationId: string;
    discoverable: boolean;
    joinWithoutApproval: boolean;
    revision: number;
  },
  { revision: number }
>("workOrganizations:updateDomainSettings");
export const pendingRequestCountRef = makeFunctionReference<
  "query",
  { organizationId: string },
  number
>("workHome:pendingRequestCount");

/**
 * Skipped when `enabled` is false (members and guests); `undefined` while
 * loading. Soft, so Members & sharing still renders when this read fails.
 */
export function useWorkDomainSettings(
  organizationId: string,
  enabled: boolean,
): {
  settings: WorkDomainSettingsAnswer | null | undefined;
  /** Sends the draft with the latest revision the query has seen. Rejects on failure. */
  save: (draft: WorkDomainDraft) => Promise<void>;
} {
  const { data: settings } = useSoftQuery<WorkDomainSettingsAnswer | null>(
    getFunctionName(getDomainSettingsRef),
    enabled ? { organizationId } : "skip",
  );
  const update = useMutation(updateDomainSettingsRef);
  const revision = settings?.revision;
  const save = useCallback(
    async (draft: WorkDomainDraft) => {
      if (revision === undefined) {
        throw new Error("Email domain settings have not loaded.");
      }
      await update({
        organizationId,
        discoverable: draft.discoverable,
        joinWithoutApproval: draft.joinWithoutApproval,
        revision,
      });
    },
    [organizationId, revision, update],
  );
  return { settings, save };
}

/** Waiting join requests for the Settings rail. Soft: 0 while loading, on error, or without an organization. */
export function usePendingJoinRequestCount(
  organizationId: string | null | undefined,
): number {
  const { data } = useSoftQuery<number>(
    getFunctionName(pendingRequestCountRef),
    organizationId ? { organizationId } : "skip",
  );
  return typeof data === "number" ? data : 0;
}
