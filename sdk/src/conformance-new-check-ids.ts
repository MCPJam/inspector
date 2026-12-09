/**
 * Checks that only run when the `conformance-new-checks` flag is on.
 *
 * A check added here is hidden from every default run and refused by ID, in
 * the SDK, the CLI and the Inspector, unless the host passes
 * `__newChecks: true`. It stays out of the main ID lists, so it is also absent
 * from the scored profiles, the driver's JSON schema and the Python types.
 *
 * Keep each list in A to Z order. Imports nothing, so every suite's types can
 * import it.
 */

/** Protocol suite. */
export const NEW_MCP_CHECK_IDS = [
  "notification-refusal-http-error",
  "protocol-version-header-invalid-rejected",
  "modern-missing-client-capabilities-rejected",
  "modern-missing-envelope-status-400",
  "modern-missing-meta-rejected",
  "modern-missing-protocol-version-rejected",
] as const satisfies readonly string[];

/** Tasks suite. */
export const NEW_MCP_TASKS_CHECK_IDS = [
  "tasks-input-request-key-not-reused",
  "tasks-input-request-key-one-request",
  "tasks-input-request-keys-unique",
  "tasks-created-task-readable",
  "tasks-get-status-valid",
  "tasks-input-requests-complete",
  "tasks-partial-update-keeps-unanswered",
  "tasks-listen-no-progress-or-log",
] as const satisfies readonly string[];

/**
 * New Tasks checks whose setup includes a tool call or a task created by one.
 * Each id here must also be in {@link NEW_MCP_TASKS_CHECK_IDS}.
 */
export const NEW_MCP_TASKS_TOOL_CHECK_IDS = [
  "tasks-input-request-key-not-reused",
  "tasks-input-request-key-one-request",
  "tasks-input-request-keys-unique",
  "tasks-created-task-readable",
  "tasks-get-status-valid",
  "tasks-input-requests-complete",
  "tasks-partial-update-keeps-unanswered",
  "tasks-listen-no-progress-or-log",
] as const satisfies readonly (typeof NEW_MCP_TASKS_CHECK_IDS)[number][];

/** Apps suite. */
export const NEW_MCP_APPS_CHECK_IDS = [
  "ui-tool-result-content-present",
] as const satisfies readonly string[];

/** OAuth suite. Each id must also be a key of `CONFORMANCE_CHECK_METADATA`. */
export const NEW_OAUTH_CHECK_IDS = [
  "oauth_iss_advertised_when_sent",
] as const satisfies readonly string[];
