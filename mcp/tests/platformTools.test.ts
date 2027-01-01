import { checkProperty } from "@mcpjam/testing/property";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ALL_OPERATIONS,
  PLATFORM_FEATURE_KEYS,
  featureAvailabilityFromReport,
  compareEvalRunOperation,
  expandComposeModelChoices,
  generateGoalsOperation,
  getEvalCoverageOperation,
  getPluginVersionOperation,
  listProjectPluginsOperation,
  listProjectServersOperation,
  listProjectsOperation,
  listStudiesOperation,
  proposeEvalCasesOperation,
  getEvalRunOperation,
  runEvalSuiteOperation,
  showServersOperation,
} from "@mcpjam/sdk/platform";
import {
  compactModelCatalogForModel,
  MODEL_TEXT_CAP,
  toolSuccess,
} from "@mcpjam/sdk/internal/mcp-surface";
import {
  EXCLUDED_FROM_CATALOG,
  PLATFORM_CATALOG_OPERATIONS,
  PLATFORM_TOOL_WIDGET_VIEWS,
  platformWidgetUi,
  registerPlatformCatalogTools,
  runPlatformOperation,
} from "../src/tools/platformTools.js";
import {
  registerShowServersTool,
  SHOW_SERVERS_RESOURCE_URI,
} from "../src/tools/showServers.js";
import {
  PLATFORM_WIDGETS_ENABLED,
  PLATFORM_WIDGET_RESOURCE_URIS,
} from "../src/shared/platform-widgets.js";
import type { PlatformToolContext } from "../src/server.js";
import type { GuestMintFailure } from "../src/guestMint.js";
import type { SessionToolRegistrar } from "../src/tools/sessionToolRegistrar.js";

type ToolResult = {
  isError?: boolean;
  content: Array<{ text: string }>;
  structuredContent?: Record<string, unknown>;
};

type CapturedRegistration = {
  name: string;
  config: {
    title?: string;
    description?: string;
    inputSchema?: unknown;
    annotations?: {
      readOnlyHint?: boolean;
      destructiveHint?: boolean;
      idempotentHint?: boolean;
      openWorldHint?: boolean;
    };
  };
  callback: (input: unknown) => Promise<unknown>;
  ui?: {
    resourceUri: string;
    html: string;
    callback?: (input: unknown) => Promise<unknown>;
  };
};

function fakeRegistrar(): {
  registrar: SessionToolRegistrar;
  registrations: CapturedRegistration[];
} {
  const registrations: CapturedRegistration[] = [];
  const registrar = {
    registerTool(
      name: string,
      config: CapturedRegistration["config"],
      callback: CapturedRegistration["callback"],
      ui?: CapturedRegistration["ui"],
    ) {
      registrations.push({ name, config, callback, ui });
      return {} as never;
    },
  } as unknown as SessionToolRegistrar;
  return { registrar, registrations };
}

/**
 * The JSON half of a tool's text content.
 *
 * The text block leads with one `Label: https://…` line per permalink and then
 * the payload, separated by a blank line — deliberately not parseable as a
 * whole. The text channel is what a MODEL reads (and hosts vary in whether
 * they render `structuredContent` at all, which is why the links are there
 * too); `structuredContent` is the machine channel, and every consumer that
 * wants an object should read that.
 */
function jsonBodyOf(result: ToolResult): Record<string, unknown> {
  const text = (result.content?.[0] as { text: string }).text;
  const separator = text.indexOf("\n\n{");
  return JSON.parse(separator === -1 ? text : text.slice(separator + 2));
}

const EVERY_FEATURE_ON = featureAvailabilityFromReport({
  enabled: [...PLATFORM_FEATURE_KEYS],
  organizations: [{ organizationId: "org", enabled: [...PLATFORM_FEATURE_KEYS] }],
});

function fakeToolContext(
  overrides: {
    bearerToken?: string;
    bearerFailure?: GuestMintFailure;
    platformApiUrl?: string;
    appOrigin?: string;
    callerUserAgent?: string;
    isGuestSession?: boolean;
    features?: Record<string, boolean>;
  } = {},
): PlatformToolContext {
  return {
    // runPlatformOperation resolves the bearer via getBearerToken() (async, so
    // anonymous requests can mint lazily). The stub just returns the override.
    getBearerToken: async () =>
      overrides.bearerToken
        ? { ok: true, token: overrides.bearerToken }
        : {
            ok: false,
            failure: overrides.bearerFailure ?? { reason: "not_configured" },
          },
    runtimeEnv: {
      PLATFORM_API_URL:
        overrides.platformApiUrl ?? "https://staging.example.com/api/v1",
      MCPJAM_APP_ORIGIN: overrides.appOrigin ?? "https://staging.example.com",
    },
    ...(overrides.callerUserAgent
      ? { callerUserAgent: overrides.callerUserAgent }
      : {}),
    ...(overrides.isGuestSession !== undefined
      ? { isGuestSession: overrides.isGuestSession }
      : {}),
    // Every feature on, so registration tests see the whole catalog.
    features: overrides.features ?? EVERY_FEATURE_ON,
  };
}

const WIDGET_TOOLS: Record<string, keyof typeof PLATFORM_WIDGET_RESOURCE_URIS> =
  {
    list_eval_suites: "eval_suites",
    list_eval_suite_runs: "eval_suite_runs",
    get_eval_run: "eval_run",
    list_eval_run_iterations: "eval_run_iterations",
    list_studies: "scenarios",
    get_study: "scenario",
  };

