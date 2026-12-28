import { useCallback, useMemo, useRef } from "react";
import { useQuery, useMutation, useAction } from "convex/react";
import { useDbUserReady } from "@/contexts/db-user-ready-context";
import { indexProjectServersByName } from "@/lib/project-servers-by-name";
import { getRenderedThemeMode } from "@/lib/theme-utils";
import type { ProjectVisibility } from "@/state/app-types";
import type { ProjectClientConfig } from "@/lib/client-config";

export type ProjectMembershipRole = "owner" | "admin" | "member" | "guest";
export type ProjectRole = "admin" | "editor";
export type ProjectMemberAccessSource = "organization" | "project" | "invite";

export interface RemoteProject {
  _id: string;
  name: string;
  description?: string;
  icon?: string;
  clientConfig?: ProjectClientConfig;
  servers: Record<string, any>;
  canDeleteProject?: boolean;
  organizationId: string;
  visibility?: ProjectVisibility;
  ownerId: string;
  /** Admin-controlled default synthetic identity for the MCPJam test IdP
   * (atomic pair). Absent when the project has no default. */
  xaaTestDefaults?: {
    defaultIdentity: { subject: string; email: string };
  };
  createdAt: number;
  updatedAt: number;
}

// Flat server structure from the servers table
export interface RemoteServer {
  _id: string;
  projectId: string;
  name: string;
  enabled: boolean;
  transportType: "stdio" | "http";
  // STDIO fields
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  // HTTP fields
  url?: string;
  headers?: Record<string, string>;
  // Shared fields
  timeout?: number;
  clientCapabilities?: Record<string, unknown>;
  publishedPluginId?: string;
  /** "mock" for a whole-server mock; absent on rows saved before mocks. */
  lifecycleScope?: "standalone" | "plugin_component" | "mock";
  mock?: { baseServerId: string | null; headVersion: number };
  // OAuth fields
  useOAuth?: boolean;
  oauthSharing?: "personal" | "shared";
  oauthSharingChangedAt?: number;
  oauthScopes?: string[];
  clientId?: string;
  oauthProtocolMode?: string;
  oauthProtocolVersion?: string;
  oauthRegistrationStrategy?: string;
  hasClientSecret?: boolean;
  hasEnv?: boolean;
  hasHeaders?: boolean;
  hasBearerToken?: boolean;
  oauthResourceUrl?: string;
  xaaAuthzIssuer?: string;
  // Cross-App Access (XAA)
  useXaa?: boolean;
  authServerMode?: "mcpjam" | "own";
  xaaSubject?: string;
  xaaEmail?: string;
  xaaIdentityAssertionFormat?: string;
  registrationMode?: string;
  // CIMD client authentication ("none" | "private_key_jwt"). Requires the Convex
  // schema + `servers:getProjectServers` query to persist/return it for hosted
  // round-trip, mirroring xaaIdentityAssertionFormat.
  xaaClientAuth?: string;
  xaaDcrClientId?: string;
  xaaDcrTokenEndpointAuthMethod?:
    "client_secret_post" | "client_secret_basic" | "none";
  xaaDcrIssuer?: string;
  xaaDcrClientSecretExpiresAt?: number;
  xaaDcrRegisteredAt?: number;
  xaaDcrStatus?: "registered" | "registering" | "uncertain";
  hasXaaDcrRegistration?: boolean;
  authMethod?: string;
  createdAt: number;
  updatedAt: number;
}

export interface ProjectMember {
  _id: string;
  projectId: string;
  organizationId?: string;
  userId?: string;
  email: string;
  role?: ProjectMembershipRole;
  projectRole: ProjectRole;
  canChangeRole: boolean;
  addedBy: string;
  addedAt: number;
  revokedAt?: number;
  isOwner: boolean;
  isPending: boolean;
  hasAccess: boolean;
  accessSource: ProjectMemberAccessSource;
  canRemove: boolean;
  user: {
    name: string;
    email: string;
    imageUrl: string;
  } | null;
}

interface ProjectMembersQueryResult {
  members: ProjectMember[];
  canManageMembers: boolean;
}

