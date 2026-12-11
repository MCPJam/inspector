/**
 * The gate for checks behind the `conformance-new-checks` flag.
 *
 * The SDK never asks a flag service. A host (the CLI, the Inspector) resolves
 * the flag and passes `__newChecks: true` to a run. Absent means off.
 */
import {
  NEW_MCP_APPS_CHECK_IDS,
  NEW_MCP_CHECK_IDS,
  NEW_MCP_TASKS_CHECK_IDS,
  NEW_OAUTH_CHECK_IDS,
} from "./conformance-new-check-ids.js";
import { MCP_APPS_CHECK_IDS } from "./apps-conformance/types.js";
import { MCP_CHECK_IDS } from "./mcp-conformance/types.js";
import { MCP_TASKS_CHECK_IDS } from "./tasks-conformance/types.js";

export {
  NEW_MCP_APPS_CHECK_IDS,
  NEW_MCP_CHECK_IDS,
  NEW_MCP_TASKS_CHECK_IDS,
  NEW_MCP_TASKS_TOOL_CHECK_IDS,
  NEW_OAUTH_CHECK_IDS,
} from "./conformance-new-check-ids.js";

/** The PostHog flag a host resolves before it passes `__newChecks`. */
export const CONFORMANCE_NEW_CHECKS_FLAG = "conformance-new-checks";

/** The suites that can hold a new check. */
export type ConformanceNewCheckSuite = "protocol" | "tasks" | "apps" | "oauth";

/** Every new check id, by suite. */
export const NEW_CONFORMANCE_CHECK_IDS: Record<
  ConformanceNewCheckSuite,
  readonly string[]
> = {
  protocol: NEW_MCP_CHECK_IDS,
  tasks: NEW_MCP_TASKS_CHECK_IDS,
  apps: NEW_MCP_APPS_CHECK_IDS,
  oauth: NEW_OAUTH_CHECK_IDS,
};

/**
 * Whether an id is a new check. With no list, looks in every suite.
 */
export function isNewCheckId(
  id: string,
  newIds: readonly string[] = Object.values(NEW_CONFORMANCE_CHECK_IDS).flat(),
): boolean {
  return newIds.includes(id);
}

/** The main list, plus the new list when new checks are on. */
export function visibleCheckIds<Main extends string, New extends string>(
  mainIds: readonly Main[],
  newIds: readonly New[],
  newChecks: boolean | undefined,
): (Main | New)[] {
  return newChecks === true ? [...mainIds, ...newIds] : [...mainIds];
}

/** Whether a run may name this id: a main check, or a new one when on. */
export function isVisibleCheckId(
  id: string,
  mainIds: readonly string[],
  newIds: readonly string[],
  newChecks: boolean | undefined,
): boolean {
  return mainIds.includes(id) || (newChecks === true && newIds.includes(id));
}

/** The given ids without the new checks, unless new checks are on. */
export function withoutHiddenCheckIds<Id extends string>(
  ids: Iterable<Id>,
  newIds: readonly string[],
  newChecks: boolean | undefined,
): Id[] {
  const all = [...ids];
  return newChecks === true ? all : all.filter((id) => !newIds.includes(id));
}

/** Protocol check ids a run may name. */
export function visibleMcpCheckIds(newChecks: boolean | undefined) {
  return visibleCheckIds(MCP_CHECK_IDS, NEW_MCP_CHECK_IDS, newChecks);
}

/** Tasks check ids a run may name. */
export function visibleMcpTasksCheckIds(newChecks: boolean | undefined) {
  return visibleCheckIds(
    MCP_TASKS_CHECK_IDS,
    NEW_MCP_TASKS_CHECK_IDS,
    newChecks,
  );
}

/** Apps check ids a run may name. */
export function visibleMcpAppsCheckIds(newChecks: boolean | undefined) {
  return visibleCheckIds(MCP_APPS_CHECK_IDS, NEW_MCP_APPS_CHECK_IDS, newChecks);
}