const PLAIN_TOOLS = [
  "get_me",
  "list_models",
  "list_organizations",
  "list_projects",
  "create_project",
  "update_project",
  "list_project_servers",
  "create_project_server",
  "get_project_server",
  "update_project_server",
  "delete_project_server",
  // Server live operations are agent-oriented payloads with no widget view.
  "connect_project_server",
  "get_project_server_connection_status",
  "cancel_project_server_connection",
  "diagnose_server",
  "list_server_tools",
  "list_server_revisions",
  "get_server_revision",
  "diff_server_revisions",
  "create_mock_server",
  "update_mock_server",
  "get_mock_server",
  "patch_mock_server",
  "refresh_mock_server",
  "get_mock_forwarding_policy",
  "set_mock_forwarding_policy",
  "get_eval_coverage",
  "explore_eval_goals",
  "review_eval_goals",
  "decide_eval_goal",
  "plan_eval_benchmark",
  "run_eval_benchmark",
  "pin_eval_benchmark_journey",
  "search_review_evidence",
  "propose_review_evidence",
  "get_review_status",
  "get_approval_status",
  "request_benchmark_approval",
  "get_benchmark_approval",
  "get_experiment_decision",
  "propose_finding_evaluator",
  "get_finding_resolution",
  "start_experiment",
  "submit_experiment_round",
  "get_review_queue",
  "list_session_notes",
  "add_session_note",
  "update_session_note",
  "remove_session_note",
  "propose_findings",
  "list_review_findings",
  "start_climb",
  "get_climb",
  "get_climb_changes",
  "list_climbs",
  "submit_climb_round",
  "stop_climb",
  "create_report",
  "get_report",
  "list_reports",
  "continue_report",
  "export_report",
  // Server accounts: metadata reads and the delete, no widget view.
  "list_server_accounts",
  "get_server_account",
  "list_held_connectors",
  "delete_server_account",
  "call_server_tool",
  // The render verdict is structured evidence (tree, console errors, blocked
  // requests). A widget PANEL here would be a second, drifting copy of the
  // Apps tab.
  "render_server_widget",
  "list_server_prompts",
  "get_server_prompt",
  "list_server_resources",
  "read_server_resource",
  // Skills over MCP: a catalog, a verified skill body, and a verified file.
  // All three can answer with a refusal naming the integrity check that
  // failed, which is structured evidence to read rather than a card to render.
  "list_server_skills",
  "get_server_skill",
  "read_server_skill_file",
  // Host-compat check: agent-oriented per-host verdict payload, no widget view.
  "check_host_compatibility",
  // Directory readiness: receipts and run rows are agent-oriented payloads,
  // and a report is a document to read rather than a card to render.
  "start_claude_readiness_run",
  "start_openai_readiness_run",
  "start_muse_readiness_run",
  "get_readiness_run",
  "list_readiness_runs",
  "cancel_readiness_run",
  "resume_readiness_run",
  "get_readiness_report",
  // Directory submissions: a form, answers and results by step are
  // agent-oriented payloads; the Readiness page is their visual form.
  "list_directory_flows",
  "get_directory_flow",
  "create_directory_submission",
  "list_directory_submissions",
  "get_directory_submission",
  "update_directory_submission",
  "delete_directory_submission",
  "start_directory_submission_run",
  "get_directory_submission_results",
  // Drafts, checksums, revision diffs and export receipts have a dedicated Inspector workspace.
  "get_publishing_pack",
  "generate_publishing_pack",
  "update_publishing_pack",
  "verify_publishing_pack_video",
  "save_publishing_pack_revision",
  "list_publishing_pack_revisions",
  "compare_publishing_pack",
  "download_publishing_pack",
  // A submission's reviewer sign-in attempts: state and stages, read by agents.
  "create_reviewer_attempt",
  "list_reviewer_attempts",
  "get_reviewer_attempt",
  "resume_reviewer_attempt",
  "cancel_reviewer_attempt",
  "get_directory_submission_handoff",
  "list_directory_submission_findings",
  "get_directory_submission_finding",
  "export_directory_submission",
  "list_directory_submission_events",
  "record_directory_submission_status",
  "record_directory_submission_snapshot",
  "import_directory_finding",
  // A submission's test plan and what its calls showed, read by agents.
  "get_directory_submission_test_plan",
  "draft_directory_submission_test_plan",
  "save_directory_submission_test_plan",
  "get_directory_submission_tool_tests",
  // The eval suite holding a submission's test cases.
  "get_directory_submission_evals",
  "set_directory_submission_evals",
  "import_directory_submission_test_cases",
  "export_directory_submission_test_cases",
  "autofill_conformance_inputs",
  "start_conformance_run",
  "get_conformance_run",
  "list_conformance_runs",
  "get_conformance_report",
  "get_conformance_check",
  "run_eval_case",
  "run_eval_suite",
  "create_eval_suite",
  // Eval suite/case editing: agent-oriented payloads, no widget view.
  "get_eval_suite",
  "get_eval_run_disclosure",
  "update_eval_suite",
  "list_eval_suite_revisions",
  "delete_eval_suite",
  "set_eval_suite_schedule",
  "list_eval_cases",
  "get_eval_case",
  "create_eval_case",
  "create_eval_cases",
  "update_eval_case",
  "delete_eval_case",
  "generate_eval_cases",
  "import_eval_cases",
  // Stage analytics: a measured description with slice arrays and exclusion
  // tallies. The app renders it as a funnel; a tool result is the numbers.
  "get_eval_run_stage_analytics",
  "get_eval_run_gate",
  "get_eval_run_route_facts",
  // Server facts: what the run was taken against — a snapshot description, no
  // widget view, so it belongs with the plain tools.
  "get_eval_run_server_facts",
  "list_eval_suite_stage_analytics",
  "set_eval_suite_environments",
  // Project environments: agent-oriented payloads, no widget view.
  "list_project_environments",
  "get_project_environment",
  "resolve_project_environment",
  "ensure_adhoc_environment",
  // Sandbox image reads: the picker behind a suite's computer image.
  "list_sandbox_images",
  "get_sandbox_image",
  // Agent Plugins reads: agent-oriented payloads, no widget view.
  "list_project_plugins",
  "get_plugin_version",
  "list_project_skills",
  "get_project_skill",
  "get_eval_iteration_trace",
  "get_eval_persona_accounts",
  "set_eval_persona_account",
  "list_eval_journeys",
  "get_eval_journey_revision",
  "save_eval_journey",
  "get_eval_journey_pin",
  "adopt_eval_journey",
  "estimate_eval_journey",
  "run_eval_journey",
  "get_eval_iteration_origin",
  "compare_eval_run",
  // The gate-waiver read: an agent-oriented payload, no widget view.
  "get_eval_gate_waiver",
  "get_eval_run_steps",
  "cancel_eval_run",
  "backtest_eval_run",
  "backtest_eval_run_judge",
  "request_eval_run_judge",
  // The run page's Analyze button as three tools: receipts, no widget view.
  "build_eval_run_findings",
  "request_eval_run_insights",
  "cancel_eval_run_insights",
  // The description-rewrite experiment: agent-oriented payloads (a diff and
  // two arm counts), no widget view.
  "propose_eval_description_rewrite",
  "start_eval_description_experiment",
  "get_eval_description_experiment",
  // GitHub checks: agent-oriented payloads, no widget view. Both spellings —
  // the `*_check_repo*` pair is the pre-rename one, still advertised.
  "list_eval_github_repos",
  "connect_eval_github_repo",
  "list_eval_check_repos",
  "connect_eval_check_repo",
  "list_chat_sessions",
  "search_sessions",
  // Agent Playground: the turn plus its two reads. Agent-oriented payloads —
  // a trace panel would be a second, drifting copy of the eval trace viewer.
  "send_chat_message",
  "drive_chat_session_browser",
  "observe_chat_session_browser",
  "get_chat_session",
  "get_chat_session_trace",
  // Session exports: status, counts and download links, as JSON.
  "request_session_export",
  "get_session_export",
  "summarize_recorded_app_actions",
  // Swarms + user testing. No widget views yet: these are agent-oriented
  // payloads, and a half-designed panel is worse than the structured JSON.
  "get_capabilities",
  "list_personas",
  "get_persona",
  "create_persona",
  "update_persona",
  "delete_persona",
  "list_secrets",
  "get_secret",
  "delete_secret",
  "generate_personas",
  "list_goals",
  "get_goal",
  "create_goal",
  "update_goal",
  "archive_goal",
  "generate_goals",
  "list_goal_runs",
  "get_goal_run",
  "list_goal_run_sessions",
  "launch_goal_run",
  "cancel_goal_run",
  "get_swarm_run",
  "list_swarm_run_sessions",
  "get_tool_errors",
  "plan_swarm_run",
  "launch_swarm_run",
  "stop_swarm_run",
  "resume_swarm_run",
  "request_swarm_run_judge",
  "list_swarms",
  "get_swarm",
  "create_swarm",
  "update_swarm",
  "archive_swarm",
  "get_swarms_overview",
  "get_goal_run_scorecard",
  "list_swarm_findings",
  "dismiss_swarm_finding",
  "undismiss_swarm_finding",
  "get_swarm_run_insights",
  "request_swarm_run_insights",
  "cancel_swarm_run_insights",
  "publish_study",
  "unpublish_study",
  "get_study",
  "list_study_sessions",
  "get_study_session",
  "get_study_metrics",
  "get_study_usage",
  "list_study_findings",
  "get_study_signals",
  "get_study_insights",
  "update_study",
  "request_study_insights",
  "cancel_study_insights",
  "dismiss_study_finding",
  "undismiss_study_finding",
  "set_study_guest_execution",
  "rotate_study_link",
  "upsert_study_member",
  "remove_study_member",
  "rebind_study",
  "list_clients",
  "get_client",
  "create_client",
  "update_client",
  "set_client_servers",
  "duplicate_client",
  "search_registry_directory",
  "get_registry_directory_server",
  "list_registry_directory_sources",
  "list_registry_servers",
  "list_registry_connections",
  "install_registry_directory_server",
  "install_registry_server",
  "uninstall_registry_server",
  "send_feedback",
];

function stubPlatformFetch(routes: Record<string, unknown>) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (target: unknown) => {
      const path = new URL(String(target)).pathname;
      for (const [suffix, payload] of Object.entries(routes)) {
        if (path.endsWith(suffix)) {
          return Response.json(payload);
        }
      }
      throw new Error(`Unexpected fetch: ${path}`);
    }),
  );
}

