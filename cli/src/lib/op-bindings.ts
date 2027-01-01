/**
 * Which platform operation each CLI command exposes — and, for the ones the CLI
 * deliberately does not expose, why.
 *
 * The CLI was the last of the five operation surfaces with no drift check. The
 * MCP catalog, the agent registry and the in-app chat toolset each partition
 * `ALL_OPERATIONS` into "advertised" and "excluded, with a reason", enforced by
 * a test that fails both when an operation is missed and when an exclusion goes
 * stale. This is that partition for the CLI.
 *
 * The reason it matters here specifically: an operation with no CLI binding is
 * invisible from a shell script, and nothing about adding an SDK operation
 * prompts anyone to notice. `list_eval_suite_runs` sat unreachable for exactly
 * that reason — the operation, the route and the MCP tool all existed.
 *
 * A binding names the command path a user would type. The test resolves each
 * one against the real Commander tree, so an entry claiming a command that was
 * never registered (or was later renamed) fails rather than quietly asserting
 * coverage that does not exist.
 */

/** A command path (`"eval runs"`), or a documented reason for having none. */
export type CliBinding = { command: string } | { excluded: string };

const hostedPreview = {
  excluded: "This Preview workflow is limited to hosted MCP and has no CLI command.",
};

const gatedEnvironmentManagement = {
  excluded:
    "Project environment management is gated by organization and has no standalone public CLI commands.",
};