const INVALID_PROJECT_ID_SENTINELS = new Set(["none", "null", "undefined"]);
const UUID_PROJECT_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOCAL_PROJECT_ID_PREFIXES = ["local_", "project_"];

export function shouldQueryProjectId(projectId: string | null | undefined) {
  const normalized = projectId?.trim();
  if (!normalized) return false;
  const lower = normalized.toLowerCase();
  return Boolean(
    !INVALID_PROJECT_ID_SENTINELS.has(lower) &&
    !UUID_PROJECT_ID_PATTERN.test(normalized) &&
    !LOCAL_PROJECT_ID_PREFIXES.some((prefix) => lower.startsWith(prefix)),
  );
}

function isProjectMembersQueryResult(
  value: unknown,
): value is ProjectMembersQueryResult {
  return (
    typeof value === "object" &&
    value !== null &&
    Array.isArray((value as ProjectMembersQueryResult).members)
  );
}

export function normalizeProjectMembersResult(
  value: ProjectMember[] | ProjectMembersQueryResult | undefined,
): ProjectMembersQueryResult {
  if (Array.isArray(value)) {
    return { members: value, canManageMembers: false };
  }

  if (isProjectMembersQueryResult(value)) {
    return {
      members: value.members,
      canManageMembers: value.canManageMembers,
    };
  }

  return { members: [], canManageMembers: false };
}

export function filterProjectsForOrganization(
  projects: RemoteProject[] | undefined,
  organizationId?: string,
) {
  if (!projects || !organizationId) return projects;

  return projects.filter(
    (project) => project.organizationId === organizationId,
  );
}

export function useProjectQueries({
  isAuthenticated,
  organizationId,
}: {
  isAuthenticated: boolean;
  organizationId?: string;
}) {
  const isUserReady = useDbUserReady();
  const canQueryProjects = isAuthenticated && isUserReady;
  const queriedProjects = useQuery(
    "projects:getMyProjects" as any,
    canQueryProjects ? ({} as any) : "skip",
  ) as RemoteProject[] | undefined;

  // `getMyProjects` deliberately returns [] while the actor's database row
  // does not exist yet. Starting it during bootstrap therefore turns a
  // temporary signup state into an authoritative "no memberships" answer.
  // Wait for user setup first; only a response from the post-bootstrap query
  // may decide that a scoped project is unavailable.
  const isLoading =
    isAuthenticated && (!isUserReady || queriedProjects === undefined);

  const projects = useMemo(
    () => filterProjectsForOrganization(queriedProjects, organizationId),
    [queriedProjects, organizationId],
  );

  const sortedProjects = useMemo(() => {
    if (!projects) return [];
    return [...projects].sort((a, b) => b.updatedAt - a.updatedAt);
  }, [projects]);

  return {
    allProjects: queriedProjects,
    projects,
    sortedProjects,
    isLoading,
    hasProjects: (projects?.length ?? 0) > 0,
    hasAnyProjects: (queriedProjects?.length ?? 0) > 0,
  };
}

export const PROJECT_CLIENTS_ADMIN_ONLY_MESSAGE =
  "Only project admins can create clients.";

// Whether the viewer may create or edit clients (hosts) in `projectId`. `hosts.ts`
// `requireAdminAccess` refuses anyone `canManageProjectMembers` rejects, and
// `getMyProjects` already ships that exact decision per project as
// `canDeleteProject` — including project-level admin grants (which the org-role
// `canManageHosts` misses) and anonymous owners of their personal project
// (which `getProjectMembers.canManageMembers` reports false for). Reuses the
// app shell's `getMyProjects` subscription, so no extra query. `isLoading`
// means "not decided yet": callers must not enable writes while it is true.
export function useCanManageProjectClients({
  isAuthenticated,
  projectId,
}: {
  isAuthenticated: boolean;
  projectId: string | null | undefined;
}): { canManage: boolean; isLoading: boolean } {
  const { allProjects, isLoading } = useProjectQueries({ isAuthenticated });
  const project = projectId
    ? allProjects?.find((p) => p._id === projectId)
    : undefined;
  return { canManage: project?.canDeleteProject === true, isLoading };
}

