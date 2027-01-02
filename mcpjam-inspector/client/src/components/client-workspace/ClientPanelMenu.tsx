import { Loader2, Plus, X, type LucideIcon } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@mcpjam/design-system/dropdown-menu";
import type { RailAppTab, RailEntrypoint } from "@/components/host-workspace/use-extension-rail";
import { ExtensionIcon } from "@/components/host-workspace/ExtensionIcon";
import { entrypointIconSources, usePluginIconDirectory } from "@/components/host-workspace/plugin-icon-directory";
import { cn } from "@/lib/utils";
import { usePreferencesStore } from "@/stores/preferences/preferences-provider";

/** One App tab: icon, title and a close button (reference: Codex side panel). */
export function AppTabButton({
  tab,
  isActive,
  onSelect,
  onClose,
}: {
  tab: RailAppTab;
  isActive: boolean;
  onSelect: () => void;
  onClose: () => void;
}) {
  const themeMode = usePreferencesStore((state) => state.themeMode);
  const theme = themeMode === "dark" ? "dark" : "light";
  const label = tab.ambiguous ? `${tab.title} · ${tab.serverName}` : tab.title;
  return (
    <div
      className={cn(
        "group flex min-w-0 max-w-48 shrink-0 items-center rounded-md text-xs font-medium transition-colors",
        isActive
          ? "bg-accent text-foreground"
          : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
      )}
    >
      <button
        type="button"
        role="tab"
        aria-selected={isActive}
        onClick={onSelect}
        title={`${tab.title} · ${tab.serverName}`}
        className="flex min-w-0 items-center gap-1.5 py-1 pl-2 pr-1"
      >
        {tab.loading ? (
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" aria-hidden />
        ) : (
          <ExtensionIcon
            kind="sidebar"
            theme={theme}
            size={14}
            sources={tab.icons ?? {}}
          />
        )}
        <span className="truncate">{label}</span>
      </button>
      <button
        type="button"
        onClick={onClose}
        aria-label={`Close ${tab.title}`}
        className="mr-1 rounded p-0.5 opacity-70 hover:bg-accent hover:opacity-100"
      >
        <X className="h-3 w-3" />
      </button>
    </div>
  );
}

/**
 * The "+" at the end of the tab strip: the built-in panes, then this chat's
 * thread entrypoints under "Plugins and MCPs".
 */
export function ClientPanelMenu<T extends string>({
  builtIns,
  onBuiltIn,
  entrypoints,
  onEntrypoint,
}: {
  builtIns: { id: T; label: string; icon: LucideIcon }[];
  onBuiltIn: (id: T) => void;
  entrypoints: readonly RailEntrypoint[];
  onEntrypoint?: (entry: RailEntrypoint) => void;
}) {
  const themeMode = usePreferencesStore((state) => state.themeMode);
  const theme = themeMode === "dark" ? "dark" : "light";
  const iconDirectory = usePluginIconDirectory();
  const titles = new Map<string, number>();
  for (const entry of entrypoints)
    titles.set(
      entry.declaration.title,
      (titles.get(entry.declaration.title) ?? 0) + 1,
    );
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label="Open a panel"
          className="shrink-0 rounded-md p-1 text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground"
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-56">
        {builtIns.map((item) => (
          <DropdownMenuItem key={item.id} onSelect={() => onBuiltIn(item.id)}>
            <item.icon className="h-3.5 w-3.5" />
            {item.label}
          </DropdownMenuItem>
        ))}
        {builtIns.length > 0 && <DropdownMenuSeparator />}
        <DropdownMenuLabel className="text-xs text-muted-foreground">
          Plugins and MCPs
        </DropdownMenuLabel>
        {entrypoints.length === 0 ? (
          <DropdownMenuItem disabled>No side panels in this chat</DropdownMenuItem>
        ) : (
          entrypoints.map((entry) => (
            <DropdownMenuItem
              key={`${entry.server.serverId}:${entry.declaration.toolName}`}
              disabled={!onEntrypoint}
              onSelect={() => onEntrypoint?.(entry)}
            >
              <ExtensionIcon
                kind="sidebar"
                theme={theme}
                size={14}
                sources={entrypointIconSources(
                  iconDirectory,
                  entry.server,
                  entry.declaration,
                )}
              />
              <span className="truncate">{entry.declaration.title}</span>
              {(titles.get(entry.declaration.title) ?? 0) > 1 ? (
                <span className="ms-auto truncate text-xs text-muted-foreground">
                  {entry.server.name}
                </span>
              ) : null}
            </DropdownMenuItem>
          ))
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
