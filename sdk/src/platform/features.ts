/**
 * Which platform feature each operation belongs to.
 *
 * Some platform features are betas enabled per organization. The backend
 * refuses a gated operation for an organization outside its beta (a `403`
 * whose `details.code` is `FEATURE_UNAVAILABLE`; see `isFeatureUnavailable`).
 * This table is the other half: it lets a surface (the hosted MCP server, the
 * CLI, the in-app chat tools) list only what the caller can use, given the
 * report `GET /v1/me/features` returns (`featureAvailabilityFromReport`).
 *
 * Every operation is listed, the deprecated aliases too, so a new operation
 * cannot ship without someone deciding which feature it belongs to
 * (`tests/platform/features.test.ts` fails until it is listed).
 *
 * A gated feature is hidden whole: its reads and its cleanup (delete, cancel,
 * pause, archive) map to its key too, even where the backend leaves them open
 * so an organization that lost the feature can still clean up. Those stay
 * reachable through REST and the SDK. Hiding is cosmetic; the backend refuses
 * each call on its own.
 *
 * An operation that works without a feature, where only some inputs need one
 * (choosing a harness, adding a code evaluator, pinning a sandbox image), is
 * `null`: the backend refuses just those inputs.
 */

/**
 * Feature keys: the backend's gated feature keys (`GATED_FEATURE_KEYS` in
 * mcpjam-backend `convex/lib/featureGates.ts`), copied by hand, plus
 * `scheduled-evals`. The features report returns only these keys.
 *
 * `scheduled-evals` is held for everyone: it has no per-organization rollout,
 * so the report never returns it and its operation stays hidden until it
 * ships. Delete a key when its feature ships to everyone, and set its
 * operations to `null`.
 */
export const PLATFORM_FEATURE_KEYS = [
  "eval-account-selection",
  "plugin-extensions",
  "plugins",
  "sandbox-images",
  "hosted-browser",
  "skills",
  "environments",
  "client-agent-loop",
  "copilot-cli-harness",
  "claude-code-harness",
  "codex-harness",
  "cursor-harness",
  "opencode-harness",
  "harness-box-preparation",
  "org-registry",
  "shared-slack-channel",
  "automatic-paid-slack",
  "trace-destinations",
  "description-experiments",
  "directory-readiness",
  "unified-sessions",
  "unified-share-evals",
  "production-traffic",
  "web-clients",
  "eval-code-evaluators",
  "eval-setup-cleanup-scripts",
  "mock-servers",
  "session-review",
  "climbs",
  "github-checks",
  "scheduled-evals",
  "export-destinations",
  "evaluation-reports",
  "eval-experiment-launch",
  "evals-preview",
] as const;

export type PlatformFeatureKey = (typeof PLATFORM_FEATURE_KEYS)[number];

/** A short human name for each feature, for help text and messages. */
export const PLATFORM_FEATURES: Readonly<Record<PlatformFeatureKey, string>> = {
  "eval-account-selection": "Choosing eval accounts",
  "plugin-extensions": "Plugin extensions",
  plugins: "Agent Plugins",
  "sandbox-images": "Sandbox images",
  "hosted-browser": "Hosted Browser",
  skills: "Cloud Skills",
  environments: "Environments",
  "client-agent-loop": "The client agent runtime",
  "copilot-cli-harness": "The GitHub Copilot CLI client",
  "claude-code-harness": "The Claude Code client",
  "codex-harness": "The Codex client",
  "cursor-harness": "The Cursor CLI client",
  "opencode-harness": "The OpenCode client",
  "harness-box-preparation": "Preparing computers before a message",
  "org-registry": "The registry directory",
  "shared-slack-channel": "Shared Slack channels",
  "automatic-paid-slack": "Automatic Slack onboarding",
  "trace-destinations": "Trace destinations",
  "description-experiments": "Description experiments",
  "directory-readiness": "Directory readiness",
  "unified-sessions": "The unified sessions feed",
  "unified-share-evals": "Eval run sharing",
  "production-traffic": "Production traffic",
  "web-clients": "Claude web and ChatGPT web",
  "eval-code-evaluators": "Code evaluators",
  "eval-setup-cleanup-scripts": "Setup and cleanup scripts",
  "mock-servers": "Mock servers",
  "session-review": "Session review",
  climbs: "Climbs",
  "github-checks": "GitHub checks",
  "scheduled-evals": "Scheduled evals",
  "export-destinations": "Export destinations",
  "evaluation-reports": "Evaluation reports",
  "eval-experiment-launch": "Launching experiments",
  "evals-preview": "Evals preview",
};

