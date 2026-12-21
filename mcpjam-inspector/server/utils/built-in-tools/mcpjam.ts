/**
 * MCPJam workspace built-in tools — the in-product surface of the shared
 * platform operation catalog (`@mcpjam/sdk/platform`).
 *
 * Each tool IS a `PlatformOperation`, adapted per the catalog's design
 * ("defined once and adapted per surface"): name, description, input schema,
 * and execute come from the operation — identical to the MCP worker's tools
 * — so the tool names the in-app chat advertises are the operation names,
 * unchanged. They are wired straight into the mcpjam-agent route: there is no
 * backend `builtInTools` table, and the host-config built-in catalog
 * (mcpjam-backend `convex/lib/builtInTools.ts`) deliberately does not list
 * them. The operations call the platform's own
 * `/api/v1`; in-app the injected `PlatformApiClient` self-dispatches into
 * this server's Hono app (see routes/web/mcpjam-platform-client.ts), so no
 * forked handler logic and no network hop.
 *
 * The one per-surface adaptation is ambient project scoping: every operation
 * takes an optional `project` selector that defaults to "most recently
 * updated" for external callers with no context. In a chat there IS ambient
 * context, so an omitted `project` defaults to the chat's project instead —
 * an input default, not a schema fork. An explicit `project` still works
 * (the agent may roam; authority is the caller's bearer either way), which
 * is why this is a default rather than a clamp.
 *
 * Approval policy has three floors, all decided on the server (MJ-008):
 *
 *   - ALWAYS asks: every operation that changes state — any operation whose
 *     own `readOnly` flag is not `true`. Read off the operation rather than
 *     listed here, so an operation added to the catalog arrives asking.
 *   - Follows the workspace approval setting: the reads that open a
 *     connection to a saved MCP server (`CONNECTION_OPENING_IDS`). The setting
 *     is resolved on the server from the saved client or project
 *     configuration, is on when nothing is saved, and can be raised but never
 *     lowered by the request (see `built-in-tool-policy.ts`).
 *   - Never asks: pure platform reads like `list_project_servers`.
 *
 * A tool that would ask is offered only where the server can verify the
 * answer (`tool-approval-token.ts`). Anywhere else it is left out of the
 * toolset, never offered as something that cannot run.
 *
 * `execute` returns `{ error: string }` instead of throwing so the model can
 * relay problems conversationally instead of breaking the turn. Results are
 * capped before they reach model context (`MODEL_OUTPUT_CAP`).
 */
import { tool, type ToolSet } from "ai";
import { needsApprovalFor, type ApprovalFloor } from "@/shared/tool-approval";
import {
  isToolApprovalSigningAvailable,
  markServerVerifiedApproval,
  requiresServerVerifiedApproval,
} from "../tool-approval-token.js";
import {
  describePlatformRefusal,
  platformRefusalHint,
  type PlatformRefusal,
  callServerToolOperation,
  connectProjectServerOperation,
  diagnoseServerOperation,
  getProjectServerConnectionStatusOperation,
  cancelProjectServerConnectionOperation,
  cancelEvalRunOperation,
  backtestEvalRunOperation,
  backtestEvalRunJudgeOperation,
  requestEvalRunJudgeOperation,
  listEvalGithubReposOperation,
  listEvalCheckReposOperation,
  getStudyOperation,
  getEvalIterationTraceOperation,
  getEvalRunDisclosureOperation,
  compareEvalRunOperation,
  waiveEvalGateOperation,
  getEvalGateWaiverOperation,
  revokeEvalGateWaiverOperation,
  getEvalRunOperation,
  getEvalRunStageAnalyticsOperation,
  getEvalRunGateOperation,
  getEvalRunRouteFactsOperation,
  getEvalRunServerFactsOperation,
  getEvalDescriptionExperimentOperation,
  proposeEvalDescriptionRewriteOperation,
  startEvalDescriptionExperimentOperation,
  listEvalSuiteStageAnalyticsOperation,
  getEvalRunStepsOperation,
  getServerPromptOperation,
  listStudiesOperation,
  listChatSessionsOperation,
  searchSessionsOperation,
  listEvalRunIterationsOperation,
  listEvalSuiteRunsOperation,
  listEvalSuiteRevisionsOperation,
  listEvalSuitesOperation,
  listProjectsOperation,
  createProjectServerOperation,
  getProjectServerOperation,
  updateProjectServerOperation,
  deleteProjectServerOperation,
  listProjectServersOperation,
  listServerPromptsOperation,
  listServerResourcesOperation,
  listServerToolsOperation,
  listServerRevisionsOperation,
  getServerRevisionOperation,
  diffServerRevisionsOperation,
  readServerResourceOperation,
  listServerSkillsOperation,
  getServerSkillOperation,
  readServerSkillFileOperation,
  startClaudeReadinessRunOperation,
  startOpenAIReadinessRunOperation,
  startMuseReadinessRunOperation,
  getReadinessRunOperation,
  listReadinessRunsOperation,
  cancelReadinessRunOperation,
  resumeReadinessRunOperation,
  getReadinessReportOperation,
  listDirectoryFlowsOperation,
  getDirectoryFlowOperation,
  createDirectorySubmissionOperation,
  listDirectorySubmissionsOperation,
  getDirectorySubmissionOperation,
  updateDirectorySubmissionOperation,
  startDirectorySubmissionRunOperation,
  getDirectorySubmissionResultsOperation,
  createReviewerAttemptOperation,
  listReviewerAttemptsOperation,
  getReviewerAttemptOperation,
  resumeReviewerAttemptOperation,
  cancelReviewerAttemptOperation,
  getDirectorySubmissionHandoffOperation,
  listDirectorySubmissionFindingsOperation,
  getDirectorySubmissionFindingOperation,
  exportDirectorySubmissionOperation,
  getPublishingPackOperation,
  generatePublishingPackOperation,
  updatePublishingPackOperation,
  verifyPublishingPackVideoOperation,
  savePublishingPackRevisionOperation,
  listPublishingPackRevisionsOperation,
  comparePublishingPackOperation,
  downloadPublishingPackOperation,
  listDirectorySubmissionEventsOperation,
  recordDirectorySubmissionStatusOperation,
  recordDirectorySubmissionSnapshotOperation,
  importDirectoryFindingOperation,
  draftDirectorySubmissionTestPlanOperation,
  getDirectorySubmissionTestPlanOperation,
  getDirectorySubmissionToolTestsOperation,
  saveDirectorySubmissionTestPlanOperation,
  exportDirectorySubmissionTestCasesOperation,
  getDirectorySubmissionEvalsOperation,
  importDirectorySubmissionTestCasesOperation,
  setDirectorySubmissionEvalsOperation,
  startConformanceRunOperation,
  getConformanceRunOperation,
  listConformanceRunsOperation,
  getConformanceReportOperation,
  getConformanceCheckOperation,
  runEvalCaseOperation,
  runEvalSuiteOperation,
  getCapabilitiesOperation,
  listPersonasOperation,
  getPersonaOperation,
  createPersonaOperation,
  updatePersonaOperation,
  listSecretsOperation,
  getSecretOperation,
  listGoalsOperation,
  getGoalOperation,
  createGoalOperation,
  updateGoalOperation,
  listGoalRunsOperation,
  getGoalRunOperation,
  listGoalRunSessionsOperation,
  getSwarmRunOperation,
  listSwarmRunSessionsOperation,
  planSwarmRunOperation,
  listSwarmsOperation,
  getSwarmOperation,
  createSwarmOperation,
  updateSwarmOperation,
  getSwarmOverviewOperation,
  getGoalRunScorecardOperation,
  listSwarmFindingsOperation,
  dismissSwarmFindingOperation,
  undismissSwarmFindingOperation,
  getSwarmRunInsightsOperation,
  getStudyMetricsOperation,
  getStudyUsageOperation,
  listStudyFindingsOperation,
  getStudySignalsOperation,
  getStudyInsightsOperation,
  dismissStudyFindingOperation,
  undismissStudyFindingOperation,
  searchRegistryDirectoryOperation,
  getRegistryDirectoryServerOperation,
  listRegistryDirectorySourcesOperation,
  listRegistryServersOperation,
  listRegistryConnectionsOperation,
  installRegistryDirectoryServerOperation,
  installRegistryServerOperation,
  uninstallRegistryServerOperation,
  createReportOperation,
  getReportOperation,
  listReportsOperation,
  continueReportOperation,
  exportReportOperation,
  type PlatformApiClient,
  type PlatformOperation,
} from "@mcpjam/sdk/platform";