export function useProjectMembers({
  isAuthenticated,
  projectId,
}: {
  isAuthenticated: boolean;
  projectId: string | null;
}) {
  const enableQuery = isAuthenticated && !!projectId;

  const membersResult = useQuery(
    "projects:getProjectMembers" as any,
    enableQuery ? ({ projectId } as any) : "skip",
  ) as ProjectMember[] | ProjectMembersQueryResult | undefined;

  const isLoading = enableQuery && membersResult === undefined;

  const { members, canManageMembers } = useMemo(
    () => normalizeProjectMembersResult(membersResult),
    [membersResult],
  );

  const activeMembers = useMemo(() => {
    if (!members) return [];
    return members.filter((m) => !m.isPending);
  }, [members]);

  const pendingMembers = useMemo(() => {
    if (!members) return [];
    return members.filter((m) => m.isPending);
  }, [members]);

  return {
    members,
    activeMembers,
    pendingMembers,
    canManageMembers,
    isLoading,
    hasPendingMembers: pendingMembers.length > 0,
  };
}

// The Swarms surface (personas / journeys / journeyRuns) is *member-only* on
// the backend: every persona/journey/run query rejects a project **guest**.
// Mirror that gate in the UI so a guest never fires the (now-erroring)
// member-only queries. A viewer may access Swarms only when they hold a
// resolved member-or-above role; a guest — or any unresolved role — is denied.
export function canViewSwarms(
  role: ProjectMembershipRole | undefined,
): boolean {
  return role === "owner" || role === "admin" || role === "member";
}

// Promoting a session into an eval test case is MEMBER-gated server-side
// (`PROMOTION_POLICIES` — scenario and swarm rows both require project
// 'member'). Mirror it so a guest never sees an affordance that would throw.
//
// Deliberately a separate export from `canViewSwarms` despite the identical
// body today: "may I see the Swarms tab" and "may I copy a tester's words
// into a durable suite artifact" are different questions, and collapsing them
// would make a future divergence silent. An unresolved role denies.
export function canPromoteSessions(
  role: ProjectMembershipRole | undefined,
): boolean {
  return role === "owner" || role === "admin" || role === "member";
}

// Host create / update / delete are ADMIN-gated server-side (`hosts.ts`
// `requireAdminAccess` → project role 'admin', which owner+admin resolve to).
// Mirror that in the UI so a member — who CAN view Swarms — never sees a
// New/Edit/Apply/Delete affordance that would 403 on click. An unresolved
// role denies (fail-closed).
export function canManageHosts(
  role: ProjectMembershipRole | undefined,
): boolean {
  return role === "owner" || role === "admin";
}

/**
 * Admin gate for surfaces that must ALSO stay writable for an anonymous Convex
 * owner (Swarms, Project Environments).
 *
 * A WorkOS-signed-in viewer goes through the role-based gate above. An
 * anonymous owner never produces a WorkOS email, so `useViewerProjectRole`
 * leaves `role` undefined forever — yet they own their personal-org default
 * project and clear the backend's `requireAdminAccess` via userId, so denying
 * them would lock them out of their own project. They get management only once
 * WorkOS has SETTLED (`identityLoading === false`): while it is still
 * hydrating, an anonymous owner is indistinguishable from a member whose role
 * hasn't loaded, so this fails CLOSED.
 *
 * Extracted from the route component so the branch is unit-testable — a future
 * edit here cannot silently re-expose admin controls.
 */
export function canManageAsOwnerOrAdmin(args: {
  isWorkOsSignedIn: boolean;
  role: ProjectMembershipRole | undefined;
  isAuthenticated: boolean;
  hasProject: boolean;
  identityLoading: boolean;
}): boolean {
  if (args.isWorkOsSignedIn) return canManageHosts(args.role);
  return args.isAuthenticated && args.hasProject && !args.identityLoading;
}

