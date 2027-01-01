import type { EvalSuite } from "./types";
import {
  DELETED_SERVER_PLACEHOLDER,
  formatQuotedList,
} from "../hosts/server-picker-model";

/**
 * Deduplicated stored names of deleted servers across a suite's environment
 * targets (empty when every environment's servers are live).
 */
export function suiteDeletedServerNames(suite: {
  environmentTargets?: EvalSuite["environmentTargets"];
}): string[] {
  const names: string[] = [];
  for (const target of suite.environmentTargets ?? []) {
    if (target.unavailable) continue;
    for (const name of target.deletedServerNames ?? []) {
      if (!names.includes(name)) names.push(name);
    }
  }
  return names;
}

export function formatDeletedServerSummary(
  deletedServerNames: readonly string[],
): string {
  const named = deletedServerNames.filter(
    (n) => n !== DELETED_SERVER_PLACEHOLDER,
  );
  if (named.length === 1) {
    return `Server "${named[0]}" in this suite's server group was deleted.`;
  }
  if (named.length > 1) {
    return `Servers ${formatQuotedList(named)} in this suite's server group were deleted.`;
  }
  return "A server in this suite's server group was deleted.";
}

export function formatDeletedServerActionReason(
  deletedServerNames: readonly string[],
): string {
  return `${formatDeletedServerSummary(deletedServerNames)} Pick another server or group in suite settings.`;
}

/**
 * Returns a Run-blocking reason only when NO environment target on the suite is
 * runnable. When at least one environment is still healthy, Run stays enabled
 * so the user can open the Run sheet and untick the broken environment(s).
 */
export function suiteRunDeletedServerReason(suite: {
  environmentTargets?: EvalSuite["environmentTargets"];
}): string | null {
  const deletedNames = suiteDeletedServerNames(suite);
  if (deletedNames.length === 0) return null;
  const hasHealthyTarget = (suite.environmentTargets ?? []).some(
    (target) =>
      !target.unavailable &&
      (target.deletedServerNames?.length ?? 0) === 0 &&
      target.serverNames.length > 0,
  );
  if (hasHealthyTarget) return null;
  return formatDeletedServerActionReason(deletedNames);
}

/**
 * Deduplicated deleted server names referenced by the currently selected Run
 * sheet cells (direct environments or template environments being copied).
 */
export function selectedPlanDeletedServerNames(
  suite: Pick<EvalSuite, "environmentTargets">,
  plan: readonly {
    environmentId?: string;
    templateEnvironmentId?: string;
    derive?: { sourceEnvironmentId?: string };
  }[],
): string[] {
  const targets = suite.environmentTargets ?? [];
  if (targets.length === 0) return [];
  const byId = new Map(
    targets.map((target) => [target.environmentId, target] as const),
  );
  const names: string[] = [];
  for (const item of plan) {
    const envId =
      item.environmentId ??
      item.templateEnvironmentId ??
      item.derive?.sourceEnvironmentId;
    if (!envId) continue;
    const target = byId.get(envId);
    if (!target || target.unavailable) continue;
    for (const name of target.deletedServerNames ?? []) {
      if (!names.includes(name)) names.push(name);
    }
  }
  return names;
}

/**
 * Recognizes backend deleted-server launch/validation errors so Generate,
 * Import, and Retry surfaces can offer Suite settings instead of a dead retry.
 */
export function isDeletedServerError(message: string | undefined): boolean {
  if (!message) return false;
  return (
    /in this environment's server group was deleted/i.test(message) ||
    /in this server group (?:was|were) deleted/i.test(message) ||
    /server group contains a deleted server/i.test(message) ||
    /selected environment server is unavailable/i.test(message)
  );
}
