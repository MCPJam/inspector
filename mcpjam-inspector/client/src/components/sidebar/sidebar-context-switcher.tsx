import { useAppNavigate, buildOrganizationPath } from "@/lib/app-navigation";
import { useState, useMemo, useEffect, useId, useRef } from "react";
import { permalinkSignInOptions } from "@/lib/permalink-signin-return";
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  LogIn,
  Plus,
  Settings,
  Share2,
} from "lucide-react";
import { useInspectorAuth } from "@/hooks/use-inspector-auth";
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@mcpjam/design-system/avatar";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@mcpjam/design-system/popover";
import { Button } from "@mcpjam/design-system/button";
import {
  getProjectHomeLink,
  ProjectLinkPane,
} from "@/components/sharing/project-link-share";
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@mcpjam/design-system/tooltip";
import { Skeleton } from "@mcpjam/design-system/skeleton";
import { SidebarItemHoverCard } from "./sidebar-item-hover-card";
import { cn, getInitials } from "@/lib/utils";
import { useProjectMembers } from "@/hooks/useProjects";
import { useOrganizationQueries } from "@/hooks/useOrganizations";
import { useConvexAuth } from "convex/react";
import type { Project } from "@/state/app-types";
import { OrgIconBadge, ProjectIconBadge } from "./context-icon-badges";

import { CreateOrganizationDialog } from "@/components/organization/CreateOrganizationDialog";
import { CreateProjectDialog } from "@/components/project/CreateProjectDialog";
import { captureAppSignInReturnPath } from "@/lib/app-signin-return-path";

interface SidebarContextSwitcherProps {
  activeProjectId: string;
  projects: Record<string, Project>;
  onSwitchProject: (projectId: string) => void;
  onCreateProject: (name: string, organizationId?: string) => Promise<string>;
  onDeleteProject: (projectId: string) => void;
  isLoading?: boolean;
  /** Opens one project's settings directly. See `onOpenProjectSettings`. */
  onNavigateToSettings?: (projectId: string) => void;
  isCreateDisabled?: boolean;
  createDisabledReason?: string;
  onLearnMoreExpand?: (tabId: string, sourceRect: DOMRect | null) => void;
  activeOrganizationId?: string;
  /**
   * Switches the active organization by NAVIGATING to a project inside it.
   *
   * The URL is the switch, exactly as it is for a project row: the route
   * coordinator reads the new project out of the pathname and moves the
   * organization to match. Setting hidden state instead is what made the
   * previous org rows appear to do nothing — the pathname still named a
   * project in the old organization, and the coordinator switched back to it.
   */
  onSwitchOrganization?: (organizationId: string) => void;
}

function focusShareHeading(heading: HTMLHeadingElement | null) {
  heading?.focus();
}

/**
 * The organization and project picker.
 *
 * Two views behind one trigger, because the two questions are asked at very
 * different rates. Opening it lands on projects every time — the frequent
 * choice owns the body — and the organization is a header row you drill into,
 * not a permanently expanded second list competing for the same space.
 *
 * Everything that changes what you are looking at happens by NAVIGATING. A
 * project row and an organization row both mint a URL and let the route
 * coordinator perform the switch; neither writes hidden state and then repairs
 * the address bar afterwards, which is the shape that made both of them racy.
 */
