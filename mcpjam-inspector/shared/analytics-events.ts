/**
 * Shared analytics event registry.
 *
 * Every product analytics event name lives here, typed, with its
 * authoritative capture source. Client code sends events through
 * `client/src/lib/analytics.ts#track`, which only accepts names from this
 * registry; server code sends through `server/utils/analytics.ts` the same
 * way. Free-string `posthog.capture("...")` calls are frozen by the ratchet
 * test in `client/src/lib/__tests__/analytics-ratchet.test.ts` — new call
 * sites must register here and use `track()`.
 *
 * `source` marks the ONE authoritative capture point for the event:
 *  - "client": fired from the browser (reaches PostHog via the /relay proxy)
 *  - "server": fired from the Hono server / backend (cannot be ad-blocked)
 *
 * Server twins: while a client event migrates to server-side capture, the
 * server fires `<name>_server` in parallel. The client/server pair ratio per
 * platform IS the live ad-block rate (see the block-rate dashboard). After
 * the parallel-run window, the server event takes the canonical name and the
 * client twin is deleted.
 *
 * Events are migrated into this registry incrementally, area by area — the
 * ratchet test keeps unmigrated legacy call sites frozen at their current
 * files in the meantime.
 */

export const ANALYTICS_EVENTS = {
  // One outcome per logical plugin App launch (closed vocabulary, no content).
  app_admission_recovery: { source: "client" },
  app_admission_failed: { source: "client" },
  extension_launch_completed: { source: "client" },
  // One outcome per form response, Settings save or App message
  // (closed vocabulary, no content; shared/extension-operation-event.ts).
  extension_operation_completed: { source: "client" },
  // Launch discovery funnel; action is a closed vocabulary (launch-engagement.ts).
  platform_launch_engagement: { source: "client" },
  // One-time feature callouts (FeatureSpotlight); action is shown | closed.
  feature_spotlight_engagement: { source: "client" },
  // --- Chat (paired: client event + server twin) ---
  chat_request_started: { source: "client" },
  chat_request_outcome: { source: "client" },
  tool_request_started: { source: "client" },
  tool_request_outcome: { source: "client" },
  send_message: { source: "client" },
  send_message_server: { source: "server" },
  // Client-only by design: the twin is deliberately absent. A rewind re-sends
  // through the normal turn path, so the server already counts it as
  // `send_message_server`; an `edit_message_server` would double-count the same
  // inference. `ChatTabV2.tsx` relies on there being no twin to reconcile
  // against when a rewind is refused.
  edit_message: { source: "client" },

  // --- Tool execution (paired) ---
  execute_tool: { source: "client" },
  execute_tool_server: { source: "server" },

  // --- Eval runs (paired) ---
  eval_suite_run_started: { source: "client" },
  eval_suite_run_started_server: { source: "server" },

  // --- Evals navigation ---
  // eval_nav_page_viewed: page ("suite"), tab (null outside Suite settings),
  //   ui ("nav" on a new page), project_id. Ids only, never names.
  eval_nav_page_viewed: { source: "client" },

  // --- Conformance runs (one name everywhere; no server twin) ---
  // The CLI and the SDK send this same name from their own clients, with
  // `run_source` saying where the run came from. Hosted server runs go
  // through the SDK, so the app has no `_server` twin.
  conformance_run_triggered: { source: "client" },
  conformance_tab_viewed: { source: "client" },
  // A UI run this page saw finish; outcome is passed | failed | incomplete.
  conformance_run_completed: { source: "client" },
  // --- GitHub star ask (github-star-prompt.ts), once per browser ---
  github_star_prompt_shown: { source: "client" },
  github_star_prompt_clicked: { source: "client" },
  github_star_prompt_dismissed: { source: "client" },
  // The Star button itself; location is header | settings.
  github_star_button_clicked: { source: "client" },

  // --- Public API agent surface (server-authoritative; no client twin) ---
  api_agent_turn_completed: { source: "server" },
  /**
   * One Platform API request answered, hosted only
   * (`server/utils/v1-usage-event.ts`). Route pattern, status, error code,
   * latency, auth method and the client's declared surface and name. Never
   * paths, bodies, query strings, error messages or raw user agents. A request
   * with no identity (a refused credential, a public route) sends nothing, so
   * failure rates cover authenticated callers; auth failures stay in Axiom.
   */
  api_v1_request_completed: { source: "server" },
  /**
   * One agent Playground turn finished (`POST /v1/chat-sessions/messages`).
   * Outcome/count/duration only — the messages and tool payloads on that
   * route are customer conversation content and never ride an event.
   */
  api_chat_session_turn_completed: { source: "server" },
  /**
   * One harness turn's response closed, on the browser chat routes, the
   * public API or a local runtime (`surface`). Where its time went and which
   * start path it took: closed vocabularies, whole milliseconds and the
   * verified organization id only (`shared/harness-turn-event.ts`). Never
   * prompt text, paths, commands, tokens, URLs, sandbox ids or error messages.
   */
  harness_turn_completed: { source: "server" },

  // --- Directory readiness (server-authoritative; no client twin) ---
  /**
   * A hosted readiness run was accepted. Fired from the v1 start route, which
   * is the only way a hosted run is created, so it covers every surface that
   * ever starts one (REST, MCP worker, agent approval, chat, CLI) without
   * instrumenting each.
   *
   * `deduped` is why this fires on a replay too: a retried start that returned
   * an existing run is a real request the caller made, and counting only fresh
   * runs would understate demand while hiding a client that retries badly.
   *
   * The SERVER URL IS NEVER SENT — it names somebody's private endpoint, and
   * no launch question needs it.
   */
  directory_publishing_pack_generated_server: { source: "server" },
  directory_publishing_pack_rehearsed_server: { source: "server" },
  directory_publishing_pack_exported_server: { source: "server" },
  directory_readiness_run_started_server: { source: "server" },
  /**
   * A hosted readiness run reached a terminal state. Fired from the detached
   * worker, so it is attributed through `captureServerEventForActor` to the
   * identity resolved back when the request still existed.
   *
   * Carries the THREE AXES separately, because collapsing them is the exact
   * misreading the product exists to prevent: `status` is whether the run
   * completed, `overall_status` is the grade, and `llm_observation_status` /
   * `llm_observation_reason` are whether the optional paid pass ran. A run can
   * be `completed` + `not-ready` + `billing-blocked` and all three matter.
   *
   * NO REPORT CONTENTS. Findings carry the raw observation behind a verdict;
   * an analytics pipeline is the last place that belongs.
   */
  directory_readiness_run_finished_server: { source: "server" },
  /**
   * One `GET /projects/{p}/sessions` search, emitted from the proxy route —
   * the chokepoint every surface (in-app chat, MCP worker, REST, CLI) funnels
   * through, so one event covers all four instead of four instrumentations
   * that could drift.
   *
   * Exists to answer ONE question: does lexical search suffice, or is semantic
   * search worth building? The signal is `scope`, `itemCount`, and whether the
   * caller pages or re-queries. The QUERY STRING is never sent — search terms
   * are user content and can carry names or secrets someone pasted in.
   *
   * RE-QUERY ANALYSIS FROM THIS EVENT IS AN APPROXIMATION, and reading it as
   * exact will overstate what it shows. `distinct_id` plus timestamps identify
   * NEARBY SEARCHES BY THE SAME CREDENTIAL, not true refinement chains: no
   * conversation identity crosses the proxy, so two agents working in parallel
   * under one API key look identical to one agent refining its query. Use it
   * for order-of-magnitude reads ("are zero-result searches common?"), not for
   * precise funnels. If that coarseness turns out to block the
   * semantic-search decision, the named follow-up is a privacy-safe
   * per-conversation search-attempt id — deliberately NOT built now, because
   * it is a new identifier crossing a public boundary and should not be minted
   * on the chance it might be useful.
   */
  api_sessions_search: { source: "server" },

  // --- Skills (exemplar migrated area) ---
  skill_deleted: { source: "client" },
  skill_promoted: { source: "client" },
  skill_viewed: { source: "client" },
  skill_uploaded: { source: "client" },
  skill_injected: { source: "client" },
  skill_loaded: { source: "client" },
  /**
   * One turn's skills, in counts (server-authoritative; no client twin):
   * handed to the engine by family (and how many of those the agent's prompt
   * leaves unlisted), left out by reason, failed to arrive, and `outcome`
   * (ok | partial | failed). Sent only by
   * `server/services/environments/skills-delivered-event.ts`, and personless.
   * NEVER a skill name, id, ref or content.
   */
  skills_delivered: { source: "server" },

  // --- Auth / activation funnel (migrated) ---
  login_button_clicked: { source: "client" },
  sign_up_button_clicked: { source: "client" },
  signup_occupation_submitted: { source: "client" },

  // --- Billing / revenue funnel (migrated) ---
  billing_upsell_gate_viewed: { source: "client" },
  // Organization billing funnel. Properties are deliberately categorical:
  // flow/source/plan/interval/outcome/failure_kind only. Never attach prices,
  // Stripe ids, organization ids, invoice ids, or raw error strings as event
  // properties. Organization attribution belongs only in PostHog's native
  // `organization` group.
  billing_plans_viewed: { source: "client" },
  billing_flow_started: { source: "client" },
  // The `/upgrade` page: plan, interval, org_state and `source`, categorical.
  upgrade_page_viewed: { source: "client" },
  upgrade_interval_changed: { source: "client" },
  upgrade_payment_submitted: { source: "client" },
  upgrade_payment_failed: { source: "client" },
  upgrade_completed: { source: "client" },
  upgrade_page_left: { source: "client" },
  // A handoff means Checkout or the Stripe portal opened; it does not mean
  // Stripe collected payment. Trusted payment outcomes come from the backend.
  billing_handoff_succeeded: { source: "client" },
  // An action means the app received a terminal result itself (for example a
  // paid seat, scheduled plan change, or confirmed cancellation).
  billing_action_succeeded: { source: "client" },
  billing_flow_failed: { source: "client" },
  // BA-66: one per billing or limit refusal a person sees, then what they did
  // next. Closed values only (shared/billing-error-event.ts).
  billing_error_shown: { source: "client" },
  billing_error_action: { source: "client" },
  credit_topup_checkout_started: { source: "client" },
  credit_topup_checkout_failed: { source: "client" },
  credit_topup_return_cancelled: { source: "client" },
  credit_topup_return_success: { source: "client" },

  // --- Migrated raw-capture call sites (track() migration) ---
  add_server_button_clicked: { source: "client" },
  app_builder_send_message: { source: "client" },
  app_builder_tab_viewed: { source: "client" },
  app_builder_tool_executed: { source: "client" },
  app_launched: { source: "client" },
  // Sent before any actor is known; see the strict catalog entries.
  app_startup_started: { source: "client" },
  app_startup_ready: { source: "client" },
  app_startup_blocked: { source: "client" },
  app_startup_recovered: { source: "client" },
  cancel_button_clicked: { source: "client" },
  chat_attachment_button_clicked: { source: "client" },
  chat_cleared: { source: "client" },
  // "Change protocol version" on the chat error banner, shown when a
  // connection pins an MCP protocol version the server doesn't offer; props:
  // location, has_host_id (false ⇒ the link fell back to the clients list).
  change_protocol_version_clicked: { source: "client" },
  chat_model_selector_clicked: { source: "client" },
  chat_model_selector_manage_org_models_clicked: { source: "client" },
  chat_options_plus_clicked: { source: "client" },
  // Every starter-chip surface fires this one event; props: prompt (chip
  // text), location: chat_tab | playground_single | playground_compare.
  chat_starter_prompt_clicked: { source: "client" },
  chat_tab_viewed: { source: "client" },
  platform_paid_fallback_notice: { source: "client" },
  chat_voice_input_recording_canceled: { source: "client" },
  chat_voice_input_recording_started: { source: "client" },
  chat_voice_input_recording_stopped: { source: "client" },
  scenario_bootstrap_silent_failure: { source: "client" },
  scenario_bootstrap_silent_success: { source: "client" },
  scenario_bootstrap_started: { source: "client" },
  client_builder_viewed: { source: "client" },
  client_config_saved: { source: "client" },
  client_setting_saved: { source: "client" },
  client_created: { source: "client" },
  client_deleted: { source: "client" },
  client_selected: { source: "client" },
  compare_model_completed: { source: "client" },
  compare_run_started: { source: "client" },
  compare_run_tab_changed: { source: "client" },
  compare_run_view_opened: { source: "client" },
  compat_cta_clicked: { source: "client" },
  computer_chat_attachment_uploaded: { source: "client" },
  computer_start_limit_hit: { source: "client" },
  computer_terminal_opened: { source: "client" },
  // --- Local computer engine ("This machine") ---
  // Content-free by construction: props are enums/booleans only. NEVER a
  // command, a path, a workspace dir, an OS username, or a consent token.
  // computer_engine_selected: the user moved the Local⇄Cloud toggle {engine}.
  // local_computer_consent_gate_shown: the consent gate rendered.
  // local_computer_consent_granted / _denied: Allow / "Use cloud instead" —
  //   the only two affordances on the gate.
  // local_computer_consent_reauthorized: "Forget & re-authorize" (the stale-
  //   capability recovery path).
  // local_terminal_unavailable: the local terminal could not be offered
  //   {reason} — an enum, never a node-pty error string.
  computer_engine_selected: { source: "client" },
  local_browser_consent_denied: { source: "client" },
  local_browser_consent_gate_shown: { source: "client" },
  local_browser_consent_granted: { source: "client" },
  local_computer_consent_denied: { source: "client" },
  local_computer_consent_gate_shown: { source: "client" },
  local_computer_consent_granted: { source: "client" },
  local_computer_consent_reauthorized: { source: "client" },
  local_terminal_unavailable: { source: "client" },
  // --- Local harness target ("Native on this machine") ---
  // The Claude Code agent running as a supervised process on the user's own
  // machine rather than in a cloud computer. Content-free by the same rule as
  // the local computer above, and then some: NEVER a workspace path (not even
  // tilde-shortened), a machine id, a runtime digest, a lease, or a key.
  // Enums, booleans and counts only.
  // local_harness_target_selected: the user moved the Hosted⇄Native selector
  //   {target}.
  // local_harness_consent_gate_shown: the consent sheet rendered.
  // local_harness_consent_granted / _denied: Allow / "Run hosted instead" —
  //   the two affordances on the sheet.
  // local_harness_consent_reauthorized: "Forget & re-authorize".
  // local_harness_runtime_install_started / _completed / _failed: the explicit
  //   runtime-pack install step {outcome} — an enum, never an installer
  //   message, which can carry a path.
  // local_harness_unavailable: the native target could not be offered
  //   {reason} — the availability gate's own status enum.
  local_harness_target_selected: { source: "client" },
  local_harness_consent_denied: { source: "client" },
  local_harness_consent_gate_shown: { source: "client" },
  local_harness_consent_granted: { source: "client" },
  local_harness_consent_reauthorized: { source: "client" },
  local_harness_runtime_install_started: { source: "client" },
  local_harness_runtime_install_completed: { source: "client" },
  local_harness_runtime_install_failed: { source: "client" },
  local_harness_unavailable: { source: "client" },
  // --- Local harness runtime lifecycle (server; background work included) ---
  // Fired by the installer and the launch path, including installs nobody is
  // watching (boot prefetch, background updates). Enums, versions, durations
  // and counts only — never a digest, path, machine id or installer message.
  // {harness_id, pack_version, trigger, stage, reason, role, duration_ms}.
  local_runtime_install_started: { source: "server" },
  local_runtime_install_succeeded: { source: "server" },
  local_runtime_install_failed: { source: "server" },
  local_runtime_candidate_probe_failed: { source: "server" },
  local_runtime_update_activated: { source: "server" },
  local_runtime_launch_failed_after_update: { source: "server" },
  local_runtime_rolled_back_to_previous: { source: "server" },
  local_runtime_time_to_first_usable_turn: { source: "server" },
  connect_host_overlay_add_clicked: { source: "client" },
  connect_host_overlay_opened: { source: "client" },
  connect_host_overlay_quick_added: { source: "client" },
  connect_host_overlay_saved_as_new: { source: "client" },
  connect_host_overlay_swapped: { source: "client" },
  // Connect's primary tab switcher (Servers | Client | Computer | Skills).
  // Skills moved out of the sidebar into this switcher, so this replaces the
  // `sidebar_nav_clicked` signal for skills entries.
  connect_view_selected: { source: "client" },
  connecting_server: { source: "client" },
  connection_switch_toggled: { source: "client" },
  copy_agent_brief_clicked: { source: "client" },
  create_test_case_button_clicked: { source: "client" },
  create_tunnel_button_clicked: { source: "client" },
  credit_topup_cta_clicked: { source: "client" },
  credit_topup_history_viewed: { source: "client" },
  credit_topup_receipt_opened: { source: "client" },
  edit_server_clicked: { source: "client" },
  eval_excalidraw_quickstart_clicked: { source: "client" },
  eval_excalidraw_quickstart_completed: { source: "client" },
  eval_export_modal_copied: { source: "client" },
  eval_export_modal_downloaded: { source: "client" },
  eval_export_modal_opened: { source: "client" },
  eval_generate_negative_tests_button_clicked: { source: "client" },
  eval_generate_tests_button_clicked: { source: "client" },
  eval_generate_tests_completed: { source: "client" },
  eval_case_result_viewed: { source: "client" },
  eval_iteration_viewed: { source: "client" },
  eval_run_insights_opened: { source: "client" },
  eval_run_viewed: { source: "client" },
  eval_setup_next_step_button_clicked: { source: "client" },
  eval_setup_start_eval_run_button_clicked: { source: "client" },
  eval_suite_created: { source: "client" },
  eval_suite_duplicated: { source: "client" },
  eval_suite_run_start_requests_completed: { source: "client" },
  eval_suite_server_changed: { source: "client" },
  eval_case_run_test: { source: "client" },
  eval_suggestion_accepted: { source: "client" },
  eval_suggestion_dismissed: { source: "client" },
  eval_suggestion_shown: { source: "client" },
  eval_test_case_created: { source: "client" },
  eval_test_case_deleted: { source: "client" },
  eval_test_case_duplicated: { source: "client" },
  eval_test_case_edited: { source: "client" },
  eval_test_case_run_completed: { source: "client" },
  eval_test_case_run_started: { source: "client" },
  eval_tests_generated_from_sidebar: { source: "client" },
  evals_cross_host_viewed: { source: "client" },
  evaluate_tab_viewed: { source: "client" },
  evaluate_tour_completed: { source: "client" },
  evaluate_tour_handoff_ended: { source: "client" },
  evaluate_tour_opened: { source: "client" },
  evaluate_tour_skipped: { source: "client" },
  evaluate_tour_step_viewed: { source: "client" },
  events_tab_viewed: { source: "client" },
  local_webhook_receiver_selected: { source: "client" },
  local_webhook_receiver_failed: { source: "client" },
  export_server_clicked: { source: "client" },
  generate_tests_button_clicked: { source: "client" },
  // The Swarms / User Testing gate (REEV-6). `guest_feature_preview_shown`
  // counts arrivals by a SIGNED-OUT visitor only, and `location` separates
  // Swarms from User Testing rather than one audience from another.
  //
  // It used to fire for plan-locked members too, back when both shared one
  // component, which quietly inflated the sign-up funnel with billing
  // impressions. They are separate components now and a plan-locked arrival
  // is counted by `billing_upsell_gate_viewed`, which the upsell itself
  // fires. Do not re-point this event at the shared shell without splitting
  // the audiences again.
  //
  // The nudge pair measures the dialog the guest CTA opens; the
  // sign-up/sign-in clicks inside it reuse `sign_up_button_clicked` /
  // `login_button_clicked` with the same location, exactly as the invite
  // nudge below does.
  guest_feature_preview_shown: { source: "client" },
  guest_feature_nudge_shown: { source: "client" },
  guest_feature_nudge_dismissed: { source: "client" },
  guest_refresh_failure: { source: "client" },
  guest_refresh_success: { source: "client" },
  host_capabilities_dialog_opened: { source: "client" },
  host_catalog_degraded: { source: "client" },
  hosted_model_catalog_degraded: { source: "client" },
  hosted_provider_logo_missing: { source: "client" },
  host_compat_tab_viewed: { source: "client" },
  host_context_dialog_opened: { source: "client" },
  host_theme_toggled: { source: "client" },
  host_toolbar_capability_toggled: { source: "client" },
  host_toolbar_csp_changed: { source: "client" },
  host_toolbar_device_changed: { source: "client" },
  host_toolbar_locale_changed: { source: "client" },
  host_toolbar_opened: { source: "client" },
  host_toolbar_timezone_changed: { source: "client" },
  import_json_button_clicked: { source: "client" },
  interactive_signin_required: { source: "client" },
  logger_cleared: { source: "client" },
  logger_collapsed: { source: "client" },
  logger_copy_clicked: { source: "client" },
  logger_download_clicked: { source: "client" },
  logger_log_level_changed: { source: "client" },
  logger_search_used: { source: "client" },
  logger_source_filter_changed: { source: "client" },
  mcpjam_agent_back: { source: "client" },
  mcpjam_agent_message_sent: { source: "client" },
  mcpjam_agent_new_chat: { source: "client" },
  mcpjam_agent_panel_closed: { source: "client" },
  mcpjam_agent_panel_handoff: { source: "client" },
  mcpjam_agent_panel_handoff_skipped: { source: "client" },
  mcpjam_agent_panel_opened: { source: "client" },
  mcpjam_agent_panel_resized: { source: "client" },
  mcpjam_agent_response_error: { source: "client" },
  mcpjam_agent_response_finished: { source: "client" },
  mcpjam_agent_resume: { source: "client" },
  mcpjam_agent_submit: { source: "client" },
  mcpjam_agent_suggested_prompt: { source: "client" },
  mcpjam_agent_tour_launch_skipped: { source: "client" },
  mcpjam_agent_tour_launched: { source: "client" },
  move_server_to_project_clicked: { source: "client" },
  /**
   * A connected server was offered to the organization's registry from the
   * server card's menu. Fires on the CLICK, before the eligibility refusal —
   * how often people reach for it and are told a header-authed server cannot
   * be shared is the thing worth knowing.
   */
  share_server_to_org_registry_clicked: { source: "client" },
  /**
   * Mid-session sign-in: a server refused one call and asked the user to sign
   * in. `shown` fires when the Connect card is presented, `connect_clicked` on
   * the trusted click that alone may start the redirect, `completed` /
   * `failed` when the sign-in settles, and `dismissed` on "Not now". Props are
   * closed vocabularies (surface, source, action); never scopes, URLs or the
   * server's own text.
   */
  auth_challenge_card_shown: { source: "client" },
  auth_challenge_connect_clicked: { source: "client" },
  auth_challenge_completed: { source: "client" },
  auth_challenge_failed: { source: "client" },
  auth_challenge_dismissed: { source: "client" },
  /**
   * A callback arrived with a pending server name but no stored flow session,
   * so it could not be completed and the user was asked to reauthorize.
   *
   * Expected to be rare and to spike briefly around a deploy that changes the
   * stored session shape. A sustained rate means something is clearing flow
   * state that should not be.
   */
  oauth_callback_no_session_recovery: { source: "client" },
  oauth_debugger_error_boundary: { source: "client" },
  oauth_flow_completed: { source: "client" },
  oauth_flow_tab_next_step_button_clicked: { source: "client" },
  oauth_flow_tab_viewed: { source: "client" },
  ollama_running: { source: "client" },
  onboarding_completed: { source: "client" },
  onboarding_connect_excalidraw_auto: { source: "client" },
  onboarding_connect_excalidraw_clicked: { source: "client" },
  onboarding_connect_excalidraw_error: { source: "client" },
  onboarding_connect_excalidraw_success: { source: "client" },
  onboarding_first_run_eligible: { source: "client" },
  // --- Explicit first-run server-choice funnel ---
  // These events are emitted only through first-run-onboarding-analytics.ts,
  // whose narrow typed API accepts enums and counts instead of server objects.
  // NEVER attach a server name, URL, command, credential, or raw error.
  first_run_onboarding_entered: { source: "client" },
  first_run_onboarding_screen_viewed: { source: "client" },
  first_run_onboarding_server_selected: { source: "client" },
  first_run_onboarding_connection_started: { source: "client" },
  first_run_onboarding_connection_succeeded: { source: "client" },
  first_run_onboarding_connection_failed: { source: "client" },
  // Home setup checklist (BA-10): `step`, `action`, `variant`, optional
  // `error_slug`, `already_done`, `rest`, and `agent` on onboard_agent copied.
  // Connect actions include `demo_started` for the Excalidraw demo server.
  home_checklist_step: { source: "client" },
  // `outcome` completed | skipped, `done_count`, `already_done`.
  home_checklist_finished: { source: "client" },
  first_run_onboarding_connection_cancelled: { source: "client" },
  first_run_onboarding_setup_later_clicked: { source: "client" },
  first_run_onboarding_playground_opened: { source: "client" },
  playground_compare_lead_promoted: { source: "client" },
  playground_repeat_tip_shown: { source: "client" },
  playground_repeat_tip_clicked: { source: "client" },
  playground_repeat_tip_dismissed: { source: "client" },
  playground_test_case_saved: { source: "client" },
  playground_left_rail_tab_changed: { source: "client" },
  // A multi-model session's first send. `rebuilt` says the same first prompt
  // already ran side by side in the last 14 days; no prompt text is sent.
  playground_multi_model_started: { source: "client" },
  playground_right_rail_tab_changed: { source: "client" },
  playground_tab_viewed: { source: "client" },
  playground_tool_run_clicked: { source: "client" },
  playground_tools_pane_tab_changed: { source: "client" },
  playground_tools_refresh_clicked: { source: "client" },
  // --- Free-plan limit walls (PlanLimitDialog) ---
  // One impression per opening, then explicit user actions and checkout
  // outcomes. `limit_kind` distinguishes which cap was hit so we can compare
  // which wall converts. Person data comes from the global identified profile,
  // not duplicated PII in these events.
  plan_limit_dialog_shown: { source: "client" },
  plan_limit_sign_in_clicked: { source: "client" },
  plan_limit_buy_credits_clicked: { source: "client" },
  plan_limit_byok_clicked: { source: "client" },
  // The swarm variant's tertiary link. `surface` on the impression says which
  // variant was on screen, so it needs no wall_kind of its own.
  plan_limit_explore_plans_clicked: { source: "client" },
  plan_limit_interval_selected: { source: "client" },
  plan_limit_upgrade_clicked: { source: "client" },
  plan_limit_upgrade_failed: { source: "client" },
  plan_limit_upgrade_returned: { source: "client" },
  plan_limit_dialog_dismissed: { source: "client" },
  plan_limit_enterprise_cta_clicked: { source: "client" },
  plan_limit_upgrade_requested: { source: "client" },
  // Guest credit-wall A/B (BB-133): the treatment modal replaces the single
  // "Sign in" CTA with a benefit-led create-account primary and a see-plans
  // secondary. `variant` on the impression/click events lets PostHog compare
  // sign-in vs create-account conversion across control and treatment.
  plan_limit_create_account_clicked: { source: "client" },
  plan_limit_see_plans_clicked: { source: "client" },
  // 7-day Free history window placements (BA-88): organization-scoped via the
  // `plan_limit_` prefix. Categorical props only (`surface`, `variant`,
  // `context`) so PostHog can compare impression -> click -> upgrade conversion
  // per placement and retire low-performing surfaces.
  plan_limit_history_notice_shown: { source: "client" },
  plan_limit_history_upgrade_clicked: { source: "client" },
  plan_limit_history_expired_link_shown: { source: "client" },
  // Proactive Sidebar Credits spotlight popover (KES-1554): organization-scoped
  // via the `plan_limit_` prefix. Tracks impressions, dismissals, CTA clicks,
  // 1-click owner email sends, and copy-message actions by persona & state.
  plan_limit_credit_spotlight_shown: { source: "client" },
  plan_limit_credit_spotlight_dismissed: { source: "client" },
  plan_limit_credit_spotlight_cta_clicked: { source: "client" },
  plan_limit_owner_request_sent: { source: "client" },
  plan_limit_owner_request_copied: { source: "client" },
  // --- Plan confirmation step on the organization plans page ---
  // The modal that stands between an Upgrade/Change plan card and Stripe.
  // `shown` vs `submitted` measures how many confirmations are abandoned, and
  // `interval_selected` says how often the cycle is changed at the last step.
  plans_upgrade_confirm_shown: { source: "client" },
  plans_upgrade_confirm_interval_selected: { source: "client" },
  plans_upgrade_confirm_submitted: { source: "client" },
  plans_upgrade_confirm_dismissed: { source: "client" },
  credit_topup_dialog_shown: { source: "client" },
  credit_topup_package_selected: { source: "client" },
  credit_topup_dialog_dismissed: { source: "client" },
  // --- OpenAI plugin import (Connect "Add plugin", INS-2) ---
  // Props are built by `client/src/lib/plugins/plugin-analytics.ts`, which
  // exists to keep bundle paths, server URLs, env/header names, and plugin
  // display names OUT of these payloads: counts, closed enums, stable codes,
  // and a bundle-hash prefix only.
  add_plugin_button_clicked: { source: "client" },
  plugin_component_configured: { source: "client" },
  plugin_disabled: { source: "client" },
  plugin_import_completed: { source: "client" },
  plugin_import_failed: { source: "client" },
  plugin_import_previewed: { source: "client" },
  plugin_import_started: { source: "client" },
  plugin_uninstalled: { source: "client" },
  plugin_version_upgraded: { source: "client" },
  project_invite_sent: { source: "client" },
  project_member_removed: { source: "client" },
  project_members_facepile_clicked: { source: "client" },
  project_share_button_clicked: { source: "client" },
  project_visibility_changed: { source: "client" },
  reconnect_server_clicked: { source: "client" },
  refresh_tools_clicked: { source: "client" },
  remove_server_clicked: { source: "client" },
  // A hosted guest back on a new calendar day (`client/src/lib/returning-guest.ts`).
  // visit_number, days_since_last_visit. The prompt events add prompt
  // ("dialog"), copy_variant and page; sign-up clicks reuse
  // `sign_up_button_clicked` with location "returning_guest_dialog".
  returning_guest_detected: { source: "client" },
  returning_guest_prompt_dismissed: { source: "client" },
  returning_guest_prompt_shown: { source: "client" },
  run_all_cases_button_clicked: { source: "client" },
  run_selected_case_button_clicked: { source: "client" },
  save_api_key: { source: "client" },
  save_tool_button_clicked: { source: "client" },
  saved_request_item_loaded: { source: "client" },
  // One impression per visible Auto OAuth dialog. Both events carry
  // location (auto_oauth_authorization_dialog) and prompt_id (hashed by the
  // relay). The event properties exclude server names, URLs, and credentials.
  server_auto_oauth_prompt_shown: { source: "client" },
  // At most one resolution per impression. decision is continue, not_now,
  // dismiss (Escape), or superseded (Inspector canceled the attempt).
  // Join on prompt_id and count impressions without a resolution within
  // 30 minutes as unanswered. Report dismiss and superseded separately.
  server_auto_oauth_prompt_resolved: { source: "client" },
  server_card_clicked: { source: "client" },
  // One WorkOS sign-in or sign-up attempt, from `lib/auth/signin-tracking.ts`:
  // started, then exactly one of completed or failed. Props: location, intent
  // (sign_in | sign_up), signin_platform (web | desktop | npx), and on failure
  // reason (insecure_origin | start_error | callback_error |
  // code_exchange_failed | abandoned).
  signin_completed: { source: "client" },
  signin_failed: { source: "client" },
  signin_started: { source: "client" },
  // How a connect, reconnect or OAuth completion ended — one per attempt, from
  // `lib/connect-outcome-telemetry.ts`. Props: outcome (success | failure |
  // timeout | cancelled), flow (connect | reconnect | background), hosted,
  // transport, duration_ms?, error_slug?, error_type?, failure_step?,
  // http_status? (upstream), inspector_http_status?. No server name, URL or text.
  server_connect_outcome: { source: "client" },
  server_detail_modal_closed: { source: "client" },
  server_detail_modal_connect_clicked: { source: "client" },
  server_detail_modal_disconnect_clicked: { source: "client" },
  server_detail_modal_opened: { source: "client" },
  servers_tab_viewed: { source: "client" },
  share_dialog_opened: { source: "client" },
  sidebar_nav_clicked: { source: "client" },
  // The always-on sidebar footer card. `prompt` is "guest_signup",
  // "pro_upgrade" or "owner_request". Guest clicks reuse
  // `sign_up_button_clicked`; Pro and owner-request clicks fire
  // `upgrade_button_clicked`; the confirm dialog reuses
  // `plans_upgrade_confirm_*`. All carry location "sidebar_prompt".
  sidebar_prompt_shown: { source: "client" },
  stateless_protocol_connect: { source: "client" },
  suite_viewed: { source: "client" },
  swarm_create_generate_completed: { source: "client" },
  swarm_create_generate_started: { source: "client" },
  swarm_create_launched: { source: "client" },
  swarm_generate_journeys_completed: { source: "client" },
  swarm_generate_journeys_started: { source: "client" },
  swarm_generate_persona_completed: { source: "client" },
  swarm_generate_persona_started: { source: "client" },
  tools_tab_viewed: { source: "client" },
  trace_raw_copied: { source: "client" },
  trace_span_clicked: { source: "client" },
  trace_view_mode_changed: { source: "client" },
  triggers_tab_viewed: { source: "client" },
  tunnel_lifecycle: { source: "client" },
  tunnel_closed: { source: "client" },
  tunnel_created: { source: "client" },
  tunnel_rotated: { source: "client" },
  update_server_button_clicked: { source: "client" },
  upgrade_button_clicked: { source: "client" },
  xaa_flow_completed: { source: "client" },
  xaa_flow_started: { source: "client" },
  xaa_resource_app_saved: { source: "client" },
  xaa_tab_viewed: { source: "client" },
  playground_compare_host_removed: { source: "client" },
  playground_compare_host_added: { source: "client" },

  // --- UI-only agent chat: ui_* tool + turn outcomes ---
  // Props are ids/names/booleans/counts/durations ONLY — never message
  // text, tool args, tool outputs, URLs, headers, or env values.
  // agent_turn_completed: one agent-chat turn finished (model/provider,
  //   ui-tool counts, token counts, duration, had_error).
  // ui_navigation_rejected: resolveUiNavigationTarget refused a segment
  //   (reason: unknown | hosted_blocked).
  // ui_tool_call_started / ui_tool_call_completed: lifecycle of one ui_*
  //   client-fulfilled tool call (outcome, approval, structured error code,
  //   duplicate-call detection).
  // agent_ask_user_resolved: one clarifying question settled. Payload:
  //   location, outcome (selected | freeText | dismissed), option_count,
  //   time_to_answer_ms, and — on a dismissal only — dismiss_reason
  //   (new_message | stopped | session_evicted).
  //   The ask-threshold tuning signal: a high freeText share means the
  //   model's options are wrong; a high dismissed share means it is
  //   over-asking. The question, its labels, and any free-text answer are
  //   the user's own words and are NEVER emitted.
  agent_ask_user_resolved: { source: "client" },
  agent_turn_completed: { source: "client" },
  ui_navigation_rejected: { source: "client" },
  ui_tool_call_completed: { source: "client" },
  ui_tool_call_started: { source: "client" },

  // --- The same `ui_*` tools, published to browser-native WebMCP agents ---
  // Diagnostics for `native-tool-publisher.ts`. Same hard rule as the events
  // above and then some: a native call is made by software MCPJam does not
  // control, so its ARGUMENTS AND RESULTS NEVER RIDE AN EVENT — only tool
  // names (first-party, curated), statuses, counts and durations.
  // ui_tool_native_published: one page's publication landed. Props: api_home
  //   (document | navigator), tool_count. The adoption signal — how many
  //   sessions actually have a browser with the WebMCP API.
  // ui_tool_native_registration_failed: one tool the browser refused. Props:
  //   tool_name, error_code (the DOMException NAME only, e.g.
  //   InvalidStateError — never its message).
  // ui_tool_native_call_completed: one native invocation settled. Props:
  //   tool_name, status (the shared execution status: ok | error |
  //   unavailable | invalid_input | cancelled | threw), duration_ms, and the
  //   structured error_code when there is one.
  ui_tool_native_published: { source: "client" },
  ui_tool_native_registration_failed: { source: "client" },
  ui_tool_native_call_completed: { source: "client" },

  // --- Header: "Connect your agent" popover ---
  // Props: location ("header"). `onboard_agent_setup_copied` adds agent and
  // copied; `onboard_agent_link_clicked` adds link (setup_guide).
  onboard_agent_opened: { source: "client" },
  onboard_agent_setup_copied: { source: "client" },
  // Deprecated compatibility alias for the saved activation funnel. It mirrors
  // setup-copy outcomes; legacy install/login labels no longer map to the picker.
  onboard_agent_command_copied: { source: "client" },
  onboard_agent_link_clicked: { source: "client" },

  // --- Home: shared Slack Connect channel card ---
  // Flag-dark (`shared-slack-channel-enabled`). Props: location ("home"),
  // state (none | automatic_invite_pending | provisioning | invite_sent |
  // pending_admin_approval | active | invite_declined | invite_expired |
  // error).
  home_shared_slack_card_viewed: { source: "client" },
  home_shared_slack_provision_clicked: { source: "client" },
  home_shared_slack_invite_opened: { source: "client" },
  home_shared_slack_retry_clicked: { source: "client" },
  home_shared_slack_channel_opened: { source: "client" },

  // --- Canonical project-scoped URLs (`/p/<projectId>/...`) ---
  // Every prop here is LOW CARDINALITY on purpose: a project id would make
  // these unusable as aggregates and would put customer identifiers on a
  // navigation event. Ids never ride these — only what happened.
  //
  // `project_route_legacy_normalized`  props: source (unscoped | query),
  //   resolved (true | false). One old link rewritten onto its canonical path.
  //   Its volume is what says whether legacy compatibility can be retired.
  // `project_route_resolved`           props: outcome (ready), duration_bucket
  //   (instant | fast | slow) — how long a scoped URL took to become the
  //   active project.
  // `project_route_inaccessible`       props: reason (malformed | not-a-member
  //   | timed-out). Never says whether the project exists.
  // `project_route_recovered`          props: cause (late-ready). A route that
  //   had already looked inaccessible later resolved without navigation.
  // `project_route_stale_return_recovered` props: outcome (switched |
  //   no-fallback). A post-sign-in scoped path named a lost membership.
  // `project_route_scope_mismatch`     props: guard (redirect-loop |
  //   repeated-switch). Redirect-loop protection tripped.
  // `app_signin_return_restored`       props: outcome (restored | absent |
  //   superseded).
  project_route_legacy_normalized: { source: "client" },
  project_route_resolved: { source: "client" },
  project_route_inaccessible: { source: "client" },
  project_route_recovered: { source: "client" },
  project_route_stale_return_recovered: { source: "client" },
  project_route_scope_mismatch: { source: "client" },
  app_signin_return_restored: { source: "client" },
  // A signed-in tab's WorkOS session was rejected on refresh (usually the
  // max session length running out); the user is sent back to sign in.
  workos_session_expired: { source: "client" },
  // `browser_pane_session_summary`   props: engine, transport, tier, fps,
  //   kbps, rtt, input_to_paint_p50/p95, frames, dropped. ONE event per pane,
  //   on unmount — a per-frame event would be tens of thousands of captures an
  //   hour, and the question ("did the viewport work move the numbers?") is
  //   answered by the session, not the frame.
  browser_pane_session_summary: { source: "client" },
} as const satisfies Record<string, { source: "client" | "server" }>;

export type AnalyticsEventName = keyof typeof ANALYTICS_EVENTS;

type EventNamesBySource<S extends "client" | "server"> = {
  [K in AnalyticsEventName]: (typeof ANALYTICS_EVENTS)[K]["source"] extends S
    ? K
    : never;
}[AnalyticsEventName];

/**
 * Event names whose authoritative source is the browser. The client `track()`
 * wrapper accepts only these, so server-authoritative twins (e.g.
 * `send_message_server`) can't be emitted from the client and corrupt the
 * client/server block-rate ratio.
 */
export type ClientAnalyticsEventName = EventNamesBySource<"client">;

/** Event names whose authoritative source is the server. */
export type ServerAnalyticsEventName = EventNamesBySource<"server">;
