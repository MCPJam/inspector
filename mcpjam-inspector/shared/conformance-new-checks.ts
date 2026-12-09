/**
 * What the `conformance-new-checks` flag hides in the Inspector. A check behind
 * the flag lives in the SDK's `NEW_…_CHECK_IDS` lists, never in the main ones.
 *
 * The browser reads the flag to hide rows and to keep hidden picks out of a
 * run request. The Inspector server reads it again for each run
 * (`server/utils/conformance-new-checks-rollout.ts`) and refuses a hidden id.
 * Everything here answers "off" unless it is told the flag is on.
 */
import {
  CONFORMANCE_NEW_CHECKS_FLAG,
  MCP_TASKS_TOOL_CHECK_IDS,
  NEW_MCP_TASKS_TOOL_CHECK_IDS,
  isNewCheckId,
  visibleCheckIds,
  type MCPTasksToolCheckId,
} from "@mcpjam/sdk/browser";

/** The flag key, as the client flag allowlist and the server gate spell it. */
export const NEW_CHECKS_FLAG =
  "conformance-new-checks" satisfies typeof CONFORMANCE_NEW_CHECKS_FLAG;

/** The Tasks checks that call a tool, as a user with this flag answer sees them. */
export function shownTasksToolCheckIds(
  newChecks = false,
): MCPTasksToolCheckId[] {
  return visibleCheckIds(
    MCP_TASKS_TOOL_CHECK_IDS,
    NEW_MCP_TASKS_TOOL_CHECK_IDS,
    newChecks,
  );
}

/**
 * Every Tasks check that calls a tool, behind the flag or not. Only for a walk
 * over picks that `runnableSelection` has already cut to what the user sees.
 */
export const EVERY_TASKS_TOOL_CHECK_ID: readonly MCPTasksToolCheckId[] =
  shownTasksToolCheckIds(true);

/** Whether the flag hides this check or OAuth step from this user. */
export function isHiddenCheckId(id: string, newChecks = false): boolean {
  return !newChecks && isNewCheckId(id);
}

/** The rows without the ones the flag hides. */
export function withoutHiddenChecks<Row extends { id: string }>(
  rows: readonly Row[],
  newChecks = false,
): Row[] {
  return rows.filter((row) => !isHiddenCheckId(row.id, newChecks));
}

/** The first key of a per-check record that the flag hides, if any. */
export function hiddenCheckKey(
  record: object | undefined,
  newChecks = false,
): string | undefined {
  return Object.keys(record ?? {}).find((id) => isHiddenCheckId(id, newChecks));
}