export function SidebarContextSwitcher({
  activeProjectId,
  projects,
  onSwitchProject,
  onCreateProject,
  isLoading,
  onNavigateToSettings,
  isCreateDisabled = false,
  createDisabledReason,
  onLearnMoreExpand,
  activeOrganizationId,
  onSwitchOrganization,
}: SidebarContextSwitcherProps) {
  const { isMobile } = useSidebar();
  const { isAuthenticated } = useConvexAuth();
  const { user, signIn } = useInspectorAuth();
  const navigate = useAppNavigate();
  const { sortedOrganizations, canCreateOrganization } = useOrganizationQueries(
    { isAuthenticated },
  );
  const showSignInChip = !user;

  const [menuOpen, setMenuOpen] = useState(false);
  const [view, setView] = useState<"projects" | "organizations">("projects");
  const [sharedProjectId, setSharedProjectId] = useState<string | null>(null);
  const shareHeadingId = useId();
  const shareTrigger = useRef<HTMLButtonElement>(null);
  const [showCreateOrgDialog, setShowCreateOrgDialog] = useState(false);
  const [showCreateProjectDialog, setShowCreateProjectDialog] = useState(false);
  // Deleting a project takes everything in it. The switcher used to do that
  // on a single click of a button revealed by hover — the easiest possible
  // gesture for the least reversible action here.

  // Switching orgs is rare; start every menu open on the common case (projects).
  useEffect(() => {
    setView("projects");
    setSharedProjectId(null);
  }, [menuOpen]);

  const activeProject = projects[activeProjectId];

  const activeOrg = useMemo(
    () => sortedOrganizations.find((o) => o._id === activeOrganizationId),
    [sortedOrganizations, activeOrganizationId],
  );

  if (isLoading) {
    return (
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton size="lg" disabled>
            <Skeleton className="size-8 rounded-lg" />
            <Skeleton className="h-4 w-24 group-data-[collapsible=icon]:hidden" />
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
    );
  }

  const projectName = activeProject?.name || "No Project";
  const organizationName = activeOrg?.name ?? "No organization";

  const projectsList = Object.values(projects);
  const activeOrgProjects = projectsList
    .filter((p) => {
      if (!activeOrganizationId) return !p.organizationId;
      return p.organizationId === activeOrganizationId;
    })
    .sort((a, b) => {
      if (a.isDefault) return -1;
      if (b.isDefault) return 1;
      return a.name.localeCompare(b.name);
    });

  const canShare = isAuthenticated && !!user;
  const sharedProject = activeOrgProjects.find(
    (project) => project.id === sharedProjectId,
  );
  const shareLink =
    sharedProject && view === "projects"
      ? getProjectHomeLink(sharedProject, canShare)
      : null;
  const sharePaneId = `${shareHeadingId}-pane`;

  // "Project", "Project 2", "Project 3" — the first name not already taken.
  // The dialog prefills it and the user is free to replace it.
  const defaultProjectName = (() => {
    const baseName = "Project";
    let name = baseName;
    let counter = 1;
    const projectNames = projectsList.map((p) => p.name.toLowerCase());
    while (projectNames.includes(name.toLowerCase())) {
      counter++;
      name = `${baseName} ${counter}`;
    }
    return name;
  })();

  // Organizations this viewer could actually create a project in. Two rules
  // are decidable from the membership list we already have:
  //   - a seat-pending org is denied every server-side query, so a project
  //     created in one could not then be opened;
  //   - a guest cannot create at all.
  // A per-organization project cap is NOT decidable here — the billing gate is
  // resolved for the active organization only — so a create into a capped
  // organization still relies on the server rejection and its toast.
  const creatableOrganizations = sortedOrganizations.filter(
    (org) =>
      org.seatPending !== true &&
      (org.myRole === undefined ||
        org.myRole === "owner" ||
        org.myRole === "admin" ||
        org.myRole === "member"),
  );

  // Never default the dialog to an organization it will not offer: the Select
  // would show its placeholder while Create still submitted the filtered-out
  // id. `isCreateDisabled` normally closes this off before the dialog opens,
  // but it resolves a render behind the membership list.
  const defaultCreateOrganizationId = creatableOrganizations.some(
    (org) => org._id === activeOrganizationId,
  )
    ? activeOrganizationId
    : creatableOrganizations[0]?._id;

  const openCreateProjectDialog = () => {
    if (isCreateDisabled) return;
    setShowCreateProjectDialog(true);
    setMenuOpen(false);
  };

  const openCreateOrgDialog = () => {
    setShowCreateOrgDialog(true);
    setMenuOpen(false);
  };

  const switchOrganization = (organizationId: string) => {
    if (organizationId !== activeOrganizationId) {
      onSwitchOrganization?.(organizationId);
    }
    setMenuOpen(false);
  };

  const newOrganizationRow = canCreateOrganization ? (
    <button
      type="button"
      aria-label="New organization"
      onClick={openCreateOrgDialog}
      className="flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-[13px] text-muted-foreground hover:bg-accent/60 hover:text-foreground transition-colors"
    >
      <div className="flex items-center justify-center size-5 rounded bg-muted shrink-0">
        <Plus className="size-3" />
      </div>
      <span className="flex-1 truncate text-left font-medium">
        New organization
      </span>
    </button>
  ) : null;

  const contextName = activeOrg
    ? `${activeOrg.name} / ${projectName}`
    : projectName;

  const triggerButton = (
    <SidebarMenuButton
      size="lg"
      aria-label={
        activeOrg
          ? `Switch context: ${contextName}`
          : `Switch project: ${contextName}`
      }
      // Set here, the innermost child: the hover card's trigger also stamps
      // data-state, with its own (closed) state, over the menu's.
      data-state={menuOpen ? "open" : "closed"}
      className="h-10 p-1.5 data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
    >
      <OrgIconBadge org={activeOrg} size={8} />
      {/* Organization first and bold, project beneath it: the org is the
          broader context, and reading them the other way round made the
          heading change every time you switched project inside one org. */}
      <div className="grid flex-1 text-left text-xs leading-tight group-data-[collapsible=icon]:hidden min-w-0">
        <span className="truncate font-semibold">{organizationName}</span>
        <span className="truncate text-xs text-muted-foreground">
          {projectName}
        </span>
      </div>
      <ChevronDown className="ml-auto size-4 group-data-[collapsible=icon]:hidden" />
    </SidebarMenuButton>
  );

  const createProjectRow =
    isCreateDisabled && createDisabledReason ? (
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="flex">
            <button
              type="button"
              disabled
              aria-disabled="true"
              aria-label="Create project"
              title={createDisabledReason}
              className="flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-[13px] text-muted-foreground/40 cursor-not-allowed"
            >
              <div className="flex items-center justify-center size-6 rounded bg-muted/50 shrink-0">
                <Plus className="size-3.5" />
              </div>
              <span className="flex-1 truncate text-left font-medium">
                Create project
              </span>
            </button>
          </span>
        </TooltipTrigger>
        <TooltipContent side="right">{createDisabledReason}</TooltipContent>
      </Tooltip>
    ) : (
      <button
        type="button"
        aria-label="Create project"
        title="Create project"
        onClick={openCreateProjectDialog}
        className="flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-[13px] text-muted-foreground hover:bg-accent/60 hover:text-foreground transition-colors"
      >
        <div className="flex items-center justify-center size-6 rounded bg-muted shrink-0">
          <Plus className="size-3.5" />
        </div>
        <span className="flex-1 truncate text-left font-medium">
          Create project
        </span>
      </button>
    );

  const projectsView = (
    <>
      <div className="flex items-center gap-1 px-1.5 pt-1.5 pb-1">
        {showSignInChip ? (
          <button
            type="button"
            data-testid="org-sign-in-button"
            onClick={() => {
              captureAppSignInReturnPath();
              signIn(permalinkSignInOptions());
              setMenuOpen(false);
            }}
            className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left hover:bg-accent transition-colors"
          >
            <div className="flex items-center justify-center size-6 rounded-md bg-primary/10 text-primary shrink-0">
              <LogIn className="size-3.5" />
            </div>
            <span className="flex-1 min-w-0 text-[13px] font-medium truncate">
              Sign in
            </span>
          </button>
        ) : (
          // Always openable for a signed-in viewer, even with one organization:
          // the list is also where "New organization" lives, and a header that
          // only sometimes responds to a click is worse than one that always
          // shows you what you have.
          <button
            type="button"
            data-testid="org-header-button"
            aria-label={`Switch organization. Current: ${organizationName}`}
            onClick={() => {
              setSharedProjectId(null);
              setView("organizations");
            }}
            className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left hover:bg-accent transition-colors"
          >
            <OrgIconBadge org={activeOrg} size={6} />
            <span className="flex-1 min-w-0">
              <span className="block truncate text-[13px] font-medium">
                {organizationName}
              </span>
              <span className="block truncate text-[11px] text-muted-foreground">
                Organization
              </span>
            </span>
            <ChevronRight
              aria-hidden="true"
              className="size-3.5 shrink-0 text-muted-foreground"
            />
          </button>
        )}
      </div>

      {/* Inset hairline divider */}
      <div className="mx-3 h-px bg-border/70" />

      <div className="px-1.5 pt-1 pb-1.5">
        <div className="max-h-64 overflow-y-auto">
          {activeOrgProjects.length === 0 ? (
            <div className="px-2 py-3 text-xs text-muted-foreground">
              No projects in this organization
            </div>
          ) : (
            activeOrgProjects.map((project) => (
              <ProjectRow
                key={project.id}
                project={project}
                isActive={project.id === activeProjectId}
                isAuthenticated={isAuthenticated}
                sharePaneId={
                  project.id === sharedProjectId && shareLink
                    ? sharePaneId
                    : undefined
                }
                onShare={
                  getProjectHomeLink(project, canShare)
                    ? (button) => {
                        shareTrigger.current = button;
                        setSharedProjectId(
                          project.id === sharedProjectId ? null : project.id,
                        );
                      }
                    : undefined
                }
                onClick={() => {
                  onSwitchProject(project.id);
                  setMenuOpen(false);
                }}
                onOpenSettings={
                  onNavigateToSettings
                    ? () => {
                        setMenuOpen(false);
                        // ONE navigation, to that project's settings URL. No
                        // pre-switch: the URL is the switch, and the route
                        // coordinator performs it. The old switch-then-navigate
                        // pair is what the snap-to-Servers effect used to race.
                        onNavigateToSettings(project.id);
                      }
                    : undefined
                }
              />
            ))
          )}
        </div>
        <div className="mt-0.5">{createProjectRow}</div>
      </div>
    </>
  );

  const organizationsView = (
    <>
      <div className="flex items-center gap-1 px-1.5 pt-1.5 pb-1">
        <button
          type="button"
          data-testid="org-list-back-button"
          aria-label="Back to projects"
          onClick={() => setView("projects")}
          className="flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-accent transition-colors"
        >
          <ChevronLeft
            aria-hidden="true"
            className="size-3.5 shrink-0 text-muted-foreground"
          />
          <span className="flex-1 min-w-0 truncate text-[13px] font-semibold">
            Organizations
          </span>
        </button>
      </div>

      <div className="mx-3 h-px bg-border/70" />

      <div data-testid="org-switch-list" className="px-1.5 pt-1 pb-1.5">
        <div className="max-h-64 overflow-y-auto">
          {sortedOrganizations.map((org) => {
            // Paid-seat invite that hasn't linked yet: the backend denies every
            // query for this org, so the row is shown but not openable.
            const isSeatPending = org.seatPending === true;
            const isActive = org._id === activeOrganizationId;
            if (isSeatPending) {
              return (
                <Tooltip key={org._id}>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      tabIndex={-1}
                      aria-disabled="true"
                      data-testid={`org-row-${org._id}`}
                      className="flex w-full cursor-not-allowed items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-[13px] opacity-50"
                    >
                      <OrgIconBadge org={org} size={5} />
                      <span className="truncate font-medium">{org.name}</span>
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="right">Seat not paid yet</TooltipContent>
                </Tooltip>
              );
            }

            return (
              <div
                key={org._id}
                className={cn(
                  "group/org flex items-center gap-2.5 rounded-md pr-2 text-[13px]",
                  isActive ? "bg-accent" : "hover:bg-accent/60",
                )}
              >
                <button
                  type="button"
                  aria-current={isActive ? "true" : undefined}
                  data-testid={`org-row-${org._id}`}
                  onClick={() => switchOrganization(org._id)}
                  className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-left"
                >
                  <OrgIconBadge org={org} size={5} />
                  <span className="flex-1 truncate font-medium">{org.name}</span>
                  {isActive && (
                    <Check
                      aria-hidden="true"
                      data-testid={`org-active-check-${org._id}`}
                      className="size-3.5 shrink-0 text-muted-foreground"
                    />
                  )}
                </button>
                <button
                  type="button"
                  aria-label={`Open ${org.name} settings`}
                  title="Organization general settings"
                  className="invisible group-hover/org:visible group-focus-within/org:visible [@media(hover:none)]:visible shrink-0 rounded p-0.5 text-muted-foreground/70 hover:text-foreground hover:bg-muted transition-colors"
                  onClick={() => {
                    setMenuOpen(false);
                    navigate(buildOrganizationPath(org._id, "overview"));
                  }}
                >
                  <Settings aria-hidden="true" className="size-3.5" />
                </button>
              </div>
            );
          })}
        </div>
        {newOrganizationRow ? (
          <div className="mt-0.5">{newOrganizationRow}</div>
        ) : null}
      </div>
    </>
  );

  return (
    <>
      <SidebarMenu>
        <SidebarMenuItem>
          <Popover open={menuOpen} onOpenChange={setMenuOpen}>
            {/* Never labelVisible: the name truncates in the expanded rail,
                and this card is the only place it shows in full. */}
            <SidebarItemHoverCard
              title={contextName}
              tabId="projects"
              onExpand={onLearnMoreExpand}
              // Both open to the right of this same trigger, so the card
              // would otherwise animate over the open menu.
              suppressed={menuOpen}
            >
              <PopoverTrigger asChild>{triggerButton}</PopoverTrigger>
            </SidebarItemHoverCard>
            <PopoverContent
              aria-label="Switch project or organization"
              portalled={!isMobile}
              className="flex w-max max-w-[min(calc(100vw-1rem),var(--radix-popover-content-available-width))] flex-wrap items-start gap-3 border-0 bg-transparent p-1 shadow-none max-h-[var(--radix-popover-content-available-height)] overflow-y-auto"
              side={isMobile ? "bottom" : "right"}
              align="start"
              sideOffset={4}
              collisionPadding={4}
              onEscapeKeyDown={(event) => {
                if (!shareLink) return;
                event.preventDefault();
                setSharedProjectId(null);
                shareTrigger.current?.focus();
              }}
            >
              <div className="w-[300px] max-w-full rounded-xl border bg-sidebar text-sidebar-foreground shadow-md">
                {view === "organizations" ? organizationsView : projectsView}
              </div>
              {shareLink && (
                <section
                  id={sharePaneId}
                  aria-labelledby={shareHeadingId}
                  aria-describedby={`${shareHeadingId}-resource`}
                  className="grid w-[25rem] max-w-full min-w-0 gap-4 rounded-md border bg-popover p-4 text-popover-foreground shadow-md"
                >
                  <ProjectLinkPane
                    key={shareLink.url}
                    link={shareLink}
                    headingId={shareHeadingId}
                    headingRef={focusShareHeading}
                  />
                </section>
              )}
            </PopoverContent>
          </Popover>
        </SidebarMenuItem>
      </SidebarMenu>
      <CreateOrganizationDialog
        open={showCreateOrgDialog}
        onOpenChange={setShowCreateOrgDialog}
      />
      <CreateProjectDialog
        open={showCreateProjectDialog}
        onOpenChange={setShowCreateProjectDialog}
        organizations={creatableOrganizations}
        defaultOrganizationId={defaultCreateOrganizationId}
        defaultName={defaultProjectName}
        onCreate={onCreateProject}
      />
    </>
  );
}