// The workspace toolset, in advertise order. Mirrors PLATFORM_CATALOG_OPERATIONS
// in mcp/src/tools/platformTools.ts — both surfaces pull from the same SDK
// operations. showServersOperation is intentionally omitted (MCP Apps widget only).
const WORKSPACE_OPERATIONS: ReadonlyArray<PlatformOperation<any, unknown>> = [
  listProjectsOperation,
  listProjectServersOperation,
  createProjectServerOperation,
  getProjectServerOperation,
  updateProjectServerOperation,
  deleteProjectServerOperation,
  // Connecting a server from in-app chat produces a private link the user
  // opens in the same browser they are already signed into.
  connectProjectServerOperation,
  getProjectServerConnectionStatusOperation,
  cancelProjectServerConnectionOperation,
  diagnoseServerOperation,
  listServerToolsOperation,
  // Stored history: reads MCPJam's records and opens no connection.
  listServerRevisionsOperation,
  getServerRevisionOperation,
  diffServerRevisionsOperation,
  callServerToolOperation,
  listServerPromptsOperation,
  getServerPromptOperation,
  listServerResourcesOperation,
  readServerResourceOperation,
  listServerSkillsOperation,
  getServerSkillOperation,
  readServerSkillFileOperation,
  startClaudeReadinessRunOperation,
  startOpenAIReadinessRunOperation,
  startMuseReadinessRunOperation,
  getReadinessRunOperation,
  listReadinessRunsOperation,
  cancelReadinessRunOperation,
  resumeReadinessRunOperation,
  getReadinessReportOperation,
  // Directory submissions, like the readiness runs above; the delete is excluded.
  listDirectoryFlowsOperation,
  getDirectoryFlowOperation,
  createDirectorySubmissionOperation,
  listDirectorySubmissionsOperation,
  getDirectorySubmissionOperation,
  updateDirectorySubmissionOperation,
  startDirectorySubmissionRunOperation,
  getDirectorySubmissionResultsOperation,
  createReviewerAttemptOperation,
  listReviewerAttemptsOperation,
  getReviewerAttemptOperation,
  resumeReviewerAttemptOperation,
  cancelReviewerAttemptOperation,
  // Picking one up from its id, and recording what happened in the
  // directory. The records change state, so each asks first.
  getDirectorySubmissionHandoffOperation,
  listDirectorySubmissionFindingsOperation,
  getDirectorySubmissionFindingOperation,
  exportDirectorySubmissionOperation,
  getPublishingPackOperation,
  generatePublishingPackOperation,
  updatePublishingPackOperation,
  verifyPublishingPackVideoOperation,
  savePublishingPackRevisionOperation,
  listPublishingPackRevisionsOperation,
  comparePublishingPackOperation,
  downloadPublishingPackOperation,
  listDirectorySubmissionEventsOperation,
  recordDirectorySubmissionStatusOperation,
  recordDirectorySubmissionSnapshotOperation,
  importDirectoryFindingOperation,
  getDirectorySubmissionTestPlanOperation,
  draftDirectorySubmissionTestPlanOperation,
  saveDirectorySubmissionTestPlanOperation,
  getDirectorySubmissionToolTestsOperation,
  getDirectorySubmissionEvalsOperation,
  setDirectorySubmissionEvalsOperation,
  importDirectorySubmissionTestCasesOperation,
  exportDirectorySubmissionTestCasesOperation,
  startConformanceRunOperation,
  getConformanceRunOperation,
  listConformanceRunsOperation,
  getConformanceReportOperation,
  getConformanceCheckOperation,
  listEvalSuitesOperation,
  listEvalSuiteRunsOperation,
  // The suite's settings HISTORY. In-product because it answers the first
  // question after an unexplained change in results — who edited this suite,
  // and when — and because its `revisionNumber` is what turns an
  // `update_eval_suite` into a compare-and-set rather than a last-write-wins.
  listEvalSuiteRevisionsOperation,
  // Read-only, checked BEFORE a launch decision — placed ahead of the two run
  // operations it exists to inform. `run_eval_suite` already fetches and
  // returns its own disclosure on the receipt, so this is for when a caller
  // needs the answer before committing to launch, not after.
  getEvalRunDisclosureOperation,
  runEvalCaseOperation,
  runEvalSuiteOperation,
  getEvalRunOperation,
  // The measured description beside the decision: how much of the run was
  // measured at all, per stage. Reads, so they ride with the run read.
  getEvalRunStageAnalyticsOperation,
  getEvalRunGateOperation,
  getEvalRunRouteFactsOperation,
  getEvalRunServerFactsOperation,
  getEvalDescriptionExperimentOperation,
  proposeEvalDescriptionRewriteOperation,
  startEvalDescriptionExperimentOperation,
  listEvalSuiteStageAnalyticsOperation,
  compareEvalRunOperation,
  waiveEvalGateOperation,
  getEvalGateWaiverOperation,
  revokeEvalGateWaiverOperation,
  listEvalRunIterationsOperation,
  getEvalIterationTraceOperation,
  getEvalRunStepsOperation,
  cancelEvalRunOperation,
  backtestEvalRunOperation,
  backtestEvalRunJudgeOperation,
  requestEvalRunJudgeOperation,
  listEvalGithubReposOperation,
  listEvalCheckReposOperation,
  listStudiesOperation,
  listChatSessionsOperation,
  // Advertised with its reach NARROWED rather than excluded: see
  // `WORKSPACE_INPUT_CLAMPS` — scenario (visitor) sessions stay unsearchable
  // here, matching the line the user-testing exclusions below already draw.
  searchSessionsOperation,

  // ── Swarms ──────────────────────────────────────────────────────────────
  //
  // READS and REVERSIBLE AUTHORING. The line this surface draws is not the
  // beta flag and not read-vs-write — it is whether the app has a screen that
  // shows you what you are about to do. Creating a persona in chat is fine:
  // you can see it, edit it, delete it. Launching a run from chat is not, and
  // the Swarms tab is the reason — it puts the journey, its targets and its
  // session count in front of you before anything spends, and a chat tool
  // would start all of it from an id with none of that context.
  //
  // `get_capabilities` leads because the same static-catalog problem applies
  // here: this toolset is compiled in, so it cannot tell the model that this
  // organization is not in the beta.
  getCapabilitiesOperation,
  listPersonasOperation,
  getPersonaOperation,
  createPersonaOperation,
  updatePersonaOperation,

  // ── Project secrets: the METADATA READS only ────────────────────────────
  //
  // This list has no drift test — it is hand-maintained — so the omission is
  // stated rather than left to be noticed. `list_secrets` and `get_secret` are
  // here because a workspace chat needs to answer "does this project already
  // have a STRIPE_API_KEY, and is it brokered?"; both return metadata and are
  // structurally incapable of returning a value.
  //
  // The three WRITES are deliberately absent. `create_secret` and
  // `update_secret` carry the plaintext as an ARGUMENT, so it would transit
  // model context and be written into this chat's transcript before anything
  // could approve it; `delete_secret` hard-revokes a credential and belongs on
  // a surface where the person meant it. All three stay on REST, the SDK and
  // the CLI.
  listSecretsOperation,
  getSecretOperation,

  listGoalsOperation,
  getGoalOperation,
  createGoalOperation,
  updateGoalOperation,
  listGoalRunsOperation,
  getGoalRunOperation,
  listGoalRunSessionsOperation,
  getSwarmRunOperation,
  listSwarmRunSessionsOperation,
  planSwarmRunOperation,
  listSwarmsOperation,
  getSwarmOperation,
  createSwarmOperation,
  updateSwarmOperation,
  getSwarmOverviewOperation,
  getGoalRunScorecardOperation,
  listSwarmFindingsOperation,
  dismissSwarmFindingOperation,
  undismissSwarmFindingOperation,
  getSwarmRunInsightsOperation,

  // ── User testing ────────────────────────────────────────────────────────
  //
  // The AGGREGATE reads and the judgement calls over them. Session listings
  // and transcripts are excluded: they are real people's conversations with
  // your product, and a chat tool that can page through them turns an
  // assistant turn into a transcript reader. Same line `list_chat_sessions`
  // already draws. The exposure controls are excluded for the reason the tab
  // exists — the share link and access mode are shown inline there.
  getStudyMetricsOperation,
  getStudyUsageOperation,
  listStudyFindingsOperation,
  getStudySignalsOperation,
  getStudyInsightsOperation,
  dismissStudyFindingOperation,
  undismissStudyFindingOperation,
  searchRegistryDirectoryOperation,
  getRegistryDirectoryServerOperation,
  listRegistryDirectorySourcesOperation,
  listRegistryServersOperation,
  listRegistryConnectionsOperation,
  installRegistryDirectoryServerOperation,
  installRegistryServerOperation,
  uninstallRegistryServerOperation,
  // Evaluation reports (beta). Starting one and answering its checkpoints
  // change state, so chat asks before each; the reads never ask.
  createReportOperation,
  getReportOperation,
  listReportsOperation,
  continueReportOperation,
  exportReportOperation,
];