const PROJECTS_PAGE = {
  items: [
    {
      id: "project-1",
      name: "Project One",
      organizationId: "org-1",
      updatedAt: 1,
    },
  ],
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("platform tool registration", () => {
  it("partitions every SDK operation exactly once", () => {
    const exposed = new Set(
      PLATFORM_CATALOG_OPERATIONS.map((operation) => operation.name),
    );
    const excluded = new Set(Object.keys(EXCLUDED_FROM_CATALOG));
    expect(EXCLUDED_FROM_CATALOG.settle_held_send).toMatch(/check the chat/i);
    const all = new Set(ALL_OPERATIONS.map((operation) => operation.name));
    expect(exposed.size + excluded.size).toBe(all.size);
    expect([...exposed].filter((name) => excluded.has(name))).toEqual([]);
    expect(
      [...all].filter((name) => !exposed.has(name) && !excluded.has(name)),
    ).toEqual([]);
    expect([...exposed, ...excluded].filter((name) => !all.has(name))).toEqual(
      [],
    );
    for (const reason of Object.values(EXCLUDED_FROM_CATALOG)) {
      expect(reason.trim().length).toBeGreaterThanOrEqual(20);
    }
  });

  it("warns that a spend operation costs money, derived from its risk facet", () => {
    // MCP has no "this costs money" annotation, so the honest place for it is
    // the description every client renders. Derived from the operation's own
    // `risk`, never a second name list here: that list would go stale the
    // first time an operation is re-classified, silently and in the direction
    // that drops the warning.
    const { registrar, registrations } = fakeRegistrar();
    registerPlatformCatalogTools(
      registrar,
      fakeToolContext({ bearerToken: "jwt" }),
    );
    const byName = new Map(
      registrations.map((registration) => [registration.name, registration]),
    );
    for (const operation of PLATFORM_CATALOG_OPERATIONS) {
      const description = String(
        byName.get(operation.name)?.config.description,
      );
      expect(description.includes("COSTS MONEY")).toBe(
        operation.risk === "spend",
      );
    }
    // The two eval launches are the ones this exists for.
    expect(String(byName.get("run_eval_suite")?.config.description)).toContain(
      "COSTS MONEY",
    );
    expect(
      String(byName.get("list_eval_suites")?.config.description),
    ).not.toContain("COSTS MONEY");
  });

  it("registers show_servers, with its MCP Apps UI resource only while widgets are on", () => {
    const { registrar, registrations } = fakeRegistrar();

    registerShowServersTool(registrar, fakeToolContext({ bearerToken: "jwt" }));

    // The tool itself registers either way: pausing the widgets must not
    // remove a tool name hosts and agents already call.
    expect(registrations).toHaveLength(1);
    const registration = registrations[0]!;
    expect(registration.name).toBe("show_servers");
    expect(registration.config.annotations?.readOnlyHint).toBe(true);
    expect(registration.config.annotations?.title).toBe(
      registration.config.title,
    );
    if (PLATFORM_WIDGETS_ENABLED) {
      expect(registration.ui?.resourceUri).toBe(SHOW_SERVERS_RESOURCE_URI);
      expect(registration.ui?.html).toContain("<html");
    } else {
      expect(registration.ui).toBeUndefined();
    }
  });

  it("lists a beta only to a caller whose organization has it", () => {
    const listed = (features: Record<string, boolean>) => {
      const { registrar, registrations } = fakeRegistrar();
      registerPlatformCatalogTools(
        registrar,
        fakeToolContext({ bearerToken: "jwt", features }),
      );
      return registrations.map((registration) => registration.name);
    };
    const released = listed({});
    expect(released).toContain("list_projects");
    expect(released).not.toContain("create_mock_server");
    expect(released).not.toContain("list_directory_submissions");
    expect(released).not.toContain("get_eval_iteration_origin");
    const journeys = [
      "list_eval_journeys",
      "get_eval_journey_revision",
      "save_eval_journey",
      "get_eval_journey_pin",
      "adopt_eval_journey",
      "estimate_eval_journey",
      "run_eval_journey",
    ];
    for (const operation of journeys) {
      expect(released).not.toContain(operation);
      expect(listed({ "evals-preview": false })).not.toContain(operation);
      expect(listed({ "evals-preview": true })).toContain(operation);
    }
    expect(listed({ "evals-preview": true })).toContain("get_eval_iteration_origin");
    expect(listed({ "mock-servers": true })).toEqual(
      expect.arrayContaining(["create_mock_server", "close_mock_run"]),
    );
    expect(listed({ "mock-servers": true })).not.toContain(
      "list_directory_submissions",
    );
  });

  it("changes only the selected persona mapping without calling the server", async () => {
    const fetcher = vi.fn(async (target: URL, init?: RequestInit) =>
      new URL(target).pathname.endsWith("/projects")
        ? Response.json({ items: [{ id: "p1", name: "Orders", organizationId: "org" }] })
        : Response.json({ updated: init?.method === "PUT" }),
    );
    vi.stubGlobal("fetch", fetcher);
    const { registrar, registrations } = fakeRegistrar();
    registerPlatformCatalogTools(registrar, fakeToolContext({ bearerToken: "jwt" }));
    const tool = registrations.find(({ name }) => name === "set_eval_persona_account");
    const result = await tool?.callback({
      project: "Orders",
      suiteId: "suite",
      environmentId: "env",
      personaId: "persona",
      serverId: "server",
      connectionId: null,
    });
    expect(result).toMatchObject({ structuredContent: { updated: true } });
    expect(fetcher.mock.calls.map(([target]) => new URL(target).pathname)).toEqual([
      "/api/v1/projects",
      "/api/v1/projects/p1/eval-suites/suite/environments/env/personas/persona/accounts",
    ]);
    expect(fetcher.mock.calls[1][1]?.body).toBe(
      JSON.stringify({ serverId: "server", connectionId: null }),
    );
  });

  it("the hosted origin tool returns the verified source using only the origin read", async () => {
    const body = {
      origin: {
        sourceSessionId: "session-1",
        goalRunId: "goal-run-1",
        personaName: "Original persona",
        goal: "Original goal",
      },
    };
    const fetcher = vi.fn(async (target: URL) =>
      new URL(target).pathname.endsWith("/projects")
        ? Response.json({ items: [{ id: "p1", name: "Fixture" }] })
        : Response.json(body)
    );
    vi.stubGlobal("fetch", fetcher);
    const { registrar, registrations } = fakeRegistrar();
    registerPlatformCatalogTools(registrar, fakeToolContext({
      bearerToken: "jwt",
      features: { "evals-preview": true },
    }));
    const tool = registrations.find(({ name }) => name === "get_eval_iteration_origin");
    expect(tool).toBeDefined();
    const result = await tool?.callback({ project: "p1", runId: "r1", iterationId: "i1" });
    expect(result).toMatchObject({ structuredContent: body });
    expect(fetcher.mock.calls.map(([target]) => new URL(target).pathname)).toEqual([
      "/api/v1/projects",
      "/api/v1/projects/p1/eval-runs/r1/iterations/i1/origin",
    ]);
  });

  it("registers the whole operation catalog in order", () => {
    const { registrar, registrations } = fakeRegistrar();

    registerPlatformCatalogTools(
      registrar,
      fakeToolContext({ bearerToken: "jwt" }),
    );

    expect(registrations.map((registration) => registration.name)).toEqual([
      "get_me",
      "list_models",
      "list_organizations",
      "list_projects",
      "create_project",
      "update_project",
      "list_project_servers",
      "create_project_server",
      "get_project_server",
      "update_project_server",
      "delete_project_server",
      "connect_project_server",
      "get_project_server_connection_status",
      "cancel_project_server_connection",
      "diagnose_server",
      "list_server_tools",
      "list_server_revisions",
      "get_server_revision",
      "diff_server_revisions",
      "create_mock_server",
      "update_mock_server",
      "get_mock_server",
      "patch_mock_server",
      "refresh_mock_server",
      "open_mock_run",
      "reset_mock_run",
      "close_mock_run",
      "list_mock_sign_ins",
      "expire_mock_sign_in",
      "end_mock_sign_in",
      "get_mock_forwarding_policy",
      "set_mock_forwarding_policy",
      "get_eval_coverage",
      "explore_eval_goals",
      "review_eval_goals",
      "decide_eval_goal",
      "plan_eval_benchmark",
      "run_eval_benchmark",
      "pin_eval_benchmark_journey",
      "search_review_evidence",
      "propose_review_evidence",
      "get_review_status",
      "get_approval_status",
      "request_benchmark_approval",
      "get_benchmark_approval",
      "get_experiment_decision",
      "propose_finding_evaluator",
      "get_finding_resolution",
      "start_experiment",
      "submit_experiment_round",
      "get_review_queue",
      "list_session_notes",
      "add_session_note",
      "update_session_note",
      "remove_session_note",
      "propose_findings",
      "list_review_findings",
      "start_climb",
      "get_climb",
      "get_climb_changes",
      "list_climbs",
      "submit_climb_round",
      "stop_climb",
      "create_report",
      "get_report",
      "list_reports",
      "continue_report",
      "export_report",
      "list_server_accounts",
      "get_server_account",
      "list_held_connectors",
      "delete_server_account",
      "call_server_tool",
      "render_server_widget",
      "list_server_prompts",
      "get_server_prompt",
      "list_server_resources",
      "read_server_resource",
      "list_server_skills",
      "get_server_skill",
      "read_server_skill_file",
      "check_host_compatibility",
      "start_claude_readiness_run",
      "start_openai_readiness_run",
      "start_muse_readiness_run",
      "get_readiness_run",
      "list_readiness_runs",
      "cancel_readiness_run",
      "resume_readiness_run",
      "get_readiness_report",
      "list_directory_flows",
      "get_directory_flow",
      "create_directory_submission",
      "list_directory_submissions",
      "get_directory_submission",
      "update_directory_submission",
      "delete_directory_submission",
      "start_directory_submission_run",
      "get_directory_submission_results",
      "create_reviewer_attempt",
      "list_reviewer_attempts",
      "get_reviewer_attempt",
      "resume_reviewer_attempt",
      "cancel_reviewer_attempt",
      "get_directory_submission_handoff",
      "list_directory_submission_findings",
      "get_directory_submission_finding",
      "export_directory_submission",
      "get_publishing_pack",
      "generate_publishing_pack",
      "update_publishing_pack",
      "verify_publishing_pack_video",
      "save_publishing_pack_revision",
      "list_publishing_pack_revisions",
      "compare_publishing_pack",
      "download_publishing_pack",
      "list_directory_submission_events",
      "record_directory_submission_status",
      "record_directory_submission_snapshot",
      "import_directory_finding",
      "get_directory_submission_test_plan",
      "draft_directory_submission_test_plan",
      "save_directory_submission_test_plan",
      "get_directory_submission_tool_tests",
      "get_directory_submission_evals",
      "set_directory_submission_evals",
      "import_directory_submission_test_cases",
      "export_directory_submission_test_cases",
      "autofill_conformance_inputs",
      "start_conformance_run",
      "get_conformance_run",
      "list_conformance_runs",
      "get_conformance_report",
      "get_conformance_check",
      "list_eval_suites",
      "list_eval_suite_runs",
      "run_eval_case",
      "run_eval_suite",
      "create_eval_suite",
      "get_eval_suite",
      "get_eval_run_disclosure",
      "update_eval_suite",
      "list_eval_suite_revisions",
      "delete_eval_suite",
      "set_eval_suite_schedule",
      "set_eval_suite_environments",
      "list_eval_cases",
      "get_eval_case",
      "create_eval_case",
      "create_eval_cases",
      "update_eval_case",
      "delete_eval_case",
      "generate_eval_cases",
      "import_eval_cases",
      "get_eval_run",
      "get_eval_run_stage_analytics",
      "get_eval_run_gate",
      "get_eval_run_route_facts",
      "get_eval_run_server_facts",
      "list_eval_suite_stage_analytics",
      "compare_eval_run",
      "get_eval_gate_waiver",
      "list_eval_run_iterations",
      "get_eval_iteration_trace",
      "get_eval_persona_accounts",
      "set_eval_persona_account",
      "list_eval_journeys",
      "get_eval_journey_revision",
      "save_eval_journey",
      "get_eval_journey_pin",
      "adopt_eval_journey",
      "estimate_eval_journey",
      "run_eval_journey",
      "get_eval_iteration_origin",
      "get_eval_run_steps",
      "cancel_eval_run",
      "backtest_eval_run",
      "backtest_eval_run_judge",
      "request_eval_run_judge",
      "build_eval_run_findings",
      "request_eval_run_insights",
      "cancel_eval_run_insights",
      "propose_eval_description_rewrite",
      "start_eval_description_experiment",
      "get_eval_description_experiment",
      "list_eval_github_repos",
      "connect_eval_github_repo",
      "list_eval_check_repos",
      "connect_eval_check_repo",
      "list_project_environments",
      "get_project_environment",
      "resolve_project_environment",
      "ensure_adhoc_environment",
      "list_sandbox_images",
      "get_sandbox_image",
      "list_project_plugins",
      "get_plugin_version",
      "list_project_skills",
      "get_project_skill",
      "list_studies",
      "get_study",
      "list_chat_sessions",
      "search_sessions",
      "send_chat_message",
      "drive_chat_session_browser",
      "observe_chat_session_browser",
      "get_chat_session",
      "get_chat_session_trace",
      "request_session_export",
      "get_session_export",
      "list_export_destinations",
      "get_export_destination",
      "delete_export_destination",
      "test_export_destination",
      "summarize_recorded_app_actions",
      "propose_eval_case",
      "propose_eval_cases",
      "get_capabilities",
      "list_personas",
      "get_persona",
      "create_persona",
      "update_persona",
      "delete_persona",
      "list_secrets",
      "get_secret",
      "delete_secret",
      "generate_personas",
      "list_goals",
      "get_goal",
      "create_goal",
      "update_goal",
      "archive_goal",
      "generate_goals",
      "list_goal_runs",
      "get_goal_run",
      "list_goal_run_sessions",
      "launch_goal_run",
      "cancel_goal_run",
      "get_swarm_run",
      "list_swarm_run_sessions",
      "get_tool_errors",
      "plan_swarm_run",
      "launch_swarm_run",
      "stop_swarm_run",
      "resume_swarm_run",
      "request_swarm_run_judge",
      "list_swarms",
      "get_swarm",
      "create_swarm",
      "update_swarm",
      "archive_swarm",
      "get_swarms_overview",
      "get_goal_run_scorecard",
      "list_swarm_findings",
      "dismiss_swarm_finding",
      "undismiss_swarm_finding",
      "get_swarm_run_insights",
      "request_swarm_run_insights",
      "cancel_swarm_run_insights",
      "publish_study",
      "unpublish_study",
      "list_study_sessions",
      "get_study_session",
      "get_study_metrics",
      "get_study_usage",
      "list_study_findings",
      "get_study_signals",
      "get_study_insights",
      "update_study",
      "request_study_insights",
      "cancel_study_insights",
      "dismiss_study_finding",
      "undismiss_study_finding",
      "set_study_guest_execution",
      "rotate_study_link",
      "upsert_study_member",
      "remove_study_member",
      "rebind_study",
      "list_clients",
      "get_client",
      "create_client",
      "update_client",
      "set_client_servers",
      "duplicate_client",
      "search_registry_directory",
      "get_registry_directory_server",
      "list_registry_directory_sources",
      "list_registry_servers",
      "list_registry_connections",
      "install_registry_directory_server",
      "install_registry_server",
      "uninstall_registry_server",
      "send_feedback",
    ]);
    expect(registrations).toHaveLength(PLATFORM_CATALOG_OPERATIONS.length);
    for (const registration of registrations) {
      expect(registration.config.description).toBeTruthy();
    }
  });

  it("attaches the shared widget bundle to the widget-backed tools only", () => {
    const { registrar, registrations } = fakeRegistrar();

    registerPlatformCatalogTools(
      registrar,
      fakeToolContext({ bearerToken: "jwt" }),
    );

    for (const registration of registrations) {
      // Widgets paused ⇒ every tool registers plain, whatever the view map
      // says. The map itself is still checked below, so it cannot rot while
      // the switch is off.
      const view = PLATFORM_WIDGETS_ENABLED
        ? WIDGET_TOOLS[registration.name]
        : undefined;
      if (view) {
        expect(registration.ui?.resourceUri).toBe(
          PLATFORM_WIDGET_RESOURCE_URIS[view],
        );
        expect(registration.ui?.html).toContain("<html");
        expect(registration.ui?.callback).toBeTypeOf("function");
      } else {
        if (PLATFORM_WIDGETS_ENABLED) {
          expect(PLAIN_TOOLS).toContain(registration.name);
        }
        expect(registration.ui).toBeUndefined();
      }
    }
    expect(Object.keys(PLATFORM_TOOL_WIDGET_VIEWS).sort()).toEqual(
      Object.keys(WIDGET_TOOLS).sort(),
    );
  });

  it("annotates every tool for Claude's directory: a title, read-only reads, and destructive unless purely additive", () => {
    const { registrar, registrations } = fakeRegistrar();

    registerPlatformCatalogTools(
      registrar,
      fakeToolContext({ bearerToken: "jwt" }),
    );

    // Spelled out, not read from the worker's tables, so a name that drifts
    // into or out of either list fails here instead of passing by construction.
    //
    // Writes that only create rows or start new work. Every other write —
    // updates, replacements, cancels, revokes, deletes, forced regenerations,
    // and anything that runs a third party's tool — must say destructive.
    const ADDITIVE_WRITES = new Set([
      "create_project",
      "create_project_server",
      "create_eval_suite",
      "create_eval_case",
      "create_eval_cases",
      "generate_eval_cases",
      "import_eval_cases",
      "backtest_eval_run",
      "backtest_eval_run_judge",
      "ensure_adhoc_environment",
      "create_persona",
      "generate_personas",
      "create_goal",
      "generate_goals",
      "create_swarm",
      "publish_study",
      "create_client",
      "duplicate_client",
      "create_directory_submission",
      "record_directory_submission_status",
      "record_directory_submission_snapshot",
      "import_directory_finding",
      "import_directory_submission_test_cases",
      "request_session_export",
      "send_feedback",
    ]);
    // Writes whose identical repeat answers success on the state the first
    // call produced. NOT here: update_client and set_client_servers (409 on a
    // rotated config id), delete_eval_suite / delete_eval_case /
    // uninstall_registry_server (not-found), unpublish_study (not-found for a
    // named study), rotate_study_link (mints another link).
    const IDEMPOTENT_WRITES = new Set([
      "delete_project_server",
      "cancel_eval_run",
      "cancel_goal_run",
      "cancel_project_server_connection",
      "send_feedback",
      "ensure_adhoc_environment",
      "dismiss_swarm_finding",
      "undismiss_swarm_finding",
      "dismiss_study_finding",
      "undismiss_study_finding",
      "upsert_study_member",
      "update_project",
      "archive_goal",
      "save_directory_submission_test_plan",
      "import_directory_submission_test_cases",
    ]);
    const names = new Set(
      registrations.map((registration) => registration.name),
    );
    for (const name of [...ADDITIVE_WRITES, ...IDEMPOTENT_WRITES]) {
      expect(names.has(name), `${name} is not registered`).toBe(true);
    }

    // The ones the directory review named, and the ones the audit moved.
    const annotationsOf = (name: string) =>
      registrations.find((registration) => registration.name === name)?.config
        .annotations;
    for (const name of [
      "get_eval_persona_accounts",
      "list_eval_journeys",
      "get_eval_journey_revision",
      "get_eval_journey_pin",
    ]) {
      expect(annotationsOf(name), name).toMatchObject({
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      });
    }
    for (const name of ["save_eval_journey", "adopt_eval_journey", "set_eval_persona_account"]) {
      expect(annotationsOf(name), name).toMatchObject({
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: false,
      });
    }
    for (const name of [
      "call_server_tool",
      "run_eval_suite",
      "run_eval_case",
      "launch_goal_run",
      "launch_swarm_run",
      "stop_swarm_run",
      "resume_swarm_run",
      "send_chat_message",
      "update_project",
      "update_project_server",
      "connect_project_server",
      "install_registry_server",
      "request_eval_run_judge",
      "request_eval_run_insights",
      "build_eval_run_findings",
      "request_study_insights",
      "request_swarm_run_insights",
      "cancel_eval_run_insights",
      "cancel_study_insights",
      "cancel_swarm_run_insights",
      "upsert_study_member",
      "set_study_guest_execution",
      "update_eval_suite",
      "update_eval_case",
      "set_eval_suite_environments",
    ]) {
      expect(annotationsOf(name)?.destructiveHint, name).toBe(true);
    }
    for (const name of [
      "update_client",
      "set_client_servers",
      "delete_eval_suite",
      "delete_eval_case",
      "uninstall_registry_server",
      "unpublish_study",
      "rotate_study_link",
      "publish_study",
    ]) {
      expect(annotationsOf(name)?.idempotentHint, name).toBe(false);
    }

    for (const name of [
      "get_me",
      "list_projects",
      "get_eval_run",
      "update_eval_case",
      "review_eval_goals",
      "decide_eval_goal",
    ]) {
      expect(annotationsOf(name)?.openWorldHint, name).toBe(false);
    }
    for (const name of [
      "list_server_tools",
      "explore_eval_goals",
      "call_server_tool",
      "run_eval_case",
      "publish_study",
      "send_feedback",
    ]) {
      expect(annotationsOf(name)?.openWorldHint, name).toBe(true);
    }

    // Server accounts: the reads stay inside MCPJam; the delete asks the
    // token's issuer to revoke it, and a second delete answers not found.
    for (const name of ["list_server_accounts", "get_server_account"]) {
      expect(annotationsOf(name), name).toMatchObject({
        readOnlyHint: true,
        openWorldHint: false,
      });
    }
    expect(annotationsOf("delete_server_account")).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
    });
    for (const name of [
      "upload_server_account_tokens",
      "update_server_account",
    ]) {
      expect(names.has(name), name).toBe(false);
      expect(EXCLUDED_FROM_CATALOG[name], name).toMatch(
        /REST, the SDK and the CLI/,
      );
    }

    // A conformance start costs no MCPJam credits, but the server's saved
    // settings can name a tool that writes, so it is not an additive write.
    expect(annotationsOf("start_conformance_run")).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
    });
    for (const name of [
      "get_conformance_run",
      "list_conformance_runs",
      "get_conformance_report",
      "get_conformance_check",
    ]) {
      expect(annotationsOf(name), name).toMatchObject({
        readOnlyHint: true,
        destructiveHint: false,
      });
    }

    for (const registration of registrations) {
      const { title, ...hints } = registration.config.annotations ?? {};
      // Claude's directory reads `annotations.title` and ignores the top-level
      // one, so every tool carries both.
      expect(title, registration.name).toBe(registration.config.title);
      expect(String(title).trim(), registration.name).not.toBe("");
      expect(registration.name.length, registration.name).toBeLessThanOrEqual(
        64,
      );

      if (hints.readOnlyHint === true) {
        expect(hints, registration.name).toEqual({
          readOnlyHint: true,
          destructiveHint: false,
          openWorldHint: expect.any(Boolean),
        });
        continue;
      }
      expect(hints, registration.name).toEqual({
        readOnlyHint: false,
        destructiveHint: !ADDITIVE_WRITES.has(registration.name),
        idempotentHint: IDEMPOTENT_WRITES.has(registration.name),
        openWorldHint: expect.any(Boolean),
      });
    }
  });
});

