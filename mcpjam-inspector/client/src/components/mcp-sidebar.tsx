import { useIsMemberActor } from "@/hooks/use-is-member-actor";
import { useProjectEnvironmentsVisible } from "@/hooks/useProjectEnvironmentsEnabled";
import * as React from "react";
import { useMemo, useState } from "react";
import {
  Hammer,
  House,
  MessageCircle,
  Settings,
  MessageSquareCode,
  BookOpen,
  FlaskConical,
  Boxes,
  Workflow,
  ListTodo,
  MessageCircleQuestionIcon,
  GraduationCap,
  Network,
  LayoutGrid,
  UserPlus,
  Users,
  ShieldCheck,
  Loader2,
  Download,
  Layers,
  Cable,
  MessagesSquare,
  Mountain,
  Globe,
  Radio,
  ClipboardCheck,
  FileText,
} from "lucide-react";
import { useFeatureFlagEnabled } from "@/lib/feature-flags";
import {
  EVENTS_FEATURE_FLAG,
  useEventsEnabledState,
} from "@/hooks/useEventsEnabled";
import { useEventsAccess } from "@/hooks/use-events-access";
import { track } from "@/lib/analytics";

import { NavMain } from "@/components/sidebar/nav-main";
import { PreviewNavigation } from "@/components/evaluate/authoring/preview-navigation";
import { ConformanceSpotlight } from "@/components/sidebar/conformance-spotlight";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarTrigger,
  useSidebar,
} from "@/components/ui/sidebar";
import { cn } from "@/lib/utils";
import { useConvexAuth } from "convex/react";
import { usePreviewNavigation } from "@/hooks/useEvalsPreview";
import { useAuth } from "@workos-inc/authkit-react";
import { usePreferencesStore } from "@/stores/preferences/preferences-provider";
import { MCPIcon } from "@/components/ui/mcp-icon";
import { SidebarUser } from "@/components/sidebar/sidebar-user";
import { SidebarContextSwitcher } from "@/components/sidebar/sidebar-context-switcher";
import { SidebarTrialCountdown } from "@/components/sidebar/sidebar-trial-countdown";
import { useInspectorAuth } from "@/hooks/use-inspector-auth";
import { captureAppSignInReturnPath } from "@/lib/app-signin-return-path";
import { permalinkSignInOptions } from "@/lib/permalink-signin-return";
import { markPendingSignUpToast } from "@/lib/pending-signup-toast";
import { SidebarCredits } from "@/components/sidebar/sidebar-credits";
import { SidebarUpgradePrompt } from "@/components/sidebar/sidebar-upgrade-prompt";
import { buildUpgradeHref } from "@/components/billing/upgrade/upgrade-params";
import { openUpgradePage } from "@/components/billing/upgrade/open-upgrade-page";
import { InviteTeamMembersDialog } from "@/components/organization/InviteTeamMembersDialog";
import { useUpdateNotification } from "@/hooks/useUpdateNotification";
import { Button } from "@mcpjam/design-system/button";
import { Skeleton } from "@mcpjam/design-system/skeleton";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@mcpjam/design-system/tooltip";
import { HOSTED_MODE } from "@/lib/config";
import {
  isHostedTabBlocked,
  normalizeHostedHashTab,
} from "@/lib/hosted-tab-policy";
import { buildOrganizationPath, useAppNavigate, useCurrentPathname } from "@/lib/app-navigation";
import { useLearnMore } from "@/hooks/use-learn-more";
import {
  WEBMCP_INSPECTOR_FEATURE_FLAG,
  useWebmcpInspectorEnabledState,
} from "@/hooks/useWebmcpInspectorEnabled";
import { LearnMoreExpandedPanel } from "@/components/learn-more/LearnMoreExpandedPanel";
import {
  useOrganizationBillingStatus,
  type BillingFeatureName,
} from "@/hooks/useOrganizationBilling";
import type { Project, ServerWithName } from "@/state/app-types";

interface NavItem {
  title: string;
  url: string;
  icon: React.ComponentType<{ className?: string }>;
  disabled?: boolean;
  disabledTooltip?: string;
  /** Optional pill shown next to the label, e.g. "New" */
  badge?: string;
  /** Only show this item when the named feature flag is enabled */
  featureFlag?: string;
  /** Hide this item when the named feature flag is enabled */
  hiddenByFlag?: string;
  /** Extra tab ids that should also highlight this item as active */
  matchTabs?: string[];
  /** Hide this item when billing enforcement is active and the org lacks this feature */
  billingFeature?: BillingFeatureName;
}