/**
 * Explicit policy for operations intentionally kept off the in-app chat toolset.
 *
 * WRITTEN OUT, not derived. A map computed as "everything the toolset lacks"
 * makes the partition exact by construction — it can never fail, and every
 * operation added to the SDK arrives here silently pre-excused. Naming each one
 * means advertising it in chat requires deleting a line.
 *
 * Enforced by `__tests__/mcpjam-built-in-tools.test.ts`, not by a module-load
 * throw: a drifted list should fail the build, not refuse to boot the server.
 */
export const EXCLUDED_FROM_WORKSPACE: Readonly<Record<string, string>> = {
  request_benchmark_approval:
    "Only the hosted workflow sends an exact plan to a member for approval.",
  get_benchmark_approval:
    "Member decisions are resumed by request ID through hosted Preview.",
  get_eval_coverage: "Goal evidence is available through hosted Preview.",
  explore_eval_goals: "Goal discovery is available through hosted Preview.",
  review_eval_goals: "Goal discovery is available through hosted Preview.",
  decide_eval_goal: "Goal discovery is available through hosted Preview.",
  plan_eval_benchmark:
    "The complete Benchmark disclosure belongs to the hosted Preview planning flow.",
  run_eval_benchmark:
    "Spending requires a reviewed Benchmark plan and its dedicated allowance.",
  pin_eval_benchmark_journey:
    "Only the explicit Preview authoring flow should change a saved Journey pin.",
  search_review_evidence:
    "Session evidence belongs in the project-scoped hosted Review flow.",
  propose_review_evidence:
    "Finding proposals require the hosted Review workflow and member handoff.",
  get_review_status:
    "Resume the exact finding in hosted Review, not from the general tool catalog.",
  get_approval_status:
    "Allowance reads are scoped to a reviewed plan in hosted Preview.",
  get_experiment_decision:
    "The exact round decision is part of hosted Experiment recovery.",
  propose_finding_evaluator:
    "The draft needs the accepted finding reference from hosted Review.",
  get_finding_resolution:
    "Checking linked evaluator evidence belongs to hosted Review.",
  start_experiment:
    "Versioned experiments use the dedicated hosted control and candidate workflow.",
  submit_experiment_round:
    "Round spending requires explicit authorization and matching versioned targets.",
  get_eval_persona_accounts:
    "Test account choices are limited to authorized Evals Preview launchers on hosted surfaces.",
  set_eval_persona_account:
    "Changing test account mappings requires a confirmed selection in Evals Preview.",
  list_eval_journeys:
    "Evals Preview and its gated agent APIs own saved Journey discovery within a selected project.",
  get_eval_journey_revision:
    "Evals Preview and its gated agent APIs show the frozen persona, goal and grading settings of a selected revision.",
  save_eval_journey:
    "Evals Preview owns scripted authoring, and its gated agent APIs save against an explicit Journey head revision.",
  get_eval_journey_pin:
    "Evals Preview and its gated agent APIs show which exact Journey revision a Benchmark case uses.",
  estimate_eval_journey: "Use the dedicated Preview Journey tools for estimates and confirmed launches.",
  run_eval_journey: "Use the dedicated Preview Journey tools for estimates and confirmed launches.",
  adopt_eval_journey:
    "Evals Preview and its gated agent APIs require the current case revision and previous pin before replacing a Benchmark case pin.",
  get_eval_iteration_origin:
    "The Evals preview limits source session lookup to the iteration view and agent APIs.",
  get_chat_turn_approvals:
    "Only the project API credential that started a durable turn can read its approvals.",
  create_reviewer_handoff:
    "The requester opens the sign-in link from the Readiness page. A chat tool would put that single-use link in the conversation.",
  // A person in the app reports through the Send feedback form, which shows
  // them where the text goes. A model-authored post to the MCPJam team from
  // inside someone's chat is a different act, and this surface declines it.
  send_feedback:
    "in-app users get the Send feedback form; model-authored posts to the team are declined here",
  connect_eval_github_repo:
    "Reaches OUTSIDE MCPJam and changes a shared repository for everyone who opens a pull request against it — with fail_closed it can block their merges. The suite settings sheet has this at the point of intent, next to the repository picker and the policy explainer, which is the context the decision needs. Available on the API, the CLI and the gated agent surfaces, where it goes through an approval proposal.",
  connect_eval_check_repo:
    "The pre-rename spelling of connect_eval_github_repo, excluded for the same reason and by the same line.",
  launch_goal_run:
    "Launching spends model credits across a whole fan-out. The Swarms tab puts the journey, its targets and its session count in front of you first; a chat tool would start all of it from an id.",
  cancel_goal_run:
    "The Swarms tab has a Stop control with the run in front of you; a chat tool would cancel by id with none of that context.",
  launch_swarm_run:
    "Launching spends model credits on every goal of a swarm run. The swarm run page's Run again starts it with the run in front of you; a chat tool would start every goal from an id.",
  stop_swarm_run:
    "The swarm run page's Stop control shows the run being stopped; a chat tool would stop every goal run by id with none of that context.",
  resume_swarm_run:
    "Resuming spends model credits on the goals a stopped launch did not start; a chat tool would start them from an id with none of the run in view.",
  request_swarm_run_judge:
    "Grading again spends model credits on every session without a verdict; a chat tool would start those grades from an id with none of the run in view.",
  // Swarms authoring writes that REMOVE or SPEND. The reversible half of
  // authoring (create/update persona, journey, swarm) is advertised above —
  // you can see the result in the tab and undo it. These cannot be undone by
  // looking at them.
  delete_persona:
    "Takes a persona off the roster; the Swarms tab shows what still references it before you do.",
  delete_directory_submission:
    "Deletes a submission and every answer in it, and nothing restores them. A chat tool would delete by id with none of those answers in view; the API and CLI delete the one you name.",
  // PROJECT SECRET WRITES. The first two are excluded for a reason unrelated to
  // reversibility: the plaintext credential is an ARGUMENT, so it would transit
  // model context and be written into this chat's transcript before anything
  // could approve it. An approval that fires after the value is already logged
  // is not an approval, so no gate fixes this — only keeping them off the chat
  // surface does. `delete_secret` is the ordinary destructive case: the
  // Secrets section names the environments that stop working before you revoke.
  create_secret:
    "The plaintext value is an argument, so it would reach model context and this chat's transcript before anything could approve it. Create secrets in project settings, or through the API/CLI where you choose where the value comes from.",
  update_secret:
    "Same as create_secret: a rotation carries the new plaintext as an argument, with the same exposure before any approval.",
  delete_secret:
    "Revokes a credential permanently; the Secrets section names the environments that stop delivering it before you do.",
  settle_held_send:
    "Settlement is an audited project admin decision after verifying the chat, not a workspace chat action.",
  list_held_connectors:
    "Admin recovery requires checking the external chat. Use the paired list and settle commands in the CLI, MCP, SDK or REST.",
  // SERVER ACCOUNTS. The server's Authorization tab already lists them with
  // their controls; the upload carries a token as an argument, like
  // `create_secret` above.
  list_server_accounts:
    "The server's Authorization tab lists its accounts with each one's state and controls, which an id list in chat leaves out. Available on REST, the SDK, the CLI and MCP.",
  get_server_account:
    "Paired with the list above; the Authorization tab shows the same account next to its controls.",
  upload_server_account_tokens:
    "The access token is an argument, so it would reach model context and this chat's transcript before anything could approve it. Upload through the API, SDK or CLI, where you choose where the token comes from.",
  update_server_account:
    "Choosing the default decides which account runs with no saved account choice sign in as; the Authorization tab shows every account before you choose.",
  delete_server_account:
    "Deletes an account and asks its issuer to revoke the token; the Authorization tab shows which account is the default before you do.",
  // TRACE DESTINATIONS. All ten, and the reason is one sentence with two
  // halves. The two credential writes carry vendor headers as ARGUMENTS, with
  // exactly the exposure `create_secret` above describes. The other eight are
  // organization observability wiring, whose consequences land in a THIRD
  // PARTY'S system and cannot be retracted from there — the Observability
  // section in organization settings shows the endpoint, what it subscribes
  // to, whether content is redacted and how delivery is going, which is the
  // context every one of these decisions needs.
  create_trace_destination:
    "The vendor credentials are arguments, so they would reach model context and this chat's transcript before anything could approve them. Create destinations in organization settings, or through the API/CLI where you choose where the values come from.",
  update_trace_destination:
    "Same as create_trace_destination: rotating a credential carries it as an argument, with the same exposure before any approval.",
  delete_trace_destination:
    "Discards a live export and its stored credentials. The Observability section shows what is still streaming before you remove it — and says what a delete cannot do, which is retract the traces already delivered.",
  pause_trace_destination:
    "Nothing is queued while a destination is paused, so pausing creates a gap rather than a backlog. The section says so next to the button.",
  resume_trace_destination:
    "Restarts an export a human stopped, usually because something was wrong. The section shows the pause reason and the remediation next to Resume; a chat tool would resume by id with neither.",
  test_trace_destination:
    "Sends to a third party's intake on the organization's credentials, and the outcome lands on the destination rather than in the reply. The section shows the result inline, where the destination it belongs to is on screen.",
  backfill_trace_destination:
    "Can queue a month of history at a vendor that bills on ingest. The section offers exactly the window a pause dropped, which is the sizing a chat tool cannot do.",
  list_trace_destinations:
    "Organization observability configuration, which the Observability section shows in full — including delivery health, which is what someone asking is usually after. Available on the API and CLI.",
  get_trace_destination:
    "Same as list_trace_destinations: the section is the better view of it. Available on the API and CLI.",
  list_trace_destination_backfills:
    "Backfill history is operational detail an admin reads while diagnosing an export. Available on the API and CLI.",
  archive_goal:
    "Takes a journey off the roster. The tab shows its run history first, which is the thing you are deciding about.",
  archive_swarm:
    "Takes a container off the roster; the tab shows the goals authored under it.",
  generate_personas:
    "Runs a model on the organization's account. The create flow in the Swarms tab is where generation belongs — it shows the drafts and lets you pick, where a chat tool would spend and hand back prose.",
  generate_goals:
    "Same as generate_personas: spends, and the drafts want the picker the tab already has.",
  request_swarm_run_insights:
    "Counts against the organization's shared daily insight quota. The Swarms tab has the button, next to the swarm run it applies to.",
  cancel_swarm_run_insights:
    "Paired with the request above; offering the cancel without the request is an odd half-surface.",
  request_eval_run_insights:
    "Counts against the organization's shared daily insight quota. The run page has the Analyze button, next to the run it applies to.",
  cancel_eval_run_insights:
    "Paired with the request above; offering the cancel without the request is an odd half-surface.",
  build_eval_run_findings:
    "The first half of the run page's Analyze button, which builds findings and then requests the analysis in one click.",
  // Launches a browser and executes the caller's tool. The Apps tab renders
  // the same widget interactively, with the console and network panes beside
  // it — a chat tool would hand back a verdict with none of that context.
  render_server_widget:
    "The Apps tab renders the widget interactively, with the console and network evidence beside it. Available on REST/CLI/MCP.",
  // Agent Playground. `send_chat_message` runs an assistant turn, and this
  // toolset IS an assistant turn — offering it here lets a chat turn spawn
  // chat turns, which is recursive spend with no natural floor. The two reads
  // follow it out rather than being split off: their only use in chat is to
  // read back a session this toolset cannot create, and the Sessions tab
  // already renders both the transcript and the trace with the context around
  // them.
  drive_chat_session_browser:
    "The Browser pane already controls this conversation; external session driving is available on REST/CLI/remote MCP only.",
  observe_chat_session_browser:
    "Use the conversation browser tools in app. External session evidence is available on REST/CLI/remote MCP only.",
  send_chat_message:
    "An assistant turn that starts assistant turns — recursive spend with no floor. Available on REST/CLI/MCP, where the caller is not already inside a turn.",
  get_chat_session:
    "Reads back a session this toolset cannot create; the Sessions tab renders the transcript with its context.",
  get_chat_session_trace:
    "Paired with the read above; the Sessions tab renders the same spans in the trace viewer.",
  // Session exports follow the transcript reads out, for the same privacy
  // reason, and a ready export's bearer links would sit in this chat.
  request_session_export:
    "Exports whole conversations, and this toolset already keeps transcript reads out for privacy. A ready export's bearer download links would also sit in this chat's transcript. Available on REST/SDK/CLI/MCP.",
  get_session_export:
    "Paired with the request above: its answer carries bearer links to whole transcripts, which would sit in this chat's transcript.",
  get_tool_errors:
    "Quotes arguments and errors from session transcripts, which this toolset keeps out for privacy, and one read takes up to 20 seconds. Available on REST/SDK/CLI/MCP.",
  // Export destinations: bucket credentials and control of where an
  // organization's transcripts land do not belong in a chat.
  create_export_destination:
    "The bucket credentials are arguments, so they would reach model context and this chat's transcript before anything could approve them. Available on REST/SDK/CLI.",
  update_export_destination:
    "Same as create_export_destination: replacing credentials carries them as arguments, and switching a destination decides where exports can go.",
  delete_export_destination:
    "Removes an organization's bucket configuration and its stored credentials, an admin's decision.",
  test_export_destination:
    "Writes into the organization's own bucket on its credentials; bucket control is an admin task.",
  list_export_destinations:
    "Organization bucket configuration is an admin surface, not a chat concern. Available on REST/SDK/CLI.",
  get_export_destination:
    "Paired with the list above: bucket configuration for an admin.",
  summarize_recorded_app_actions:
    "Reads evidence from goal-run sessions outside this chat. Available through the SDK, CLI and platform MCP.",
  propose_eval_case:
    "Reads another session's stored transcript and decisions. Use Save as test case in the chat; also available through the SDK, CLI and platform MCP.",
  propose_eval_cases:
    "Reads other sessions' stored transcripts and decisions. Available through the SDK, CLI and platform MCP.",
  // Scenarios (user testing).
  publish_study:
    "The User Testing tab owns publishing, with the share link and access mode shown inline — a chat tool would hand back a link with none of that context.",
  unpublish_study:
    "Takes a live scenario down; the UI confirms it, since guest sessions die with it.",
  // User testing: sessions and transcripts. PRIVACY, not risk — real visitors'
  // conversations, and a chat surface that can page them is a transcript
  // reader wearing an assistant's clothes. Mirrors `list_chat_sessions`.
  list_study_sessions:
    "Visitor conversations; the User Testing tab is where you read them, with the consent context around them.",
  get_study_session:
    "A real person's conversation with your product. Available on REST/CLI/MCP where the caller asked for it explicitly.",
  get_study:
    "Its actionable-findings envelope quotes visitors verbatim — feedback comments and transcript fragments as evidence — so it falls under the same privacy rule as the session reads above, not the aggregate rule that admits metrics and findings. The User Testing tab renders the same findings with the consent context around them. This is a BEHAVIOR CHANGE from the deprecated get_scenario, which was advertised here because it carried settings and no visitor content; one read now carries both, and the stricter half decides. `list_studies` still is.",
  // Exposure controls. Each of these decides who can reach a live scenario or
  // what it may spend; the tab shows the link, the mode and the current caps
  // next to the control, which a chat tool cannot.
  update_study:
    "Changing a scenario's access mode belongs next to the share link the tab already shows.",
  set_study_guest_execution:
    "The spend dial for anonymous visitors; the tab shows the current caps and what they have already used.",
  rotate_study_link:
    "Immediate and irreversible — everyone holding the old link loses access. The UI confirms it.",
  rotate_share_link:
    "Immediate and irreversible — everyone holding the old unified share URL loses the ability to redeem it. The UI confirms it.",
  get_share_settings:
    "Share settings belong next to the Share dialog, which already shows the link, mode, and members.",
  set_share_mode:
    "Changing who can open a shared resource belongs next to the share link the UI already shows.",
  upsert_study_member:
    "Granting someone access to a live scenario is a decision about who may talk to your servers.",
  remove_study_member:
    "Paired with the invite above; the member list is the tab's own surface.",
  rebind_study:
    "Changes what visitors are talking to, under a link they already hold.",
  request_study_insights:
    "Spends against the organization's shared daily insights budget. The tab has the button, next to the window it applies to.",
  cancel_study_insights:
    "Paired with the request above. The wave pair is excluded on the same rule — offering a cancel for a request this surface cannot make is a half-surface, and the tab owns both halves.",

  // Identity and catalogs the surrounding UI already owns. Chat runs inside a
  // chosen project; re-offering the pickers as tools invites the model to
  // wander out of the surface the person is looking at.
  get_me: "The chat surface already knows who is signed in.",
  list_models: "Model choice is the chat UI's own control, not a tool call.",
  list_organizations:
    "Chat runs inside an organization the app shell already names in its switcher; listing the others would only invite the model to reference a scope this window is not in.",

  // Project and org lifecycle. The UI has dedicated flows with confirmations,
  // and these reshape what the rest of the app is showing.
  create_project:
    "Project creation has a dedicated UI flow with its own guardrails.",
  update_project: "Project settings live in the settings surface.",
  delete_project:
    "Irreversible and cascades; the UI requires an explicit confirmation.",

  // Eval AUTHORING. Chat can read evals and run them; composing suites and
  // cases is the Evaluate tab's own editor, which shows validation inline.
  create_eval_suite: "Suite authoring belongs to the Evaluate editor.",
  get_eval_suite: "Covered by list_eval_suites plus the Evaluate tab itself.",
  update_eval_suite: "Suite authoring belongs to the Evaluate editor.",
  delete_eval_suite: "Irreversible delete; the Evaluate tab confirms it.",
  set_eval_suite_schedule:
    "A recurring spend commitment, set deliberately in the UI.",
  set_eval_suite_environments:
    "Attachment changes silently redirect every later run.",
  list_eval_cases: "Case-level browsing is the Evaluate tab's job.",
  get_eval_case: "Case-level browsing is the Evaluate tab's job.",
  create_eval_case: "Case authoring belongs to the Evaluate editor.",
  create_eval_cases: "Case authoring belongs to the Evaluate editor.",
  update_eval_case: "Case authoring belongs to the Evaluate editor.",
  delete_eval_case: "Irreversible delete; the Evaluate tab confirms it.",
  generate_eval_cases:
    "Spends model quota; the Evaluate tab offers it explicitly.",
  import_eval_cases:
    "Spends model quota, like generation; Import is the in-app way in.",

  // Host and environment administration: re-wires the execution surface.
  // Clients stay OUT of the in-app toolset, and this is the one surface where
  // that did not change. The Clients tab and the WebMCP `ui_*_client` tools own
  // this surface: the person is already looking at the editor, with undo, a
  // diff and the whole config in front of them. A chat tool that edits the
  // client the chat itself is running on would be a worse version of the thing
  // on screen. The MCP catalog and the agent registry are different — there is
  // no editor there to defer to.
  list_clients: "Client administration has its own tab.",
  get_client: "Client administration has its own tab.",
  create_client: "Client creation re-wires the execution surface.",
  update_client:
    "Client config changes affect every later run, and the Clients tab (plus the WebMCP client tools) is the surface that owns them in-app.",
  delete_client:
    "Irreversible and rotates every client config that referenced it.",
  set_client_servers:
    "Re-wiring a client's server set is an administrative action.",
  duplicate_client: "Client administration has its own tab.",
  list_project_environments: "Environments have their own tab.",
  get_project_environment_capabilities:
    "A deployment-compatibility probe, not a user-facing action: it answers whether this platform accepts a model override, which every write path already asks on the caller's behalf.",
  get_project_environment: "Environments have their own tab.",
  resolve_project_environment: "Resolution detail with no chat-facing use.",
  create_project_environment: "Environment authoring has its own editor.",
  ensure_adhoc_environment:
    "Environment authoring has its own editor, and the composer is where a workspace user assembles a stack. The RUN path already carries it: run_eval_suite takes a `compose` object and ensures the environment itself.",
  name_environment:
    "Promoting a composed environment into the project's permanent list is an editor action, and the composer offers it in place.",
  update_project_environment: "Environment authoring has its own editor.",
  archive_project_environment: "Environment lifecycle has its own controls.",
  restore_project_environment: "Environment lifecycle has its own controls.",
  list_project_plugins: "Plugin inventory lives in the Plugins surface.",
  get_plugin_version: "Plugin version detail lives in the Plugins surface.",

  // Sandbox images and computers: minutes-long builds and billable compute.
  list_sandbox_images:
    "Image lifecycle is an operator surface (CLI / Computer tab).",
  get_sandbox_image:
    "Image lifecycle is an operator surface (CLI / Computer tab).",
  create_sandbox_image:
    "Image lifecycle is an operator surface (CLI / Computer tab).",
  update_sandbox_image:
    "Image lifecycle is an operator surface (CLI / Computer tab).",
  validate_sandbox_image_blueprint:
    "Image lifecycle is an operator surface (CLI / Computer tab).",
  build_sandbox_image:
    "Runs for minutes and bills compute; it cannot complete in a chat turn.",
  list_sandbox_image_builds:
    "Image lifecycle is an operator surface (CLI / Computer tab).",
  promote_sandbox_image: "Promotion changes what every later run executes on.",
  use_sandbox_image: "Binding an image to a project is an operator decision.",
  delete_sandbox_image: "Irreversible; image lifecycle is an operator task.",
  reset_computer: "Destroys live sandbox state the person may still be using.",

  // Long-running or connection-opening work a chat turn cannot own.
  check_host_compatibility:
    "Scans a whole catalog; it cannot finish inside a turn.",
  create_tunnel: "Opens a long-lived local process the turn cannot close.",
  close_tunnel: "Tunnel lifecycle belongs to whoever opened it.",
  validate_server:
    "Opens a live connection; diagnose_server covers the chat need.",
  export_server: "Emits a full server config including its auth shape.",
  show_servers:
    "The widget-bearing variant for MCP Apps hosts, not in-app chat.",

  // Cloud Skills, the read half. Advertised on the agent catalog
  // (`mcp/src/tools/platformTools.ts`) because an agent driving eval runs
  // cannot pin a skill it cannot name. In-app chat is the surface where that
  // argument does NOT hold: the person is already looking at /skills, which
  // lists the same rows with the pinnability and the body beside them.
  list_project_skills:
    "Skill IDs are load-bearing on the agent catalog, not in in-app chat: the /skills surface lists the same rows with each one's pinnability inline, which is the half of the answer an id alone leaves out. Available on REST/CLI/MCP.",
  get_project_skill:
    "Paired with the list above; /skills renders the SKILL.md body next to the aggregateHash that says which version it is, and the body is mutable so that pairing is the point.",

  open_mock_run:
    "Starts a test run of a mock and returns its URL for a test harness. Runs belong to the harness that opens and closes them, not to a chat turn.",
  reset_mock_run:
    "Discards a run's records so a harness can start over. The harness that holds the run calls it; a chat turn does not own one.",
  close_mock_run:
    "Ends a test run and releases its records. Run lifecycle belongs to whoever opened the run.",
  list_mock_sign_ins:
    "Lists who signed in to a mock and from which client, for an agent testing a client's sign-in. A climb's page shows the same list in the app.",
  expire_mock_sign_in:
    "Expires a sign-in's access token so an agent can check its client refreshes. A chat turn tests no client.",
  end_mock_sign_in:
    "Ends a sign-in so its client must sign in again on the consent page. An agent testing a client does this; a chat turn tests no client.",

  patch_mock_server:
    "Changes one path of a mock and saves a version. It is an agent-surface edit that reports binding errors by path; chat has no place to show them.",
  refresh_mock_server:
    "Re-reads the real server and proposes changes to a mock. It dials the real server and returns a change list, which an agent surface reviews before saving.",

  // Mock servers: authoring and the forwarding policy belong to the API, CLI and
  // MCP agent surfaces, which hold the tier and the flag. Chat gets no mock tool.
  create_mock_server:
    "Authors a saved server that answers for a real one. The API, CLI and MCP agent surfaces carry it behind the backend's tier and flag check; chat would add a second door onto the same write.",
  update_mock_server:
    "Saves a new version of a mock from a full definition. Authoring goes through the agent surfaces, where a failed save reports the exact paths that were refused.",
  get_mock_server:
    "Reads a mock in bounded pages: a summary, then names and entries a page at a time, because a mock can hold hundreds of tools. Agents page through it on the API, CLI and MCP; a chat turn would spend its context on the pages.",
  get_mock_forwarding_policy:
    "The forwarding policy is read with the set call below on the agent surfaces; chat does not offer the pair.",
  set_mock_forwarding_policy:
    "Decides whether every mock in a workspace may call its real server, so who can reach those servers. It is gated on the agent catalog behind a person's approval, which chat does not have for this call.",

  // Review and climbs: the app has its own screens, and a coding agent drives them through the API, CLI and MCP.
  get_review_queue: "The Review tab shows the queue with the session beside it; agents read it on the API, CLI and MCP.",
  list_session_notes: "The Review tab lists notes next to their sessions; agents read them on the API, CLI and MCP.",
  add_session_note: "Notes are written in the Review tab; an agent's notes arrive as suggestions through the API, CLI and MCP.",
  update_session_note: "Notes are edited in the Review tab; an agent edits its own notes through the API, CLI and MCP.",
  remove_session_note: "Notes are removed in the Review tab; an agent removes its own notes through the API, CLI and MCP.",
  propose_findings: "Findings are proposed in the Review tab or by a coding agent; a member decides on them in the app.",
  list_review_findings: "The Review tab lists findings and the project's accepted ones; agents read them on the API, CLI and MCP.",
  start_climb: "A climb is started from the Climbs page; agents start one on the API, CLI and MCP.",
  get_climb: "The Climbs page shows a climb and its rounds; agents read it on the API, CLI and MCP.",
  get_climb_changes: "The Climbs page shows what each round changed and the changes to make in the server; agents read them on the API, CLI and MCP.",
  list_climbs: "The Climbs page lists climbs; agents read them on the API, CLI and MCP.",
  submit_climb_round: "A round starts a paid eval run on a mock; a coding agent submits it on the API, CLI and MCP, behind an approval.",
  stop_climb: "A climb is stopped from the Climbs page; agents stop one on the API, CLI and MCP.",
};