describe("widget payload tagging", () => {
  it("tags the widget callback's payload in both channels and leaves the plain callback untagged", async () => {
    stubPlatformFetch({
      "/projects": PROJECTS_PAGE,
      "/studies": {
        items: [
          {
            id: "study-1",
            name: "Support bot",
            serverCount: 0,
            serverNames: [],
          },
        ],
      },
    });
    // The widget UI is built here rather than read off a registration: the
    // tagging contract is the same whether or not PLATFORM_WIDGETS_ENABLED is
    // currently attaching it to the tool.
    const context = fakeToolContext({ bearerToken: "jwt" });
    const ui = platformWidgetUi(context, listStudiesOperation, "scenarios");

    const tagged = (await ui.callback({})) as ToolResult;
    expect(tagged.isError).toBeUndefined();
    expect(tagged.structuredContent?.widget).toBe("scenarios");
    expect(jsonBodyOf(tagged).widget).toBe("scenarios");

    const plain = (await runPlatformOperation(
      context,
      listStudiesOperation,
      {},
    )) as ToolResult;
    expect(plain.isError).toBeUndefined();
    expect(plain.structuredContent).not.toHaveProperty("widget");
    expect(jsonBodyOf(plain)).not.toHaveProperty("widget");
  });

  it("tags show_servers widget payloads with the servers view", async () => {
    stubPlatformFetch({
      "/projects": PROJECTS_PAGE,
      "/servers": { items: [] },
    });
    const ui = platformWidgetUi(
      fakeToolContext({ bearerToken: "jwt" }),
      showServersOperation,
      "servers",
    );

    const result = (await ui.callback({})) as ToolResult;

    expect(result.isError).toBeUndefined();
    expect(result.structuredContent?.widget).toBe("servers");
    expect(result.structuredContent?.servers).toEqual([]);
  });
});