interface NavSection {
  id: string;
  /**
   * Section heading rendered above the items ("Explore", "Measure", …).
   * The nav is grouped by what you do with a feature, not by internals.
   */
  label: string;
  items: NavItem[];
}

/**
 * Every flag key the sidebar actually RESOLVES into the `featureFlags` map
 * inside `MCPSidebar`. A nav item's `featureFlag` / `hiddenByFlag` must appear
 * here or the item is invisible forever: `filterByFeatureFlags` reads
 * `flags[key]` as `undefined`, treats it as off, and nothing ever calls the
 * flag — so PostHog shows it as never evaluated and the cause looks like a
 * rollout problem rather than a missing map entry. The Sessions item shipped
 * exactly that way. `mcp-sidebar-feature-flags.test.ts` fails if the two lists
 * drift again.
 */
export const SIDEBAR_RESOLVED_FLAG_KEYS = [
  "mcpjam-learning",
  "registry-enabled",
  "mcpjam-compatibility",
  "mcpjam-directory-readiness",
  "hosts-enabled",
  "home-page-enabled",
  "project-environments-enabled",
  "unified-sessions-enabled",
  "climbs-enabled",
  "evaluation-reports",
  "evals-preview",
  "preview-experiments",
  WEBMCP_INSPECTOR_FEATURE_FLAG,
  EVENTS_FEATURE_FLAG,
] as const;

/**
 * Filter navigation items based on active feature flags.
 * Items with `featureFlag` are shown only when that flag is enabled.
 * Items with `hiddenByFlag` are hidden when that flag is enabled.
 *
 * A key missing from `flags` counts as OFF — see
 * {@link SIDEBAR_RESOLVED_FLAG_KEYS}.
 */
export function filterByFeatureFlags(
  sections: NavSection[],
  flags: Record<string, boolean>,
): NavSection[] {
  return sections
    .map((section) => ({
      ...section,
      items: section.items.filter((item) => {
        if (item.featureFlag && !flags[item.featureFlag]) return false;
        if (item.hiddenByFlag && flags[item.hiddenByFlag]) return false;
        return true;
      }),
    }))
    .filter((section) => section.items.length > 0);
}

/**
 * Keeps billed nav items visible; marks them disabled when the gate denies access
 * and enforcement is enabled (not soft/disabled).
 *
 * Not used in the main sidebar pipeline — items stay clickable so the shell can
 * show the billing upsell gate. Retained for tests and optional future use.
 */
export function applyBillingGateNavState(
  sections: NavSection[],
  options: {
    /** When true, feature is denied by premiumness (locked). */
    gateDenied: Partial<Record<BillingFeatureName, boolean>>;
    enforcementActive: boolean;
  },
): NavSection[] {
  const { gateDenied, enforcementActive } = options;
  if (!enforcementActive) {
    return sections;
  }

  return sections.map((section) => ({
    ...section,
    items: section.items.map((item) => {
      if (!item.billingFeature) {
        return item;
      }
      const denied = gateDenied[item.billingFeature] === true;
      if (!denied) {
        return item;
      }
      return {
        ...item,
        disabled: true,
        disabledTooltip: `${item.title} requires a plan upgrade.`,
      };
    }),
  }));
}