// Resolve the *current viewer's* project-membership role for a project, reusing
// the same members-list signal `ProjectSettingsTab` keys off. Returns
// `role: undefined` while the members list is still loading (or when the viewer
// isn't found among the active members). Callers should treat `isLoading` as
// "not yet decided" rather than firing member-only queries.
//
// `identityLoading` is the WorkOS (or equivalent) hydrate signal — Convex
// `isAuthenticated` alone is NOT enough, because guest sessions also flip it
// true without ever producing a `viewerEmail`.
export function useViewerProjectRole({
  isAuthenticated,
  projectId,
  viewerEmail,
  identityLoading = false,
}: {
  isAuthenticated: boolean;
  projectId: string | null;
  viewerEmail: string | null | undefined;
  /** True while the identity provider may still produce `viewerEmail`. */
  identityLoading?: boolean;
}): { role: ProjectMembershipRole | undefined; isLoading: boolean } {
  const { activeMembers, isLoading } = useProjectMembers({
    isAuthenticated,
    projectId,
  });

  const email = viewerEmail?.trim().toLowerCase() ?? null;
  const role = useMemo(() => {
    if (!email) return undefined;
    return activeMembers.find((member) => member.email.toLowerCase() === email)
      ?.role;
  }, [activeMembers, email]);

  /**
   * The last DECIDED answer for this (project, viewer) pair.
   *
   * The members list does not only load once: the Convex client throws its
   * whole remote query set away on every websocket reconnect (`onOpen` builds a
   * fresh `RemoteQuerySet`), so `useQuery` returns `undefined` again until the
   * server's first transition lands. Returning to a tab that was backgrounded
   * long enough to drop the socket therefore replays "role not decided yet" —
   * and a caller that renders a spinner (or, worse, an access-denied state) for
   * that UNMOUNTS its subtree, throwing away whatever the user was in the
   * middle of. See the Swarms route gate.
   *
   * Latching only spans a RE-load: the first resolution still gates normally,
   * and every later resolution overwrites the latch, so a revoked membership
   * takes effect as soon as the list says so.
   */
  const decidedRef = useRef<{
    key: string;
    role: ProjectMembershipRole | undefined;
  } | null>(null);
  const decisionKey = `${projectId ?? ""}|${email ?? ""}`;
  const pending = isViewerRolePending(isLoading, identityLoading, viewerEmail);
  if (!pending) {
    decidedRef.current = { key: decisionKey, role };
  }
  const decided = decidedRef.current;
  if (pending && decided?.key === decisionKey) {
    return { role: decided.role, isLoading: false };
  }

  return { role, isLoading: pending };
}

/**
 * Is the viewer's project role still "not yet decided"?
 *
 * - Identity still hydrating → pending (avoids flashing access-denied for a
 *   real member whose WorkOS `user.email` arrives after Convex auth).
 * - Identity settled with no email → NOT pending. Convex guest sessions are
 *   authenticated without a WorkOS user; waiting on email forever spun the
 *   Swarms gate. No email means no matchable membership → deny.
 * - Identity settled with an email → pending only while the members list loads.
 */
export function isViewerRolePending(
  membersLoading: boolean,
  identityLoading: boolean,
  viewerEmail: string | null | undefined,
): boolean {
  if (identityLoading) return true;
  if (!viewerEmail?.trim()) return false;
  return membersLoading;
}

export function useProjectMutations() {
  const createProjectMutation = useMutation("projects:createProject" as any);
  const ensureDefaultProjectMutation = useMutation(
    "projects:ensureDefaultProject" as any,
  );
  // A new project is seeded with an MCPJam client. Without the viewer's
  // theme the backend keeps its dark template. Read the theme this tab
  // renders at call time: the hook mounts above PreferencesStoreProvider,
  // and storage may hold another tab's choice.
  const createProject = useCallback(
    (args: Record<string, unknown>) =>
      createProjectMutation({ ...args, themeMode: getRenderedThemeMode() }),
    [createProjectMutation],
  );
  const ensureDefaultProject = useCallback(
    (args: Record<string, unknown> = {}) =>
      ensureDefaultProjectMutation({
        ...args,
        themeMode: getRenderedThemeMode(),
      }),
    [ensureDefaultProjectMutation],
  );
  const updateProject = useMutation("projects:updateProject" as any);
  // Phase 4: write the project default's connection portion through the
  // v2 owner pointer. The legacy `projects:updateProjectClientConfig`
  // is still exported by the backend as a compat wrapper but the
  // inspector no longer calls it.
  const patchProjectDefaultConnection = useMutation(
    "hostConfigsV2:patchProjectDefaultConnection" as any,
  );
  const deleteProject = useMutation("projects:deleteProject" as any);
  const inviteProjectMember = useMutation(
    "projects:inviteProjectMember" as any,
  );
  const removeProjectMember = useMutation(
    "projects:removeProjectMember" as any,
  );
  const updateProjectMemberRole = useMutation(
    "projects:updateProjectMemberRole" as any,
  );
  const updateProjectInviteRole = useMutation(
    "projects:updateProjectInviteRole" as any,
  );

  return {
    createProject,
    ensureDefaultProject,
    updateProject,
    patchProjectDefaultConnection,
    deleteProject,
    inviteProjectMember,
    removeProjectMember,
    updateProjectMemberRole,
    updateProjectInviteRole,
  };
}

