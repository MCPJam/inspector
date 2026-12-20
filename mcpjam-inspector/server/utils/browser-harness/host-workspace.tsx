import { bundledHostCompatCatalog } from "@mcpjam/sdk/host-compat";
import { HostCatalogProvider } from "@/lib/host-compat/use-host-catalog";
import { UserMessageBubble } from "@/components/chat-v2/thread/user-message-bubble";
import { TextareaAutosize } from "@/components/ui/textarea-autosize";
import { hostComposerClasses } from "@/lib/host-composer-presentation";
import { HostStyledShell } from "@/components/chat-v2/host-styled-shell";
import { hostSnapshotFromStyle } from "@/lib/host-snapshot";
import { PreferencesStoreProvider } from "@/stores/preferences/preferences-provider";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { ClientWorkspace } from "@/components/client-workspace/ClientWorkspace";
import { AppTabButton } from "@/components/client-workspace/ClientPanelMenu";
import type { RailAppTab } from "@/components/host-workspace/use-extension-rail";
import { runAppRailViews } from "@/components/client-workspace/run-app-rail-views";
import { RunHostWorkspace } from "@/components/plugin-workspace/unattended/RunHostWorkspace";
import "./host-workspace.css";

import type { RunWorkspaceIntent, HarnessPresentation } from "../../../shared/unattended-workspace";
const harnessCatalog = {
  status: "fallback",
  source: "bundled",
  version: 0,
  catalog: bundledHostCompatCatalog(),
} as const;

