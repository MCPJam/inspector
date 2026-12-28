import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronsUpDown, Plus, Trash2 } from "lucide-react";
import { useConvexAuth } from "convex/react";
import { toast } from "@/lib/toast";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@mcpjam/design-system/dropdown-menu";
import { cn } from "@/lib/utils";
import {
  useHostList,
  useHostMutations,
  type HostListItem,
} from "@/hooks/useClients";
import { usePreviewedHostId } from "@/hooks/use-previewed-client-id";
import { useWebClientsEnabled } from "@/hooks/useWebClientsEnabled";
import { pickableHosts } from "@/lib/web-accounts/clients";
import { useHostCatalog } from "@/lib/host-compat/use-host-catalog";
import { buildHostsPath, useAppNavigate } from "@/lib/app-navigation";
import { getHostLogoSrc } from "@/lib/host-ui-metadata";
import { resolveHostLogo } from "@/lib/host-logo";
import { usePreferencesStore } from "@/stores/preferences/preferences-provider";
import { track } from "@/lib/analytics";
import { CreateHostDialog } from "@/components/hosts/CreateHostDialog";
import { ProjectClientInitNotice } from "@/components/hosts/ProjectClientInitNotice";
import { getCatalogHost } from "@mcpjam/sdk/host-compat";
import { clientDisplayName } from "@/lib/client-display-name";

/** Shared client controls for Connect's Servers and Client views. */

const QUICK_ADD_TEMPLATES = ["claude", "chatgpt", "copilot"] as const;

const MCPJAM_HOST_NAME = "MCPJam";
const LAST_HOST_DELETE_REASON = "You need at least one client.";
const IN_USE_DELETE_REASON = "In use by a test suite.";
const ANALYTICS_LOCATION = "host_canvas";

// Sits on the nav row's own surface, so no elevation/blur — just a bordered
// pill sized to line up with the view selector and the Save button.
const PILL_CLASS =
  "flex items-center rounded-xl border border-border/60 bg-card/60 p-0.5";

/** Height of the interactive controls inside each pill. */
const CONTROL_HEIGHT = "h-8";

interface HostCanvasSelectorProps {
  projectId: string;
  activeHostId: string | null;
  navigateOnSwitch?: boolean;
  showAddClient?: boolean;
}

