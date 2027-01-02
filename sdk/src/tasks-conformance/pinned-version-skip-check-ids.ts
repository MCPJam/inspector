import type { MCPTasksCheckId } from "./types.js";

/**
 * The Tasks checks that `notApplicableOnPinnedVersion` may turn into a Skip:
 * a login wall on a run pinned to a version from before the tasks extension,
 * for a check whose source has no legacy link.
 *
 * These are the checks the rule came with. Every other Tasks check keeps the
 * verdict it already had there, "could not run".
 *
 * In a module of its own so a test can swap the list.
 */
export const PINNED_VERSION_SKIP_CHECK_IDS: readonly MCPTasksCheckId[] = [
  "tasks-created-task-readable",
  "tasks-get-status-valid",
  "tasks-input-request-key-not-reused",
  "tasks-input-request-key-one-request",
  "tasks-input-request-keys-unique",
  "tasks-input-requests-complete",
  "tasks-listen-no-progress-or-log",
  "tasks-partial-update-keeps-unanswered",
];
