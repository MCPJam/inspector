import type { EvalSuite } from "./types";

const DELETED_SERVER_PLACEHOLDER = "[deleted server]";

function formatQuotedServerList(names: readonly string[]): string {
  if (names.length === 1) return `"${names[0]}"`;
  if (names.length === 2) return `"${names[0]}" and "${names[1]}"`;
  return `${names
    .slice(0, -1)
    .map((n) => `"${n}"`)
    .join(", ")}, and "${names[names.length - 1]}"`;
}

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
    return `Servers ${formatQuotedServerList(named)} in this suite's server group were deleted.`;
  }
  return "A server in this suite's server group was deleted.";
}

export function formatDeletedServerActionReason(
  deletedServerNames: readonly string[],
): string {
  return `${formatDeletedServerSummary(deletedServerNames)} Pick another server or group in suite settings.`;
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
