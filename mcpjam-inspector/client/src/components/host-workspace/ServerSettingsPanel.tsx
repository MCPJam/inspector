import { JsonEditor } from "@/components/ui/json-editor";
import type { ExtensionLaunchProfile } from "@/lib/extension-launch-health";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { OwnedPluginFormHost } from "../elicitation/OwnedPluginFormHost";
import { HostedMrtrHost } from "../elicitation/HostedMrtrHost";
import {
  useComposerFormStore,
  useComposerForms,
} from "../elicitation/composer-form-store";
import { useSignOutStore } from "@/stores/sign-out-store";
import { Button } from "@mcpjam/design-system/button";
import { useWidgetHost } from "../chat-v2/thread/mcp-apps/use-widget-host";
import { ServerSettingsView } from "./ServerSettingsView";
import { useSettingsDialogPresentation } from "./settings-dialog-presentation";
import type { ApproveAppTool, ThreadAppScope } from "./thread-app-api";

type Request = {
  value: Parameters<ApproveAppTool>[0];
  finish(allowed: boolean): void;
};
/** Shared Connect/workspace presentation; approval stays inline, never a nested dialog. */
export function ServerSettingsPanel({
  scope,
  serverId,
  serverName,
  reopenKey,
  launchProfile,
}: {
  scope: ThreadAppScope;
  serverId: string;
  serverName: string;
  reopenKey?: string;
  launchProfile?: ExtensionLaunchProfile;
}) {
  const host = useWidgetHost();
  const dialog = useSettingsDialogPresentation();
  const [appActive, setAppActive] = useState(false);
  const panelScope = useMemo<ThreadAppScope>(
    () => ({
      ...scope,
      pluginWorkspace: {
        version: 1,
        workspaceId: JSON.stringify([
          "settings",
          scope.pluginWorkspace.workspaceId,
          serverId,
          crypto.randomUUID(),
        ]),
      },
    }),
    [
      scope.projectId,
      scope.hostId,
      scope.pluginWorkspace.workspaceId,
      serverId,
    ],
  );
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  const registerComposerSlot = useComposerFormStore((s) => s.registerSlot);
  useLayoutEffect(
    () =>
      slot
        ? registerComposerSlot(panelScope.pluginWorkspace.workspaceId, slot)
        : undefined,
    [slot, panelScope, registerComposerSlot],
  );
  const forms = useComposerForms(panelScope.pluginWorkspace.workspaceId);
  const signingOut = useSignOutStore((state) => state.isSigningOut);
  const [request, setRequest] = useState<Request | null>(null);
  const waiting = useRef(new Set<(allowed: boolean) => void>());
  const mounted = useRef(true);
  const generation = useRef(0);
  const queue = useRef(Promise.resolve());
  useEffect(() => {
    mounted.current = !signingOut;
    return () => {
      mounted.current = false;
      generation.current += 1;
      for (const finish of waiting.current) finish(false);
    };
  }, [signingOut]);
  const approve = useCallback<ApproveAppTool>((value, signal) => {
    const admittedGeneration = generation.current;
    const answer = queue.current.then(
      () =>
        new Promise<boolean>((resolve) => {
          if (
            !mounted.current ||
            generation.current !== admittedGeneration ||
            signal.aborted
          )
            return resolve(false);
          let settled = false;
          const finish = (allowed: boolean) => {
            if (settled) return;
            settled = true;
            waiting.current.delete(finish);
            signal.removeEventListener("abort", abort);
            if (mounted.current) setRequest(null);
            resolve(allowed);
          };
          const abort = () => finish(false);
          waiting.current.add(finish);
          signal.addEventListener("abort", abort, { once: true });
          setRequest({ value, finish });
        }),
    );
    queue.current = answer.then(
      () => undefined,
      () => undefined,
    );
    return answer;
  }, []);
  if (signingOut) return null;
  return (
    <div
      className={
        appActive
          ? "flex h-full min-h-0 flex-col overflow-hidden"
          : "min-h-0 overflow-auto"
      }
      data-settings-layout
      data-plugin-private="settings"
    >
      <div ref={setSlot} data-testid="settings-form-slot" />
      <OwnedPluginFormHost
        projectId={panelScope.projectId}
        workspaceId={panelScope.pluginWorkspace.workspaceId}
        retainWhileLoading
        hostProfile={launchProfile}
      />
      <HostedMrtrHost hostProfile={launchProfile} />
      <div
        hidden={forms.length > 0 && (!!dialog || !appActive)}
        className={appActive ? "min-h-0 flex-1" : undefined}
        data-settings-layout
      >
        {request && (
          <section
            role="alert"
            aria-label="Approve settings action"
            className="space-y-3 border-b border-border p-4"
          >
            <p className="text-sm font-medium">Allow {request.value.name}?</p>
            <p className="text-sm text-muted-foreground">{serverName}</p>
            <div className="max-h-48 overflow-auto rounded-md bg-muted text-xs">
              <JsonEditor viewOnly value={request.value.params ?? {}} height="auto" showLineNumbers={false} />
            </div>
            <div className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => request.finish(false)}
              >
                Deny
              </Button>
              <Button type="button" onClick={() => request.finish(true)}>
                Allow
              </Button>
            </div>
          </section>
        )}
        <ServerSettingsView
          onAppActiveChange={setAppActive}
          scope={panelScope}
          reopenKey={reopenKey}
          serverId={serverId}
          serverName={serverName}
          approve={approve}
          host={host}
          launchProfile={launchProfile}
        />
      </div>
    </div>
  );
}