// Server mutations for the flat servers table
export function useServerMutations() {
  const createServer = useMutation("servers:createServer" as any);
  const createServerIfMissing = useMutation(
    "servers:createServerIfMissing" as any,
  );
  const updateServer = useMutation("servers:updateServer" as any);
  const deleteServer = useMutation("servers:deleteServer" as any);
  const createServerWithClientSecret = useAction(
    "servers:createServerWithClientSecret" as any,
  );
  const moveServerToProject = useAction("servers:moveServerToProject" as any);
  const updateServerWithClientSecret = useAction(
    "servers:updateServerWithClientSecret" as any,
  );

  return {
    createServer,
    createServerIfMissing,
    updateServer,
    createServerWithClientSecret,
    moveServerToProject,
    updateServerWithClientSecret,
    deleteServer,
  };
}

export function useProjectServers({
  projectId,
  isAuthenticated,
}: {
  projectId: string | null;
  isAuthenticated: boolean;
}) {
  const isUserReady = useDbUserReady();
  const shouldQuery =
    isAuthenticated && isUserReady && shouldQueryProjectId(projectId);
  const queryProjectId = projectId?.trim() ?? "";

  const servers = useQuery(
    "servers:getProjectServers" as any,
    shouldQuery ? ({ projectId: queryProjectId } as any) : "skip",
  ) as RemoteServer[] | undefined;

  const isLoading = shouldQuery && servers === undefined;

  // Convert array to record keyed by server name
  const serversRecord = useMemo(() => {
    if (!servers) return {};
    return Object.fromEntries(
      indexProjectServersByName(servers, queryProjectId),
    );
  }, [servers, queryProjectId]);

  return {
    servers,
    serversRecord,
    isLoading,
    hasServers: (servers?.length ?? 0) > 0,
  };
}

// Bulk-fetch servers for many projects in one call. Replaces the embedded
// servers blob the project picker used to read off each `RemoteProject`.
// The backend cap is 500 ids; we dedupe + slice here so the picker can pass
// a raw project list without worrying about either constraint.
export function useProjectsBulkServers({
  projectIds,
  isAuthenticated,
}: {
  projectIds: string[];
  isAuthenticated: boolean;
}) {
  // Stable identity for the query args. Using a joined key in the dependency
  // list avoids re-running the memo when the input array reference flips but
  // the contents are the same.
  const stableKey = projectIds.join("|");
  const stableProjectIds = useMemo(() => {
    if (projectIds.length === 0) return [] as string[];
    return Array.from(new Set(projectIds)).slice(0, 500);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stableKey]);

  const data = useQuery(
    "servers:listForProjects" as any,
    isAuthenticated && stableProjectIds.length > 0
      ? ({ projectIds: stableProjectIds } as any)
      : "skip",
  ) as Record<string, RemoteServer[]> | undefined;

  const isLoading =
    isAuthenticated && stableProjectIds.length > 0 && data === undefined;

  const serversByProject = useMemo<Record<string, RemoteServer[]>>(
    () => data ?? {},
    [data],
  );

  return {
    serversByProject,
    isLoading,
  };
}
