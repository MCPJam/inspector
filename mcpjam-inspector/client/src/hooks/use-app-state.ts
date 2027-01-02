import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import { toast } from "@/lib/toast";
import { useConvexAuth, useQuery } from "convex/react";
import type { HostConfigDtoV2 } from "@/lib/client-config-v2";
import { useLogger } from "./use-logger";
import { useHost } from "./useClients";
import { usePreviewedHostId } from "./use-previewed-client-id";
import { resolveEffectiveHost } from "@/lib/effective-client";
import {
  createLocalDefaultProject,
  initialAppState,
  type AppState,
  type ServerWithName,
} from "@/state/app-types";
import { appReducer } from "@/state/app-reducer";
import { disconnectAllRuntimeServers } from "@/state/mcp-api";
import { useProjectState } from "./use-project-state";
import { useServerState } from "./use-server-state";
import {
  clearLegacyActiveOrganizationStorage,
  readStoredActiveOrganizationId,
  writeStoredActiveOrganizationId,
} from "@/lib/active-organization-storage";
import {
  clearHostedOAuthPendingState,
  HOSTED_OAUTH_PENDING_STORAGE_KEY,
} from "@/lib/hosted-oauth-callback";
import { clearPendingQuickConnect } from "@/lib/quick-connect-pending";
import { hasPendingOAuthCallback } from "@/lib/oauth-callback-inbox";
import { useProjectQueries, shouldQueryProjectId } from "./useProjects";
import { HOSTED_MODE } from "@/lib/config";
import { abandonSignIns } from "@/lib/oauth/sign-in-claims";
import { OAUTH_AUTHORIZATION_CANCELLED_MESSAGE } from "@/lib/hosted-oauth-resume";
import { describeAsSlug } from "@mcpjam/sdk/browser";
import { connectOutcomeTracker } from "@/lib/connect-outcome-telemetry";
import { useDbUserReady } from "@/contexts/db-user-ready-context";
import type { Organization } from "./useOrganizations";

export type { ServerWithName } from "@/state/app-types";
export type {
  EnsureServersReadyResult,
  ServerUpdateResult,
  PersistRuntimeServerResult,
} from "./use-server-state";

export interface PendingDashboardOAuthState {
  serverName: string;
  serverUrl: string | null;
  startedAt: number;
}

const PENDING_DASHBOARD_OAUTH_UI_TIMEOUT_MS = 30 * 1000;
const PENDING_DASHBOARD_OAUTH_FAILURE_SETTLE_MS = 500;

interface ActiveOrganizationSelection {
  organizationId?: string;
  userId: string | null;
  pendingInitialSelection?: boolean;
}

type SelectableOrganization = Pick<
  Organization,
  "_id" | "myRole" | "isSessionOrganization"
>;

function resolveFallbackOrganizationId(
  organizations: readonly SelectableOrganization[],
  preferSession: boolean,
) {
  if (preferSession) {
    const matches = organizations.filter(
      (org) => org.isSessionOrganization === true,
    );
    if (matches.length === 1) return matches[0]._id;
  }
  const firstOwnedOrganization = organizations.find(
    (organization) => organization.myRole === "owner",
  );

  return firstOwnedOrganization?._id ?? organizations[0]?._id;
}

function createDefaultProject() {
  return createLocalDefaultProject();
}

function hasHostedOAuthCallbackParams(): boolean {
  if (typeof window === "undefined") return false;
  // WorkOS sign-in lands on /callback?code=…; MCP server OAuth lands on
  // /oauth/callback?code=…. Without this path scope a WorkOS sign-in is
  // misread as an in-flight MCP OAuth callback, resurfacing a stale
  // "Finishing OAuth sign-in for X…" gate from leftover localStorage markers.
  // The inbox applies that scope.
  //
  // Read from the inbox, NOT `window.location.search`: `main.tsx` moved the
  // answer out of the address bar before telemetry started, leaving only
  // `?oauth_pending=1`. Reading the URL here would see no `code` and drop the
  // org pin below mid-completion — the exact flip this function exists to
  // prevent. The inbox answers for as long as the callback route is showing,
  // which is as long as the `?code=` used to.
  return hasPendingOAuthCallback();
}

