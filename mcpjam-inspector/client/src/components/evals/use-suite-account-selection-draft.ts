import { useCallback, useState } from "react";
import { useMutation } from "convex/react";
import { makeFunctionReference } from "convex/server";
import { toast } from "@/lib/toast";
import { describeConvexFailure } from "@/lib/convex-error";
import { SET_SUITE_ACCOUNT_SELECTION_MUTATION } from "@/lib/evals/eval-accounts";
import { webAccountsApi } from "@/lib/web-accounts/api";
import { WEB_CLIENT_VENDORS, type WebClientVendor } from "@/shared/web-clients";

export type SuiteAccountSelectionDraft = {
  servers: Record<string, string[]>;
  webClients: Partial<Record<WebClientVendor, string[]>>;
};

const EMPTY_DRAFT: SuiteAccountSelectionDraft = {
  servers: {},
  webClients: {},
};

const setSuiteAccountSelection = makeFunctionReference<
  "mutation",
  { suiteId: string; serverId: string; connectionIds: string[] },
  unknown
>(SET_SUITE_ACCOUNT_SELECTION_MUTATION);

function describeAccountSelectionSaveFailure(failure: unknown) {
  const fallback = "Couldn't save your account selections. Try again.";
  const refusal = describeConvexFailure(failure, fallback);
  return refusal.refusal ? refusal.message : fallback;
}

function sameAccountIds(left: readonly string[], right: readonly string[]) {
  return left.length === right.length && left.every((id) => right.includes(id));
}

export function useSuiteAccountSelectionDraft(suiteId: string) {
  const saveServerSelection = useMutation(setSuiteAccountSelection);
  const saveWebClientSelection = useMutation(webAccountsApi.setSuiteSelection);
  const [draftState, setDraftState] = useState({ suiteId, value: EMPTY_DRAFT });
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const value = draftState.suiteId === suiteId ? draftState.value : EMPTY_DRAFT;
  const changeCount =
    Object.keys(value.servers).length + Object.keys(value.webClients).length;

  const changeServerSelection = useCallback(
    (serverId: string, next: string[], saved: string[]) => {
      setDraftState((current) => {
        const previous = current.suiteId === suiteId ? current.value : EMPTY_DRAFT;
        const servers = { ...previous.servers };
        if (sameAccountIds(next, saved)) {
          delete servers[serverId];
        } else {
          servers[serverId] = [...next];
        }
        return { suiteId, value: { ...previous, servers } };
      });
    },
    [suiteId],
  );

  const changeWebClientSelection = useCallback(
    (vendor: WebClientVendor, next: string[], saved: string[]) => {
      setDraftState((current) => {
        const previous = current.suiteId === suiteId ? current.value : EMPTY_DRAFT;
        const webClients = { ...previous.webClients };
        if (sameAccountIds(next, saved)) {
          delete webClients[vendor];
        } else {
          webClients[vendor] = [...next];
        }
        return { suiteId, value: { ...previous, webClients } };
      });
    },
    [suiteId],
  );

  const discard = useCallback(() => {
    setSaveError(null);
    setDraftState({ suiteId, value: EMPTY_DRAFT });
  }, [suiteId]);

  const save = useCallback(async () => {
    if (changeCount === 0) {
      setSaveError(null);
      return true;
    }
    if (isSaving) return false;

    setIsSaving(true);
    try {
      const writes = [
        ...Object.entries(value.servers).map(([serverId, connectionIds]) =>
          saveServerSelection({ suiteId, serverId, connectionIds }),
        ),
        ...WEB_CLIENT_VENDORS.flatMap((vendor) => {
          const webAccountIds = value.webClients[vendor];
          return webAccountIds === undefined
            ? []
            : [saveWebClientSelection({ suiteId, vendor, webAccountIds })];
        }),
      ];
      const results = await Promise.allSettled(writes);
      const failure = results.find(
        (result): result is PromiseRejectedResult => result.status === "rejected",
      );
      if (failure) {
        setSaveError(describeAccountSelectionSaveFailure(failure.reason));
        return false;
      }

      setSaveError(null);
      setDraftState((current) =>
        current.suiteId === suiteId ? { suiteId, value: EMPTY_DRAFT } : current,
      );
      toast.success("Account selections saved.");
      return true;
    } catch (failure) {
      setSaveError(describeAccountSelectionSaveFailure(failure));
      return false;
    } finally {
      setIsSaving(false);
    }
  }, [
    changeCount,
    isSaving,
    saveServerSelection,
    saveWebClientSelection,
    suiteId,
    value,
  ]);

  return {
    value,
    changeCount,
    isSaving,
    saveError,
    changeServerSelection,
    changeWebClientSelection,
    discard,
    save,
  };
}