export function HostCanvasSelector({
  projectId,
  activeHostId,
  navigateOnSwitch = true,
  showAddClient = true,
}: HostCanvasSelectorProps) {
  const navigate = useAppNavigate();
  const { isAuthenticated } = useConvexAuth();
  const catalogState = useHostCatalog();
  const themeMode = usePreferencesStore((s) => s.themeMode);
  const { hosts: listedHosts, isLoading } = useHostList({ isAuthenticated, projectId });
  const webClientsEnabled = useWebClientsEnabled();
  const hosts = useMemo(
    () => pickableHosts(listedHosts, webClientsEnabled),
    [listedHosts, webClientsEnabled],
  );
  const { deleteHost } = useHostMutations();
  const [, setPreviewedHostId] = usePreviewedHostId(projectId);
  const [showCreate, setShowCreate] = useState(false);
  const [createTemplateId, setCreateTemplateId] = useState<string | undefined>(
    undefined,
  );
  const [isDeleting, setIsDeleting] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  // Same ordering the header pager uses: the seeded default first, then
  // alphabetical — keeps the `n / total` position chip stable across surfaces.
  const sortedHosts = useMemo(() => {
    return [...hosts].sort((a, b) => {
      const aIsDefault = a.name === MCPJAM_HOST_NAME;
      const bIsDefault = b.name === MCPJAM_HOST_NAME;
      if (aIsDefault && !bIsDefault) return -1;
      if (bIsDefault && !aIsDefault) return 1;
      return a.name.localeCompare(b.name);
    });
  }, [hosts]);

  const activeIndex = useMemo(
    () => sortedHosts.findIndex((h) => h.hostId === activeHostId),
    [sortedHosts, activeHostId],
  );
  const active = activeIndex >= 0 ? sortedHosts[activeIndex] : null;
  const hasActive = active !== null || listedHosts.some((host) => host.hostId === activeHostId);

  // Entry step of the overlay → client_created funnel: once per mount, after
  // the controls render, so a loading or empty selector is not an entrant.
  const hasTrackedOpened = useRef(false);
  useEffect(() => {
    if (!hasActive || hasTrackedOpened.current) return;
    hasTrackedOpened.current = true;
    track("connect_host_overlay_opened", {
      location: ANALYTICS_LOCATION,
      host_count: hosts.length,
    });
  }, [hasActive, hosts.length]);

  const switchTo = (hostId: string) => {
    if (hostId === activeHostId) return;
    track("connect_host_overlay_swapped", {
      location: ANALYTICS_LOCATION,
      from: activeHostId,
      to: hostId,
      host_count: hosts.length,
    });
    setPreviewedHostId(hostId);
    // The URL is the source of truth for which host the canvas renders
    // (see App's hosts-route sync) — replace so switching doesn't pile
    // history entries.
    if (navigateOnSwitch) navigate(buildHostsPath(hostId), { replace: true });
  };

  const openCreateWithTemplate = (templateId?: string) => {
    setCreateTemplateId(templateId);
    setShowCreate(true);
    setMenuOpen(false);
    if (templateId) {
      track("connect_host_overlay_quick_added", {
        location: ANALYTICS_LOCATION,
        template_id: templateId,
      });
    }
  };

  const canDelete = sortedHosts.length > 1;
  const deleteReasonFor = (host: HostListItem) =>
    !canDelete
      ? LAST_HOST_DELETE_REASON
      : host.inUse
        ? IN_USE_DELETE_REASON
        : undefined;

  const handleDelete = async (hostId: string) => {
    const host = hosts.find((h) => h.hostId === hostId);
    if (!host) return;
    setIsDeleting(true);
    try {
      await deleteHost({ hostId });
      toast.success(`Host "${clientDisplayName(host)}" deleted`);
      // Deleting the host the canvas is rendering would leave it pointing
      // at a dead id until HostsTab's reconcile kicks the user back to the
      // browse view — jump to a surviving host instead.
      if (hostId === activeHostId) {
        const survivor = sortedHosts.find((h) => h.hostId !== hostId);
        if (survivor) switchTo(survivor.hostId);
      }
      // Telemetry is best-effort: a posthog throw must not bubble into the
      // shared catch and surface a delete-failure toast after the client
      // has already been removed.
      try {
        track("client_deleted", {
          location: ANALYTICS_LOCATION,
          client_id: hostId,
          force: false,
        });
      } catch {
        // swallow — analytics must not block the success path
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to delete host";
      if (msg.includes("consumer")) {
        toast.error(
          `${msg} — use force delete or remove dependent user testing studies/evals first`,
        );
      } else {
        toast.error(msg);
      }
    } finally {
      setIsDeleting(false);
    }
  };

  const logoFor = (host: HostListItem) => resolveHostLogo(host, themeMode);

  if (isLoading) {
    return (
      <div className="flex items-center gap-1.5">
        <div className="h-9 w-32 animate-pulse rounded-xl border border-border/60 bg-card/80" />
        <div className="h-9 w-40 animate-pulse rounded-xl border border-border/60 bg-card/80" />
      </div>
    );
  }
  // Only a load in flight earns the skeleton above. No active host is a
  // SETTLED answer — no clients yet, or an `activeHostId` pointing at a
  // deleted one — and pulsing at the reader forever is a worse lie than
  // showing nothing. `activeHostId` is nullable since the Servers view
  // started passing its previewed id straight through. An empty project says
  // whether its first client is on the way.
  if (!hasActive || hosts.length === 0) {
    return hosts.length === 0 ? (
      <ProjectClientInitNotice projectId={projectId} />
    ) : null;
  }

  return (
    <div
      className="flex min-w-0 items-center gap-1.5"
      data-testid="host-canvas-selector"
    >
      {/* Add client pill — Client view only. Servers hides this pill so the
          header stays a switcher; Add clients still lives in the menu. */}
      {showAddClient && (
        <div className={cn(PILL_CLASS, "shrink-0")}>
          <button
            type="button"
            data-testid="host-canvas-add"
            onClick={() => {
              track("connect_host_overlay_add_clicked", {
                location: ANALYTICS_LOCATION,
                host_count: hosts.length,
              });
              openCreateWithTemplate(undefined);
            }}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-lg px-2.5 text-sm font-medium text-primary transition-colors",
              CONTROL_HEIGHT,
              "hover:bg-primary/10",
              "focus-visible:ring-2 focus-visible:ring-ring/45 focus-visible:outline-none",
            )}
          >
            <Plus className="size-4" />
            Add client
          </button>
          <span
            className="ml-0.5 flex shrink-0 items-center gap-0.5 pr-0.5"
            data-testid="host-canvas-quick-add"
          >
            {QUICK_ADD_TEMPLATES.map((id) => {
              const catalogHost =
                catalogState.status === "live"
                  ? getCatalogHost(catalogState.catalog, id)
                  : undefined;
              const label = catalogHost?.label ?? id;
              return (
                <button
                  key={id}
                  type="button"
                  aria-label={`Add ${label} client`}
                  title={`Add ${label}`}
                  data-testid={`host-canvas-quick-add-${id}`}
                  onClick={() => openCreateWithTemplate(id)}
                  className={cn(
                    "inline-flex size-6 items-center justify-center rounded-md transition-colors",
                    "hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50",
                  )}
                >
                  <img
                    src={getHostLogoSrc(id, themeMode)}
                    alt=""
                    className="size-4 object-contain"
                  />
                </button>
              );
            })}
          </span>
        </div>
      )}

      {/* Switcher — to the right of Add client. Click to see all clients and
          switch between them; per-client delete lives on hover. */}
      <div className={cn(PILL_CLASS, "min-w-0")}>
        <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label="Client used for preview"
              data-testid="host-canvas-current"
              className={cn(
                "flex min-w-0 items-center gap-1.5 rounded-lg pr-1.5 pl-2 outline-none transition-colors",
                CONTROL_HEIGHT,
                "hover:bg-muted/50 data-[state=open]:bg-muted/50",
                "focus-visible:ring-2 focus-visible:ring-ring/45",
              )}
            >
              {active && (
                <img
                  src={logoFor(active)}
                  alt=""
                  className="size-4 shrink-0 object-contain"
                />
              )}
              <span className="max-w-[10rem] truncate text-sm font-semibold">
                {active ? clientDisplayName(active) : "Choose a client"}
              </span>
              {active && (
                <span className="shrink-0 rounded-full border border-border/60 px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-muted-foreground">
                  {activeIndex + 1} / {sortedHosts.length}
                </span>
              )}
              <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" />
            </button>
          </DropdownMenuTrigger>
          {/* Opens downward, under the trigger — over the canvas below the nav row. */}
          <DropdownMenuContent
            side="bottom"
            align="start"
            sideOffset={10}
            className="min-w-[15rem]"
          >
            <DropdownMenuRadioGroup
              value={active?.hostId ?? ""}
              onValueChange={switchTo}
            >
              {sortedHosts.map((host) => (
                <DropdownMenuRadioItem
                  key={host.hostId}
                  value={host.hostId}
                  hideIndicator
                  // The disabled delete can't take focus, so the row carries
                  // the reason for keyboard and screen reader users.
                  aria-description={deleteReasonFor(host)}
                  className="group gap-2.5 py-2 pr-1.5"
                >
                  <img
                    src={logoFor(host)}
                    alt=""
                    className="size-4 shrink-0 object-contain"
                  />
                  <span
                    className="flex-1 truncate"
                    data-testid={`host-canvas-label-${host.hostId}`}
                  >
                    {clientDisplayName(host)}
                  </span>
                  <span className="ml-2 flex shrink-0 items-center opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 group-data-[highlighted]:opacity-100">
                    <button
                      type="button"
                      aria-label={`Delete ${clientDisplayName(host)}`}
                      data-testid={`host-canvas-delete-${host.hostId}`}
                      disabled={isDeleting || !canDelete || host.inUse === true}
                      title={deleteReasonFor(host)}
                      className="inline-flex size-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-destructive/10 hover:text-destructive disabled:cursor-not-allowed disabled:opacity-50"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        void handleDelete(host.hostId);
                      }}
                    >
                      <Trash2 className="size-3.5" />
                    </button>
                  </span>
                  {host.hostId === activeHostId ? (
                    <span
                      aria-hidden
                      data-testid={`host-canvas-selected-dot-${host.hostId}`}
                      className="size-1.5 shrink-0 rounded-full bg-primary"
                    />
                  ) : null}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              data-testid="host-canvas-menu-add"
              onSelect={() => {
                track("connect_host_overlay_add_clicked", {
                  location: ANALYTICS_LOCATION,
                  host_count: hosts.length,
                });
                openCreateWithTemplate(undefined);
              }}
            >
              <Plus className="size-3.5 shrink-0 text-muted-foreground" />
              Add clients
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <CreateHostDialog
        isOpen={showCreate}
        onClose={() => {
          setShowCreate(false);
          setCreateTemplateId(undefined);
        }}
        projectId={projectId}
        initialTemplateId={createTemplateId}
        onCreated={(hostId) => {
          track("connect_host_overlay_saved_as_new", {
            location: ANALYTICS_LOCATION,
            host_id: hostId,
          });
          switchTo(hostId);
        }}
      />
    </div>
  );
}