// Reads the organizationId from an in-flight project-surface OAuth marker.
// Used to keep the active org stable across the post-callback re-mount,
// avoiding a hydration-window flip to resolveFallbackOrganizationId.
function readPendingOAuthMarkerOrgId(): string | null {
  if (typeof window === "undefined") return null;
  if (!hasHostedOAuthCallbackParams()) return null;
  try {
    const raw = localStorage.getItem(HOSTED_OAUTH_PENDING_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as {
      surface?: unknown;
      organizationId?: unknown;
    } | null;
    if (parsed?.surface !== "project") return null;
    return typeof parsed.organizationId === "string" && parsed.organizationId
      ? parsed.organizationId
      : null;
  } catch {
    return null;
  }
}

function readPendingDashboardOAuthFromStorage(): PendingDashboardOAuthState | null {
  if (typeof window === "undefined") return null;

  try {
    const raw = localStorage.getItem(HOSTED_OAUTH_PENDING_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as {
        serverName?: unknown;
        serverUrl?: unknown;
        startedAt?: unknown;
        surface?: unknown;
      } | null;
      if (parsed?.surface === "scenario" || parsed?.surface === "shared") {
        return null;
      }
      if (
        parsed?.surface === "project" &&
        typeof parsed.serverName === "string" &&
        parsed.serverName
      ) {
        return {
          serverName: parsed.serverName,
          serverUrl:
            typeof parsed.serverUrl === "string" ? parsed.serverUrl : null,
          startedAt:
            typeof parsed.startedAt === "number"
              ? parsed.startedAt
              : Date.now(),
        };
      }
    }
  } catch {
    // ignore
  }
  const serverName = // Mirrors OAUTH_PENDING_STORAGE_KEY in lib/oauth/mcp-oauth.ts; the
    // literal avoids a module edge here and is pinned by
    // lib/oauth/__tests__/oauth-callback-recovery.test.ts.
    localStorage.getItem("mcp-oauth-pending");
  if (!serverName) return null;
  return {
    serverName,
    serverUrl: localStorage.getItem(`mcp-serverUrl-${serverName}`),
    startedAt: Date.now(),
  };
}

// Resolves dashboard/server-list OAuth callbacks only. Hosted scenario/shared
// callbacks are handled by App.tsx and must not affect server-card state.
function readPendingDashboardOAuth(): PendingDashboardOAuthState | null {
  if (!hasHostedOAuthCallbackParams()) return null;
  return readPendingDashboardOAuthFromStorage();
}

function isHistoryRestore(event: PageTransitionEvent): boolean {
  if (event.persisted) return true;

  const navigationEntry = performance.getEntriesByType?.("navigation").at(0) as
    PerformanceNavigationTiming | undefined;
  return navigationEntry?.type === "back_forward";
}

/** A connect that is still running would finish in the next project. */
const isConnectedOrConnecting = (server: ServerWithName | undefined) =>
  server?.connectionStatus === "connected" ||
  server?.connectionStatus === "connecting";

export function buildDisconnectedRuntimeServers(
  servers: Record<string, ServerWithName> | undefined,
): Record<string, ServerWithName> {
  return Object.fromEntries(
    Object.entries(servers ?? {}).map(([serverName, server]) => [
      serverName,
      {
        ...server,
        connectionStatus: "disconnected",
      } satisfies ServerWithName,
    ]),
  );
}

export function useAppState({
  currentUserId,
  isWorkOsLoading = false,
  currentActorKey,
  routeOrganizationId,
  hasOrganizations,
  isLoadingOrganizations,
  validOrganizations,
  requestSignIn,
}: {
  currentUserId: string | null;
  isWorkOsLoading?: boolean;
  /**
   * Stable identifier for the active actor — `currentUserId` for signed-in
   * users, the guest cookie's `guestId` for guests. Used to scope per-actor
   * local storage (e.g. active project id) so selections don't bleed across
   * actors. May be `null` while the actor is still resolving.
   */
  currentActorKey: string | null;
  routeOrganizationId?: string;
  hasOrganizations: boolean;
  isLoadingOrganizations: boolean;
  validOrganizations: SelectableOrganization[];
  requestSignIn?: (returnPath?: string) => void | Promise<void>;
}) {
  // Re-keys the callback effects below. The address bar alone no longer
  // changes when the callback is consumed (it reads `?oauth_pending=1` until
  // the route is restored), so whether the inbox still holds an answer is part
  // of the key.
  const oauthCallbackLocation = `${window.location.pathname}${
    window.location.search
  }|${hasHostedOAuthCallbackParams() ? "pending" : "idle"}`;

  const isUserReady = useDbUserReady();
  const logger = useLogger("Connections");
  const [appState, dispatch] = useReducer(appReducer, initialAppState);
  const [isLoading, setIsLoading] = useState(true);
  const [pendingDashboardOAuth, setPendingDashboardOAuth] =
    useState<PendingDashboardOAuthState | null>(null);
  const clearPendingDashboardOAuth = useCallback(() => {
    clearHostedOAuthPendingState();
    setPendingDashboardOAuth(null);
  }, []);
  const hasHydratedAppStateRef = useRef(false);

  const { isAuthenticated, isLoading: isAuthLoading } = useConvexAuth();

  const [activeOrganizationSelection, setActiveOrganizationSelection] =
    useState<ActiveOrganizationSelection>({
      organizationId: undefined,
      userId: currentUserId,
    });
  const [
    hasHydratedStoredActiveOrganization,
    setHasHydratedStoredActiveOrganization,
  ] = useState(false);
  const storedActiveOrganizationId =
    activeOrganizationSelection.userId === currentUserId
      ? activeOrganizationSelection.organizationId
      : undefined;
  const isStoredActiveOrganizationValid =
    !!storedActiveOrganizationId &&
    validOrganizations.some(
      (organization) => organization._id === storedActiveOrganizationId,
    );
  const isRouteOrganizationValid =
    !!routeOrganizationId &&
    validOrganizations.some(
      (organization) => organization._id === routeOrganizationId,
    );
  const fallbackActiveOrganizationId =
    hasHydratedStoredActiveOrganization &&
    !routeOrganizationId &&
    !isStoredActiveOrganizationValid &&
    !isLoadingOrganizations
      ? resolveFallbackOrganizationId(
          validOrganizations,
          !!activeOrganizationSelection.pendingInitialSelection &&
            activeOrganizationSelection.userId === currentUserId,
        )
      : undefined;
  const pendingOAuthMarkerOrgId = readPendingOAuthMarkerOrgId();
  const isPendingOAuthMarkerOrgValid =
    !!pendingOAuthMarkerOrgId &&
    validOrganizations.some(
      (organization) => organization._id === pendingOAuthMarkerOrgId,
    );
  const activeOrganizationId = isPendingOAuthMarkerOrgValid
    ? pendingOAuthMarkerOrgId
    : isStoredActiveOrganizationValid
      ? storedActiveOrganizationId
      : fallbackActiveOrganizationId;
  const setActiveOrganizationId = useCallback(
    (organizationId: string | undefined) => {
      setActiveOrganizationSelection({
        organizationId,
        userId: currentUserId,
      });
    },
    [currentUserId],
  );

  useEffect(() => {
    clearLegacyActiveOrganizationStorage();
    setHasHydratedStoredActiveOrganization(false);
    setActiveOrganizationSelection({
      organizationId: readStoredActiveOrganizationId(currentUserId),
      userId: currentUserId,
      pendingInitialSelection: HOSTED_MODE && !!currentUserId,
    });
    setHasHydratedStoredActiveOrganization(true);
  }, [currentUserId]);

  const isFirstScopedOrgRender = useRef(true);
  useEffect(() => {
    if (!hasHydratedStoredActiveOrganization) {
      return;
    }
    if (activeOrganizationSelection.userId !== currentUserId) {
      return;
    }

    clearLegacyActiveOrganizationStorage();
    if (isFirstScopedOrgRender.current) {
      isFirstScopedOrgRender.current = false;
      return;
    }

    writeStoredActiveOrganizationId(
      currentUserId,
      activeOrganizationSelection.organizationId,
    );
  }, [
    activeOrganizationSelection,
    currentUserId,
    hasHydratedStoredActiveOrganization,
  ]);

  useEffect(() => {
    if (!hasHydratedStoredActiveOrganization) {
      return;
    }
    if (activeOrganizationSelection.userId !== currentUserId) {
      return;
    }
    if (!routeOrganizationId || isLoadingOrganizations) {
      return;
    }
    if (!isRouteOrganizationValid) {
      return;
    }
    if (
      !activeOrganizationSelection.pendingInitialSelection &&
      activeOrganizationSelection.organizationId === routeOrganizationId
    ) {
      return;
    }

    setActiveOrganizationSelection({
      organizationId: routeOrganizationId,
      userId: currentUserId,
    });
  }, [
    activeOrganizationSelection.organizationId,
    activeOrganizationSelection.pendingInitialSelection,
    activeOrganizationSelection.userId,
    currentUserId,
    hasHydratedStoredActiveOrganization,
    isLoadingOrganizations,
    isRouteOrganizationValid,
    routeOrganizationId,
  ]);

  useEffect(() => {
    if (!hasHydratedStoredActiveOrganization) {
      return;
    }
    if (activeOrganizationSelection.userId !== currentUserId) {
      return;
    }
    if (routeOrganizationId || isLoadingOrganizations) {
      return;
    }

    const nextOrganizationId = activeOrganizationId;
    const resolvingLogin =
      activeOrganizationSelection.pendingInitialSelection && nextOrganizationId;
    if (
      !resolvingLogin &&
      activeOrganizationSelection.organizationId === nextOrganizationId
    ) {
      return;
    }

    setActiveOrganizationSelection({
      organizationId: nextOrganizationId,
      userId: currentUserId,
    });
  }, [
    activeOrganizationId,
    activeOrganizationSelection.organizationId,
    activeOrganizationSelection.pendingInitialSelection,
    activeOrganizationSelection.userId,
    currentUserId,
    hasHydratedStoredActiveOrganization,
    isLoadingOrganizations,
    routeOrganizationId,
  ]);

  useEffect(() => {
    if (hasHydratedAppStateRef.current) return;
    hasHydratedAppStateRef.current = true;

    // State now hydrates from Convex queries via useProjectState + the flat
    // servers query; the legacy localStorage `loadAppState` is gone. We still
    // need to detect a pending dashboard OAuth callback so the dashboard can
    // surface the in-flight connect, and we need to flip isLoading off so
    // dependent gates resolve.
    try {
      // Convex is now the source of truth for projects/servers/state, but
      // pendingDashboardOAuth is a callback-resume marker for the OAuth
      // flow that still lives in localStorage (deferred to Slice 2b). Read
      // it on first paint so a fresh window can resume the in-flight OAuth.
      const pendingOAuth = readPendingDashboardOAuth();
      setPendingDashboardOAuth((current) => {
        if (
          current?.serverName === pendingOAuth?.serverName &&
          current?.serverUrl === pendingOAuth?.serverUrl
        ) {
          return current;
        }
        return pendingOAuth;
      });
      // No `loadAppState` — Convex queries hydrate state. The migration shim
      // (`local-state-migration`) lifts any legacy localStorage projects on
      // first boot and clears them.
    } catch (error) {
      logger.error("Failed to read pending OAuth marker", {
        error: error instanceof Error ? error.message : "Unknown error",
      });
    } finally {
      setIsLoading(false);
    }
  }, [logger]);

  // No `saveAppState` — Convex mutations persist server/project state; UI
  // selection state (selectedServer, multi-select) is intentionally
  // ephemeral.

  const clearPendingAfter = useCallback(
    (pending: PendingDashboardOAuthState, delayMs: number) => {
      const timeoutId = window.setTimeout(() => {
        setPendingDashboardOAuth((current) =>
          current?.serverName === pending.serverName &&
          current.startedAt === pending.startedAt
            ? null
            : current,
        );
      }, delayMs);
      return () => window.clearTimeout(timeoutId);
    },
    [],
  );

  const pendingDashboardOAuthConnectionStatus = pendingDashboardOAuth
    ? appState.servers[pendingDashboardOAuth.serverName]?.connectionStatus
    : undefined;

  useEffect(() => {
    if (!pendingDashboardOAuth) return;
    // A failed runtime row is not terminal while an OAuth callback is being
    // resumed. Project hydration can publish the pre-authorization 401 before
    // the callback owner imports the credential and performs its credential-
    // aware reconnect. Dropping this marker on that transient failure lets
    // onboarding launch a second OAuth flow and loses its return destination.
    // Success is terminal; genuine callback failures are bounded by the
    // timeout below and are surfaced by the callback recovery owner.
    if (pendingDashboardOAuthConnectionStatus === "connected") {
      setPendingDashboardOAuth(null);
      return;
    }

    // The project callback owner clears the persistent marker before it
    // restores the app route. If no terminal runtime row was published, drop
    // the UI-only copy now so first-run onboarding can perform its single
    // recovery reconnect instead of spinning until the 30-second safety cap.
    if (
      !hasHostedOAuthCallbackParams() &&
      !readPendingDashboardOAuthFromStorage()
    ) {
      setPendingDashboardOAuth(null);
      return;
    }

    if (
      pendingDashboardOAuthConnectionStatus !== "failed" ||
      hasHostedOAuthCallbackParams()
    ) {
      return;
    }

    // The callback owner dispatches its final connection result immediately
    // before restoring the route. On that first route render React can still
    // expose the pre-authorization 401 for one commit. Give the callback's
    // CONNECT_SUCCESS a brief chance to land; if failure remains stable, drop
    // the resume marker so onboarding can show its authorization recovery UI.
    return clearPendingAfter(
      pendingDashboardOAuth,
      PENDING_DASHBOARD_OAUTH_FAILURE_SETTLE_MS,
    );
  }, [
    clearPendingAfter,
    oauthCallbackLocation,
    pendingDashboardOAuth,
    pendingDashboardOAuthConnectionStatus,
  ]);

  useEffect(() => {
    if (!pendingDashboardOAuth) return;

    // Time spent approving access at the provider does not count against the
    // UI timeout: while the callback's code/error params are present, the
    // clock starts when the callback lands. That still bounds a callback held
    // behind an auth or project gate that never resolves. Callback completion
    // or the restored route releases the marker sooner.
    const remainingMs = hasHostedOAuthCallbackParams()
      ? PENDING_DASHBOARD_OAUTH_UI_TIMEOUT_MS
      : PENDING_DASHBOARD_OAUTH_UI_TIMEOUT_MS -
        (Date.now() - pendingDashboardOAuth.startedAt);
    if (remainingMs <= 0) {
      setPendingDashboardOAuth(null);
      return;
    }

    return clearPendingAfter(pendingDashboardOAuth, remainingMs);
  }, [clearPendingAfter, oauthCallbackLocation, pendingDashboardOAuth]);

  useEffect(() => {
    const handlePageShow = (event: PageTransitionEvent) => {
      if (!isHistoryRestore(event) || hasHostedOAuthCallbackParams()) {
        return;
      }
      abandonSignIns();
      if (!HOSTED_MODE) return;

      const pendingOAuth = readPendingDashboardOAuthFromStorage();
      if (!pendingOAuth) {
        return;
      }

      clearHostedOAuthPendingState();
      clearPendingQuickConnect();
      localStorage.removeItem("mcp-oauth-pending");
      localStorage.removeItem("mcp-oauth-return-hash");
      setPendingDashboardOAuth(null);

      const pendingServer = appState.servers[pendingOAuth.serverName];
      if (
        pendingServer?.connectionStatus === "connecting" ||
        pendingServer?.connectionStatus === "oauth-flow"
      ) {
        const cancelled = {
          type: "CONNECT_FAILURE" as const,
          name: pendingOAuth.serverName,
          error: OAUTH_AUTHORIZATION_CANCELLED_MESSAGE,
          normalized: describeAsSlug("auth/sign_in_cancelled"),
        };
        dispatch(cancelled);
        // Outside `useServerState`'s wrapped dispatch, so record it here.
        connectOutcomeTracker.observe(cancelled);
      }
    };

    window.addEventListener("pageshow", handlePageShow);
    return () => window.removeEventListener("pageshow", handlePageShow);
  }, [appState.servers]);

  const projectState = useProjectState({
    appState,
    dispatch,
    isAuthenticated,
    isAuthLoading,
    hasOrganizations,
    isLoadingOrganizations,
    validOrganizationIds: validOrganizations.map(
      (organization) => organization._id,
    ),
    activeOrganizationId,
    routeOrganizationId,
    currentActorKey,
    hasSignedInUser: currentUserId != null,
    logger,
  });

  // Active project default hostConfig DTO. Sourced from Convex so it
  // stays current with edits made in the ClientConfigEditor without a
  // page reload. We pluck `mcpProfile` out and pass it down to
  // useServerState so resolver-path connects can pin clientInfo and
  // supportedProtocolVersions. `skip` when the active project isn't
  // a real Convex project (for example, before guest setup completes). Those
  // flows don't have an mcpProfile, so SDK defaults apply.
  const activeSharedProjectId =
    projectState.effectiveProjects[projectState.effectiveActiveProjectId]
      ?.sharedProjectId;
  const activeProjectDefaultHostConfig = useQuery(
    "hostConfigsV2:getProjectDefault" as any,
    // `shouldQueryProjectId`, not a bare truthiness check: the sentinel and
    // local/placeholder ids this app uses for a project that is not a Convex
    // row are all truthy, and `v.id("projects")` rejects them before the
    // handler runs, where nothing downstream can catch it.
    isUserReady && shouldQueryProjectId(activeSharedProjectId)
      ? { projectId: activeSharedProjectId as any }
      : "skip",
  ) as HostConfigDtoV2 | null | undefined;

  // Single active-host state, shared with the Servers/Playground/Hosts
  // top-bar preview and the Chat tab's HostPicker. Picking a host anywhere
  // in the product points every MCP `initialize` and widget `ui/initialize`
  // at the same `HostConfigDtoV2`.
  const [activeHostId, setActiveHostId, isActiveHostSelectionHydrated] =
    usePreviewedHostId(activeSharedProjectId ?? null);
  const { host: selectedHost } = useHost({
    isAuthenticated,
    hostId: activeHostId,
  });
  const activeHost = resolveEffectiveHost({
    explicitHostConfig: selectedHost?.config ?? null,
    projectDefaultHostConfig: activeProjectDefaultHostConfig ?? null,
  });

  const oauthMemberships = useProjectQueries({ isAuthenticated });
  const oauthProjectIds = useMemo(
    () =>
      oauthMemberships.allProjects === undefined
        ? undefined
        : new Set(oauthMemberships.allProjects.map((project) => project._id)),
    [oauthMemberships.allProjects],
  );
  const serverState = useServerState({
    appState,
    dispatch,
    isLoading,
    isAuthenticated,
    hasSignedInUser: currentUserId != null,
    currentUserId,
    oauthProjectIds,
    isAuthLoading: isAuthLoading || isWorkOsLoading,
    isLoadingProjects: projectState.isLoadingProjects,
    activeOrganizationId,
    restoreActiveOrganizationId: setActiveOrganizationId,
    effectiveProjects: projectState.effectiveProjects,
    effectiveActiveProjectId: projectState.effectiveActiveProjectId,
    activeProjectServersFlat: projectState.activeProjectServersFlat,
    activeMcpProfile: activeHost?.mcpProfile,
    activeHostConfig: activeHost,
    activeHostId: selectedHost?.hostId,
    requestSignIn,
    logger,
  });

  const {
    effectiveProjects,
    setConvexActiveProjectId,
    clearConvexActiveProjectSelection,
    remoteProjects,
    isLoadingRemoteProjects,
    effectiveActiveProjectId,
  } = projectState;
  const { handleDisconnect } = serverState;

  const disconnectRuntimeServersForScopeReset = useCallback(
    (servers: AppState["servers"], reason: string) => {
      const serverNames = Object.keys(servers);

      if (serverNames.length > 0) {
        logger.info("Disconnecting runtime servers before auth scope reset", {
          reason,
          serverNames,
        });
      }

      void Promise.allSettled([
        Promise.allSettled(
          serverNames.map((serverName) =>
            handleDisconnect(serverName, { projectClosed: true }),
          ),
        ),
        disconnectAllRuntimeServers(),
      ]);
    },
    [handleDisconnect, logger],
  );

  const previousRuntimeScopeRef = useRef<{
    actorKey: string | null;
    organizationId?: string;
    projectId: string;
  } | null>(null);

  // This intentionally overlaps with App.tsx's pre-sign-out cleanup. That
  // path runs before WorkOS redirects; this effect covers auth/session changes,
  // guest handoffs, org switches, and project switches that happen without a
  // direct logout click.
  useEffect(() => {
    if (!isAuthenticated) {
      if (previousRuntimeScopeRef.current) {
        disconnectRuntimeServersForScopeReset(
          appState.servers,
          "leaving-authenticated-scope",
        );
        dispatch({ type: "CLEAR_RUNTIME_STATE" });
      }
      previousRuntimeScopeRef.current = null;
      return;
    }

    // A local/desktop guest becomes Convex-authenticated before its stable
    // guest actor and project finish hydrating. Treating those temporary
    // null/"none" values as a real scope makes the next render look like a
    // scope switch and disconnects the server that startup is restoring.
    if (
      !currentActorKey ||
      !hasHydratedStoredActiveOrganization ||
      isLoadingOrganizations ||
      projectState.isLoadingProjects
    ) {
      return;
    }

    const nextScope = {
      actorKey: currentActorKey,
      organizationId: activeOrganizationId,
      projectId: effectiveActiveProjectId,
    };
    const previousScope = previousRuntimeScopeRef.current;
    previousRuntimeScopeRef.current = nextScope;

    if (!previousScope) {
      return;
    }

    if (
      previousScope.actorKey === nextScope.actorKey &&
      previousScope.organizationId === nextScope.organizationId &&
      previousScope.projectId === nextScope.projectId
    ) {
      return;
    }

    disconnectRuntimeServersForScopeReset(
      appState.servers,
      "authenticated-scope-changed",
    );
    dispatch({
      type: "CLEAR_RUNTIME_STATE",
      projectClosed:
        previousScope.projectId !== nextScope.projectId &&
        previousScope.projectId !== "none",
    });
  }, [
    activeOrganizationId,
    appState.servers,
    currentActorKey,
    disconnectRuntimeServersForScopeReset,
    dispatch,
    effectiveActiveProjectId,
    hasHydratedStoredActiveOrganization,
    isAuthenticated,
    isLoadingOrganizations,
    projectState.isLoadingProjects,
  ]);

  const handleSwitchProject = useCallback(
    async (
      projectId: string,
      /**
       * `silent` suppresses the confirmation toast. The URL-driven switch uses
       * it: when the address bar is what selected the project, "Switched to
       * project: X" is telling the user something they can already read — on
       * every cold open of a shared link, every Back, every tab.
       */
      options?: { silent?: boolean },
    ) => {
      const newProject = effectiveProjects[projectId];
      if (!newProject) {
        toast.error("Project not found");
        return;
      }

      logger.info("Switching to project", {
        projectId,
        name: newProject.name,
      });

      const currentServers = Object.keys(appState.servers);
      for (const serverName of currentServers) {
        const server = appState.servers[serverName];
        if (isConnectedOrConnecting(server)) {
          logger.info("Disconnecting server before project switch", {
            serverName,
          });
          await handleDisconnect(serverName);
        }
      }

      if (isAuthenticated) {
        setConvexActiveProjectId(projectId);
      } else {
        dispatch({ type: "SWITCH_PROJECT", projectId });
      }
      if (!options?.silent) {
        toast.success(`Switched to project: ${newProject.name}`);
      }
    },
    [
      effectiveProjects,
      appState.servers,
      handleDisconnect,
      logger,
      isAuthenticated,
      dispatch,
      setConvexActiveProjectId,
    ],
  );

  const handleLeaveProject = useCallback(
    async (projectId: string) => {
      const project = effectiveProjects[projectId];
      if (!project) {
        toast.error("Project not found");
        return;
      }

      const otherProjectIds = Object.keys(effectiveProjects).filter(
        (id) => id !== projectId,
      );
      const defaultProject = otherProjectIds.find(
        (id) => effectiveProjects[id].isDefault,
      );
      const targetProjectId = defaultProject || otherProjectIds[0];

      if (!targetProjectId) {
        toast.error("Cannot leave the only project");
        return;
      }

      const projectServers = Object.keys(project.servers || {});
      for (const serverName of projectServers) {
        const runtimeServer = appState.servers[serverName];
        if (isConnectedOrConnecting(runtimeServer)) {
          await handleDisconnect(serverName);
        }
      }

      if (isAuthenticated) {
        setConvexActiveProjectId(targetProjectId);
      } else {
        dispatch({ type: "SWITCH_PROJECT", projectId: targetProjectId });
        dispatch({ type: "DELETE_PROJECT", projectId });
      }
    },
    [
      effectiveProjects,
      appState.servers,
      handleDisconnect,
      isAuthenticated,
      dispatch,
      setConvexActiveProjectId,
    ],
  );

  const clearLocalFallbackProjectSelection = useCallback(
    (deletedOrganizationId: string, fallbackOrganizationId?: string) => {
      const remainingEntries = Object.entries(appState.projects).filter(
        ([, project]) => project.organizationId !== deletedOrganizationId,
      );
      const nextProjects =
        remainingEntries.length > 0
          ? Object.fromEntries(remainingEntries)
          : (() => {
              const project = createDefaultProject();
              return { [project.id]: project };
            })();
      const preferredProjectForFallbackOrg = fallbackOrganizationId
        ? Object.values(nextProjects).find(
            (project) => project.organizationId === fallbackOrganizationId,
          )
        : undefined;
      const nextActiveProject =
        preferredProjectForFallbackOrg ??
        nextProjects[appState.activeProjectId] ??
        Object.values(nextProjects).find((project) => project.isDefault) ??
        Object.values(nextProjects)[0];
      const nextActiveProjectId =
        nextActiveProject?.id ?? Object.keys(nextProjects)[0];
      if (!nextActiveProjectId) {
        logger.warn(
          "clearLocalFallbackProjectSelection: no active project resolved",
          {
            deletedOrganizationId,
            fallbackOrganizationId,
            projectCount: Object.keys(nextProjects).length,
          },
        );
        return;
      }
      const nextServers = buildDisconnectedRuntimeServers(
        nextActiveProject?.servers,
      );

      dispatch({
        type: "HYDRATE_STATE",
        payload: {
          ...appState,
          projects: nextProjects,
          activeProjectId: nextActiveProjectId,
          servers: nextServers,
          selectedServer: "none",
          selectedMultipleServers: [],
        },
      });
    },
    [appState, dispatch],
  );

  const isCloudSyncActive = isAuthenticated && remoteProjects !== undefined;
  const selectedRuntimeServer =
    appState.selectedServer !== "none"
      ? appState.servers[appState.selectedServer]
      : undefined;
  const isSelectedServerSyncing =
    isCloudSyncActive &&
    !!selectedRuntimeServer &&
    !serverState.projectServers[appState.selectedServer] &&
    selectedRuntimeServer.connectionStatus !== "failed" &&
    selectedRuntimeServer.connectionStatus !== "disconnected";

  return {
    appState,
    isLoading,
    isLoadingRemoteProjects,
    // True once Convex has returned the flat-servers query for the active
    // project, OR when there's no queryable project id (sentinel like
    // "none"/"null" — query was skipped, so no data is ever coming).
    // Lets ServersTab distinguish "still loading" from "no real project".
    // Guarded by auth/projects loading: on a hard reload isAuthenticated is
    // briefly false and the resolved project id is briefly null (projects not
    // loaded yet), both of which would otherwise read as "hydrated, empty"
    // and flash empty-state UI (e.g. the OAuth/XAA debugger Configure modal).
    areServersHydrated:
      !isAuthLoading &&
      !isLoadingRemoteProjects &&
      (!isAuthenticated ||
        projectState.activeProjectServersFlat !== undefined ||
        !shouldQueryProjectId(projectState.activeProjectServersFlatProjectId)),
    isCloudSyncActive,
    activeOrganizationId,
    setActiveOrganizationId,
    clearConvexActiveProjectSelection,
    clearLocalFallbackProjectSelection,
    pendingDashboardOAuth,
    clearPendingDashboardOAuth,

    projectServers: serverState.projectServers,
    displayServerConfigs: serverState.displayServerConfigs,
    connectedOrConnectingServerConfigs:
      serverState.connectedOrConnectingServerConfigs,
    selectedServerEntry: serverState.selectedServerEntry,
    selectedMCPConfig: serverState.selectedMCPConfig,
    // True when the currently selected server exists only in runtime state and
    // is still in a non-terminal state while cloud sync catches up. Once the
    // connection has failed or been disconnected, stop showing a loading UI
    // and let consumers fall back to the normal empty/error states.
    isSelectedServerSyncing,
    selectedMCPConfigs: serverState.selectedMCPConfigs,
    selectedMCPConfigsMap: serverState.selectedMCPConfigsMap,
    isMultiSelectMode: serverState.isMultiSelectMode,

    projects: effectiveProjects,
    activeProjectId: effectiveActiveProjectId,
    activeProject: serverState.activeProject,
    // The single active-host bundle every consumer should reach for: its
    // `mcpProfile` powers `ActiveMcpProfileProvider`, its `clientCapabilities`
    // and `connectionDefaults` flow through `withProjectConnectionDefaults`,
    // and `setActiveHostId` is the canonical writer for both the Chat tab's
    // HostPicker and the global top-bar preview.
    activeHost,
    activeHostId,
    isActiveHostSelectionHydrated,
    setActiveHostId,
    // Back-compat: `activeMcpProfile` was the per-call alias for
    // `activeHost?.mcpProfile`. Surfaces that still destructure it keep
    // working without churn.
    activeMcpProfile: activeHost?.mcpProfile,

    handleConnect: serverState.handleConnect,
    handleDisconnect: serverState.handleDisconnect,
    handleRuntimeDisconnect: serverState.handleRuntimeDisconnect,
    clearAutoOAuthEscalation: serverState.clearAutoOAuthEscalation,
    handleReconnect: serverState.handleReconnect,
    reconnectServerWithResult: serverState.reconnectServerWithResult,
    connectServerWithResult: serverState.connectServerWithResult,
    reconnectServerForClientSwitch: serverState.reconnectServerForClientSwitch,
    ensureServersReady: serverState.ensureServersReady,
    signInToMock: serverState.signInToMock,
    syncAgentStatus: serverState.syncAgentStatus,
    handleUpdate: serverState.handleUpdate,
    handleRemoveServer: serverState.handleRemoveServer,
    setSelectedServer: serverState.setSelectedServer,
    setSelectedMCPConfigs: serverState.setSelectedMCPConfigs,
    toggleMultiSelectMode: serverState.toggleMultiSelectMode,
    toggleServerSelection: serverState.toggleServerSelection,
    getValidAccessToken: serverState.getValidAccessToken,
    setSelectedMultipleServersToAllServers:
      serverState.setSelectedMultipleServersToAllServers,
    saveServerConfigWithoutConnecting:
      serverState.saveServerConfigWithoutConnecting,
    handleConnectWithTokensFromOAuthFlow:
      serverState.handleConnectWithTokensFromOAuthFlow,
    handleRefreshTokensFromOAuthFlow:
      serverState.handleRefreshTokensFromOAuthFlow,
    persistRuntimeServerToProjectIfNeeded:
      serverState.persistRuntimeServerToProjectIfNeeded,
    ensureHostedServerIdsForNames: serverState.ensureHostedServerIdsForNames,
    isConnectionPreflightPending: serverState.isConnectionPreflightPending,

    handleSwitchProject,
    handleCreateProject: projectState.handleCreateProject,
    handleUpdateProject: projectState.handleUpdateProject,
    handleUpdateClientConfig: projectState.handleUpdateClientConfig,
    handleUpdateHostContext: projectState.handleUpdateHostContext,
    handleDeleteProject: projectState.handleDeleteProject,
    handleLeaveProject,
    handleDuplicateProject: projectState.handleDuplicateProject,
    handleSetDefaultProject: projectState.handleSetDefaultProject,
    handleProjectShared: projectState.handleProjectShared,
    handleExportProject: projectState.handleExportProject,
    handleImportProject: projectState.handleImportProject,
  };
}