/**
 * The feature an operation belongs to: `null` when it is released, available
 * to everyone the operation's own permissions admit, or the key of the feature
 * it needs.
 */
export type OperationFeature = PlatformFeatureKey | null;

/** Every operation name, deprecated aliases included, to its feature. */
export const OPERATION_FEATURES: Readonly<Record<string, OperationFeature>> = {
  // Directory submissions and reviewer sign-ins. Readiness runs for a server
  // (`start_*_readiness_run`, `*_readiness_run*`) are released; only a run
  // started from a submission is gated, and the backend checks that per call.
  create_directory_submission: "directory-readiness",
  update_directory_submission: "directory-readiness",
  start_directory_submission_run: "directory-readiness",
  create_reviewer_attempt: "directory-readiness",
  create_reviewer_handoff: "directory-readiness",
  resume_reviewer_attempt: "directory-readiness",
  record_directory_submission_status: "directory-readiness",
  record_directory_submission_snapshot: "directory-readiness",
  import_directory_finding: "directory-readiness",
  save_directory_submission_test_plan: "directory-readiness",
  set_directory_submission_evals: "directory-readiness",
  import_directory_submission_test_cases: "directory-readiness",
  list_directory_flows: "directory-readiness",
  get_directory_flow: "directory-readiness",
  list_directory_submissions: "directory-readiness",
  get_publishing_pack: "directory-readiness",
  generate_publishing_pack: "directory-readiness",
  update_publishing_pack: "directory-readiness",
  verify_publishing_pack_video: "directory-readiness",
  save_publishing_pack_revision: "directory-readiness",
  list_publishing_pack_revisions: "directory-readiness",
  compare_publishing_pack: "directory-readiness",
  download_publishing_pack: "directory-readiness",
  get_directory_submission: "directory-readiness",
  get_directory_submission_results: "directory-readiness",
  get_directory_submission_test_plan: "directory-readiness",
  draft_directory_submission_test_plan: "directory-readiness",
  get_directory_submission_tool_tests: "directory-readiness",
  get_directory_submission_evals: "directory-readiness",
  export_directory_submission_test_cases: "directory-readiness",
  delete_directory_submission: "directory-readiness",
  list_reviewer_attempts: "directory-readiness",
  get_reviewer_attempt: "directory-readiness",
  cancel_reviewer_attempt: "directory-readiness",
  get_directory_submission_handoff: "directory-readiness",
  list_directory_submission_findings: "directory-readiness",
  get_directory_submission_finding: "directory-readiness",
  export_directory_submission: "directory-readiness",
  list_directory_submission_events: "directory-readiness",
  // The unified sessions feed. `list_chat_sessions` reads chat sessions,
  // which are released.
  search_sessions: "unified-sessions",
  // The registry directory. The organization's own registry
  // (`*_registry_server*`, `list_registry_connections`) is released.
  search_registry_directory: "org-registry",
  get_registry_directory_server: "org-registry",
  list_registry_directory_sources: "org-registry",
  install_registry_directory_server: "org-registry",
  // The hosted browser.
  drive_chat_session_browser: "hosted-browser",
  observe_chat_session_browser: "hosted-browser",
  // Cloud Skills. A server's own skills (`*_server_skill*`) are released.
  list_project_skills: "skills",
  get_project_skill: "skills",
  // Custom sandbox images. `reset_computer` is gated on the same key unless
  // the computer is a desktop browser, which no operation selects.
  create_sandbox_image: "sandbox-images",
  update_sandbox_image: "sandbox-images",
  validate_sandbox_image_blueprint: "sandbox-images",
  build_sandbox_image: "sandbox-images",
  list_sandbox_image_builds: "sandbox-images",
  promote_sandbox_image: "sandbox-images",
  use_sandbox_image: "sandbox-images",
  reset_computer: "sandbox-images",
  list_sandbox_images: "sandbox-images",
  get_sandbox_image: "sandbox-images",
  delete_sandbox_image: "sandbox-images",
  // Named environments. Reading one and the ad-hoc path
  // (`ensure_adhoc_environment`) are released: suites and runs use them.
  create_project_environment: "environments",
  name_environment: "environments",
  update_project_environment: "environments",
  restore_project_environment: "environments",
  archive_project_environment: "environments",
  list_project_environments: "environments",
  // Trace destinations.
  create_trace_destination: "trace-destinations",
  update_trace_destination: "trace-destinations",
  test_trace_destination: "trace-destinations",
  resume_trace_destination: "trace-destinations",
  backfill_trace_destination: "trace-destinations",
  list_trace_destination_backfills: "trace-destinations",
  list_trace_destinations: "trace-destinations",
  get_trace_destination: "trace-destinations",
  pause_trace_destination: "trace-destinations",
  delete_trace_destination: "trace-destinations",
  // Agent Plugins. Running a plugin's extensions (`plugin-extensions`) happens
  // in chat, not through an operation.
  list_project_plugins: "plugins",
  get_plugin_version: "plugins",
  // GitHub checks for eval suites.
  list_eval_github_repos: "github-checks",
  connect_eval_github_repo: "github-checks",
  list_eval_check_repos: "github-checks",
  connect_eval_check_repo: "github-checks",
  // Description experiments.
  propose_eval_description_rewrite: "description-experiments",
  start_eval_description_experiment: "description-experiments",
  get_eval_description_experiment: "description-experiments",
  // Scheduled suite runs, held for everyone (see `PLATFORM_FEATURE_KEYS`).
  set_eval_suite_schedule: "scheduled-evals",
  // Mock servers.
  create_mock_server: "mock-servers",
  update_mock_server: "mock-servers",
  get_mock_server: "mock-servers",
  patch_mock_server: "mock-servers",
  refresh_mock_server: "mock-servers",
  open_mock_run: "mock-servers",
  reset_mock_run: "mock-servers",
  close_mock_run: "mock-servers",
  list_mock_sign_ins: "mock-servers",
  expire_mock_sign_in: "mock-servers",
  end_mock_sign_in: "mock-servers",
  get_mock_forwarding_policy: "mock-servers",
  set_mock_forwarding_policy: "mock-servers",
  get_eval_coverage: "evals-preview",
  explore_eval_goals: "evals-preview",
  review_eval_goals: "evals-preview",
  decide_eval_goal: "evals-preview",
  plan_eval_benchmark: "evals-preview",
  run_eval_benchmark: "evals-preview",
  pin_eval_benchmark_journey: "evals-preview",
  search_review_evidence: "evals-preview",
  propose_review_evidence: "evals-preview",
  get_review_status: "evals-preview",
  request_benchmark_approval: "evals-preview",
  get_benchmark_approval: "evals-preview",
  get_approval_status: "evals-preview",
  get_experiment_decision: "evals-preview",
  propose_finding_evaluator: "evals-preview",
  start_experiment: "evals-preview",
  get_finding_resolution: "evals-preview",
  submit_experiment_round: "evals-preview",
  // Session review and climbs.
  get_review_queue: "session-review",
  list_session_notes: "session-review",
  add_session_note: "session-review",
  update_session_note: "session-review",
  remove_session_note: "session-review",
  propose_findings: "session-review",
  list_review_findings: "session-review",
  start_climb: "climbs",
  get_climb: "climbs",
  get_climb_changes: "climbs",
  list_climbs: "climbs",
  submit_climb_round: "climbs",
  stop_climb: "climbs",
  // Evaluation reports.
  create_report: "evaluation-reports",
  get_report: "evaluation-reports",
  list_reports: "evaluation-reports",
  continue_report: "evaluation-reports",
  export_report: "evaluation-reports",
  // Released: no feature, or only some inputs need one (see the comment at
  // the top). Swarms, studies, conformance and readiness runs have no rollout
  // gate.
  start_claude_readiness_run: null,
  start_openai_readiness_run: null,
  start_muse_readiness_run: null,
  get_readiness_report: null,
  start_conformance_run: null,
  get_conformance_run: null,
  list_conformance_runs: null,
  get_conformance_report: null,
  get_conformance_check: null,
  resume_readiness_run: null,
  create_persona: null,
  update_persona: null,
  generate_personas: null,
  create_goal: null,
  update_goal: null,
  generate_goals: null,
  list_goal_run_sessions: null,
  launch_goal_run: null,
  get_goal_run_scorecard: null,
  create_swarm: null,
  update_swarm: null,
  get_swarms_overview: null,
  list_swarm_findings: null,
  dismiss_swarm_finding: null,
  undismiss_swarm_finding: null,
  get_swarm_run_insights: null,
  request_swarm_run_insights: null,
  get_swarm_run: null,
  list_swarm_run_sessions: null,
  get_tool_errors: null,
  plan_swarm_run: null,
  launch_swarm_run: null,
  resume_swarm_run: null,
  request_swarm_run_judge: null,
  publish_study: null,
  list_study_sessions: null,
  get_study_session: null,
  get_study_metrics: null,
  get_study_usage: null,
  list_study_findings: null,
  get_study_insights: null,
  request_study_insights: null,
  dismiss_study_finding: null,
  undismiss_study_finding: null,
  upsert_study_member: null,
  rebind_study: null,
  rotate_share_link: null,
  list_goal_runs: null,
  get_goal_run: null,
  cancel_goal_run: null,
  stop_swarm_run: null,
  list_studies: null,
  get_study: null,
  update_study: null,
  unpublish_study: null,
  remove_study_member: null,
  rotate_study_link: null,
  set_study_guest_execution: null,
  get_share_settings: null,
  set_share_mode: null,
  list_readiness_runs: null,
  get_readiness_run: null,
  cancel_readiness_run: null,
  list_personas: null,
  get_persona: null,
  delete_persona: null,
  list_goals: null,
  get_goal: null,
  archive_goal: null,
  list_swarms: null,
  get_swarm: null,
  archive_swarm: null,
  cancel_swarm_run_insights: null,
  cancel_study_insights: null,
  get_study_signals: null,
  get_me: null,
  list_models: null,
  list_organizations: null,
  list_projects: null,
  create_project: null,
  update_project: null,
  delete_project: null,
  list_project_servers: null,
  show_servers: null,
  connect_project_server: null,
  get_project_server_connection_status: null,
  cancel_project_server_connection: null,
  diagnose_server: null,
  validate_server: null,
  export_server: null,
  list_server_tools: null,
  list_server_prompts: null,
  list_server_resources: null,
  call_server_tool: null,
  render_server_widget: null,
  get_server_prompt: null,
  read_server_resource: null,
  list_server_skills: null,
  get_server_skill: null,
  read_server_skill_file: null,
  check_host_compatibility: null,
  list_eval_suites: null,
  list_eval_suite_runs: null,
  run_eval_suite: null,
  run_eval_case: null,
  create_eval_suite: null,
  get_eval_suite: null,
  get_eval_run_disclosure: null,
  update_eval_suite: null,
  list_eval_suite_revisions: null,
  list_server_revisions: null,
  get_server_revision: null,
  diff_server_revisions: null,
  list_held_connectors: "web-clients",
  settle_held_send: "web-clients",
  list_server_accounts: null,
  get_server_account: null,
  upload_server_account_tokens: null,
  update_server_account: null,
  delete_server_account: null,
  delete_eval_suite: null,
  set_eval_suite_environments: null,
  list_eval_cases: null,
  get_eval_case: null,
  create_eval_case: null,
  create_eval_cases: null,
  update_eval_case: null,
  delete_eval_case: null,
  generate_eval_cases: null,
  import_eval_cases: null,
  get_eval_run: null,
  get_eval_run_stage_analytics: null,
  get_eval_run_gate: null,
  get_eval_run_route_facts: null,
  get_eval_run_server_facts: null,
  list_eval_suite_stage_analytics: null,
  compare_eval_run: null,
  list_eval_run_iterations: null,
  get_eval_iteration_trace: null,
  get_eval_persona_accounts: "evals-preview",
  set_eval_persona_account: "evals-preview",
  list_eval_journeys: "evals-preview",
  get_eval_journey_revision: "evals-preview",
  save_eval_journey: "evals-preview",
  get_eval_journey_pin: "evals-preview",
  estimate_eval_journey: "evals-preview",
  run_eval_journey: "evals-preview",
  adopt_eval_journey: "evals-preview",
  get_eval_iteration_origin: "evals-preview",
  cancel_eval_run: null,
  waive_eval_gate: null,
  get_eval_gate_waiver: null,
  revoke_eval_gate_waiver: null,
  backtest_eval_run: null,
  backtest_eval_run_judge: null,
  request_eval_run_judge: null,
  request_eval_run_insights: null,
  cancel_eval_run_insights: null,
  build_eval_run_findings: null,
  get_eval_run_steps: null,
  create_tunnel: null,
  close_tunnel: null,
  list_chat_sessions: null,
  send_chat_message: null,
  get_chat_session: null,
  get_chat_turn_approvals: null,
  get_chat_session_trace: null,
  request_session_export: null,
  get_session_export: null,
  // The backend checks the feature when a destination is written to or tested.
  // Everything a caller lists, reads or removes here goes with the feature, as
  // the other betas do. `update` stays open: switching a destination off must
  // keep working for an organization that loses the feature.
  create_export_destination: "export-destinations",
  test_export_destination: "export-destinations",
  list_export_destinations: "export-destinations",
  get_export_destination: "export-destinations",
  update_export_destination: null,
  delete_export_destination: "export-destinations",
  propose_eval_case: null,
  propose_eval_cases: null,
  summarize_recorded_app_actions: null,
  list_clients: null,
  get_client: null,
  create_client: null,
  update_client: null,
  delete_client: null,
  set_client_servers: null,
  duplicate_client: null,
  get_project_environment_capabilities: null,
  get_project_environment: null,
  resolve_project_environment: null,
  ensure_adhoc_environment: null,
  create_project_server: null,
  get_project_server: null,
  update_project_server: null,
  delete_project_server: null,
  get_capabilities: null,
  list_secrets: null,
  get_secret: null,
  create_secret: null,
  update_secret: null,
  delete_secret: null,
  list_registry_servers: null,
  list_registry_connections: null,
  install_registry_server: null,
  uninstall_registry_server: null,
  send_feedback: null,
  // Deprecated aliases, absent from `ALL_OPERATIONS`: the same feature as
  // the operation that replaced them.
  create_journey: null,
  dismiss_user_testing_finding: null,
  generate_journeys: null,
  get_journey_run_scorecard: null,
  get_user_testing_insights: null,
  get_user_testing_metrics: null,
  get_user_testing_session: null,
  get_user_testing_usage: null,
  get_wave_insights: null,
  launch_journey_run: null,
  list_journey_run_sessions: null,
  list_user_testing_findings: null,
  list_user_testing_sessions: null,
  publish_scenario: null,
  rebind_user_testing_scenario: null,
  request_user_testing_insights: null,
  request_wave_insights: null,
  undismiss_user_testing_finding: null,
  update_journey: null,
  upsert_user_testing_member: null,
  archive_journey: null,
  get_journey: null,
  list_journeys: null,
  cancel_user_testing_insights: null,
  get_user_testing_signals: null,
  cancel_wave_insights: null,
  cancel_journey_run: null,
  get_journey_run: null,
  list_journey_runs: null,
  get_scenario: null,
  get_user_testing_scenario: null,
  list_scenarios: null,
  remove_user_testing_member: null,
  rotate_user_testing_link: null,
  set_user_testing_guest_execution: null,
  update_user_testing_scenario: null,
  unpublish_scenario: null,
  create_host: null,
  delete_host: null,
  duplicate_host: null,
  get_host: null,
  list_hosts: null,
  set_host_servers: null,
  update_host: null,
};