const OPERATIONS_BY_ID = new Map(
  WORKSPACE_OPERATIONS.map((operation) => [operation.name, operation]),
);

export const MCPJAM_TOOL_IDS: ReadonlyArray<string> = WORKSPACE_OPERATIONS.map(
  (operation) => operation.name,
);

export function isMcpjamToolId(id: string): boolean {
  return OPERATIONS_BY_ID.has(id);
}

/** A workspace operation that only reads platform state. */
export function isReadOnlyMcpjamToolId(id: string): boolean {
  return OPERATIONS_BY_ID.get(id)?.readOnly === true;
}

// Reads that open an ephemeral connection to a user's saved MCP server. They
// change nothing, but they dial a server, so they follow the workspace approval
// setting instead of running unasked like the pure platform reads (project,
// eval, scenario). `call_server_tool` is listed for what it does, and changes
// state as well, so it always asks.
const CONNECTION_OPENING_IDS = new Set([
  diagnoseServerOperation.name,
  listServerToolsOperation.name,
  callServerToolOperation.name,
  listServerPromptsOperation.name,
  getServerPromptOperation.name,
  listServerResourcesOperation.name,
  readServerResourceOperation.name,
  // Skills over MCP opens the same ephemeral connection as the primitives
  // above, so it follows the same setting for the same reason.
  listServerSkillsOperation.name,
  getServerSkillOperation.name,
  readServerSkillFileOperation.name,
]);

