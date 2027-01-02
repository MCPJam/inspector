/**
 * Every flag key the web client reads. `GET /api/web/flags` bootstraps the
 * actor-level keys. Evals preview is resolved separately for the active project.
 *
 * Client code reads flags through client/src/lib/feature-flags.ts, whose key
 * type is this list, so reading an unlisted key fails typecheck. (MJ-015)
 */
export const EVALS_PREVIEW_FLAG = "evals-preview";
export const CONFORMANCE_EVENTS_FLAG = "conformance-events-enabled";
/** The Events checks that only read push, and the ones for a SHOULD rule. */
export const CONFORMANCE_EVENTS_PUSH_AND_SHOULDS_FLAG =
  "conformance-events-push-and-shoulds";

export const CLIENT_FEATURE_FLAG_KEYS = [
  "browser-workspace-enabled",
  "claude-code-host-enabled",
  "client-agent-loop",
  "climbs-enabled",
  "codex-host-enabled",
  CONFORMANCE_EVENTS_FLAG,
  CONFORMANCE_EVENTS_PUSH_AND_SHOULDS_FLAG,
  "conformance-tasks-update-check",
  "copilot-cli-harness",
  "credit-estimate-enabled",
  "cursor-host-enabled",
  "description-experiments-enabled",
  "desktop-egress-org-policy",
  "discord-agent",
  "eval-account-selection-enabled",
  "eval-code-evaluators",
  "eval-recorded-cases",
  "eval-run-stage-analytics",
  "eval-setup-cleanup-scripts",
  "eval-suite-results-page",
  "eval-test-case-steps-editor",
  "evaluate-observe-first",
  "evaluate-run-result-pages",
  "evaluation-reports",
  "evaluator-library",
  EVALS_PREVIEW_FLAG,
  "evals-start-recording",
  "first-run-onboarding-vs-checklist",
  "guest-credit-wall-copy",
  "harness-box-preparation-enabled",
  "home-setup-checklist",
  "hosted-browser-enabled",
  "integrations-tab",
  "learn-more-enabled",
  "local-codex-enabled",
  "local-computer-enabled",
  "local-copilot-cli-enabled",
  "local-cursor-enabled",
  "local-harness-enabled",
  "local-opencode-enabled",
  "mcp-events-enabled",
  "mcp-tasks",
  "mcpjam-compatibility",
  "mcpjam-directory-readiness",
  "mcpjam-learning",
  "mock-servers-enabled",
  "opencode-host-enabled",
  "org-model-gateways",
  "platform-post-launch",
  "playground-multi-model-sessions",
  "plugin-extensions-enabled",
  "plugins-enabled",
  "pricing-feature-signin-required",
  "project-environments-enabled",
  "registry-enabled",
  "run-disclosure-enabled",
  "sandbox-images-enabled",
  "scheduled-evals-enabled",
  "server-canvas",
  "session-review-enabled",
  "shared-slack-channel-enabled",
  "sidebar-pro-upgrade-card",
  "skills-enabled",
  "slack-agent-org-settings",
  "study-frame",
  "synthetic-monitors",
  "tool-quality-enabled",
  "trace-cost",
  "trace-destinations",
  "unified-sessions-enabled",
  "unified-share-evals",
  "upgrade-page-enabled",
  "web-clients-enabled",
] as const;

export type ClientFeatureFlagKey = (typeof CLIENT_FEATURE_FLAG_KEYS)[number];

export type ClientFeatureFlagValues = Record<string, boolean | string>;

const CLIENT_FEATURE_FLAG_KEY_SET: ReadonlySet<string> = new Set(
  CLIENT_FEATURE_FLAG_KEYS,
);

export function isClientFeatureFlagKey(
  key: string,
): key is ClientFeatureFlagKey {
  return CLIENT_FEATURE_FLAG_KEY_SET.has(key);
}

/**
 * Keep only allowlisted keys whose values have a flag's shape (a boolean, or a
 * variant name). Used on both sides of `/api/web/flags`.
 */
export function pickClientFeatureFlags(
  values: unknown,
): ClientFeatureFlagValues {
  const picked: ClientFeatureFlagValues = {};
  if (!values || typeof values !== "object" || Array.isArray(values)) {
    return picked;
  }
  for (const [key, value] of Object.entries(values)) {
    if (!isClientFeatureFlagKey(key)) continue;
    if (typeof value === "boolean" || typeof value === "string") {
      picked[key] = value;
    }
  }
  return picked;
}