// Define sections with their respective items.
// Grouped by intent (Explore / Measure / Verify / Inspect / Educate) per the
// Production Redesign, so the nav reads as five short lists instead of one flat
// column. Flag-gated items that the design didn't enumerate are placed in the
// section that matches what they do: Registry + Environments under Explore,
// Sessions under Measure (it's the cross-surface run feed), Compatibility under
// Verify next to its sibling Conformance.
// Exported so tests can assert against the real nav data (e.g. that Skills is
// not a sidebar item — it lives in the Connect tab switcher).
export const navigationSections: NavSection[] = [
  {
    id: "explore",
    label: "Explore",
    items: [
      {
        title: "Home",
        url: "/home",
        icon: House,
        featureFlag: "home-page-enabled",
      },
      {
        title: "Connect",
        url: "/servers",
        icon: Cable,
        featureFlag: "hosts-enabled",
        matchTabs: ["clients", "host-compare", "computer", "skills"],
      },
      {
        // Legacy fallback for signed-out users (pre-hosts-enabled nav).
        title: "Servers",
        url: "/servers",
        icon: Cable,
        hiddenByFlag: "hosts-enabled",
      },
      {
        title: "Registry",
        url: "/registry",
        icon: LayoutGrid,
        featureFlag: "registry-enabled",
      },
      {
        title: "Playground",
        url: "/playground",
        icon: MessageCircle,
      },
      {
        title: "Environments",
        url: "/environments",
        icon: Layers,
        featureFlag: "project-environments-enabled",
      },
    ],
  },
  {
    id: "measure",
    label: "Measure",
    items: [
      {
        title: "Evaluate",
        url: "/evaluate",
        icon: FlaskConical,
        billingFeature: "evals",
      },
      // Neither is combined with sign-in (REEV-6): a signed-out visitor sees
      // both items, and the route decides what they get — a signed-out
      // visitor gets the preview, a member the real tab.
      //
      // Swarms before User Testing (Vig): less set-up is required to get value
      // out of it, so it is the better first stop.
      {
        title: "Swarms",
        url: "/swarms",
        icon: Network,
        billingFeature: "scenarios",
      },
      {
        title: "Evals Preview",
        url: "/evaluate/preview",
        icon: Users,
        featureFlag: "evals-preview",
      },
      {
        title: "User Testing",
        url: "/user-testing",
        icon: Users,
        billingFeature: "scenarios",
      },
      {
        // Cross-surface session feed (Playground + User Testing + Evals +
        // Swarms). Route-guarded on the same flag (`SessionsRoute`).
        title: "Sessions",
        url: "/sessions",
        icon: MessagesSquare,
        featureFlag: "unified-sessions-enabled",
      },
      {
        // Evaluation reports for a project's servers. Route-guarded on the
        // same flag (`ReportsRoute`).
        title: "Reports",
        url: "/reports",
        icon: FileText,
        badge: "Beta",
        featureFlag: "evaluation-reports",
      },
      {
        title: "Climb",
        url: "/climbs",
        icon: Mountain,
        featureFlag: "climbs-enabled",
        hiddenByFlag: "preview-experiments",
      },
    ],
  },
  {
    // Auth-flow debuggers and the spec checkers: everything that answers
    // "is this implementation correct?".
    id: "verify",
    label: "Verify",
    items: [
      {
        title: "OAuth Debugger",
        url: "/oauth-flow",
        icon: Workflow,
      },
      {
        title: "XAA Debugger",
        url: "/xaa-flow",
        icon: ShieldCheck,
      },
      {
        title: "Conformance",
        url: "/conformance",
        icon: MCPIcon,
        badge: "New",
      },
      {
        title: "Compatibility",
        url: "/compatibility",
        icon: Boxes,
        // MCPJam-internal flag (same convention as `mcpjam-learning`).
        featureFlag: "mcpjam-compatibility",
      },
      {
        title: "Readiness",
        url: "/readiness",
        icon: ClipboardCheck,
        featureFlag: "mcpjam-directory-readiness",
      },
    ],
  },
  {
    // Raw MCP primitives. Skills is deliberately absent: it's execution-context
    // config, so it lives as a Connect tab (Servers | Client | Computer |
    // Skills) and is reached through that switcher.
    id: "inspect",
    label: "Inspect",
    items: [
      {
        title: "Tools",
        url: "/tools",
        icon: Hammer,
      },
      {
        title: "Resources",
        url: "/resources",
        icon: BookOpen,
      },
      {
        title: "Prompts",
        url: "/prompts",
        icon: MessageSquareCode,
      },
      {
        title: "Tasks",
        url: "/tasks",
        icon: ListTodo,
      },
      {
        title: "Events",
        url: "/events",
        icon: Radio,
        badge: "New",
        featureFlag: EVENTS_FEATURE_FLAG,
      },
      {
        // Tools a live web PAGE registers, rather than an MCP server — the
        // same primitive from the other side of the browser boundary, which is
        // why it sits here and not under Explore.
        title: "WebMCP",
        url: "/webmcp",
        icon: Globe,
        featureFlag: WEBMCP_INSPECTOR_FEATURE_FLAG,
      },
    ],
  },
  {
    id: "educate",
    label: "Educate",
    items: [
      {
        title: "Learning",
        url: "/learning",
        icon: GraduationCap,
        featureFlag: "mcpjam-learning",
      },
    ],
  },
];

// Footer utility icons for users without an account menu (signed-out): the
// account dropdown normally hosts Settings/Support, so signed-in users only
// see the notification bell here. Same list for local and hosted guests.
const signedOutUtilityItems: NavItem[] = [
  {
    title: "Support",
    url: "/settings/support",
    icon: MessageCircleQuestionIcon,
  },
  {
    title: "Settings",
    url: "/settings",
    icon: Settings,
  },
];