describe("eval compare tool", () => {
  it("preserves the optional environment summary in both result channels", async () => {
    const environmentSummary = {
      client: "same",
      model: "changed",
      serverVersions: "unknown",
      skillPins: "same",
      accounts: "redacted",
    };
    stubPlatformFetch({
      "/projects": PROJECTS_PAGE,
      "/projects/project-1/eval-runs/run-1/compare": { environmentSummary },
    });

    const result = (await runPlatformOperation(
      fakeToolContext({ bearerToken: "user-jwt" }),
      compareEvalRunOperation,
      { project: "project-1", runId: "run-1" },
    )) as ToolResult;

    const expected = { compare: { environmentSummary } };
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject(expected);
    expect(jsonBodyOf(result)).toMatchObject(expected);
  });
});

describe("plugin read tools", () => {
  it("list_project_plugins resolves the project and returns the live plugins", async () => {
    const pluginsPage = {
      items: [
        {
          id: "plugin-1",
          projectId: "project-1",
          name: "linear-tools",
          displayName: "Linear Tools",
          enabled: true,
          activeVersionId: "pv-1",
          createdAt: 1,
          updatedAt: 2,
        },
      ],
    };
    stubPlatformFetch({
      "/projects": PROJECTS_PAGE,
      "/projects/project-1/plugins": pluginsPage,
    });

    const result = (await runPlatformOperation(
      fakeToolContext({ bearerToken: "user-jwt" }),
      listProjectPluginsOperation,
      {},
    )) as ToolResult;

    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({
      project: { id: "project-1" },
      items: pluginsPage.items,
    });
  });

  it("get_plugin_version returns the version detail by raw id", async () => {
    const version = {
      id: "pv-1",
      pluginId: "plugin-1",
      bundleHash: "hash-abc",
      status: "ready",
      componentCounts: {
        skills: 1,
        servers: 1,
        apps: 0,
        assets: 0,
        unsupported: 0,
      },
      servers: [],
      skills: [],
      createdAt: 1,
    };
    stubPlatformFetch({ "/plugin-versions/pv-1": version });

    const result = (await runPlatformOperation(
      fakeToolContext({ bearerToken: "user-jwt" }),
      getPluginVersionOperation,
      { pluginVersionId: "pv-1" },
    )) as ToolResult;

    expect(result.isError).toBeUndefined();
    // The envelope: the operation's own payload, plus the permalinks it
    // derived. `get_plugin_version` resolves no project (it takes a global
    // pluginVersionId), so it declares no permalink and the array is empty —
    // present regardless, so a consumer never has to branch on the field
    // existing.
    expect(result.structuredContent).toEqual({ ...version, permalinks: [] });
  });
});

