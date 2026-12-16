import { useState, type ReactNode } from "react";
import { MoreHorizontal, Plus, RotateCw, ShieldCheck } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@mcpjam/design-system/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@mcpjam/design-system/tooltip";
import { cn } from "@/lib/utils";
import { usePreferencesStore } from "@/stores/preferences/preferences-provider";
import { ExtensionIcon } from "@/components/host-workspace/ExtensionIcon";
import {
  entrypointIconSources,
  usePluginIconDirectory,
} from "@/components/host-workspace/plugin-icon-directory";
import type { SidebarApp } from "@/components/host-workspace/use-extension-apps";
import type { WorkspaceServer } from "@/components/host-workspace/ThreadAppPanel";

type FailedAppServer = WorkspaceServer & { reviewCommand?: () => Promise<void> };

export interface ClientAppsView {
  enabled: boolean;
  apps: readonly SidebarApp[];
  failedServers: readonly FailedAppServer[];
  activeId: string | null;
  isOpen: (app: SidebarApp) => boolean;
  open?: (app: SidebarApp) => void;
  runQuickAction?: (app: SidebarApp) => void;
  hasSettings?: (serverId: string) => boolean;
  openSettings?: (serverId: string) => void;
  onboardingMenu?: (serverId: string) => ReactNode;
  retryDiscovery: (serverId: string) => void;
}

export function ClientAppsSection({
  extension,
}: {
  extension: ClientAppsView;
}) {
  if (!extension.enabled || (!extension.apps.length && !extension.failedServers.length))
    return null;
  return <AppsList extension={extension} />;
}

function AppsList({ extension }: { extension: ClientAppsView }) {
  const themeMode = usePreferencesStore((state) => state.themeMode);
  const theme = themeMode === "dark" ? "dark" : "light";
  return (
    <section
      aria-label="Apps"
      className="shrink-0 border-b border-border px-2 py-2"
    >
      <h2 className="px-1 pb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
        Apps
      </h2>
      <ul className="max-h-56 space-y-0.5 overflow-y-auto">
        {extension.apps.map((app) => (
          <AppRow
            key={app.id}
            app={app}
            theme={theme}
            active={extension.activeId === app.id}
            open={extension.isOpen(app)}
            onOpen={
              app.declaration
                ? extension.open && (() => extension.open?.(app))
                : extension.openSettings && (() => extension.openSettings?.(app.server.serverId))
            }
            onQuickAction={
              app.quickAction && extension.runQuickAction
                ? () => extension.runQuickAction?.(app)
                : undefined
            }
            onSettings={
              extension.hasSettings?.(app.server.serverId) && extension.openSettings
                ? () => extension.openSettings?.(app.server.serverId)
                : undefined
            }
            onboarding={extension.onboardingMenu?.(app.server.serverId)}
          />
        ))}
        {extension.failedServers.map((server) => (
          <FailedApp key={`failed:${server.serverId}`} server={server} retry={extension.retryDiscovery} />
        ))}
      </ul>
    </section>
  );
}

function FailedApp({ server, retry }: { server: FailedAppServer; retry: (id: string) => void }) {
  const [reviewing, setReviewing] = useState(false);
  const Icon = server.reviewCommand ? ShieldCheck : RotateCw;
  const label = server.reviewCommand
    ? `Allow ${server.name} on this device to load its Apps`
    : `Couldn't load ${server.name} Apps`;
  return (
    <li className="flex items-center gap-2 rounded-md px-2 py-1 text-xs text-muted-foreground">
      <span className="min-w-0 flex-1 truncate" title={label}>{label}</span>
      <button
        type="button"
        disabled={reviewing}
        onClick={async () => {
          if (!server.reviewCommand) return retry(server.serverId);
          setReviewing(true);
          try { await server.reviewCommand(); }
          finally { setReviewing(false); }
        }}
        className="inline-flex shrink-0 items-center gap-1 rounded px-1 py-0.5 hover:bg-accent hover:text-foreground disabled:opacity-50"
      >
        <Icon className="size-3" aria-hidden />
        {server.reviewCommand ? "Review command" : "Retry"}
      </button>
    </li>
  );
}

function AppRow({
  app,
  theme,
  active,
  open,
  onOpen,
  onQuickAction,
  onSettings,
  onboarding,
}: {
  app: SidebarApp;
  theme: "light" | "dark";
  active: boolean;
  open: boolean;
  onOpen?: () => void;
  onQuickAction?: () => void;
  onSettings?: () => void;
  onboarding: ReactNode;
}) {
  const hasMenu = !!onSettings || !!onboarding;
  const iconDirectory = usePluginIconDirectory();
  return (
    <li
      className={cn(
        "group flex items-center gap-1 rounded-md text-sm transition-colors",
        active
          ? "bg-accent text-foreground"
          : "text-foreground/90 hover:bg-accent/60",
      )}
    >
      <button
        type="button"
        onClick={onOpen}
        disabled={!onOpen}
        aria-current={active ? "page" : undefined}
        title={`${app.title} · ${app.server.name}`}
        className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left"
      >
        <ExtensionIcon
          kind="sidebar"
          theme={theme}
          size={16}
          sources={entrypointIconSources(
            iconDirectory,
            app.server,
            app.declaration,
          )}
          className="text-muted-foreground"
        />
        <span className="truncate">{app.title}</span>
        {open && !active ? (
          <span
            className="ms-auto size-1.5 shrink-0 rounded-full bg-primary"
            aria-label="Open"
          />
        ) : null}
      </button>
      {onQuickAction ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={onQuickAction}
              aria-label={app.quickAction?.title ?? "Quick action"}
              className="rounded p-1 text-muted-foreground opacity-0 transition-opacity hover:bg-accent hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100"
            >
              <Plus className="size-3.5" />
            </button>
          </TooltipTrigger>
          <TooltipContent side="right">{app.quickAction?.title}</TooltipContent>
        </Tooltip>
      ) : null}
      {hasMenu ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={`${app.title} options`}
              className="mr-1 rounded p-1 text-muted-foreground opacity-0 transition-opacity hover:bg-accent hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100"
            >
              <MoreHorizontal className="size-3.5" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {onSettings ? (
              <DropdownMenuItem onSelect={onSettings}>Settings</DropdownMenuItem>
            ) : null}
            {onboarding}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </li>
  );
}