function ProjectRow({
  project,
  isActive,
  isAuthenticated,
  sharePaneId,
  onShare,
  onClick,
  onOpenSettings,
}: {
  project: Project;
  isActive: boolean;
  isAuthenticated: boolean;
  sharePaneId?: string;
  onShare?: (button: HTMLButtonElement) => void;
  onClick: () => void;
  onOpenSettings?: () => void;
}) {
  return (
    <div
      className={cn(
        "flex items-center gap-1 rounded-md pr-1.5 text-[13px]",
        isActive ? "bg-accent" : "hover:bg-accent/60",
      )}
    >
      <button
        type="button"
        aria-current={isActive ? "true" : undefined}
        onClick={onClick}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left"
      >
        <ProjectIconBadge
          icon={project.icon}
          fallback={project.name.charAt(0).toUpperCase()}
        />
        <span className="flex-1 truncate font-medium">{project.name}</span>
        {isActive ? (
          <Check
            aria-hidden="true"
            data-testid={`project-active-check-${project.id}`}
            className="size-3.5 shrink-0 text-muted-foreground"
          />
        ) : null}
        <ProjectRowMembers
          projectId={project.sharedProjectId ?? null}
          isAuthenticated={isAuthenticated}
        />
      </button>
      {onShare && (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-7 shrink-0 text-muted-foreground aria-expanded:bg-chrome-control"
          aria-label={`Share ${project.name}`}
          title={`Share ${project.name}`}
          aria-expanded={!!sharePaneId}
          aria-controls={sharePaneId}
          onClick={(event) => onShare(event.currentTarget)}
        >
          <Share2 className="size-3.5" aria-hidden />
        </Button>
      )}
      {onOpenSettings && (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-7 shrink-0 text-muted-foreground"
          aria-label={`Open ${project.name} settings`}
          title="Edit project"
          onClick={onOpenSettings}
        >
          <Settings className="size-3.5" aria-hidden />
        </Button>
      )}
    </div>
  );
}