/**
 * Operations that pause for the user's approval whatever the approval setting
 * says (MJ-008): every advertised operation that changes state, read off the
 * operation's own `readOnly` flag — the same flag the agent-op catalog reads
 * to decide which of its operations are writes. Creating, updating, cancelling
 * and dismissing all land here, as do the operations that spend or start a
 * run. A missing flag counts as a write.
 */
export const ALWAYS_APPROVAL_TOOL_IDS: ReadonlySet<string> = new Set(
  WORKSPACE_OPERATIONS.filter((operation) => operation.readOnly !== true).map(
    (operation) => operation.name,
  ),
);

/** The approval floor a workspace operation is built with. */
export function workspaceApprovalFloor(id: string): ApprovalFloor {
  if (ALWAYS_APPROVAL_TOOL_IDS.has(id)) return "always";
  return CONNECTION_OPENING_IDS.has(id) ? "setting" : "never";
}

/**
 * Whether a workspace operation pauses for approval, given the turn's
 * server-resolved workspace approval setting.
 */
export function workspaceToolNeedsApproval(
  id: string,
  workspaceToolApproval: boolean,
): boolean {
  return needsApprovalFor(
    workspaceApprovalFloor(id),
    workspaceToolApproval === true,
  );
}

/**
 * Whether a workspace operation can be offered at all. One that pauses is
 * offered only where the server can verify the answer; without an approval
 * signing key it is left out of the toolset rather than advertised as
 * something that cannot run.
 */
