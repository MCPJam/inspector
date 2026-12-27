import type { MCPClientManager, ConnectionsByServerId } from "@mcpjam/sdk";
const serverLabels = new WeakMap<MCPClientManager, Record<string, string>>();

export function setManagerServerLabels(manager: MCPClientManager, names: Record<string, string>) {
  serverLabels.set(manager, names);
}

export function managerServerLabel(manager: MCPClientManager, id: string) {
  const names = serverLabels.get(manager);
  return names && Object.hasOwn(names, id) ? names[id]?.trim() : undefined;
}

const connections = new WeakMap<MCPClientManager, ConnectionsByServerId>();
const taskOwners = new WeakMap<MCPClientManager, Map<string, string>>();

export function setManagerTaskOwnerScope(
  manager: MCPClientManager,
  keys: readonly string[],
  scope?: string,
): void {
  const owners = taskOwners.get(manager) ?? new Map<string, string>();
  for (const key of keys) {
    if (scope === undefined) owners.delete(key);
    else owners.set(key, scope);
  }
  taskOwners.set(manager, owners);
}

export function getManagerTaskOwnerScope(
  manager: MCPClientManager,
  key: string,
): string | undefined {
  return taskOwners.get(manager)?.get(key);
}
export function setManagerConnections(
  manager: MCPClientManager,
  value: ConnectionsByServerId,
) {
  connections.set(manager, value);
}
export function getManagerConnections(
  manager: MCPClientManager,
): ConnectionsByServerId | undefined {
  return connections.get(manager);
}
export function connectionsAtTurn(manager: MCPClientManager) {
  const groups = getManagerConnections(manager);
  return groups
    ? Object.values(groups)
        .flat()
        .map((c) => ({
          serverId: c.serverId,
          connectionId: c.connectionId,
          label: c.label,
          ...(c.profile ? { profileId: c.profile.id } : {}),
        }))
    : undefined;
}

/**
 * The accounts each server was authorized with: an account group's ids, or
 * the single credential a server without a group connected on. A server on
 * no stored credential (XAA, a bearer header, none) is listed with no ids, so
 * the backend can still record it as shared or XAA.
 */
export function managerAccountsAtRun(
  manager: MCPClientManager,
): Array<{ serverId: string; connectionIds: string[] }> {
  const groups = getManagerConnections(manager) ?? {};
  const credentials = authorizedCredentials.get(manager) ?? {};
  return listBaseServers(manager).map((serverId) => ({
    serverId,
    connectionIds:
      groups[serverId]?.map((c) => c.connectionId) ??
      (credentials[serverId] ? [credentials[serverId]] : []),
  }));
}
const authorizedCredentials = new WeakMap<
  MCPClientManager,
  Readonly<Record<string, string>>
>();
/** The stored credential each server authorized with, by server id. */
export function setManagerAuthorizedCredentials(
  manager: MCPClientManager,
  value: Readonly<Record<string, string>>,
) {
  authorizedCredentials.set(manager, value);
}

/** Account aliases are internal; catalog/eval consumers see the base once. */
export function listBaseServers(
  manager: Partial<Pick<MCPClientManager, "listServers">>,
): string[] {
  const groups = connections.get(manager as MCPClientManager);
  const internalKeys = new Set(
    Object.values(groups ?? {}).flatMap((group) => group.map((c) => c.key)),
  );
  return (manager.listServers?.() ?? []).filter(
    (key) => !internalKeys.has(key) || Object.hasOwn(groups ?? {}, key),
  );
}
export async function removeServerConnections(
  manager: MCPClientManager,
  serverKey: string,
) {
  const groups = connections.get(manager);
  localScopes.get(manager)?.delete(serverKey);
  setManagerTaskOwnerScope(manager, [
    serverKey,
    ...(groups?.[serverKey] ?? []).map((entry) => entry.key),
  ]);
  if (!groups?.[serverKey]) return;
  for (const c of groups[serverKey])
    if (c.key !== serverKey) await manager.removeServer(c.key);
  const { [serverKey]: _removed, ...remaining } = groups;
  connections.set(manager, remaining);
}