describe("runPlatformOperation", () => {
  it("names the guest mint failure instead of a missing bearer", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const result = (await runPlatformOperation(
      fakeToolContext({ bearerFailure: { reason: "rejected", status: 401 } }),
      listProjectsOperation,
      {},
    )) as ToolResult;

    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain(
      "rejected this server's guest credentials",
    );
    expect(result.content[0]?.text).not.toContain("bearer token");
    expect(result.structuredContent).toMatchObject({
      error: {
        code: "GUEST_SESSION_UNAVAILABLE",
        reason: "rejected",
        status: 401,
      },
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("paginates oversized Coverage from text alone without skipping rows", async () => {
    const benchmarkIds = Array.from({ length: 8 }, (_, i) => "benchmark-" + i);
    const results = benchmarkIds.map((benchmarkId) => ({
      benchmarkId, benchmarkName: benchmarkId, status: "notPinned", met: 0, graded: 0, iterations: [],
    }));
    const rows = Array.from({ length: 27 }, (_, i) => ({
      goalId: "goal-" + i, projectGoalId: "g" + i, personaId: "u", goal: "Save",
      ui: [], api: [], mcp: [], journeyIds: [], results,
    }));
    vi.stubGlobal("fetch", async (target: URL) => {
      const url = new URL(target);
      if (url.pathname.endsWith("/projects")) {
        return Response.json({ items: [{ id: "p", name: "Project", organizationId: "a" }] });
      }
      const start = Number(url.searchParams.get("cursor"));
      const end = start + Number(url.searchParams.get("limit") ?? 25);
      return Response.json({
        items: rows.slice(start, end),
        nextCursor: end < rows.length ? String(end) : undefined,
      });
    });
    const context = { ...fakeToolContext({ bearerToken: "user-jwt" }), previewOrganizationId: "a" };
    const read = (cursor?: string, limit?: number) =>
      runPlatformOperation(context, getEvalCoverageOperation, { project: "p", benchmarkIds, cursor, limit });

    const first = await read();
    expect(first.structuredContent).toEqual({ items: rows.slice(0, 25), nextCursor: "25", permalinks: [] });
    const text = first.content[0]!.text;
    expect(text).toContain("…[truncated");
    expect(text).toContain('"nextCursor": "25"');
    expect(text).toContain("same cursor");
    const limit = Number(/limit: (\d+)/.exec(text)?.[1]);
    expect(limit).toBe(1);
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const result = await read(cursor, limit);
      const page = JSON.parse(result.content[0]!.text);
      seen.push(page.items[0].goalId);
      cursor = page.nextCursor;
    } while (cursor && seen.length <= rows.length);
    expect(cursor).toBeUndefined();
    expect(seen).toEqual(rows.map((row) => row.goalId));
  });

  it("caps the model-visible text while keeping structuredContent complete", async () => {
    const hugeDescription = "x".repeat(60_000);
    const hugePage = {
      items: [
        {
          id: "project-1",
          name: "Big Project",
          description: hugeDescription,
          icon: null,
          organizationId: null,
          visibility: "private",
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(hugePage)),
    );

    const result = (await runPlatformOperation(
      fakeToolContext({ bearerToken: "user-jwt" }),
      listProjectsOperation,
      {},
    )) as ToolResult;

    expect(result.isError).toBeUndefined();
    const text = result.content[0]!.text;
    expect(text.length).toBeLessThan(25_000);
    expect(text).toContain("…[truncated");
    // The complete payload survives for widgets/programmatic consumers.
    expect(
      (result.structuredContent as { items: Array<{ description: string }> })
        .items[0]!.description,
    ).toBe(hugeDescription);
  });

  it("calls the configured platform API with the agent bearer and returns structured content", async () => {
    const fetchMock = vi.fn(async () => Response.json(PROJECTS_PAGE));
    vi.stubGlobal("fetch", fetchMock);

    const result = (await runPlatformOperation(
      fakeToolContext({ bearerToken: "user-jwt" }),
      listProjectsOperation,
      {},
    )) as {
      isError?: boolean;
      structuredContent: { items: Array<{ id: string }> };
    };

    expect(result.isError).toBeUndefined();
    expect(result.structuredContent.items[0]?.id).toBe("project-1");

    const [target, init] = fetchMock.mock.calls[0]!;
    expect(String(target)).toBe("https://staging.example.com/api/v1/projects");
    expect(
      new Headers((init as RequestInit).headers as HeadersInit).get(
        "authorization",
      ),
    ).toBe("Bearer user-jwt");
  });

  it("maps wire errors onto tool errors with their stable code", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          { code: "FORBIDDEN", message: "Denied" },
          { status: 403 },
        ),
      ),
    );

    const result = (await runPlatformOperation(
      fakeToolContext({ bearerToken: "user-jwt" }),
      listProjectsOperation,
      {},
    )) as ToolResult;

    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toBe("FORBIDDEN: Denied");
    // No x-request-id on the response, so nothing to quote.
    expect(result.structuredContent?.error).toEqual({
      code: "FORBIDDEN",
      message: "Denied",
    });
  });

  it("keeps a refusal's code and gated feature, and nothing else of its details", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          {
            code: "FORBIDDEN",
            message: "Conformance is not available for your organization.",
            details: {
              code: "FEATURE_UNAVAILABLE",
              feature: "conformance",
              internal: "not for agents",
            },
          },
          { status: 403 },
        ),
      ),
    );

    const result = (await runPlatformOperation(
      fakeToolContext({ bearerToken: "user-jwt" }),
      listProjectsOperation,
      {},
    )) as ToolResult;

    expect(result.structuredContent?.error).toEqual({
      code: "FORBIDDEN",
      message: "Conformance is not available for your organization.",
      details: { code: "FEATURE_UNAVAILABLE", feature: "conformance" },
    });
  });

  it("keeps a feature-gate code even when the refusal names no feature", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          {
            code: "FORBIDDEN",
            message: "This feature is not available for your organization.",
            details: {
              code: "FEATURE_UNAVAILABLE",
              internal: "not for agents",
            },
          },
          { status: 403 },
        ),
      ),
    );

    const result = (await runPlatformOperation(
      fakeToolContext({ bearerToken: "user-jwt" }),
      listProjectsOperation,
      {},
    )) as ToolResult;

    expect(result.structuredContent?.error).toEqual({
      code: "FORBIDDEN",
      message: "This feature is not available for your organization.",
      details: { code: "FEATURE_UNAVAILABLE" },
    });
  });

  describe("a credit-refused eval launch", () => {
    const recovery = {
      version: 1,
      reason: "allowance_exhausted",
      action: "buy_credits",
      actor: "caller",
      url: "https://app.mcpjam.com/billing",
    };

    /**
     * Answers the launch's project and suite reads, then refuses the POST for
     * credits, so the SDK attaches the real replay it builds.
     */
    function stubCreditRefusedLaunch(idempotentReplay?: boolean) {
      vi.stubGlobal(
        "fetch",
        vi.fn(async (target: unknown, init?: RequestInit) => {
          const path = new URL(String(target)).pathname;
          if (path.endsWith("/eval-runs") && init?.method === "POST") {
            return Response.json(
              {
                code: "RATE_LIMITED",
                message: "Out of credits.",
                details: {
                  recovery,
                  retryAfterMs: 60_000,
                  internal: "not for agents",
                  ...(idempotentReplay === undefined
                    ? {}
                    : { idempotentReplay }),
                },
              },
              { status: 429 }
            );
          }
          if (path.endsWith("/eval-suites")) {
            return Response.json({
              items: [{ id: "suite_1", name: "s1", projectId: "proj_1" }],
            });
          }
          return Response.json({
            items: [{ id: "proj_1", name: "p1", updatedAt: 1 }],
          });
        })
      );
    }

    async function launch(input: Record<string, unknown>) {
      return (await runPlatformOperation(
        fakeToolContext({ bearerToken: "user-jwt" }),
        runEvalSuiteOperation,
        input as never
      )) as ToolResult;
    }

    it("gives its one step and resume call, never a wait hint", async () => {
      stubCreditRefusedLaunch();

      const result = await launch({ project: "p1", suite: "s1" });

      const error = result.structuredContent?.error as {
        resume: { tool: string; arguments: Record<string, unknown> };
        refusal: Record<string, unknown>;
      };
      expect(error).toMatchObject({
        creditRecovery: recovery,
        resume: {
          tool: "run_eval_suite",
          arguments: { project: "proj_1", suite: "suite_1" },
        },
      });
      expect(error.resume.arguments.idempotencyKey).toEqual(expect.any(String));
      expect(error.refusal).not.toHaveProperty("retryAfterSeconds");
      const text = result.content[0]?.text ?? "";
      expect(text).toContain("https://app.mcpjam.com/billing");
      expect(text).toContain(
        `Once that is done, call run_eval_suite once with ${JSON.stringify(error.resume.arguments)}.`
      );
      expect(text).not.toMatch(/retry/i);
      expect(JSON.stringify(result.structuredContent)).not.toContain(
        "not for agents"
      );
    });

    it("ends the sequence when the backend says the key was already refused", async () => {
      stubCreditRefusedLaunch(true);

      // By names, so argument equality alone would offer the call again.
      const replay = await launch({
        project: "p1",
        suite: "s1",
        idempotencyKey: "k",
      });

      expect(replay.content[0]?.text ?? "").toContain("still blocked");
      expect(replay.structuredContent?.error).toMatchObject({
        creditRecovery: recovery,
        stillBlocked: true,
      });
      expect(replay.structuredContent?.error).not.toHaveProperty("resume");
    });

    it("keeps the resume on a keyed first launch named by canonical ids", async () => {
      stubCreditRefusedLaunch(false);
      const input = { project: "proj_1", suite: "suite_1", idempotencyKey: "k" };

      const result = await launch(input);

      expect(result.structuredContent?.error).toMatchObject({
        creditRecovery: recovery,
        resume: { tool: "run_eval_suite", arguments: input },
      });
      expect(result.structuredContent?.error).not.toHaveProperty(
        "stillBlocked"
      );
    });

    it("without the backend's signal, ends the sequence when the offered replay is refused again", async () => {
      stubCreditRefusedLaunch();
      const first = await launch({ project: "p1", suite: "s1" });
      const { resume } = first.structuredContent?.error as {
        resume: { arguments: Record<string, unknown> };
      };

      const replay = await launch(resume.arguments);

      const text = replay.content[0]?.text ?? "";
      expect(text).toContain("still blocked");
      expect(text).toContain("https://app.mcpjam.com/billing");
      expect(text).not.toContain("call run_eval_suite once");
      expect(replay.structuredContent?.error).toMatchObject({
        creditRecovery: recovery,
        stillBlocked: true,
      });
      expect(replay.structuredContent?.error).not.toHaveProperty("resume");
    });

    it("without the backend's signal, ends the sequence when a stopped run's resume is refused", async () => {
      stubCreditRefusedLaunch();

      const result = await launch({
        project: "p1",
        suite: "s1",
        resumeFromRunId: "run-stopped",
      });

      const text = result.content[0]?.text ?? "";
      expect(text).toContain("still blocked");
      expect(text).not.toContain("do not call");
      expect(text).not.toContain("call run_eval_suite once");
      expect(result.structuredContent?.error).toMatchObject({
        creditRecovery: recovery,
        stillBlocked: true,
      });
      expect(result.structuredContent?.error).not.toHaveProperty("resume");
    });

    it("ends the sequence when a stopped run's resume is refused for the first time under its own key", async () => {
      stubCreditRefusedLaunch(false);

      const result = await launch({
        project: "proj_1",
        suite: "suite_1",
        resumeFromRunId: "run-stopped",
        idempotencyKey: "resume:run-stopped",
      });

      expect(result.content[0]?.text ?? "").toContain("still blocked");
      expect(result.structuredContent?.error).toMatchObject({
        creditRecovery: recovery,
        stillBlocked: true,
      });
      expect(result.structuredContent?.error).not.toHaveProperty("resume");
    });

    it("get_eval_run's resume call names the accounts chosen for the run", async () => {
      stubPlatformFetch({
        "/projects": { items: [{ id: "proj_1", name: "p1", updatedAt: 1 }] },
        "/projects/proj_1/eval-runs/run-stopped": {
          id: "run-stopped",
          suiteId: "suite_1",
          status: "failed",
          creditRecovery: recovery,
          accounts: [
            {
              serverId: "srv_1",
              accountId: "acct_1",
              name: "QA",
              kind: "project",
              cases: [{ testCaseId: "case_1", source: "run" }],
            },
          ],
        },
        "/projects/proj_1/eval-runs/run-stopped/iterations": { items: [] },
      });
      const result = (await runPlatformOperation(
        fakeToolContext({ bearerToken: "user-jwt" }),
        getEvalRunOperation,
        { project: "p1", runId: "run-stopped" } as never
      )) as ToolResult;
      expect(result.structuredContent).toMatchObject({
        resume: {
          arguments: {
            idempotencyKey: "resume:run-stopped",
            accounts: [{ serverId: "srv_1", accountId: "acct_1" }],
          },
        },
      });
    });

    it("keeps a credit-stopped run's step and resume call above the text cut", () => {
      const resume = {
        tool: "run_eval_suite",
        arguments: {
          project: "proj_1",
          suite: "suite_1",
          resumeFromRunId: "run-stopped",
          idempotencyKey: "resume:run-stopped",
        },
      };

      const result = toolSuccess({
        status: "failed",
        diagnostics: { items: [{ note: "x".repeat(MODEL_TEXT_CAP) }] },
        creditRecovery: recovery,
        resume,
      });

      const text = result.content[0]?.text ?? "";
      expect(text).toContain("[truncated");
      expect(text).toContain("https://app.mcpjam.com/billing");
      expect(text).toContain(
        `Once that is done, call run_eval_suite once with ${JSON.stringify(resume.arguments)}.`
      );
    });

    it("gives a stopped run's step without a call the server would refuse", () => {
      const resumeWithheld = {
        reason: "approval_required",
        testCaseIds: ["case_b"],
        message: "Ask the user to approve case_b.",
      };
      for (const withheld of [{ resumeWithheld }, {}]) {
        const result = toolSuccess({
          status: "failed",
          creditRecovery: recovery,
          ...withheld,
        });

        const hint = (result.content[0]?.text ?? "").split("\n\n")[0];
        expect(hint).toContain("https://app.mcpjam.com/billing");
        expect(hint).not.toContain("run_eval_suite");
        expect(hint.includes("Ask the user to approve case_b.")).toBe(
          "resumeWithheld" in withheld
        );
        expect(result.structuredContent).not.toHaveProperty("resume");
      }
    });
  });

  it("relays no resume a server put on another operation's credit refusal", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          {
            code: "RATE_LIMITED",
            message: "Out of credits.",
            details: {
              recovery: {
                version: 1,
                reason: "allowance_exhausted",
                action: "buy_credits",
                actor: "caller",
                url: "https://app.mcpjam.com/billing",
              },
              resume: { tool: "run_eval_suite", arguments: { suite: "s1" } },
            },
          },
          { status: 429 }
        )
      )
    );

    const result = (await runPlatformOperation(
      fakeToolContext({ bearerToken: "user-jwt" }),
      listProjectsOperation,
      {}
    )) as ToolResult;

    expect(result.content[0]?.text).not.toContain("run_eval_suite");
    expect(result.structuredContent?.error).not.toHaveProperty("resume");
  });

  it("quotes the failing request's id in both channels", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          { code: "INTERNAL_ERROR", message: "Something broke" },
          {
            status: 500,
            headers: { "x-request-id": "req_0123456789abcdef" },
          },
        ),
      ),
    );

    const result = (await runPlatformOperation(
      fakeToolContext({ bearerToken: "user-jwt" }),
      listProjectsOperation,
      {},
    )) as ToolResult;

    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toBe(
      "INTERNAL_ERROR: Something broke (request id: req_0123456789abcdef)",
    );
    expect(result.structuredContent?.error).toEqual({
      code: "INTERNAL_ERROR",
      message: "Something broke",
      requestId: "req_0123456789abcdef",
    });
  });

  it("keeps the request id beside a refusal's retry guidance", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          { code: "RATE_LIMITED", message: "Slow down." },
          {
            status: 429,
            headers: {
              "Retry-After": "30",
              "x-request-id": "req_0123456789abcdef",
            },
          },
        ),
      ),
    );

    const result = (await runPlatformOperation(
      fakeToolContext({ bearerToken: "user-jwt" }),
      listProjectsOperation,
      {},
    )) as ToolResult;

    expect(result.content[0]?.text).toBe(
      "RATE_LIMITED: Slow down. (request id: req_0123456789abcdef) Retry after 30s, not sooner.",
    );
    expect(
      (result.structuredContent?.error as { requestId?: string }).requestId,
    ).toBe("req_0123456789abcdef");
  });

  it("reports a guest mint failure, which never reaches the Platform API", async () => {
    const onGuestMintFailed = vi.fn();
    const result = (await runPlatformOperation(
      { ...fakeToolContext(), onGuestMintFailed },
      listProjectsOperation,
      {},
    )) as ToolResult;

    expect(result.isError).toBe(true);
    expect(onGuestMintFailed).toHaveBeenCalledTimes(1);
  });

  it("names the agent by its clientInfo on what it launches, over its user agent", async () => {
    const seen: Headers[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: unknown, init?: RequestInit) => {
        seen.push(new Headers(init?.headers));
        return Response.json({ data: [] });
      }),
    );
    await runPlatformOperation(
      {
        ...fakeToolContext({
          bearerToken: "user-jwt",
          callerUserAgent: "node",
        }),
        callerClientName: "claude-code",
      },
      listProjectsOperation,
      {},
    );
    expect(JSON.parse(seen[0]!.get("x-mcpjam-client") ?? "null")).toEqual({
      kind: "mcp",
      client: "claude-code",
    });
  });

  it("tells the model when a usage-limit refusal lifts, in both channels", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          {
            code: "RATE_LIMITED",
            message: "MCPJam's daily budget for this feature is used up.",
            details: {
              ok: false,
              code: "platform_capacity",
              canTopUp: false,
              isRetryable: true,
              retryAfterMs: 3_600_000,
              error: "not forwarded as a refusal field",
            },
          },
          { status: 429, headers: { "Retry-After": "3600" } },
        ),
      ),
    );

    const result = (await runPlatformOperation(
      fakeToolContext({ bearerToken: "user-jwt" }),
      listProjectsOperation,
      {},
    )) as ToolResult;

    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toBe(
      "RATE_LIMITED: MCPJam's daily budget for this feature is used up. " +
        "Retry after 3600s, not sooner. This is a usage limit: topping up credits does not lift it.",
    );
    expect(result.structuredContent?.error).toEqual({
      code: "RATE_LIMITED",
      message: "MCPJam's daily budget for this feature is used up.",
      refusal: {
        status: 429,
        code: "RATE_LIMITED",
        reason: "platform_capacity",
        canTopUp: false,
        retryable: true,
        retryAfterSeconds: 3600,
      },
    });
  });

  it("carries the error code in structuredContent so the widget can branch", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          {
            code: "NOT_FOUND",
            message: "No accessible MCPJam projects were found.",
          },
          { status: 404 },
        ),
      ),
    );

    const result = (await runPlatformOperation(
      fakeToolContext({ bearerToken: "user-jwt" }),
      listProjectsOperation,
      {},
    )) as ToolResult;

    expect(result.isError).toBe(true);
    expect(result.structuredContent?.error).toEqual({
      code: "NOT_FOUND",
      message: "No accessible MCPJam projects were found.",
    });
  });
});

