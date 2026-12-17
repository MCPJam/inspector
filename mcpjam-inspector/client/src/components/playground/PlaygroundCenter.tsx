/**
 * PlaygroundCenter
 *
 * Center pane of the Playground IDE shell. Consumes `usePlaygroundState`
 * via context (PlaygroundTab owns the single hook call so the docked tools
 * pane and the center share state). Renders `PlaygroundMain` directly — the
 * tools sidebar UI lives in the docked `tools` pane instead.
 */
import { useMemo, useState } from "react";
import { Wrench } from "lucide-react";
import { EmptyState } from "@/components/ui/empty-state";
import { PlaygroundSkeleton } from "@/components/playground/PlaygroundSkeleton";
import { PlaygroundMain } from "@/components/ui-playground/PlaygroundMain";
import SaveRequestDialog from "@/components/tools/SaveRequestDialog";
import type { ToolPreselectState } from "@/components/tools/use-tool-preselect";
import { usePlaygroundStateContext } from "@/components/ui-playground/hooks/use-playground-state";
import { chooseFirstRunPrompt } from "@/components/ui-playground/first-run-prompt";
import { navigateApp, routePaths } from "@/lib/app-navigation";
import type { PlaygroundServerSelectorProps } from "@/components/ActiveServerSelector";
import type { ProjectHostContextDraft } from "@/lib/client-config";
import type { EnsureServersReadyResult } from "@/hooks/use-app-state";
import type { EvalChatHandoff } from "@/lib/eval-chat-handoff";
import {
  clearHomeChecklistAutorun,
  readHomeChecklistAutorun,
} from "@/components/home/checklist/playground-autorun";
import { updateChecklistProgress } from "@/components/home/checklist/checklist-progress";

interface PlaygroundCenterProps {
  activeProjectId?: string | null;
  serverName?: string;
  enableMultiModelChat: boolean;
  onSaveHostContext?: (
    projectId: string,
    hostContext: ProjectHostContextDraft,
  ) => Promise<void>;
  ensureServersReady?: (
    serverNames: string[],
  ) => Promise<EnsureServersReadyResult>;
  playgroundServerSelectorProps?: PlaygroundServerSelectorProps;
  evalChatHandoff?: EvalChatHandoff | null;
  onEvalChatHandoffConsumed?: (id: string) => void;
  firstRunPrompt?: boolean;
  onFirstRunPromptConsumed?: () => void;
}