export function isWorkspaceToolOfferable(
  id: string,
  workspaceToolApproval: boolean,
): boolean {
  return (
    !workspaceToolNeedsApproval(id, workspaceToolApproval) ||
    isToolApprovalSigningAvailable()
  );
}

/**
 * Drop the workspace tools that pause for approval from a toolset, for an
 * engine that cannot resume a server-executed approval (the local-runtime org
 * path refuses a whole turn that advertises one). Everything else survives.
 */
export function withoutServerVerifiedApprovalTools(tools: ToolSet): {
  tools: ToolSet;
  removed: string[];
} {
  const removed: string[] = [];
  const kept: ToolSet = {};
  for (const [name, entry] of Object.entries(tools)) {
    if (requiresServerVerifiedApproval(entry)) {
      removed.push(name);
      continue;
    }
    kept[name] = entry;
  }
  return removed.length > 0 ? { tools: kept, removed } : { tools, removed };
}

/**
 * Why a workspace tool that would pause is not offered on a deployment that
 * cannot sign approvals. Operator-facing: logged and reported as a suppressed
 * tool, never shown to the model as a tool it could call.
 */
export const WORKSPACE_APPROVAL_UNAVAILABLE_REASON =
  "not offered: it pauses for approval, and this deployment has no signing key for tool approvals (INSPECTOR_SERVICE_TOKEN is not set), so the approval could not be verified.";