// Neutral placeholder shown while auth is resolving, so signed-in users don't
// see the signed-out nav list flash before their authed items appear.
function SidebarNavSkeleton() {
  return (
    <SidebarGroup>
      <SidebarGroupContent>
        <SidebarMenu>
          {Array.from({ length: 8 }).map((_, i) => (
            <SidebarMenuItem key={i}>
              <SidebarMenuButton disabled>
                <Skeleton className="size-4 rounded" />
                <Skeleton className="h-3.5 w-24 group-data-[collapsible=icon]:hidden" />
              </SidebarMenuButton>
            </SidebarMenuItem>
          ))}
        </SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  );
}

/**
 * Drop the nav items a hosted deployment cannot serve. Only `hostedBlocked`
 * surfaces are dropped: this filter runs BEFORE `filterByFeatureFlags`, so
 * anything it removes is gone with no flag able to bring it back — which is
 * how the Sessions item stayed invisible on app.mcpjam.com (#4210) while it
 * was an allow-list.
 */
export function getHostedNavigationSections(
  sections: NavSection[],
): NavSection[] {
  return sections
    .map((section) => ({
      ...section,
      items: section.items.flatMap((item) => {
        const normalizedTab = normalizeHostedHashTab(
          item.url.replace(/^[#/]+/, ""),
        );

        if (isHostedTabBlocked(normalizedTab)) {
          return [];
        }

        return [item];
      }),
    }))
    .filter((section) => section.items.length > 0);
}

const hostedNavigationSections =
  getHostedNavigationSections(navigationSections);

interface MCPSidebarProps extends React.ComponentProps<typeof Sidebar> {
  onNavigate?: (section: string) => void;
  activeTab?: string;
  /** Project state for the sidebar project picker */
  projects: Record<string, Project>;
  activeProjectId: string;
  onSwitchProject: (projectId: string) => void;
  /**
   * The switcher's per-row settings gear. Takes the project id because the
   * gear opens THAT project's settings directly — `/p/<id>/project-settings`
   * — rather than switching the active project and then navigating to
   * whatever the settings route resolves to afterwards.
   */
  onOpenProjectSettings?: (projectId: string) => void;
  /**
   * Creates a project and lands the user in it. The optional organization is
   * the one chosen in the create dialog; omitted means the active one.
   */
  onCreateProject: (name: string, organizationId?: string) => Promise<string>;
  onDeleteProject: (projectId: string) => void;
  isLoadingProjects?: boolean;
  activeOrganizationId?: string;
  activeOrganizationName?: string;
  /**
   * Switches the active organization. The handler NAVIGATES into that
   * organization (see `buildOrganizationSwitchTarget`) rather than writing
   * hidden state, so there is no section to open — the switcher's gears are
   * gone with the old layout.
   */
  onSwitchOrganization?: (organizationId: string) => void;
  evalsBillingPending?: boolean;
  billingGateDenied?: Partial<Record<BillingFeatureName, boolean>>;
  billingGateEnforcementActive?: boolean;
  isCreateProjectDisabled?: boolean;
  createProjectDisabledReason?: string;
  /** The servers the Conformance page offers, for its intro card's action. */
  conformanceServers?: Record<string, ServerWithName>;
  announcementsEnabled?: boolean;
}

export function MCPSidebar({
  onNavigate,
  activeTab,
  projects,
  activeProjectId,
  onSwitchProject,
  onOpenProjectSettings,
  onCreateProject,
  onDeleteProject,
  isLoadingProjects,
  activeOrganizationId,
  activeOrganizationName,
  onSwitchOrganization,
  evalsBillingPending,
  billingGateDenied = {},
  billingGateEnforcementActive = false,
  isCreateProjectDisabled = false,
  createProjectDisabledReason,
  conformanceServers,
  announcementsEnabled = true,
  ...props
}: MCPSidebarProps) {
  const learningFlagEnabled = useFeatureFlagEnabled("mcpjam-learning");
  const registryEnabled = useFeatureFlagEnabled("registry-enabled");
  const learnMoreEnabled = useFeatureFlagEnabled("learn-more-enabled");
  const compatibilityEnabled = useFeatureFlagEnabled("mcpjam-compatibility");
  const readinessEnabled = useFeatureFlagEnabled("mcpjam-directory-readiness");
  const unifiedSessionsEnabled = useFeatureFlagEnabled(
    "unified-sessions-enabled",
  );
  const climbsEnabled = useFeatureFlagEnabled("climbs-enabled");
  const reportsEnabled = useFeatureFlagEnabled("evaluation-reports");
  const previewAccess = usePreviewNavigation(
    projects[activeProjectId]?.sharedProjectId,
    billingGateDenied.evals,
    evalsBillingPending,
  );
  const { preview: evalsPreview, experiments } = previewAccess;
  const eventsFlag = useEventsEnabledState();
  const { data: eventsAccess, error: eventsAccessError } = useEventsAccess(
    eventsFlag && HOSTED_MODE ? projects[activeProjectId]?.sharedProjectId : null,
  );
  const eventsEnabled =
    eventsFlag === true &&
    (!HOSTED_MODE || !!eventsAccess || !!eventsAccessError);
  const webmcpInspectorEnabled = useWebmcpInspectorEnabledState();
  const { isAuthenticated, isLoading: isConvexAuthLoading } = useConvexAuth();
  const projectEnvironmentsEnabled = useProjectEnvironmentsVisible(useIsMemberActor());
  const { user, isLoading: isWorkOsAuthLoading } = useAuth();
  // Until WorkOS + Convex resolve the session we don't yet know guest-vs-authed
  // (`user` is null and `isAuthenticated` is false even for signed-in users).
  // Treat that window as "unknown" so the sidebar renders neutral skeletons
  // instead of flashing the signed-out layout for users who are signed in.
  const authResolving =
    HOSTED_MODE && !user && (isWorkOsAuthLoading || isConvexAuthLoading);
  const learningEnabled = !!learningFlagEnabled && isAuthenticated;
  const themeMode = usePreferencesStore((s) => s.themeMode);
  const {
    status: updateStatus,
    restartRequested,
    showUpdateError,
    retryUpdate,
    restartAndInstall,
  } = useUpdateNotification();
  const showUpdateButton = updateStatus.kind !== "idle";
  const updateFailed = updateStatus.kind === "failed";
  const updateRecovering = updateStatus.kind === "recovering";
  const updateInstalling = updateRecovering || restartRequested;
  const updateBusy =
    updateInstalling ||
    updateStatus.kind === "pending" ||
    updateStatus.kind === "retry-waiting";
  const updateLabel = updateRecovering
    ? "Restarting to retry update…"
    : restartRequested
      ? "Updating…"
      : updateStatus.kind === "pending"
        ? "Downloading…"
        : updateStatus.kind === "retry-waiting"
          ? "Retrying download…"
          : updateStatus.kind === "failed"
            ? updateStatus.action === "retry-download"
              ? "Retry download"
              : updateStatus.action === "relaunch-retry"
                ? "Relaunch to retry"
                : "Update failed"
            : "Relaunch to update";
  const handleUpdateClick = () => {
    if (updateBusy) return;
    if (updateFailed) {
      if (updateStatus.action === "instructions") showUpdateError();
      else retryUpdate();
    } else restartAndInstall();
  };
  const [showInviteDialog, setShowInviteDialog] = useState(false);
  const learnMore = useLearnMore();
  const { signUp } = useInspectorAuth();
  const appNavigate = useAppNavigate();
  const pathname = useCurrentPathname();
  const { state, isMobile } = useSidebar();
  const isSidebarCollapsed = state === "collapsed" && !isMobile;
  const activeProject = projects[activeProjectId];
  const canOpenInviteDialog =
    isAuthenticated && !!user && !!activeOrganizationId;
  // Hosted guests get the create-account card instead (a local install has no
  // WorkOS to sign up through). Hidden while auth resolves so signed-in users
  // never see a guest control.
  const showGuestSignUpPrompt = HOSTED_MODE && !user && !authResolving;
  const trialBilling = useOrganizationBillingStatus(
    activeProject?.organizationId ?? null,
  );
  const trialActive =
    trialBilling?.trialStatus === "active" && !!trialBilling.trialEndsAt;
  const handleTrialUpgradeClick = () => {
    if (!activeProject?.organizationId) return;
    openUpgradePage(
      buildUpgradeHref({
        tier: trialBilling?.trialPlan === "team" ? "team" : "pro",
        source: "sidebar_trial_countdown",
        organizationId: activeProject.organizationId,
        returnTo: `${window.location.pathname}${window.location.search}`,
      }),
    );
  };

  const handleNavClick = (url: string) => {
    if (onNavigate && /^[#/]/.test(url)) {
      const section = url.replace(/^[#/]+/, "");
      track("sidebar_nav_clicked", {
        location: "mcp_sidebar",
        section,
      });
      onNavigate(section);
    } else {
      window.open(url, "_blank");
    }
  };
  const featureFlags = useMemo(
    () => ({
      "mcpjam-learning": !!learningEnabled,
      "registry-enabled": registryEnabled === true,
      "mcpjam-compatibility": compatibilityEnabled === true,
      // Submissions belong to a project, like the rows below.
      "mcpjam-directory-readiness": readinessEnabled === true && isAuthenticated,
      // Hosts/Connect and Home are fully rolled out; their nav visibility is
      // purely auth-driven (signed-out users keep the legacy Servers item).
      "hosts-enabled": isAuthenticated,
      "home-page-enabled": isAuthenticated,
      "project-environments-enabled": projectEnvironmentsEnabled,
      // Project-scoped like the two above: the feed needs a project, and
      // `SessionsRoute` renders a "needs a project" empty state without one.
      "unified-sessions-enabled":
        unifiedSessionsEnabled === true && isAuthenticated,
      "climbs-enabled": climbsEnabled === true && isAuthenticated,
      "preview-experiments": experiments === true,
      // Reports belong to a project, like the rows above.
      "evaluation-reports": reportsEnabled === true && isAuthenticated,
      "evals-preview": evalsPreview === true,
      // Hosted: the backend's availability answer, flag and readiness both.
      // Local: the local Browser rollout, which local guests may be in too.
      [WEBMCP_INSPECTOR_FEATURE_FLAG]: webmcpInspectorEnabled === true,
      [EVENTS_FEATURE_FLAG]: eventsEnabled === true,
    }),
    [
      learningEnabled,
      registryEnabled,
      compatibilityEnabled,
      readinessEnabled,
      projectEnvironmentsEnabled,
      unifiedSessionsEnabled,
      climbsEnabled,
      experiments,
      reportsEnabled,
      evalsPreview,
      webmcpInspectorEnabled,
      eventsEnabled,
      isAuthenticated,
    ],
  );
  const hubNavHash = "#servers";
  const visibleNavigationSections = filterByFeatureFlags(
    HOSTED_MODE ? hostedNavigationSections : navigationSections,
    featureFlags,
  );

  // Signed-in users reach Settings/Support via the account menu; only
  // signed-out users (no account menu) get utility icons in the footer.
  // Suppress them while auth is resolving so they don't flash for signed-in users.
  const utilityItems = user || authResolving ? [] : signedOutUtilityItems;

  const isNavItemActive = (item: NavItem) => {
    if (item.url === "/evaluate/preview") return pathname.includes("/evaluate/preview");
    if (item.url === "/evaluate" && pathname.includes("/evaluate/preview")) return false;
    return (
    normalizeHostedHashTab(
      item.url.replace(/^[#/]+/, "").split("/")[0] || "servers",
    ) === activeTab ||
    (activeTab !== undefined && (item.matchTabs?.includes(activeTab) ?? false))
    );
  };

  return (
    <>
      {/* Production Redesign chrome (BB-127): no divider between the linen
          sidebar and the linen top bar — the inset panel's rounded top edge and
          shadow are what separate chrome from content.
          Drop the width, not the color: the border sits on sidebar-container,
          which has no fill of its own (the linen is on sidebar-inner), so a
          transparent border still reveals a 1px strip of the page behind it.
          The variant prefix has to match the primitive's
          `group-data-[side=left]:border-r` or tailwind-merge keeps both and the
          more specific variant rule wins. */}
      <Sidebar
        collapsible="icon"
        className="group-data-[side=left]:border-r-0"
        {...props}
      >
        <SidebarHeader className="gap-1 px-2 pt-1.5 pb-2">
          <div
            className={cn(
              "no-drag",
              state === "collapsed" && !isMobile && "flex justify-center px-0",
            )}
          >
            {isMobile ? (
              <button
                type="button"
                onClick={() => handleNavClick(hubNavHash)}
                className="flex w-full cursor-pointer items-center justify-center px-4 py-3 transition-opacity hover:opacity-80"
              >
                <img
                  src={
                    themeMode === "dark"
                      ? "/mcp_jam_dark.png"
                      : "/mcp_jam_light.png"
                  }
                  alt="MCP Jam"
                  className="h-4 w-auto"
                />
              </button>
            ) : state === "expanded" ? (
              <div className="relative isolate w-full">
                <button
                  type="button"
                  onClick={() => handleNavClick(hubNavHash)}
                  className={cn(
                    "relative z-0 flex w-full cursor-pointer items-center justify-start py-2 transition-opacity duration-200",
                    /* Left-aligned, which lands the mark 16px from the sidebar edge — the
                       same inset the nav rows and the divider use, so the whole rail shares
                       one left margin. It used to be centered, which read as pushed right.
                       `pr-10` still reserves the collapse control's slot so a wider logo
                       can never slide under its hit target. */
                    "px-2 pr-10 hover:opacity-80",
                  )}
                >
                  <img
                    src={
                      themeMode === "dark"
                        ? "/mcp_jam_dark.png"
                        : "/mcp_jam_light.png"
                    }
                    alt="MCP Jam"
                    className="h-4 w-auto"
                  />
                </button>
                <SidebarTrigger
                  className={cn(
                    "absolute top-1/2 right-0 z-20 size-7 -translate-y-1/2 shrink-0",
                    /* pointer-events must stay enabled: if we use pointer-events-none until hover,
                       a click can lose :hover before mouseup/click (Electron / fast moves) and the
                       event never reaches this button. Touch has no hover — use coarse-pointer rule. */
                    "pointer-events-auto opacity-0 transition-opacity duration-200",
                    /* Named group avoids ambiguous group-hover when SidebarProvider also uses group/sidebar-wrapper */
                    "group-hover/sidebar-rail:opacity-100 focus-visible:opacity-100",
                    "[@media(hover:none)]:opacity-100",
                  )}
                  aria-label="Collapse sidebar"
                />
              </div>
            ) : (
              <SidebarTrigger
                className="size-7 shrink-0"
                aria-label="Expand sidebar"
              />
            )}
          </div>
          <SidebarContextSwitcher
            activeProjectId={activeProjectId}
            projects={projects}
            onSwitchProject={onSwitchProject}
            onCreateProject={onCreateProject}
            onDeleteProject={onDeleteProject}
            isLoading={isLoadingProjects || authResolving}
            onNavigateToSettings={(projectId) => {
              // Tracked with the SECTION, never the project id: this event is
              // an aggregate over navigation, and an id would make it a
              // per-customer series.
              track("sidebar_nav_clicked", {
                location: "mcp_sidebar",
                section: "project-settings",
              });
              if (onOpenProjectSettings) {
                onOpenProjectSettings(projectId);
                return;
              }
              onNavigate?.("project-settings");
            }}
            isCreateDisabled={isCreateProjectDisabled}
            createDisabledReason={createProjectDisabledReason}
            onLearnMoreExpand={
              learnMoreEnabled ? learnMore.openExpandedModal : undefined
            }
            activeOrganizationId={activeOrganizationId}
            onSwitchOrganization={onSwitchOrganization}
          />
          {showUpdateButton && (
            <div
              className={cn(
                "pt-2",
                isSidebarCollapsed ? "flex justify-center" : "px-3",
              )}
            >
              <Button
                size={isSidebarCollapsed ? "icon" : "sm"}
                aria-label={updateLabel}
                title={isSidebarCollapsed ? updateLabel : undefined}
                onClick={handleUpdateClick}
                disabled={updateBusy}
                className={cn(
                  "gap-1 rounded-full bg-primary text-[11px] font-medium text-primary-foreground hover:bg-primary/90",
                  isSidebarCollapsed ? "size-8 p-0" : "h-5 w-full px-2",
                  updateBusy && "pointer-events-none hover:bg-primary",
                )}
              >
                {updateBusy ? (
                  <Loader2
                    className={cn(
                      "animate-spin",
                      isSidebarCollapsed ? "size-4" : "size-2.5",
                    )}
                    aria-hidden
                  />
                ) : isSidebarCollapsed ? (
                  <Download className="size-4" aria-hidden />
                ) : null}
                {!isSidebarCollapsed && updateLabel}
              </Button>
            </div>
          )}
        </SidebarHeader>
        <SidebarContent className="gap-0">
          {authResolving ? (
            <SidebarNavSkeleton />
          ) : (
            visibleNavigationSections.map((section, sectionIndex) => {
              return (
                <React.Fragment key={section.id}>
                  <NavMain
                    label={section.label}
                    items={section.items.map((item) => ({
                      ...item,
                      isActive: isNavItemActive(item),
                    }))}
                    onItemClick={handleNavClick}
                    wrapItem={(url, row) =>
                      url === "/evaluate/preview" &&
                      activeProject?.sharedProjectId &&
                      pathname.includes("/evaluate/preview") ? (
                        <>
                          {row}
                          <PreviewNavigation
                            access={previewAccess}
                            projectId={activeProject.sharedProjectId}
                          />
                        </>
                      ) : url === "/conformance" ? (
                        <ConformanceSpotlight
                          enabled={announcementsEnabled}
                          servers={conformanceServers}
                          onConformancePage={activeTab === "conformance"}
                          onNavigate={appNavigate}
                        >
                          {row}
                        </ConformanceSpotlight>
                      ) : (
                        row
                      )
                    }
                    learnMore={
                      learnMoreEnabled
                        ? {
                            onExpand: learnMore.openExpandedModal,
                          }
                        : null
                    }
                  />
                  {/* Add subtle divider between sections (except after the last section) */}
                  {sectionIndex < visibleNavigationSections.length - 1 && (
                    <div className="mx-4 my-1 border-t border-border/50" />
                  )}
                </React.Fragment>
              );
            })
          )}
        </SidebarContent>
        <SidebarFooter>
          {utilityItems.length > 0 ? (
            <div className="flex items-center gap-1 px-1 group-data-[collapsible=icon]:flex-col group-data-[collapsible=icon]:px-0">
              {utilityItems.map((item) => (
                <Tooltip key={item.title}>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      aria-label={item.title}
                      onClick={() => handleNavClick(item.url)}
                      className={cn(
                        "flex size-7 items-center justify-center rounded-md text-sidebar-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
                        isNavItemActive(item) &&
                          "bg-sidebar-accent text-sidebar-accent-foreground",
                      )}
                    >
                      {item.icon ? <item.icon className="size-4" /> : null}
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="top">{item.title}</TooltipContent>
                </Tooltip>
              ))}
            </div>
          ) : null}
          {isAuthenticated && user && activeOrganizationId ? (
            <SidebarCredits
              organizationId={activeOrganizationId}
              onOpenBilling={() =>
                appNavigate(
                  buildOrganizationPath(activeOrganizationId, "billing"),
                )
              }
              onExplorePlans={() =>
                appNavigate(
                  buildOrganizationPath(activeOrganizationId, "plans"),
                )
              }
              onUpgradePlan={(tier) =>
                openUpgradePage(
                  buildUpgradeHref({
                    tier,
                    source: "sidebar_credits_spotlight",
                    organizationId: activeOrganizationId,
                    returnTo: window.location.pathname,
                  }),
                )
              }
              onBuyCredits={() =>
                appNavigate(
                  `${buildOrganizationPath(activeOrganizationId, "billing")}?topup=open`,
                )
              }
              onOpenAutoReload={() =>
                appNavigate(
                  `${buildOrganizationPath(activeOrganizationId, "billing")}?autoTopup=open`,
                )
              }
            />
          ) : showGuestSignUpPrompt ? (
            <SidebarCredits
              isGuest
              organizationId={null}
              onOpenBilling={() => {}}
              onExplorePlans={() =>
                window.open(
                  "https://www.mcpjam.com/pricing",
                  "_blank",
                  "noopener,noreferrer",
                )
              }
              onBuyCredits={() => {}}
              onCreateAccount={() => {
                markPendingSignUpToast();
                captureAppSignInReturnPath();
                signUp(permalinkSignInOptions());
              }}
            />
          ) : null}
          {canOpenInviteDialog ? (
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton
                  tooltip="Invite team members"
                  onClick={() => setShowInviteDialog(true)}
                >
                  <UserPlus className="h-4 w-4" />
                  <span className="group-data-[collapsible=icon]:hidden">
                    Invite team members
                  </span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          ) : null}
          {canOpenInviteDialog && trialActive && trialBilling?.trialEndsAt ? (
            <SidebarTrialCountdown
              trialEndsAt={trialBilling.trialEndsAt}
              trialStartedAt={trialBilling.trialStartedAt}
              onUpgradeClick={handleTrialUpgradeClick}
              className="mt-1"
            />
          ) : null}
          {showGuestSignUpPrompt || canOpenInviteDialog ? (
            <SidebarUpgradePrompt
              isGuest={showGuestSignUpPrompt}
              organizationId={activeOrganizationId ?? null}
            />
          ) : null}
          <SidebarUser />
        </SidebarFooter>
      </Sidebar>
      {canOpenInviteDialog && showInviteDialog && activeOrganizationId ? (
        <InviteTeamMembersDialog
          key={activeOrganizationId}
          organizationId={activeOrganizationId}
          organizationName={activeOrganizationName}
          onClose={() => setShowInviteDialog(false)}
        />
      ) : null}
      {learnMoreEnabled && (
        <LearnMoreExpandedPanel
          tabId={learnMore.expandedTabId}
          sourceRect={learnMore.sourceRect}
          onClose={learnMore.closeExpandedModal}
        />
      )}
    </>
  );
}