/**
 * The feature `name` belongs to, or `undefined` for a name this SDK does not
 * know. Own properties only, so `"__proto__"` and friends are unknown too.
 */
export function operationFeature(name: string): OperationFeature | undefined {
  return Object.prototype.hasOwnProperty.call(OPERATION_FEATURES, name)
    ? OPERATION_FEATURES[name]
    : undefined;
}

/**
 * Feature availability as the platform reports it: `true` means on. Fails
 * closed: a feature that is missing, or anything other than `true`, is off.
 */
export type FeatureAvailability = Readonly<Record<string, boolean | undefined>>;

// New hosted operations require one selected membership even for a single flag.
const scopedPreviewRequirements: Readonly<
  Record<string, readonly PlatformFeatureKey[]>
> = {
  get_eval_coverage: [],
  explore_eval_goals: [],
  review_eval_goals: [],
  decide_eval_goal: [],
  get_eval_persona_accounts: ["eval-account-selection"],
  set_eval_persona_account: ["eval-account-selection"],
};

export function isScopedPreviewOperation(name: string): boolean {
  return Object.hasOwn(scopedPreviewRequirements, name);
}

// Compound gates must be satisfied by one organization, not the union.
const previewRequirements: Readonly<
  Record<string, readonly PlatformFeatureKey[]>
