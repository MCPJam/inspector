import { useState, type ReactNode } from "react";
import { PanelLeft, PanelRight } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { cn } from "@/lib/utils";
import { HostWorkspace } from "@/components/host-workspace/HostWorkspace";
import { ClientAppsSection, type ClientAppsView } from "./ClientAppsSection";
import { ClientPanelMenu } from "./ClientPanelMenu";
import type { RailEntrypoint } from "@/components/host-workspace/use-extension-rail";

export function ClientWorkspace({
  children,
  appPanel,
  appOpen = false,
  forceAppTakeover = false,
  apps,
  panels,
  onOpenPanel,
}: {
  children: ReactNode;
  appPanel?: ReactNode;
  appOpen?: boolean;
  forceAppTakeover?: boolean;
  apps?: ClientAppsView;
  panels?: readonly RailEntrypoint[];
  onOpenPanel?: (entry: RailEntrypoint) => void;
}) {
  const [showApps, setShowApps] = useState(false);
  const [showPanels, setShowPanels] = useState(false);
  const hasApps = apps?.enabled && (apps.apps.length > 0 || apps.failedServers.length > 0);
  if (!hasApps && !panels) {
    return (
      <HostWorkspace appPanel={appPanel} appOpen={appOpen} forceAppTakeover={forceAppTakeover}>
        {children}
      </HostWorkspace>
    );
  }
  return (
    <div data-client-workspace className="relative flex h-full min-h-0 flex-1">
      {hasApps && (
        <aside
          aria-label="App sidebar"
          className={cn(
            "z-20 w-52 shrink-0 overflow-y-auto border-e border-border bg-card text-card-foreground",
            showApps ? "absolute inset-y-0 start-0 md:static" : "hidden md:block",
          )}
        >
          <Button
            variant="ghost"
            size="icon"
            aria-label="Close App sidebar"
            className="md:hidden"
            onClick={() => setShowApps(false)}
          >
            <PanelLeft />
          </Button>
          <ClientAppsSection extension={apps} />
        </aside>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        {(hasApps || panels) && (
          <div className="flex shrink-0 items-center gap-1 px-2 pt-1">
            {hasApps && (
              <Button
                variant="ghost"
                size="icon"
                aria-label="Open App sidebar"
                aria-expanded={showApps}
                className="md:hidden"
                onClick={() => setShowApps(!showApps)}
              >
                <PanelLeft />
              </Button>
            )}
            {panels && (
              <div className="ms-auto flex items-center gap-1" aria-label="Side panel controls">
                {showPanels && (
                  <ClientPanelMenu
                    builtIns={[]}
                    onBuiltIn={() => undefined}
                    entrypoints={panels}
                    onEntrypoint={onOpenPanel}
                  />
                )}
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={showPanels ? "Collapse panel" : "Show side panel"}
                  aria-expanded={showPanels}
                  onClick={() => setShowPanels(!showPanels)}
                >
                  <PanelRight />
                </Button>
              </div>
            )}
          </div>
        )}
        <HostWorkspace appPanel={appPanel} appOpen={appOpen} forceAppTakeover={forceAppTakeover}>
          {children}
        </HostWorkspace>
      </div>
    </div>
  );
}