describe("the permalink envelope", () => {
  afterEach(() => vi.restoreAllMocks());

  it("keeps successful tool results and logs only catalog names when links fail", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const { cases, saw } = await checkProperty(
      async (draw) => {
        const name = draw.pick([listProjectsOperation.name, "PRIVATE_OPERATION"]);
        const detail = draw.pick([new Error("PRIVATE_PAYLOAD"), "PRIVATE_URL"]);
        stubPlatformFetch({ "/projects": { items: [] } });
        errors.mockClear();
        const result = await runPlatformOperation(
          fakeToolContext({ bearerToken: "jwt" }),
          {
            ...listProjectsOperation,
            name,
            permalink: {
              kind: "derive",
              resources() {
                throw detail;
              },
            },
          },
          {},
        );
        expect(result.structuredContent).toMatchObject({ items: [], permalinks: [] });
        const label = name === listProjectsOperation.name ? name : "unknown";
        expect(errors.mock.calls).toEqual([
          [`[platform-tools] could not build a permalink for ${label}`],
        ]);
        draw.saw(label);
      },
      { everyCase: true, maxCases: 4, maxMs: 1000 },
    );
    expect(cases).toBe(4);
    expect(saw).toEqual({ list_projects: 2, unknown: 2 });
  });

  it("returns one permalink per row, scoped to the project the op resolved", async () => {
    // The reproduction, inverted: the caller names the project by NAME, so the
    // id exists only after the operation resolves it. Before the resolved-scope
    // receipt an adapter had nothing to scope a link with, and the model
    // invented `https://app.mcpjam.com/servers` — which opens whichever
    // project the RECIPIENT last selected.
    stubPlatformFetch({
      "/projects": {
        items: [
          { id: "proj_demo", name: "Demo", updatedAt: 2 },
          { id: "proj_default", name: "Default", updatedAt: 1 },
        ],
      },
      "/projects/proj_demo/servers": {
        items: [
          { id: "srv_1", name: "Asana", projectId: "proj_demo" },
          { id: "srv_2", name: "Linear", projectId: "proj_demo" },
        ],
      },
    });

    const result = (await runPlatformOperation(
      fakeToolContext({ bearerToken: "jwt" }),
      listProjectServersOperation,
      { project: "Demo" },
    )) as ToolResult;

    expect(result.isError).toBeUndefined();
    const permalinks = (
      result.structuredContent as { permalinks: Array<Record<string, unknown>> }
    ).permalinks;
    expect(permalinks.map((permalink) => permalink.url)).toEqual([
      "https://staging.example.com/servers/srv_1?project=proj_demo",
      "https://staging.example.com/servers/srv_2?project=proj_demo",
    ]);
    // Correlated by resource, not by array position.
    expect(permalinks[0]!.resource).toEqual({
      type: "project_server",
      id: "srv_1",
    });
  });

  it("leads the text fallback with the links, because hosts vary", async () => {
    stubPlatformFetch({
      "/projects": { items: [{ id: "proj_demo", name: "Demo", updatedAt: 2 }] },
      "/projects/proj_demo/servers": {
        items: [{ id: "srv_1", name: "Asana", projectId: "proj_demo" }],
      },
    });

    const result = (await runPlatformOperation(
      fakeToolContext({ bearerToken: "jwt" }),
      listProjectServersOperation,
      {},
    )) as ToolResult;

    const text = (result.content?.[0] as { text: string }).text;
    // First, so truncation of a large list cannot cut it.
    expect(text.startsWith("Open Asana: ")).toBe(true);
    expect(text).toContain(
      "https://staging.example.com/servers/srv_1?project=proj_demo",
    );
  });

  it("keeps a propose_eval_cases page at its size budget under the text cap, links included", async () => {
    const ids = Array.from({ length: 20 }, (_, i) => `s${i}`);
    const routes: Record<string, unknown> = { "/projects": PROJECTS_PAGE, "/servers": { items: [] } };
    for (const id of ids) {
      const prompt = `${id} ${"x".repeat(3_000)}`;
      routes[`/chat-sessions/${id}/trace`] = { sessionId: id, projectId: "project-1", turnCount: 1, turns: [], clientActions: [] };
      routes[`/chat-sessions/${id}`] = {
        sessionId: id, projectId: "project-1", goalRunId: null, messageCount: 1,
        messages: [{ index: 0, role: "user", content: [{ type: "text", text: prompt }] }],
      };
    }
    stubPlatformFetch(routes);
    const result = (await runPlatformOperation(fakeToolContext({ bearerToken: "jwt" }), proposeEvalCasesOperation, { sessionIds: ids })) as ToolResult;
    const page = result.structuredContent as { nextCursor?: string; cases: unknown[] };
    expect(page.nextCursor).toBeDefined();
    expect(page.cases.length).toBeGreaterThan(1);
    const text = result.content[0]!.text;
    expect(text.startsWith("Open session: ")).toBe(true);
    expect(text).not.toContain("…[truncated");
    expect(text.length).toBeLessThan(24_000);
  });

  it("honors a staging app origin rather than the hosted default", async () => {
    stubPlatformFetch({
      "/projects": { items: [{ id: "proj_demo", name: "Demo", updatedAt: 2 }] },
      "/projects/proj_demo/servers": {
        items: [{ id: "srv_1", name: "Asana", projectId: "proj_demo" }],
      },
    });

    const result = (await runPlatformOperation(
      fakeToolContext({
        bearerToken: "jwt",
        appOrigin: "http://localhost:6274",
      }),
      listProjectServersOperation,
      {},
    )) as ToolResult;

    const permalinks = (
      result.structuredContent as { permalinks: Array<{ url: string }> }
    ).permalinks;
    expect(permalinks[0]!.url).toBe(
      "http://localhost:6274/servers/srv_1?project=proj_demo",
    );
  });
});

/**
 * What a run launched through this worker calls itself.
 *
 * The platform stamps `source: "api"` on everything that arrives over the
 * public API, so an agent's eval run was indistinguishable from a script's in
 * the Runs table. The worker declares `mcp` — a display label beside the stamp,
 * never an authorization input — and names the calling agent when the request
 * did.
 */