// Surface note appended to each operation's description: in-app, an omitted
// `project` means the chat's project, not the catalog's "most recently
// updated" default for context-free callers.
const AMBIENT_PROJECT_NOTE =
  " When no project is given, the current chat's project is used.";

/**
 * Per-operation input NARROWING for the in-app chat surface.
 *
 * The exclusion list above is all-or-nothing: an operation is advertised in
 * chat or it is not. Some belong here with a smaller reach instead — the whole
 * operation is not the problem, one argument value is. This is the seam for
 * that, and it stays deliberately small: a clamp is a claim that the operation
 * is safe once narrowed, which is a stronger claim than excluding it outright.
 *
 * `transform` returns either the narrowed input or `{ error }`. The two are
 * different answers on purpose. Silently dropping a caller's explicit argument
 * would answer a question they did not ask — the same failure the API's
 * unknown-`sourceType` 400 exists to prevent — so an explicitly forbidden
 * value REFUSES, while an absent one gets a default.
 *
 * `descriptionNote` is appended after `AMBIENT_PROJECT_NOTE` so the model reads
 * the narrowing rather than discovering it by being refused.
 *
 * Enforced by `__tests__/mcpjam-built-in-tools.test.ts`: every key here must be
 * an operation this surface actually advertises, or the clamp is dead code
 * guarding nothing.
 */
