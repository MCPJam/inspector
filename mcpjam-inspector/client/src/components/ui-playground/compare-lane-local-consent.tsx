import { useEffect, useState } from "react";
import { toast } from "sonner";
import { LocalHarnessComposerNotice } from "@/components/harness/LocalHarnessComposerNotice";
import { LocalHarnessTrustDialog } from "@/components/harness/LocalHarnessTrustDialog";
import { useLocalHarnessController } from "@/hooks/useLocalHarnessTarget";
import { getApiAuthorizationHeader } from "@/lib/apis/web/api-authorization";
import { ensureLocalHarnessReady } from "@/lib/local-harness-consent";

export interface CompareLaneLocalConsentScope {
  harnessId: string;
  userKey: string | null | undefined;
}

export function useCompareLaneLocalConsent(
  scope: CompareLaneLocalConsentScope | undefined,
  projectId: string | null,
  compareId: string,
) {
  const scopeKey = JSON.stringify([projectId, scope?.userKey, compareId, scope?.harnessId]);
  const controller = useLocalHarnessController({
    projectId,
    userKey: scope?.userKey,
    inScope: scope !== undefined && projectId !== null,
    scopeKey,
    harnessId: scope?.harnessId,
  });
  return { controller, scopeKey, revoked: scope !== undefined && controller.availability?.consentRevoked === true };
}

export function useRefreshLaneConsentAfterRefusal(error: Error | undefined, refused: boolean, refresh: () => void) {
  useEffect(() => {
    if (refused) refresh();
  }, [error, refused, refresh]);
}

export function CompareLaneLocalConsentNotice({
  controller,
  scopeKey,
  projectId,
}: ReturnType<typeof useCompareLaneLocalConsent> & { projectId: string }) {
  const [open, setOpen] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const harnessId = controller.harnessId;
  if (!harnessId) return null;
  const picker = window.electronAPI?.localHarness;
  return (
    <div className="shrink-0 px-3 pt-3">
      <LocalHarnessComposerNotice
        controller={preparing ? { ...controller, phase: "authorizing" } : controller}
        onRetry={controller.refresh}
        onSetup={() => setOpen(true)}
      />
      {open ? (
        <LocalHarnessTrustDialog
          open
          onOpenChange={setOpen}
          controller={controller}
          scopeKey={scopeKey}
          trigger="chip"
          onPickWorkspace={picker?.pickWorkspace ? async () => {
            const authorization = await getApiAuthorizationHeader();
            if (!authorization) throw new Error("Sign in to choose a folder for this client");
            return picker.pickWorkspace(authorization, harnessId);
          } : undefined}
          onSetup={async (workspaceGrantId, expect) => {
            const signal = controller.beginSetup();
            if (signal.aborted) return;
            setPreparing(true);
            try {
              await ensureLocalHarnessReady(projectId, true, signal, undefined, harnessId, workspaceGrantId, expect);
            } catch (error) {
              if (!signal.aborted) toast.error(error instanceof Error ? error.message : "Couldn't authorize the folder. Try again.");
            } finally {
              if (!signal.aborted) {
                setPreparing(false);
                controller.refresh();
              }
            }
          }}
        />
      ) : null}
    </div>
  );
}