/** The bridge owns the App iframes. Updating text never remounts their panel. */
export function mountHarnessWorkspace(
  container: HTMLElement,
  onWorkspaceIntent: (intent: RunWorkspaceIntent) => Promise<void>,
  onAppTab: (action: "select" | "close", id: string) => Promise<void>,
) {
  let panel: HTMLDivElement | null = null;
  let appOpen = true;
  let appMounted = false;
  let appTabs: readonly RailAppTab[] = [];
  let activeAppId: string | null = null;
  let launcherError: string | null = null;
  let currentControlsOnly = false;
  let currentPresentation: HarnessPresentation = {};
  const root = createRoot(container);
  function update(
    presentation: HarnessPresentation = currentPresentation,
    controlsOnly = currentControlsOnly,
  ) {
    if (presentation.sharedWorkspace && !currentPresentation.sharedWorkspace) appOpen = false;
    currentPresentation = presentation;
    currentControlsOnly = controlsOnly;
    const messages = Array.isArray(presentation.messages)
      ? presentation.messages
          .slice(-100)
          .filter(
            (message) =>
              message &&
              (message.role === "app" ||
                ((message.role === "user" || message.role === "assistant") &&
                  typeof message.text === "string")),
          )
          .map((message) =>
            message.role === "app"
              ? message
              : { ...message, text: message.text.slice(0, 8192) },
          )
      : [];
    const hasConversationText = messages.some(
      (message) => message.role !== "app" && message.text.trim().length > 0,
    );
    const showLauncherStatusInApp = appOpen && !controlsOnly && !hasConversationText;
    const launcherStatus = launcherError && (
      <p role="status" className="px-4 py-2 text-sm text-muted-foreground">{launcherError}</p>
    );
    container.classList.toggle("dark", presentation.theme === "dark");
    const transcript = (
      <div className="run-conversation">
        {!showLauncherStatusInApp && launcherStatus}
        {!appOpen && !controlsOnly && (!presentation.sharedWorkspace || appMounted) && (
          <div data-app-host-chrome>
            <button type="button" onClick={() => openApp()}>Show app</button>
          </div>
        )}
        <div className="run-transcript">
          {messages.map((message, index) =>
            message.role === "app" ? (
              controlsOnly ? null : (
                <p key={index} data-widget-placeholder="true">
                  App is displayed in the workspace.
                </p>
              )
            ) : (
              <div
                key={index}
                data-role={message.role}
                className="mb-6 text-base leading-7"
              >
                {message.role === "user" ? (
                  <UserMessageBubble>
                    {message.text}
                  </UserMessageBubble>
                ) : (
                  <p className="whitespace-pre-wrap">
                    {message.text}
                  </p>
                )}
              </div>
            ),
          )}
          {!controlsOnly && !presentation.sharedWorkspace && (
            <span data-widget-placeholder="true">
              App is displayed in the workspace.
            </span>
          )}
        </div>
        <div className="run-composer" data-app-host-chrome>
          <div
            className={hostComposerClasses(
              presentation.hostStyle,
              presentation.theme === "dark",
            )}
            data-testid="chat-input-composer"
          >
            <TextareaAutosize
              aria-label="Message"
              placeholder="Run in progress"
              disabled
              readOnly
              minRows={2}
              className="min-h-[64px] w-full resize-none border-none bg-transparent px-4 pt-3 pb-3 text-base text-foreground placeholder:text-muted-foreground/70 outline-none shadow-none"
            />
          </div>
        </div>
      </div>
    );
    const appPanel = (
      <div className="run-app-panel">
        <div className="run-app-heading" data-app-host-chrome>
          <button type="button" onClick={closeApp}>Back to chat</button>
          {presentation.sharedWorkspace && appTabs.length > 0 && (
            <div role="tablist" aria-label="Open Apps" className="flex min-w-0 items-center gap-1 overflow-x-auto">
              {appTabs.map((tab) => (
                <AppTabButton
                  key={tab.id}
                  tab={tab}
                  isActive={tab.id === activeAppId}
                  onSelect={() => { void onAppTab("select", tab.id); }}
                  onClose={() => { void onAppTab("close", tab.id); }}
                />
              ))}
            </div>
          )}
        </div>
        {showLauncherStatusInApp && launcherStatus}
        <div
          className="run-app-content"
          ref={(element) => {
            panel = element;
          }}
        />
      </div>
    );
    flushSync(() =>
      root.render(
        <HostCatalogProvider value={harnessCatalog}>
        <PreferencesStoreProvider
          themeMode={presentation.theme ?? "light"}
          themePreset="default"
        >
          <HostStyledShell
            hostSnapshot={hostSnapshotFromStyle(presentation.hostStyle)}
            activeHost={null}
            servers={null}
            themeMode={presentation.theme ?? "light"}
            className="run-host-shell"
          >
            {presentation.sharedWorkspace ? (
              <ClientWorkspace
                {...runAppRailViews(presentation.appCatalog, dispatchWorkspaceIntent, !controlsOnly)}
                appOpen={appOpen && !controlsOnly}
                appPanel={appPanel}
                forceAppTakeover={!hasConversationText}
              >
                {transcript}
              </ClientWorkspace>
            ) : (
              <RunHostWorkspace
                transcript={transcript}
                appPanel={appPanel}
                appOpen={appOpen && !controlsOnly}
                hasConversationText={hasConversationText}
              />
            )}
          </HostStyledShell>
        </PreferencesStoreProvider>
        </HostCatalogProvider>,
      ),
    );
  }
  function openApp(presentation?: HarnessPresentation) {
    if (presentation?.sharedWorkspace && !currentPresentation.sharedWorkspace) {
      currentPresentation = presentation;
    }
    appOpen = true;
    appMounted = true;
    update(presentation);
  }
  function closeApp() {
    appOpen = false;
    update();
  }
  async function dispatchWorkspaceIntent(intent: RunWorkspaceIntent) {
    if (launcherError) {
      launcherError = null;
      update();
    }
    try {
      await onWorkspaceIntent(intent);
    } catch {
      launcherError = intent.kind === "open-app" ? "Couldn’t open this App." : "Couldn’t reload Apps.";
      update();
    }
  }
  update();
  if (!panel) throw new Error("Harness workspace did not mount");
  return {
    get panel() {
      if (!panel) throw new Error("Harness app panel did not mount");
      return panel;
    },
    update,
    openApp,
    setAppTabs(tabs: readonly RailAppTab[], activeId: string | null) {
      appTabs = tabs;
      activeAppId = activeId;
      appMounted = tabs.length > 0;
      if (!appMounted) appOpen = false;
      update();
    },
  };
}