export const CLI_BINDINGS: Readonly<Record<string, CliBinding>> = {
  // ── Organizations ───────────────────────────────────────────────────────
  // Read-only, and the only organization command there is. Member, role,
  // invite and billing writes are account administration and stay in the app.
  list_organizations: { command: "cloud organizations list" },

  // ── Projects and servers ────────────────────────────────────────────────
  list_projects: { command: "cloud projects list" },
  create_project: { command: "cloud projects create" },
  update_project: { command: "cloud projects update" },
  delete_project: { command: "cloud projects delete" },
  list_project_servers: { command: "cloud projects servers" },
  create_project_server: { command: "cloud projects servers add" },
  connect_project_server: { command: "cloud projects servers connect" },
  // Its OWN command, not `servers connect`. `connect` does poll this operation
  // while it waits, but `--no-wait` and Ctrl-C both hand back a request id, and
  // pointing the binding at `connect` claimed a command that could not follow
  // one — re-running `connect` starts a second request rather than reading the
  // first.
  get_project_server_connection_status: {
    command: "cloud projects servers connect-status",
  },
  cancel_project_server_connection: {
    command: "cloud projects servers connect-cancel",
  },
  get_project_server: { command: "cloud projects servers get" },
  list_server_revisions: { command: "cloud projects servers revisions" },
  get_server_revision: { command: "cloud projects servers revision" },
  diff_server_revisions: { command: "cloud projects servers revision-diff" },
  create_mock_server: { command: "cloud mocks create" },
  update_mock_server: { command: "cloud mocks update" },
  get_mock_server: { command: "cloud mocks get" },
  patch_mock_server: { command: "cloud mocks patch" },
  refresh_mock_server: { command: "cloud mocks refresh" },
  open_mock_run: { command: "cloud mocks run open" },
  reset_mock_run: { command: "cloud mocks run reset" },
  close_mock_run: { command: "cloud mocks run close" },
  list_mock_sign_ins: { command: "cloud mocks sign-ins list" },
  expire_mock_sign_in: { command: "cloud mocks sign-ins expire" },
  end_mock_sign_in: { command: "cloud mocks sign-ins end" },
  get_mock_forwarding_policy: { command: "cloud mocks policy get" },
  set_mock_forwarding_policy: { command: "cloud mocks policy set" },
  get_review_queue: { command: "cloud review queue" },
  list_session_notes: { command: "cloud review notes" },
  add_session_note: { command: "cloud review note" },
  update_session_note: { command: "cloud review edit-note" },
  remove_session_note: { command: "cloud review remove-note" },
  propose_findings: { command: "cloud review propose" },
  list_review_findings: { command: "cloud review findings" },
  start_climb: { command: "cloud climbs start" },
  get_climb: { command: "cloud climbs get" },
  get_climb_changes: { command: "cloud climbs changes" },
  list_climbs: { command: "cloud climbs list" },
  request_benchmark_approval: hostedPreview,
  get_benchmark_approval: hostedPreview,
  get_eval_coverage: hostedPreview,
  explore_eval_goals: hostedPreview,
  review_eval_goals: hostedPreview,
  decide_eval_goal: hostedPreview,
  plan_eval_benchmark: hostedPreview,
  run_eval_benchmark: hostedPreview,
  pin_eval_benchmark_journey: hostedPreview,
  search_review_evidence: hostedPreview,
  propose_review_evidence: hostedPreview,
  get_review_status: hostedPreview,
  get_approval_status: hostedPreview,
  get_experiment_decision: hostedPreview,
  propose_finding_evaluator: hostedPreview,
  get_finding_resolution: hostedPreview,
  start_experiment: hostedPreview,
  submit_experiment_round: hostedPreview,
  submit_climb_round: { command: "cloud climbs round" },
  stop_climb: { command: "cloud climbs stop" },
  // ── Evaluation reports (beta) ───────────────────────────────────────────
  create_report: { command: "cloud reports create" },
  get_report: { command: "cloud reports get" },
  list_reports: { command: "cloud reports list" },
  continue_report: { command: "cloud reports continue" },
  export_report: { command: "cloud reports export" },
  // `default` runs the same operation as `rename`, with `isDefault` in place
  // of a name.
  list_held_connectors: { command: "cloud held-connectors list" },
  settle_held_send: { command: "cloud held-connectors settle" },
  list_server_accounts: { command: "cloud server-accounts list" },
  get_server_account: { command: "cloud server-accounts show" },
  upload_server_account_tokens: { command: "cloud server-accounts set" },
  update_server_account: { command: "cloud server-accounts rename" },
  delete_server_account: { command: "cloud server-accounts delete" },
  update_project_server: { command: "cloud projects servers update" },
  delete_project_server: { command: "cloud projects servers remove" },
  show_servers: { command: "cloud projects status" },

  // ── Journeys (the Swarms product) ───────────────────────────────────────
  // Flag-gated beta. Bound normally rather than excluded: the server returns a
  // clean "not currently available for your organization" when the flag is off,
  // which is a better answer than a command that does not exist. Same shape as
  // `images` for an org that lacks access.
  list_goals: { command: "cloud goals list" },
  list_goal_runs: { command: "cloud goals runs" },
  get_goal_run: { command: "cloud goals status" },
  list_goal_run_sessions: { command: "cloud goals sessions" },
  launch_goal_run: { command: "cloud goals run" },
  cancel_goal_run: { command: "cloud goals cancel" },
  // Authoring + insights, in `commands/swarms.ts` but hung off the same
  // `journeys` group so `journeys run` and `journeys create` are one surface
  // to the person typing them.
  get_goal: { command: "cloud goals get" },
  create_goal: { command: "cloud goals create" },
  update_goal: { command: "cloud goals update" },
  archive_goal: { command: "cloud goals archive" },
  generate_goals: { command: "cloud goals generate" },
  get_swarms_overview: { command: "cloud goals overview" },
  get_goal_run_scorecard: { command: "cloud goals scorecard" },
  list_swarm_findings: { command: "cloud goals findings" },
  dismiss_swarm_finding: { command: "cloud goals dismiss-finding" },
  undismiss_swarm_finding: { command: "cloud goals undismiss-finding" },
  get_swarm_run_insights: { command: "cloud goals insights" },
  request_swarm_run_insights: { command: "cloud goals request-insights" },
  cancel_swarm_run_insights: { command: "cloud goals cancel-insights" },

  // ── Personas and swarm containers (Swarms authoring) ────────────────────
  list_personas: { command: "cloud personas list" },
  get_persona: { command: "cloud personas get" },
  create_persona: { command: "cloud personas create" },
  update_persona: { command: "cloud personas update" },
  delete_persona: { command: "cloud personas delete" },
  generate_personas: { command: "cloud personas generate" },

  // ── Project secrets ─────────────────────────────────────────────────────
  // `set`/`update` take the value from --value-file, --value-env, or stdin.
  // A positional value would be written to shell history and visible in `ps`
  // for the life of the command, which is why the CLI does not offer one.
  list_secrets: { command: "cloud secrets list" },
  get_secret: { command: "cloud secrets show" },
  create_secret: { command: "cloud secrets set" },
  update_secret: { command: "cloud secrets update" },
  delete_secret: { command: "cloud secrets rm" },

  // ── Trace destinations ──────────────────────────────────────────────────
  // The full surface, bound rather than excluded. Availability is decided per
  // organization and the server answers a de-flagged org with a clean refusal,
  // which is a better answer than a command that does not exist — the same
  // reasoning `journeys` states above. A CLI binding is what makes this
  // scriptable from CI, which is where an observability integration is
  // configured in the first place.
  list_trace_destinations: { command: "cloud trace-destinations list" },
  get_trace_destination: { command: "cloud trace-destinations show" },
  create_trace_destination: { command: "cloud trace-destinations create" },
  update_trace_destination: { command: "cloud trace-destinations update" },
  delete_trace_destination: { command: "cloud trace-destinations rm" },
  test_trace_destination: { command: "cloud trace-destinations test" },
  pause_trace_destination: { command: "cloud trace-destinations pause" },
  resume_trace_destination: { command: "cloud trace-destinations resume" },
  backfill_trace_destination: { command: "cloud trace-destinations backfill" },
  list_trace_destination_backfills: {
    command: "cloud trace-destinations backfills",
  },
  list_swarms: { command: "cloud swarms list" },
  get_swarm: { command: "cloud swarms get" },
  create_swarm: { command: "cloud swarms create" },
  update_swarm: { command: "cloud swarms update" },
  archive_swarm: { command: "cloud swarms archive" },
  get_swarm_run: { command: "cloud swarms status" },
  list_swarm_run_sessions: { command: "cloud swarms sessions" },
  plan_swarm_run: { command: "cloud swarms plan" },
  launch_swarm_run: { command: "cloud swarms run" },
  stop_swarm_run: { command: "cloud swarms stop" },
  resume_swarm_run: { command: "cloud swarms resume" },
  request_swarm_run_judge: { command: "cloud swarms judge" },

  // ── Capabilities ────────────────────────────────────────────────────────
  // Nested under projects: the answer is project-scoped (role, org betas,
  // plan limits) even though it spans Swarms, user testing, and the plan.
  get_capabilities: { command: "cloud projects capabilities" },

  // ── Scenarios (user testing) ────────────────────────────────────────────
  // Publishing and taking down. The reads (`scenarios list` / `scenarios get`)
  // are bound under "Chat surfaces" below — they used to be a separate group
  // under the product's older name, and now share this one command.
  publish_study: { command: "cloud studies publish" },
  unpublish_study: { command: "cloud studies unpublish" },
  // ── User testing: everything you do with a scenario once it exists ──────
  get_study: { command: "cloud studies get" },
  update_study: { command: "cloud studies update" },
  list_study_sessions: { command: "cloud studies sessions" },
  get_study_session: { command: "cloud studies session" },
  get_study_metrics: { command: "cloud studies metrics" },
  get_study_usage: { command: "cloud studies usage" },
  list_study_findings: { command: "cloud studies findings" },
  get_study_signals: { command: "cloud studies signals" },
  get_study_insights: { command: "cloud studies insights" },
  request_study_insights: {
    command: "cloud studies request-insights",
  },
  cancel_study_insights: {
    command: "cloud studies cancel-insights",
  },
  dismiss_study_finding: {
    command: "cloud studies dismiss-finding",
  },
  undismiss_study_finding: {
    command: "cloud studies undismiss-finding",
  },
  set_study_guest_execution: {
    command: "cloud studies guest-execution",
  },
  rotate_study_link: { command: "cloud studies rotate-link" },
  upsert_study_member: { command: "cloud studies invite" },
  remove_study_member: { command: "cloud studies remove-member" },
  rebind_study: { command: "cloud studies rebind" },
  // Unified share. I5 shipped SDK/MCP/agent; there is no `cloud share`
  // command yet. Exclude until one exists — a binding with no Commander path
  // fails the tree test.
  get_share_settings: {
    excluded:
      "Share settings are read from the Share dialog; no `cloud share` command exists yet.",
  },
  set_share_mode: {
    excluded:
      "Changing who can open a shared resource is confirmed in the Share dialog; no CLI write exists yet.",
  },
  rotate_share_link: {
    excluded:
      "Rotating a unified share URL is irreversible and confirmed in the UI; no CLI command exists yet.",
  },

  // ── Evals ───────────────────────────────────────────────────────────────
  list_eval_suites: { command: "cloud eval list" },
  create_eval_suite: { command: "cloud eval create" },
  get_eval_suite: { command: "cloud eval get" },
  get_eval_run_disclosure: {
    excluded:
      "Not a standalone command: `cloud eval run` already fetches this for its frozen launch plan and prints it (writeRunDisclosure) before the run link in human mode — on stderr instead of stdout when a --reporter is configured, so the structured report stays the sole document on stdout without losing the disclosure entirely — and carries it on the JSON receipt's `disclosure` field. A separate command would only invite checking by hand what the launch already discloses.",
  },
  update_eval_suite: { command: "cloud eval update" },
  delete_eval_suite: { command: "cloud eval delete" },
  set_eval_suite_schedule: { command: "cloud eval schedule" },
  set_eval_suite_environments: { command: "cloud eval environments set" },
  list_eval_suite_runs: { command: "cloud eval runs" },
  list_eval_suite_revisions: { command: "cloud eval revisions" },
  run_eval_suite: { command: "cloud eval run" },
  cancel_eval_run: { command: "cloud eval cancel" },
  backtest_eval_run: { command: "cloud eval backtest" },
  backtest_eval_run_judge: { command: "cloud eval judge-backtest" },
  request_eval_run_judge: { command: "cloud eval judge" },
  request_eval_run_insights: { command: "cloud eval request-insights" },
  cancel_eval_run_insights: { command: "cloud eval cancel-insights" },
  build_eval_run_findings: { command: "cloud eval build-findings" },
  list_eval_github_repos: { command: "cloud eval github list" },
  connect_eval_github_repo: { command: "cloud eval github connect" },
  // The pre-rename spellings, still advertised and still bound — to the
  // `checks` subgroup they shipped under, which stays registered as a
  // deprecated alias of `github`.
  list_eval_check_repos: { command: "cloud eval checks list" },
  connect_eval_check_repo: { command: "cloud eval checks connect" },
  get_eval_run: { command: "cloud eval status" },
  // BOTH bound to one command, addressed by `--run` XOR `--suite`. They are
  // the same document read two ways — one run, or a suite's runs as a trend
  // series — and two commands would leave a reader guessing which one
  // answers "has this stage got worse".
  //
  // FLAG-QUALIFIED, following the `registry install --card` precedent above:
  // the binding test resolves the flag against the real Commander tree, so
  // these entries prove each shelf exists. Unqualified, both would resolve to
  // the bare command and the test would still pass with `--run` deleted.
  get_eval_run_stage_analytics: {
    command: "cloud eval stage-analytics --run",
  },
  get_eval_run_gate: {
    command: "cloud eval gate --run",
  },
  get_eval_run_route_facts: { command: "cloud eval route-facts --run" },
  get_eval_run_server_facts: { command: "cloud eval server-facts --run" },
  propose_eval_description_rewrite: {
    command: "cloud eval description-experiment propose --run --tool",
  },
  start_eval_description_experiment: {
    command: "cloud eval description-experiment start --experiment",
  },
  get_eval_description_experiment: {
    command: "cloud eval description-experiment get --experiment",
  },
  list_eval_suite_stage_analytics: {
    command: "cloud eval stage-analytics --suite",
  },
  compare_eval_run: { command: "cloud eval compare" },
  waive_eval_gate: { command: "cloud eval gate waive" },
  revoke_eval_gate_waiver: { command: "cloud eval gate unwaive" },
  get_eval_gate_waiver: {
    excluded:
      "Not a standalone command: `cloud eval gate` already reads the waiver off the run projection and names it in every artifact it writes, and `gate unwaive` resolves the waiver in force when `--waiver` is omitted. A separate read command would only invite checking by hand what the gate already reports.",
  },
  list_eval_run_iterations: { command: "cloud eval iterations" },
  get_eval_iteration_trace: { command: "cloud eval trace" },
  get_eval_persona_accounts: hostedPreview,
  set_eval_persona_account: hostedPreview,
  list_eval_journeys: { command: "cloud eval journeys list" },
  get_eval_journey_revision: { command: "cloud eval journeys read" },
  save_eval_journey: { command: "cloud eval journeys save" },
  get_eval_journey_pin: { command: "cloud eval journeys pin" },
  estimate_eval_journey: { command: "cloud eval journeys estimate" },
  run_eval_journey: { command: "cloud eval journeys run" },
  adopt_eval_journey: { command: "cloud eval journeys adopt" },
  get_eval_iteration_origin: { command: "cloud eval origin" },
  get_eval_run_steps: { command: "cloud eval steps" },
  list_eval_cases: { command: "cloud eval cases list" },
  get_eval_case: { command: "cloud eval cases get" },
  create_eval_case: { command: "cloud eval cases create" },
  create_eval_cases: { command: "cloud eval run --file" },
  update_eval_case: { command: "cloud eval cases update" },
  delete_eval_case: { command: "cloud eval cases delete" },
  generate_eval_cases: { command: "cloud eval cases generate" },
  import_eval_cases: { command: "cloud eval cases import" },
  run_eval_case: { command: "cloud eval cases run" },

  // ── Hosts, environments, images ─────────────────────────────────────────
  // `cloud clients …`, with `cloud hosts …` kept as a command alias so existing
  // scripts keep working. The binding names the CANONICAL path — the alias is
  // resolvable by the same Commander tree, and pointing the binding at it would
  // document the spelling we are moving away from.
  list_clients: { command: "cloud clients list" },
  get_client: { command: "cloud clients get" },
  create_client: { command: "cloud clients create" },
  update_client: { command: "cloud clients update" },
  delete_client: { command: "cloud clients delete" },
  set_client_servers: { command: "cloud clients servers" },
  duplicate_client: { command: "cloud clients duplicate" },
  list_project_environments: gatedEnvironmentManagement,
  get_project_environment_capabilities: gatedEnvironmentManagement,
  get_project_environment: gatedEnvironmentManagement,
  resolve_project_environment: gatedEnvironmentManagement,
  create_project_environment: gatedEnvironmentManagement,
  ensure_adhoc_environment: gatedEnvironmentManagement,
  name_environment: gatedEnvironmentManagement,
  update_project_environment: gatedEnvironmentManagement,
  archive_project_environment: gatedEnvironmentManagement,
  restore_project_environment: gatedEnvironmentManagement,
  list_project_plugins: {
    excluded:
      "No `plugins` command group yet — the read surface shipped for the MCP catalog and API first. Bind both plugin reads together when the CLI grows one.",
  },
  get_plugin_version: {
    excluded:
      "No `plugins` command group yet — the read surface shipped for the MCP catalog and API first. Bind both plugin reads together when the CLI grows one.",
  },
  list_project_skills: { command: "cloud skills list" },
  get_project_skill: { command: "cloud skills get" },
  list_sandbox_images: { command: "cloud images list" },
  get_sandbox_image: { command: "cloud images get" },
  create_sandbox_image: { command: "cloud images create" },
  update_sandbox_image: { command: "cloud images edit" },
  validate_sandbox_image_blueprint: { command: "cloud images validate" },
  build_sandbox_image: { command: "cloud images build" },
  list_sandbox_image_builds: { command: "cloud images logs" },
  promote_sandbox_image: { command: "cloud images promote" },
  use_sandbox_image: { command: "cloud images use" },
  delete_sandbox_image: { command: "cloud images delete" },
  reset_computer: { command: "cloud images reset" },

  // ── Chat surfaces ───────────────────────────────────────────────────────
  list_studies: { command: "cloud studies list" },
  list_chat_sessions: { command: "cloud sessions list" },
  search_sessions: { command: "cloud sessions search" },
  send_chat_message: { command: "cloud sessions send" },
  drive_chat_session_browser: { command: "cloud sessions browser open" },
  observe_chat_session_browser: { command: "cloud sessions browser observe" },
  get_chat_session: { command: "cloud sessions show" },
  get_chat_turn_approvals: { excluded: "Durable chat turns use the initiating caller’s REST or SDK credential." },
  get_chat_session_trace: { command: "cloud sessions trace" },
  request_session_export: { command: "cloud sessions export" },
  get_session_export: { command: "cloud sessions export-status" },
  get_tool_errors: { command: "cloud sessions tool-errors" },
  list_export_destinations: { command: "cloud export-destinations list" },
  get_export_destination: { command: "cloud export-destinations get" },
  create_export_destination: { command: "cloud export-destinations create" },
  update_export_destination: { command: "cloud export-destinations update" },
  delete_export_destination: { command: "cloud export-destinations delete" },
  test_export_destination: { command: "cloud export-destinations test" },
  summarize_recorded_app_actions: { command: "cloud sessions summarize-app-actions" },
  propose_eval_case: { command: "cloud sessions propose-case" },
  propose_eval_cases: { command: "cloud sessions propose-cases" },

  // ── Tunnels ─────────────────────────────────────────────────────────────
  create_tunnel: { command: "cloud tunnel" },
  close_tunnel: {
    excluded:
      "The tunnel closes when `mcpjam cloud tunnel` exits; a separate close command would only strand a session nobody is holding.",
  },

  // ── Deliberately local-first ────────────────────────────────────────────
  // The CLI talks to MCP servers DIRECTLY (--url / config file) rather than
  // through the platform, so a developer can inspect a server that is not
  // saved in any project and without an API key. Routing these through the
  // hosted operations would make the platform a prerequisite for the CLI's
  // most common use. A hosted variant is a real feature request, not an
  // oversight — it would need its own `--project` mode.
  list_server_tools: {
    excluded:
      "`tools list` connects to the server directly, so it works without a project or an API key.",
  },
  call_server_tool: {
    excluded:
      "`tools call` connects to the server directly, so it works without a project or an API key.",
  },
  render_server_widget: {
    excluded:
      "`apps render` connects to the server directly and mounts the widget in the developer's OWN Chromium, so it works without a project or an API key — and spends no hosted browser to answer a question the local command already answers.",
  },
  list_server_prompts: {
    excluded:
      "`prompts list` connects to the server directly, so it works without a project or an API key.",
  },
  get_server_prompt: {
    excluded:
      "`prompts get` connects to the server directly, so it works without a project or an API key.",
  },
  list_server_resources: {
    excluded:
      "`resources list` connects to the server directly, so it works without a project or an API key.",
  },
  read_server_resource: {
    excluded:
      "`resources read` connects to the server directly, so it works without a project or an API key.",
  },
  list_server_skills: {
    excluded:
      "`skills list` connects to the server directly, so it works without a project or an API key.",
  },
  get_server_skill: {
    excluded:
      "`skills get` connects to the server directly, so it works without a project or an API key.",
  },
  read_server_skill_file: {
    excluded:
      "`skills read` connects to the server directly, so it works without a project or an API key.",
  },
  diagnose_server: {
    excluded:
      "`server doctor` runs the same sweep locally; the hosted variant is reachable through `projects status`.",
  },
  validate_server: {
    excluded:
      "`server validate` runs locally against any reachable server, saved or not.",
  },
  export_server: {
    excluded:
      "`server export` writes a snapshot of any reachable server without needing it saved first.",
  },
  check_host_compatibility: {
    excluded:
      "`compat` evaluates the bundled catalog locally, so it stays fast and works offline.",
  },
  // Directory readiness, hosted half. NOT excluded-citing-local like its
  // neighbours above: `readiness check` grades what THIS machine can reach,
  // and a hosted run grades the server as the platform reaches it, through the
  // saved row and the authorize exchange. Different questions, and only the
  // hosted one can spend for model observations or leave a record.
  start_claude_readiness_run: { command: "readiness start claude" },
  start_openai_readiness_run: { command: "readiness start openai" },
  start_muse_readiness_run: { command: "readiness start muse" },
  get_readiness_run: { command: "readiness status" },
  list_readiness_runs: { command: "readiness list" },
  cancel_readiness_run: { command: "readiness cancel" },
  resume_readiness_run: { command: "readiness resume" },
  get_readiness_report: { command: "readiness report" },
  // `readiness flows` lists the flows, or shows the one it is given.
  list_directory_flows: { command: "readiness flows" },
  get_directory_flow: { command: "readiness flows" },
  create_directory_submission: { command: "readiness submission create" },
  list_directory_submissions: { command: "readiness submission list" },
  get_directory_submission: { command: "readiness submission get" },
  // `readiness submission gate` runs it too, with only `checkGate`.
  update_directory_submission: { command: "readiness submission set" },
  delete_directory_submission: { command: "readiness submission delete" },
  start_directory_submission_run: { command: "readiness submission run" },
  get_directory_submission_results: {
    command: "readiness submission results",
  },
  // A submission's test plan; `readiness submission run --test-plan-revision`
  // starts a run that makes its calls.
  get_directory_submission_test_plan: { command: "readiness submission plan show" },
  draft_directory_submission_test_plan: { command: "readiness submission plan draft" },
  save_directory_submission_test_plan: { command: "readiness submission plan save" },
  get_directory_submission_tool_tests: { command: "readiness submission plan results" },
  // The eval suite holding a submission's test cases; `evals unlink` runs the
  // link too, with `null` for what it clears.
  get_directory_submission_evals: { command: "readiness submission evals show" },
  set_directory_submission_evals: { command: "readiness submission evals link" },
  import_directory_submission_test_cases: { command: "readiness submission evals import" },
  export_directory_submission_test_cases: { command: "readiness submission evals export" },
  // `readiness reviewer status` lists the attempts, or shows the one it is given.
  create_reviewer_attempt: { command: "readiness reviewer start" },
  list_reviewer_attempts: { command: "readiness reviewer status" },
  get_reviewer_attempt: { command: "readiness reviewer status" },
  create_reviewer_handoff: { command: "readiness reviewer handoff" },
  resume_reviewer_attempt: { command: "readiness reviewer resume" },
  cancel_reviewer_attempt: { command: "readiness reviewer cancel" },
  // Resuming a submission from its id, and recording what happened in the
  // directory itself.
  get_directory_submission_handoff: { command: "readiness submission handoff" },
  list_directory_submission_findings: {
    command: "readiness submission findings",
  },
  get_directory_submission_finding: { command: "readiness submission finding" },
  export_directory_submission: { command: "readiness submission export" },
  get_publishing_pack: { command: "readiness submission pack show" },
  generate_publishing_pack: { command: "readiness submission pack generate" },
  update_publishing_pack: { command: "readiness submission pack edit" },
  verify_publishing_pack_video: { command: "readiness submission pack verify-video" },
  save_publishing_pack_revision: { command: "readiness submission pack save" },
  list_publishing_pack_revisions: { command: "readiness submission pack list" },
  compare_publishing_pack: { command: "readiness submission pack compare" },
  download_publishing_pack: { command: "readiness submission pack download" },
  list_directory_submission_events: { command: "readiness submission events" },
  record_directory_submission_status: { command: "readiness submission status" },
  record_directory_submission_snapshot: {
    command: "readiness submission snapshot",
  },
  import_directory_finding: { command: "readiness submission import-finding" },
  // Hosted conformance, beside the local `mcpjam conformance` commands: those
  // grade what this machine reaches and record nothing in a project, these
  // run on the platform against a saved server and leave a run to poll.
  autofill_conformance_inputs: { command: "cloud conformance autofill" },
  start_conformance_run: { command: "cloud conformance run" },
  get_conformance_run: { command: "cloud conformance status" },
  list_conformance_runs: { command: "cloud conformance runs" },
  get_conformance_report: { command: "cloud conformance report" },
  get_conformance_check: { command: "cloud conformance check" },

  // ── Covered by the surrounding session, not a command ────────────────────
  get_me: {
    excluded:
      "`cloud whoami` already reports the signed-in identity for the stored credentials.",
  },
  list_models: {
    excluded:
      "Model choice belongs to whatever runs an eval; the CLI never picks one on the user's behalf.",
  },
  search_registry_directory: { command: "registry search" },
  get_registry_directory_server: { command: "registry show" },
  list_registry_directory_sources: { command: "registry sources" },
  list_registry_servers: { command: "registry servers" },
  list_registry_connections: { command: "registry connections" },
  // One Commander path, two ops. `--card` is the shelf disambiguator;
  // the op-bindings test accepts a flag-qualified command string.
  install_registry_directory_server: { command: "registry install" },
  install_registry_server: { command: "registry install --card" },
  uninstall_registry_server: { command: "registry uninstall" },
  send_feedback: { command: "cloud feedback" },
};