describe("the worker's declared launcher", () => {
  const RUN_LAUNCH_HEADER = "x-mcpjam-launcher";

  /**
   * A launch makes three requests — resolve the project, resolve the suite,
   * then POST the run — so the stub answers by path. Returning one shape for
   * all three would abort at the first resolution and never reach the call
   * whose headers these tests are about.
   */
  function captureHeaders(): {
    launchHeaders: () => Record<string, string> | undefined;
    fetchMock: ReturnType<typeof vi.fn>;
  } {
    let launch: Record<string, string> | undefined;
    const fetchMock = vi.fn(async (input: unknown, init?: RequestInit) => {
      const path = new URL(String(input)).pathname;
      const headers = { ...((init?.headers ?? {}) as Record<string, string>) };
      if (path.endsWith("/eval-runs") && init?.method === "POST") {
        launch = headers;
        return Response.json({ runId: "run_1", suiteId: "suite_1" });
      }
      if (path.endsWith("/eval-suites")) {
        return Response.json({
          items: [{ id: "suite_1", name: "s1", projectId: "proj_1" }],
        });
      }
      return Response.json({
        items: [{ id: "proj_1", name: "p1", updatedAt: 1 }],
      });
    });
    return { launchHeaders: () => launch, fetchMock };
  }

  it("declares mcp, and names the agent from the request's user-agent", async () => {
    const { launchHeaders, fetchMock } = captureHeaders();
    vi.stubGlobal("fetch", fetchMock);

    await runPlatformOperation(
      fakeToolContext({
        bearerToken: "user-jwt",
        callerUserAgent: "claude-code/1.2.3",
      }),
      runEvalSuiteOperation,
      { project: "p1", suite: "s1" } as never,
    );

    const launch = launchHeaders();
    expect(launch).toBeDefined();
    expect(JSON.parse(launch![RUN_LAUNCH_HEADER]!)).toEqual({
      kind: "mcp",
      client: "claude-code/1.2.3",
    });
  });

  it("still declares mcp when the request named no agent", async () => {
    const { launchHeaders, fetchMock } = captureHeaders();
    vi.stubGlobal("fetch", fetchMock);

    await runPlatformOperation(
      fakeToolContext({ bearerToken: "user-jwt" }),
      runEvalSuiteOperation,
      { project: "p1", suite: "s1" } as never,
    );

    const launch = launchHeaders();
    // A missing user-agent leaves the launcher UNNAMED, never guessed: the
    // kind is what the worker knows for itself.
    expect(JSON.parse(launch![RUN_LAUNCH_HEADER]!)).toEqual({ kind: "mcp" });
  });

  it("accepts several selections of one model as per-target compose cells", () => {
    const effort = (reasoningEffort: "low" | "high") => ({
      modelId: "anthropic/claude-sonnet-4.5",
      source: "hosted",
      settings: { reasoningEffort },
      fallback: { provider: "none", model: "none" },
    });
    const schema = runEvalSuiteOperation.inputSchema as unknown as {
      safeParse(value: unknown): {
        success: boolean;
        data?: { compose?: Parameters<typeof expandComposeModelChoices>[0] };
      };
    };
    const parsed = schema.safeParse({
      project: "p1",
      suite: "s1",
      compose: {
        host: "Claude Code",
        serverGroup: "group-1",
        modelSelections: [effort("low"), effort("high")],
      },
    });
    expect(parsed.success).toBe(true);
    expect(
      expandComposeModelChoices(parsed.data!.compose!).map(
        (choice) => choice.selection?.settings?.reasoningEffort,
      ),
    ).toEqual(["low", "high"]);
  });

  it("is not a field an agent can set through the tool's own input", async () => {
    // An operation's `inputSchema` is exposed verbatim as the MCP tool's input.
    // A launcher field there would let the agent whose run it is pick its own
    // badge — which is why this is a client option instead.
    const shape = (
      runEvalSuiteOperation.inputSchema as unknown as {
        shape?: Record<string, unknown>;
      }
    ).shape;
    expect(shape).toBeDefined();
    expect(Object.keys(shape!)).not.toContain("launcher");
  });
});

// Claude's directory review rejects server text that steers the model toward
// a tool the user did not ask for. Error results used to close with "report it
// with send_feedback"; they now carry the failure and nothing else.
describe("tool errors carry no unsolicited send_feedback suggestion", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function failWith(
    status: number,
    body: unknown,
    headers: Record<string, string> = {},
  ) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        body === undefined
          ? new Response("upstream exploded", { status, headers })
          : Response.json(body, { status, headers }),
      ),
    );
  }

  async function listProjectsText(): Promise<string> {
    const result = (await runPlatformOperation(
      fakeToolContext({ bearerToken: "user-jwt" }),
      listProjectsOperation,
      {},
    )) as ToolResult;
    expect(result.isError).toBe(true);
    return result.content[0]!.text;
  }

  it("reports an internal error with its request id and nothing else", async () => {
    failWith(
      500,
      { code: "INTERNAL_ERROR", message: "Something broke" },
      { "x-request-id": "req_0123456789abcdef" },
    );
    expect(await listProjectsText()).toBe(
      "INTERNAL_ERROR: Something broke (request id: req_0123456789abcdef)",
    );
  });

  it("reports a missing capability without suggesting a report", async () => {
    failWith(422, {
      code: "FEATURE_NOT_SUPPORTED",
      message: "This server does not support tasks.",
    });
    expect(await listProjectsText()).toBe(
      "FEATURE_NOT_SUPPORTED: This server does not support tasks.",
    );
  });

  it("still describes where send_feedback's text goes, without steering the agent", () => {
    const { registrar, registrations } = fakeRegistrar();
    registerPlatformCatalogTools(
      registrar,
      fakeToolContext({ bearerToken: "jwt" }),
    );
    const description = String(
      registrations.find(
        (registration) => registration.name === "send_feedback",
      )?.config.description,
    );
    expect(description).toContain("SENDS YOUR TEXT TO THE MCPJAM TEAM");
    expect(description).not.toContain("HINT:");
    expect(description).not.toContain("continue with the user's original task");
  });
});

describe("list_models on this surface", () => {
  it("keeps what choosing a model needs and names what it drops", () => {
    const full = {
      items: [
        {
          id: "amazon/nova-2-lite",
          canonical_slug: "amazon/nova-2-lite",
          name: "Nova 2 Lite",
          pricing: { prompt: "3e-7", completion: "0.0000025", image: "0" },
          context_length: 1_000_000,
          architecture: {
            modality: "text+image->text",
            input_modalities: ["text", "image"],
            output_modalities: ["text"],
          },
          top_provider: { context_length: 1_000_000 },
          supported_parameters: ["max_tokens", "tools", "reasoning"],
          description: "x".repeat(500),
          providerSource: "gateway",
          guestAllowed: false,
          deprecated_at: null,
          observations: { tools: { status: "supported", observedAt: 1 } },
        },
      ],
    };
    const compact = compactModelCatalogForModel(full) as {
      items: Array<Record<string, unknown>>;
      compacted: { omittedFields: string[] };
    };
    expect(compact.items).toEqual([
      {
        id: "amazon/nova-2-lite",
        name: "Nova 2 Lite",
        providerSource: "gateway",
        contextLength: 1_000_000,
        pricingPerToken: { prompt: "3e-7", completion: "0.0000025" },
        inputModalities: ["text", "image"],
        outputModalities: ["text"],
        supportsTools: true,
        guestAllowed: false,
      },
    ]);
    expect(compact.compacted.omittedFields).toContain("observations");
    expect(JSON.stringify(compact).length).toBeLessThan(
      JSON.stringify(full).length / 2,
    );
  });

  it("leaves a payload without items alone", () => {
    const payload = { error: "x" };
    expect(compactModelCatalogForModel(payload)).toBe(payload);
  });
});

it("lists call_server_tool with an optional one-off account", () => {
  const { registrar, registrations } = fakeRegistrar();
  registerPlatformCatalogTools(registrar, fakeToolContext());
  const tool = registrations.find((entry) => entry.name === "call_server_tool");
  expect(tool?.config.inputSchema).toMatchObject({
    shape: expect.objectContaining({ account: expect.anything() }),
  });
  expect(tool?.config.description).toContain(
    "omit account to use the server's default",
  );
});

describe("swarm run launch tools", () => {
  function registered(name: string): CapturedRegistration {
    const { registrar, registrations } = fakeRegistrar();
    registerPlatformCatalogTools(registrar, fakeToolContext());
    const registration = registrations.find((entry) => entry.name === name);
    if (!registration) throw new Error(`${name} is not registered`);
    return registration;
  }

  type Schema = { safeParse(value: unknown): { success: boolean } };

  it("lists launch_swarm_run with its idempotency key required", () => {
    const input = registered("launch_swarm_run").config.inputSchema as Schema;
    const request = { project: "p1", swarmRun: "sr_1" };
    // A model retries a call it believes failed: without a key the retry
    // would start a second swarm run.
    expect(input.safeParse(request).success).toBe(false);
    expect(input.safeParse({ ...request, idempotencyKey: "k1" }).success).toBe(
      true,
    );
    // The SDK operation itself still takes a launch without one.
    expect(
      ALL_OPERATIONS.find(
        (operation) => operation.name === "launch_swarm_run",
      )?.inputSchema.safeParse(request).success,
    ).toBe(true);
  });

  it("takes a run mode on the eval run tools, from their operations' own input", () => {
    for (const [name, request] of [
      ["run_eval_suite", { suite: "s1" }],
      ["run_eval_case", { suite: "s1", case: "c1" }],
    ] as const) {
      const input = registered(name).config.inputSchema as Schema;
      expect(input.safeParse({ ...request, mode: "frozen" }).success).toBe(
        true,
      );
      expect(input.safeParse({ ...request, mode: "replay" }).success).toBe(
        false,
      );
    }
  });

  it("lists plan_swarm_run as a closed-world read, and the writes with the spend notice", () => {
    expect(registered("plan_swarm_run").config.annotations).toMatchObject({
      readOnlyHint: true,
      openWorldHint: false,
    });
    for (const name of [
      "launch_swarm_run",
      "resume_swarm_run",
      "request_swarm_run_judge",
    ]) {
      expect(registered(name).config.description, name).toContain(
        "COSTS MONEY",
      );
    }
    expect(registered("stop_swarm_run").config.description).not.toContain(
      "COSTS MONEY",
    );
  });
});

describe("generate_goals searches the product's docs", () => {
  afterEach(() => vi.useRealTimers());

  /** Generation that answers after `delayMs`, and stops when aborted. */
  function slowGeneration(delayMs: number, bodies: unknown[]) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (target: unknown, init?: RequestInit) => {
        if (new URL(String(target)).pathname.endsWith("/projects"))
          return Response.json(PROJECTS_PAGE);
        bodies.push(JSON.parse(String(init?.body)));
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, delayMs);
          init?.signal?.addEventListener("abort", () => {
            clearTimeout(timer);
            reject(init.signal?.reason ?? new Error("aborted"));
          });
        });
        return Response.json({ journeys: [{ goal: "Plan a trip" }] });
      }),
    );
  }

  const run = () =>
    runPlatformOperation(
      fakeToolContext({ bearerToken: "user-jwt" }),
      generateGoalsOperation,
      { environmentId: "env-1", persona: { name: "Ada", role: "buyer" } },
    );

  it("sends searchDocs: true and waits past the 30 s client default", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const bodies: unknown[] = [];
    // The docs search makes generation slower than an ordinary read.
    slowGeneration(190_000, bodies);

    const pending = run();
    await vi.advanceTimersByTimeAsync(191_000);
    const result = (await pending) as ToolResult;

    expect(bodies).toEqual([expect.objectContaining({ searchDocs: true })]);
    expect(result.isError).toBeUndefined();
  });

  it("gives up at 200 s", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    slowGeneration(250_000, []);

    const pending = run();
    await vi.advanceTimersByTimeAsync(201_000);
    const result = (await pending) as ToolResult;

    expect(result.isError).toBe(true);
  });
});