function ProjectRowMembers({
  projectId,
  isAuthenticated,
}: {
  projectId: string | null;
  isAuthenticated: boolean;
}) {
  const { activeMembers } = useProjectMembers({ isAuthenticated, projectId });
  if (activeMembers.length === 0) return null;
  const visible = activeMembers.slice(0, 3);
  const overflow = activeMembers.length - visible.length;
  return (
    <div className="flex -space-x-1 shrink-0">
      {visible.map((member) => {
        const name = member.user?.name || member.email;
        return (
          <Avatar key={member._id} className="size-4" title={name}>
            <AvatarImage src={member.user?.imageUrl || undefined} alt={name} />
            <AvatarFallback className="text-[7px] bg-muted text-muted-foreground font-semibold">
              {getInitials(name)}
            </AvatarFallback>
          </Avatar>
        );
      })}
      {overflow > 0 ? (
        <div
          className="size-4 rounded-full bg-muted flex items-center justify-center text-[7px] font-semibold text-muted-foreground"
          title={`${overflow} more`}
        >
          +{overflow}
        </div>
      ) : null}
    </div>
  );
}

/**
 * An organization's tinted initial, or a neutral building for the guest /
 * no-organization case. One component so the trigger, the header row and the
 * organization list all read as the same object at three sizes.
 */
