import {
  isOperationAvailable,
  type FeatureAvailability,
} from "../../platform/features.js";

// Released on other surfaces, but only part of local Evals in preview.
const PREVIEW_TOOLS = [
  "list_personas",
  "get_persona",
  "create_persona",
  "update_persona",
  "list_goals",
  "get_goal",
  "create_goal",
  "update_goal",
] as const;
const previewTools: ReadonlySet<string> = new Set(PREVIEW_TOOLS);

/**
 * The tools `mcpjam mcp --evals` serves: every eval tool the hosted MCP server
 * lists, plus the read tools an agent needs to fill one in. Named rather than
 * matched by pattern, because operations carry no domain; a hosted test fails
 * when a new tool with "eval" in its name is in neither this list nor
 * `NOT_EVAL_TOOL_NAMES`.
 *
 * Gated betas are listed too; `localEvalToolNames` drops the ones the
 * caller's organization doesn't have.
 */
export const EVAL_TOOL_NAMES = [
  // Suites and cases.
  "list_eval_suites",
  "get_eval_suite",
  "create_eval_suite",
  "update_eval_suite",
  "delete_eval_suite",
  "list_eval_suite_revisions",
  "set_eval_suite_environments",
  "list_eval_suite_runs",
  "list_eval_suite_stage_analytics",
  "list_eval_cases",
  "get_eval_case",
  "create_eval_case",
  "create_eval_cases",
  "update_eval_case",
  "delete_eval_case",
  "generate_eval_cases",
  "import_eval_cases",
  "propose_eval_case",
  "propose_eval_cases",
  // Runs and their results.
  "run_eval_suite",
  "run_eval_case",
  "get_eval_run",
  "get_eval_run_disclosure",
  "get_eval_run_stage_analytics",
  "get_eval_run_gate",
  "get_eval_run_route_facts",
  "get_eval_run_server_facts",
  "compare_eval_run",
  "get_eval_gate_waiver",
  "list_eval_run_iterations",
  "get_eval_iteration_trace",
  "list_eval_journeys",
  "get_eval_journey_revision",
  "save_eval_journey",
  "get_eval_journey_pin",
  "estimate_eval_journey",
  "run_eval_journey",
  "adopt_eval_journey",
  "get_eval_iteration_origin",
  "get_eval_run_steps",
  "cancel_eval_run",
  "backtest_eval_run",
  "backtest_eval_run_judge",
  "request_eval_run_judge",
  "build_eval_run_findings",
  "request_eval_run_insights",
  "cancel_eval_run_insights",
  // Failed tool calls of a run, grouped by cause; reads eval runs too.
  "get_tool_errors",
  // Held on the hosted server while in beta.
  "list_eval_github_repos",
  "connect_eval_github_repo",
  "list_eval_check_repos",
  "connect_eval_check_repo",
  "propose_eval_description_rewrite",
  "start_eval_description_experiment",
  "get_eval_description_experiment",
  "set_eval_suite_schedule",
  // The names a suite or a run needs: a project, a server, a model, a client
  // and an environment.
  "list_projects",
  "list_project_servers",
  "list_models",
  "list_clients",
  "list_project_environments",
  ...PREVIEW_TOOLS,
] as const;

export type EvalToolName = (typeof EVAL_TOOL_NAMES)[number];

/** Tools with "eval" in their name that belong to another flow. */
export const NOT_EVAL_TOOL_NAMES: ReadonlySet<string> = new Set([
  // A directory submission's evals, part of the directory review flow.
  "get_directory_submission_evals",
  "set_directory_submission_evals",
  // Hosted Preview workflows are not part of local MCP.
  "get_eval_persona_accounts",
  "set_eval_persona_account",
  "get_eval_coverage",
  "explore_eval_goals",
  "review_eval_goals",
  "decide_eval_goal",
  "plan_eval_benchmark",
  "run_eval_benchmark",
  "pin_eval_benchmark_journey",
  "propose_finding_evaluator",
]);

/**
 * The eval tools local MCP lists: the group, minus the betas `features` leaves
 * off. No report means released tools only.
 */
export function localEvalToolNames(
  features: FeatureAvailability = {}
): EvalToolName[] {
  const preview =
    Object.hasOwn(features, "evals-preview") &&
    features["evals-preview"] === true;
  return EVAL_TOOL_NAMES.filter(
    (name) =>
      (preview || !previewTools.has(name)) &&
      isOperationAvailable(name, features)
  );
}