> = {
  search_review_evidence: ["session-review"],
  propose_review_evidence: ["session-review"],
  get_review_status: ["session-review"],
  propose_finding_evaluator: ["session-review"],
  get_experiment_decision: ["climbs"],
  get_finding_resolution: ["session-review"],
  start_experiment: ["climbs", "eval-experiment-launch", "mock-servers"],
  submit_experiment_round: ["climbs", "eval-experiment-launch"],
};

function featureOn(features: FeatureAvailability, key: PlatformFeatureKey) {
  return (
    Object.prototype.hasOwnProperty.call(features, key) &&
    features[key] === true
  );
}

/**
 * What `GET /v1/me/features` returns: the gated features on for the caller in
 * each organization they belong to, and `enabled`, the union of those lists.
 * Only keys that are on appear. An organization-scoped API key sees only its
 * own organization.
 */
export interface PlatformFeatureReport {
  enabled: string[];
  organizations: Array<{ organizationId: string; enabled: string[] }>;
}

/**
 * The report as `FeatureAvailability`, for `isOperationAvailable`: a feature
 * on in any of the caller's organizations is on. Keys this SDK doesn't know
 * are dropped, so a newer backend can't turn on something this table never
 * mapped.
 */
export function featureAvailabilityFromReport(
  report: Pick<PlatformFeatureReport, "enabled"> &
    Partial<Pick<PlatformFeatureReport, "organizations">>,
  organizationId?: string
): FeatureAvailability {
  const known: ReadonlySet<string> = new Set(PLATFORM_FEATURE_KEYS);
  const features: Record<string, boolean> = Object.fromEntries(
    report.enabled.filter((key) => known.has(key)).map((key) => [key, true])
  );
  if (features["evals-preview"]) {
    const rows = report.organizations ?? [];
    const selected =
      organizationId === undefined
        ? rows
        : rows.filter((row) => row.organizationId === organizationId);
    const target = selected.length === 1 ? selected[0] : undefined;
    if (target?.organizationId && target.enabled.includes("evals-preview")) {
      for (const [name, required] of Object.entries(
        scopedPreviewRequirements
      )) {
        if (required.every((key) => target.enabled.includes(key)))
          features[name] = true;
      }
    }
    for (const [name, required] of Object.entries(previewRequirements)) {
      if (
        report.organizations?.some(
          ({ enabled }) =>
            enabled.includes("evals-preview") &&
            required.every((key) => enabled.includes(key))
        )
      )
        features[name] = true;
    }
  }
  return features;
}

/**
 * Whether the caller can use operation `name`, given `features`. An operation
 * this SDK does not know is not available.
 */
export function isOperationAvailable(
  name: string,
  features: FeatureAvailability
): boolean {
  const feature = operationFeature(name);
  if (feature === undefined) return false;
  if (feature === null) return true;
  if (!featureOn(features, feature)) return false;
  return (
    (!isScopedPreviewOperation(name) &&
      !Object.hasOwn(previewRequirements, name)) ||
    (Object.hasOwn(features, name) && features[name] === true)
  );
}

/** The operations `features` leaves unavailable, in table order. */
export function disabledOperations(features: FeatureAvailability): string[] {
  return Object.keys(OPERATION_FEATURES).filter(
    (name) => !isOperationAvailable(name, features)
  );
}
