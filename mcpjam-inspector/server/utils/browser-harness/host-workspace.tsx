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
import { RunHostWorkspace } from "@/components/plugin-workspace/unattended/RunHostWorkspace";
import "./host-workspace.css";

import type { HarnessPresentation } from "../../../shared/unattended-workspace";
const harnessCatalog = {
  status: "fallback",
  source: "bundled",
  version: 0,
  catalog: bundledHostCompatCatalog(),
} as const;

/** Existing bridge owns the only live iframe. Updating text never remounts its panel. */
export function mountHarnessWorkspace(container: HTMLElement) {
  let panel: HTMLDivElement | null = null;
  let appOpen = true;
  let currentPresentation: HarnessPresentation = {};
  const root = createRoot(container);
  function update(
    presentation: HarnessPresentation = currentPresentation,
    controlsOnly = false,
  ) {
    currentPresentation = presentation;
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
      : [];
    container.classList.toggle("dark", presentation.theme === "dark");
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
            themeMode={presentation.theme ?? "light"}
            className="run-host-shell"
          >
            <RunHostWorkspace
              appOpen={appOpen && !controlsOnly}
              transcript={
                <div className="run-conversation">
                  {!appOpen && !controlsOnly && (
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
                              {message.text.slice(0, 8192)}
                            </UserMessageBubble>
                          ) : (
                            <p className="whitespace-pre-wrap">
                              {message.text.slice(0, 8192)}
                            </p>
                          )}
                        </div>
                      ),
                    )}
                    {!controlsOnly && (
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
              }
              appPanel={
                <div className="run-app-panel">
                  <div className="run-app-heading" data-app-host-chrome>
                    <button type="button" onClick={closeApp}>Back to chat</button>
                  </div>
                  <div
                    className="run-app-content"
                    ref={(element) => {
                      panel = element;
                    }}
                  />
                </div>
              }
            />
          </HostStyledShell>
        </PreferencesStoreProvider>
        </HostCatalogProvider>,
      ),
    );
  }
  function openApp(presentation?: HarnessPresentation) {
    appOpen = true;
    update(presentation);
  }
  function closeApp() {
    appOpen = false;
    update();
  }
  update();
  if (!panel) throw new Error("Harness workspace did not mount");
  return { panel: panel as HTMLDivElement, update, openApp };
}