/** `accountKey`: the credential id the connect authorized; never a token. */
type LocalConnectionScope = {
  serverId: string;
  projectId: string;
  accountKey?: string;
};
const localScopes = new WeakMap<
  MCPClientManager,
  Map<string, LocalConnectionScope>
>();
export function getLocalConnectionScope(
  manager: MCPClientManager,
  key: string,
): LocalConnectionScope | undefined {
  return localScopes.get(manager)?.get(key);
}
export function localConnectionKeysForServer(
  manager: MCPClientManager,
  serverId: string,
): string[] {
  const candidates = [...(localScopes.get(manager) ?? [])].filter(
    ([, scope]) => scope.serverId === serverId,
  );
  if (!candidates.length) return [];
  const live = new Set(
    manager
      .listServers()
      .filter((key) => manager.getConnectionStatus(key) === "connected"),
  );
  const groups = connections.get(manager);
  return candidates
    .map(([key]) => key)
    .filter(
      (key) =>
        live.has(key) || groups?.[key]?.some((entry) => live.has(entry.key)),
    );
}
export function registerLocalConnectionScope(
  manager: MCPClientManager,
  key: string,
  scope: LocalConnectionScope,
) {
  const scopes = localScopes.get(manager) ?? new Map();
  scopes.set(key, scope);
  localScopes.set(manager, scopes);
}
export async function revokeLocalConnection(
  manager: MCPClientManager,
  projectId: string,
  serverId: string,
  connectionId: string,
) {
  for (const [base, scope] of localScopes.get(manager) ?? []) {
    if (scope.projectId !== projectId || scope.serverId !== serverId) continue;
    const groups = connections.get(manager) ?? {};
    const group = groups[base];
    const revoked = group?.find((c) => c.connectionId === connectionId);
    setManagerTaskOwnerScope(manager, [
      ...(!group || revoked?.isDefault ? [base] : []),
      ...(revoked ? [revoked.key] : []),
    ]);
    if (!group || revoked?.isDefault) await manager.removeServer(base);
    if (revoked && revoked.key !== base)
      await manager.removeServer(revoked.key);
    if (group)
      connections.set(manager, {
        ...groups,
        [base]: group.filter((c) => c.connectionId !== connectionId),
      });
  }
}

const organizations = new WeakMap<MCPClientManager, string>();
/** Authoritative hosted batch metadata; absent on local/unscoped managers. */
export function setManagerOrganization(
  manager: MCPClientManager,
  organizationId: string | null | undefined,
) {
  if (organizationId) organizations.set(manager, organizationId);
}
export function getManagerOrganization(
  manager: MCPClientManager,
): string | undefined {
  return organizations.get(manager);
}

export type ManagerResourceSnapshot = { serverUpdatedAt: number; credentialAuthorizedAt: number | null; credentialId?: string; headersReconstructible?: boolean };
const resourceSnapshots = new WeakMap<MCPClientManager, Map<string, ManagerResourceSnapshot>>();
const resourceHostConfigs = new WeakMap<MCPClientManager, {hostConfigId: string; hostId: string}>();
export function setManagerResourceSnapshots(manager: MCPClientManager, snapshots: Map<string, ManagerResourceSnapshot>) { resourceSnapshots.set(manager, snapshots); }
export function setManagerResourceHostConfig(manager: MCPClientManager, hostConfigId: string, hostId: string) { resourceHostConfigs.set(manager, {hostConfigId, hostId}); }
export function getManagerResourceSnapshot(manager: MCPClientManager, key: string) {
  const snapshot = resourceSnapshots.get(manager)?.get(key);
  const host = resourceHostConfigs.get(manager);
  return snapshot && host ? {...snapshot, ...host} : undefined;
}