export function PlaygroundCenter({
  activeProjectId = null,
  serverName,
  enableMultiModelChat,
  onSaveHostContext,
  ensureServersReady,
  playgroundServerSelectorProps,
  evalChatHandoff = null,
  onEvalChatHandoffConsumed,
  firstRunPrompt = false,
  onFirstRunPromptConsumed,
}: PlaygroundCenterProps) {
  const state = usePlaygroundStateContext();
  const [homeAutorun] = useState(readHomeChecklistAutorun);
  const isGuidedPostConnect = state.onboarding.isGuidedPostConnect;
  const isFirstRunUnfinished = state.onboarding.isFirstRunUnfinished;
  // The prompt depends on the tool list, so it waits for tools/list to answer
  // rather than typing one prompt and then swapping it for another.
  const wantsFirstRunPrompt = firstRunPrompt || state.firstRunComposerSeed;
  const toolList = useMemo(() => Object.values(state.tools), [state.tools]);
  // Chosen once per server: a prompt that changed with the tool list would
  // restart the typewriter over whatever the composer holds, but one chosen
  // for another server can name its tools or call destructive ones here. The
  // old text stays until the new server's tools are listed, so the composer
  // never sees `undefined` and keeps any text the user typed.
  const [firstRunPromptChoice, setFirstRunPromptChoice] = useState<{
    server: string | undefined;
    text: string;
  }>();
  if (
    wantsFirstRunPrompt &&
    state.toolsListed &&
    (firstRunPromptChoice === undefined ||
      firstRunPromptChoice.server !== serverName)
  ) {
    setFirstRunPromptChoice({
      server: serverName,
      text: chooseFirstRunPrompt(toolList),
    });
  }
  const initialComposerPrompt = wantsFirstRunPrompt
    ? firstRunPromptChoice?.text
    : undefined;
  const shouldGuideFirstPrompt = Boolean(initialComposerPrompt);
  const firstToolName = toolList[0]?.name;
  const openFirstTool = firstToolName
    ? () =>
        navigateApp(routePaths.tools, {
          state: { preselectTool: firstToolName } satisfies ToolPreselectState,
        })
    : undefined;

  if (state.loadingState.kind === "skeleton") {
    return (
      <div className="h-full flex flex-col overflow-hidden relative">
        <PlaygroundSkeleton />
      </div>
    );
  }

  if (state.loadingState.kind === "sync-timed-out") {
    return (
      <EmptyState
        icon={Wrench}
        title="Still syncing…"
        description="This is taking longer than expected. Try reloading the page."
      />
    );
  }

  // Intentionally no `no-server` empty state: the Playground falls through to
  // PlaygroundMain so the user sees the chat composer + starter chips and can
  // connect a server from the HostPicker in the header (mirrors the legacy
  // Chat tab behavior). PlaygroundMain already guards server-dependent calls
  // behind `serverName && servers[serverName]?.connectionStatus === "connected"`.

  return (
    <div className="relative flex h-full flex-col overflow-hidden">
      <PlaygroundMain
        playgroundFormConsumer
        activeProjectId={activeProjectId}
        serverName={serverName || ""}
        syncConversationToUrl
        onSaveHostContext={onSaveHostContext}
        enableMultiModelChat={enableMultiModelChat}
        isExecuting={state.isExecuting}
        executingToolName={state.selectedTool}
        invokingMessage={state.invokingMessage}
        pendingExecution={state.pendingExecution}
        onExecutionInjected={state.handleExecutionInjected}
        onWidgetStateChange={(_toolCallId, widgetState) =>
          state.setWidgetState(widgetState)
        }
        deviceType={state.deviceType}
        onDeviceTypeChange={state.setDeviceType}
        playgroundServerSelectorProps={playgroundServerSelectorProps}
        onRunTool={openFirstTool}
        initialInput={initialComposerPrompt}
        initialInputTypewriter={shouldGuideFirstPrompt}
        blockSubmitUntilServerConnected={state.firstRunSubmitBlocked}
        ensureServersReady={ensureServersReady}
        pulseSubmit={shouldGuideFirstPrompt}
        // Stays false: this branch replaces the hero rather than adding to it,
        // so flipping it drops the logo and the selectors again — the BB-112
        // bug. The nudge alone rides on `showPostConnectGuideCopy` (see its
        // JSDoc).
        showPostConnectGuide={false}
        showPostConnectGuideCopy={isGuidedPostConnect}
        autoRunInput={homeAutorun?.prompt}
        // Kept only for a mount that ended before trying it.
        onAutoRunStarted={homeAutorun ? clearHomeChecklistAutorun : undefined}
        onAutoRunSent={
          homeAutorun
            ? () =>
                updateChecklistProgress(homeAutorun.progressKey, {
                  chat: true,
                })
            : undefined
        }
        // The copy needs the server up; retiring the run does not. A message
        // sent while Excalidraw is still connecting — or failed to — finishes
        // the run all the same, and is its only exit now that a run resumes.
        onFirstMessageSent={
          isFirstRunUnfinished || firstRunPrompt || homeAutorun
            ? () => {
                // A deferred auto-run is sent from the composer instead, and
                // a send before the auto-run commits makes it moot.
                if (homeAutorun) {
                  clearHomeChecklistAutorun();
                  updateChecklistProgress(homeAutorun.progressKey, {
                    chat: true,
                  });
                }
                if (isFirstRunUnfinished) {
                  state.onboarding.completeOnboarding();
                }
                if (firstRunPrompt) {
                  onFirstRunPromptConsumed?.();
                }
              }
            : undefined
        }
        evalChatHandoff={evalChatHandoff}
        onEvalChatHandoffConsumed={onEvalChatHandoffConsumed}
      />

      <SaveRequestDialog
        open={state.savedRequestsHook.saveDialogState.isOpen}
        defaultTitle={state.savedRequestsHook.saveDialogState.defaults.title}
        defaultDescription={
          state.savedRequestsHook.saveDialogState.defaults.description
        }
        onCancel={state.savedRequestsHook.closeSaveDialog}
        onSave={state.savedRequestsHook.handleSaveDialogSubmit}
      />
    </div>
  );
}