type WorkspaceInputClamp = {
  descriptionNote: string;
  transform: (
    input: Record<string, unknown>,
  ) => Record<string, unknown> | { error: string };
};

/** The sourceTypes in-app chat may search. `scenario` is the omission. */
const WORKSPACE_SEARCHABLE_SOURCE_TYPES = ["direct", "eval", "swarm"] as const;

export const WORKSPACE_INPUT_CLAMPS: Readonly<
  Record<string, WorkspaceInputClamp>
> = {
  /**
   * Keep user-testing (`scenario`) transcripts out of in-app chat search.
   *
   * Those are real visitors' conversations with the product, and this surface
   * already draws that line for the listings (`list_study_sessions` and
   * `get_study_session` are both in `EXCLUDED_FROM_WORKSPACE` for
   * visitor privacy). Search would walk straight around it: one query would
   * return visitor titles and transcript previews in a chat turn — MORE of
   * those conversations than the excluded listings expose, not less.
   *
   * The rest of `search_sessions` is genuinely useful in chat ("which session
   * hit that error?"), so the operation is advertised with its reach narrowed
   * rather than removed.
   */
  search_sessions: {
    descriptionNote:
      " In this chat, user-testing (scenario) sessions are not searchable — those are real visitors' conversations. Searches direct, eval, and swarm sessions.",
    transform: (input) => {
      const requested = input.sourceTypes;
      if (
        Array.isArray(requested) &&
        requested.some((value) => value === "scenario")
      ) {
        return {
          error:
            "User-testing (scenario) sessions cannot be searched from chat — those are real visitors' conversations. Search direct, eval, or swarm sessions instead, or use the User Testing tab.",
        };
      }
      // Injected when ABSENT and when EMPTY. `[]` is the dangerous spelling:
      // the zod schema's `.min(1)` rejects it, but `execute()` can be called
      // raw with no schema in the way, and an empty array serializes to no
      // filter at all — which would widen the search to every source,
      // scenario included. Treating `[]` exactly like omission closes that.
      if (!Array.isArray(requested) || requested.length === 0) {
        return {
          ...input,
          sourceTypes: [...WORKSPACE_SEARCHABLE_SOURCE_TYPES],
        };
      }
      return input;
    },
  },
};

export interface McpjamToolOptions {
  /**
   * Platform API client bound to the caller's bearer. In the web chat this
   * self-dispatches into the server's own /api/v1 (no network hop).
   */
  client: PlatformApiClient;
  /** The chat's ambient project — the default when `project` is omitted. */
  projectId: string;
  /**
   * The turn's workspace approval setting, resolved on the server (MJ-008) —
   * see `resolveTurnBuiltInToolIds`. The connection-opening reads follow it;
   * writes always ask and pure reads never do.
   */
  requireToolApproval?: boolean;
}

// Cap on serialized result size before it reaches model context. Doctor
// reports and resource contents are unbounded upstream; a tool list with
// large schemas can be too.
const MODEL_OUTPUT_CAP = 24_000;

/**
 * Pass small results through untouched; large ones degrade to a truncated
 * JSON preview the model can still read names out of (same philosophy as
 * bash's stdout cap — never fail the turn over size).
 */
export function capForModel(value: unknown): unknown {
  let json: string;
  try {
    json = JSON.stringify(value) ?? "null";
  } catch {
    return { error: "Result could not be serialized." };
  }
  if (json.length <= MODEL_OUTPUT_CAP) return value;
  return {
    truncated: true,
    preview: `${json.slice(0, MODEL_OUTPUT_CAP)}…[truncated ${
      json.length - MODEL_OUTPUT_CAP
    } chars]`,
  };
}

/** Map a thrown error to the `{ error }` envelope, preferring its message. */
export function toToolError(
  error: unknown,
  fallback: string,
): { error: string; refusal?: PlatformRefusal } {
  const message =
    error instanceof Error && error.message.trim() ? error.message : "";
  // A usage-limit refusal says when to come back and whether credits would
  // help, so the model waits instead of retrying or suggesting a top-up.
  const refusal = describePlatformRefusal(error);
  if (refusal) {
    return {
      error: `${message || fallback} ${platformRefusalHint(refusal)}`,
      refusal,
    };
  }
  return { error: message || fallback };
}

/**
 * Build one workspace tool from its catalog operation. Returns `null` for an
 * id outside the workspace set, and for a tool that would pause for approval
 * on a deployment that cannot verify the answer (see
 * {@link isWorkspaceToolOfferable}) — the registry skips both.
 */
export function buildMcpjamTool(
  id: string,
  opts: McpjamToolOptions,
): ToolSet[string] | null {
  const operation = OPERATIONS_BY_ID.get(id);
  if (!operation) return null;

  // Floors (see `workspaceApprovalFloor`): writes always ask;
  // connection-opening reads follow the workspace approval setting; reads of
  // the user's own workspace never ask.
  const needsApproval = workspaceToolNeedsApproval(
    id,
    opts.requireToolApproval === true,
  );
  // FAILS CLOSED by not existing: a tool that pauses, on a deployment that
  // cannot sign approvals, is neither advertised nor run.
  if (!isWorkspaceToolOfferable(id, opts.requireToolApproval === true)) {
    return null;
  }

  const clamp = WORKSPACE_INPUT_CLAMPS[id];

  const built = tool({
    description: `${operation.description}${AMBIENT_PROJECT_NOTE}${
      clamp?.descriptionNote ?? ""
    }`,
    inputSchema: operation.inputSchema,
    needsApproval,
    execute: async (input: Record<string, unknown>, { abortSignal }) => {
      if (abortSignal?.aborted) {
        return { error: `${operation.title} was cancelled.` };
      }
      // Ambient default, not a clamp: an explicit `project` (name or id)
      // wins; only an omitted/blank one resolves to the chat's project.
      // Trimmed here for raw callers — schema-validated input arrives
      // pre-trimmed via zod's .trim().
      const trimmedProject =
        typeof input.project === "string" ? input.project.trim() : "";
      const project = trimmedProject || opts.projectId;

      // AFTER the project default, so a clamp always sees the input the
      // operation will actually run with.
      let clamped: Record<string, unknown> = { ...input, project };
      if (clamp) {
        const result = clamp.transform(clamped);
        // A refusal is a typed result, not a throw: the model should read why
        // it was narrowed and pick another argument, which a thrown error
        // would render as a tool failure instead.
        if ("error" in result && typeof result.error === "string") {
          return { error: result.error };
        }
        clamped = result as Record<string, unknown>;
      }

      try {
        const result = await operation.execute(clamped, {
          client: opts.client,
          signal: abortSignal,
        });
        return capForModel(result);
      } catch (error) {
        if (abortSignal?.aborted) {
          return { error: `${operation.title} was cancelled.` };
        }
        return toToolError(error, `${operation.title} failed.`);
      }
    },
  });
  // Every workspace tool that pauses needs an approval the server issued for
  // exactly this call; an engine that cannot resume one withholds the tool.
  return needsApproval ? markServerVerifiedApproval(built) : built;
}
