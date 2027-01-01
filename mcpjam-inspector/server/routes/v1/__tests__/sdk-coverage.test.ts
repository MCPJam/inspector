import { describe, expect, it } from "vitest";
import { PlatformApiClient } from "@mcpjam/sdk/platform";
import v1Routes from "../index.js";

/**
 * THE REVERSE RATCHET: every `/api/v1` route reaches the SDK.
 *
 * The existing checks all run route-first in the other direction — openapi
 * documents what the router serves, the MCP catalog partitions the SDK's
 * operations, the CLI binds them. Nothing asked the question this file asks:
 * a route can ship, be documented, be tested, and simply have no way to call
 * it from `@mcpjam/sdk`. That is invisible to every other guard, and it is how
 * a "public API" ends up with holes only a curl user can reach.
 *
 * The two maps below are a TOTAL DISJOINT PARTITION of the route inventory:
 * every route is in exactly one, and the test fails when a route is in
 * neither, in both, or when a map names a route that no longer exists.
 *
 * `ROUTE_TO_SDK` values are checked against the real
 * `PlatformApiClient.prototype`, so an entry claiming a method that was
 * renamed or never written fails — the same "a map entry is a claim, this is
 * the proof" property the CLI's op-bindings test has.
 *
 * Why the SDK CLIENT rather than the operation catalog: an operation is a
 * higher-level, ergonomic wrapper and several routes deliberately have none
 * (they are composed inside another operation). The client method is the
 * mechanical question — can a program call this endpoint at all — which is
 * what a coverage ratchet should be asking.
 */

const HTTP_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);

/** Hono `:param` + the `/api/v1` mount prefix -> OpenAPI-style `{param}`. */
function normalizePath(path: string): string {
  return path.replace(/^\/api\/v1/, "").replace(/:([A-Za-z0-9_]+)/g, "{$1}");
}

function appInventory(): Set<string> {
  const inventory = new Set<string>();
  for (const route of v1Routes.routes) {
    const method = route.method.toUpperCase();
    // `.use("*")` middleware registers as ALL; skip anything not a real verb.
    if (!HTTP_METHODS.has(method)) continue;
    inventory.add(`${method.toLowerCase()} ${normalizePath(route.path)}`);
  }
  return inventory;
}

/** Route -> the `PlatformApiClient` method that calls it. */
const ROUTE_TO_SDK: Readonly<Record<string, string>> = {
  "post /chat-sessions/browser": "createChatSessionBrowser",
  "post /chat-sessions/{sessionId}/browser/open": "chatSessionBrowser",
  "post /chat-sessions/{sessionId}/browser/command": "chatSessionBrowser",
  "post /chat-sessions/{sessionId}/browser/note": "chatSessionBrowser",
  "post /chat-sessions/{sessionId}/browser/trace": "chatSessionBrowser",
  "post /chat-sessions/{sessionId}/browser/artifact": "chatSessionBrowser",
  "post /chat-sessions/{sessionId}/browser/close": "chatSessionBrowser",
  // The browser operation transport is shared by all agent-session routes.
  "post /browser-sessions/session": "browserSession",
  "post /browser-sessions/sessions": "browserSession",
  "post /browser-sessions/command": "browserSession",
  "post /browser-sessions/trace": "browserSession",
  "post /browser-sessions/note": "browserSession",
  "post /browser-sessions/artifact": "browserSession",
  "post /browser-sessions/close": "browserSession",

  "get /projects/{projectId}/eval-suites/{suiteId}/authoring/{jobId}":
    "generateEvalCases",
  "post /projects/{projectId}/eval-suites/{suiteId}/authoring/{jobId}/commit":
    "generateEvalCases",

  // Identity and catalogs
  // Spend budget — the organization's ceiling on MCPJam-billed spend.
  "get /organizations/{organizationId}/spend-budget": "getSpendBudget",
  "put /organizations/{organizationId}/spend-budget": "setSpendBudget",
  "delete /organizations/{organizationId}/spend-budget": "clearSpendBudget",

  // Trace destinations — where an organization's traces are streamed.
  "get /organizations/{organizationId}/trace-destinations":
    "listTraceDestinations",
  "post /organizations/{organizationId}/trace-destinations":
    "createTraceDestination",
  "get /organizations/{organizationId}/trace-destinations/{destinationId}":
    "getTraceDestination",
  "patch /organizations/{organizationId}/trace-destinations/{destinationId}":
    "updateTraceDestination",
  "delete /organizations/{organizationId}/trace-destinations/{destinationId}":
    "deleteTraceDestination",
  "post /organizations/{organizationId}/trace-destinations/{destinationId}/test":
    "testTraceDestination",
  "post /organizations/{organizationId}/trace-destinations/{destinationId}/pause":
    "pauseTraceDestination",
  "post /organizations/{organizationId}/trace-destinations/{destinationId}/resume":
    "resumeTraceDestination",
  "post /organizations/{organizationId}/trace-destinations/{destinationId}/backfills":
    "backfillTraceDestination",
  "get /organizations/{organizationId}/trace-destinations/{destinationId}/backfills":
    "listTraceDestinationBackfills",
  "get /me": "getMe",
  // Platform feedback — a report about MCPJam itself, sent to the team.
  "post /feedback": "sendFeedback",
  "get /models": "listModels",
  "get /organizations": "listOrganizations",
  "get /me/features": "getMyFeatures",
  "get /report-preferences": "getReportPreferences",
  "patch /report-preferences": "updateReportPreferences",
  "get /chat-sessions": "listChatSessions",

  // Registry (directory + curated cards)
  "get /registry/directory-servers": "searchRegistryDirectory",
  "get /registry/directory-servers/{idOrName}": "getRegistryDirectoryServer",
  "get /registry/directory-sources": "listRegistryDirectorySources",
  "get /projects/{projectId}/registry/servers": "listRegistryServers",
  "get /projects/{projectId}/registry/connections": "listRegistryConnections",
  "post /projects/{projectId}/registry/directory-installs":
    "installRegistryDirectoryServer",
  "post /projects/{projectId}/registry/installs": "installRegistryServer",
  "delete /projects/{projectId}/registry/installs/{registryServerId}":
    "uninstallRegistryServer",

  // Server connections
  "post /server-connections": "createServerConnection",
  "get /server-connections/{requestId}": "getServerConnection",
  "post /server-connections/{requestId}/cancel": "cancelServerConnection",
  "post /server-connections/{requestId}/retry-validation":
    "retryServerConnectionValidation",

  // Projects
  "get /projects": "listProjects",
  "post /projects": "createProject",
  "patch /projects/{projectId}": "updateProject",
  "delete /projects/{projectId}": "deleteProject",

  // Project servers
  "get /projects/{projectId}/servers": "listProjectServers",
  "post /projects/{projectId}/servers": "createProjectServer",
  "get /projects/{projectId}/server-groups": "listServerGroups",
  "post /projects/{projectId}/server-groups": "createServerGroup",
  "get /projects/{projectId}/servers/{serverId}": "getProjectServer",
  "post /projects/{projectId}/mock-servers": "createMockServer",
  "post /projects/{projectId}/mock-servers/{mockId}/versions": "saveMockServerVersion",
  "get /projects/{projectId}/mock-servers/{mockId}": "getMockServer",
  "patch /projects/{projectId}/mock-servers/{mockId}": "patchMockServer",
  "post /projects/{projectId}/mock-servers/{mockId}/refresh": "refreshMockServer",
  "post /projects/{projectId}/mock-servers/{mockId}/runs": "openMockRun",
  "post /projects/{projectId}/mock-servers/{mockId}/runs/{runId}/reset": "resetMockRun",
  "post /projects/{projectId}/mock-servers/{mockId}/runs/{runId}/close": "closeMockRun",
  "get /projects/{projectId}/mock-servers/{mockId}/sign-ins": "listMockSignIns",
  "post /projects/{projectId}/mock-servers/{mockId}/sign-ins/{signInId}/expire": "expireMockSignIn",
  "post /projects/{projectId}/mock-servers/{mockId}/sign-ins/{signInId}/end": "endMockSignIn",
  "get /projects/{projectId}/mock-servers/{mockId}/forwarding-policy": "getMockForwardingPolicy",
  "get /projects/{projectId}/mock-forwarding-policy": "getMockForwardingPolicy",
  "put /projects/{projectId}/mock-forwarding-policy": "setMockForwardingPolicy",
  "get /projects/{projectId}/eval-runs/{runId}/review-queue": "getReviewQueue",
  "get /projects/{projectId}/eval-runs/{runId}/review-evidence": "searchReviewEvidence",
  "get /projects/{projectId}/eval-runs/{runId}/review-status": "getReviewStatus",
  "post /projects/{projectId}/benchmark-approvals": "requestBenchmarkApproval",
  "get /projects/{projectId}/benchmark-approvals/{requestId}": "getBenchmarkApproval",
  "get /projects/{projectId}/eval-approval-status": "getApprovalStatus",
  "get /projects/{projectId}/session-notes": "listSessionNotes",
  "post /projects/{projectId}/session-notes": "addSessionNote",
  "patch /projects/{projectId}/session-notes/{noteId}": "updateSessionNote",
  "delete /projects/{projectId}/session-notes/{noteId}": "removeSessionNote",
  "post /projects/{projectId}/eval-runs/{runId}/review-findings": "proposeReviewFindings",
  "get /projects/{projectId}/review-findings": "listReviewFindings",
  "get /projects/{projectId}/review-findings/resolution": "getFindingResolution",
  "post /projects/{projectId}/review-findings/evaluator-draft": "proposeFindingEvaluator",
  "post /projects/{projectId}/climbs": "startClimb",
  "get /projects/{projectId}/climbs": "listClimbs",
  "get /projects/{projectId}/climbs/{climbId}": "getClimb",
  "get /projects/{projectId}/climbs/{climbId}/changes": "getClimbChanges",
  "post /projects/{projectId}/climbs/{climbId}/stop": "stopClimb",
  "post /projects/{projectId}/climbs/{climbId}/launch": "launchClimbRound",
  "post /projects/{projectId}/climbs/{climbId}/rounds": "submitClimbRound",
  "post /projects/{projectId}/reports/{reportId}/export": "exportReport",
  "get /projects/{projectId}/servers/{serverId}/revisions":
    "listServerRevisions",
  "get /projects/{projectId}/servers/{serverId}/revisions/{revisionNumber}":
    "getServerRevision",
  "get /projects/{projectId}/servers/{serverId}/revisions/{revisionNumber}/diff":
    "diffServerRevisions",
  "get /projects/{projectId}/held-connectors": "listHeldConnectors",
  "post /projects/{projectId}/held-connectors/settle": "settleHeldSend",
  // Server accounts. Write-only tokens: no method returns one.
  "get /projects/{projectId}/servers/{serverId}/accounts": "listServerAccounts",
  "get /projects/{projectId}/servers/{serverId}/accounts/{account}":
    "getServerAccount",
  "put /projects/{projectId}/servers/{serverId}/accounts/{account}":
    "uploadServerAccountTokens",
  "patch /projects/{projectId}/servers/{serverId}/accounts/{account}":
    "updateServerAccount",
  "delete /projects/{projectId}/servers/{serverId}/accounts/{account}":
    "deleteServerAccount",
  "patch /projects/{projectId}/servers/{serverId}": "updateProjectServer",
  "delete /projects/{projectId}/servers/{serverId}": "deleteProjectServer",

  // Live MCP operations
  "post /projects/{projectId}/servers/{serverId}/doctor": "doctorServer",
  "post /projects/{projectId}/servers/{serverId}/validate": "validateServer",
  "post /projects/{projectId}/servers/{serverId}/export": "exportServer",
  "post /projects/{projectId}/servers/{serverId}/tools": "listServerTools",
  "post /projects/{projectId}/servers/{serverId}/tools/call": "callServerTool",
  "post /projects/{projectId}/servers/{serverId}/tools/call-with-account": "callServerTool",
  "post /projects/{projectId}/servers/{serverId}/prompts": "listServerPrompts",
  "post /projects/{projectId}/servers/{serverId}/prompts/get":
    "getServerPrompt",
  "post /projects/{projectId}/servers/{serverId}/resources":
    "listServerResources",
  "post /projects/{projectId}/servers/{serverId}/resources/read":
    "readServerResource",
  "post /projects/{projectId}/servers/{serverId}/skills": "listServerSkills",
  "post /projects/{projectId}/servers/{serverId}/skills/get": "getServerSkill",
  "post /projects/{projectId}/servers/{serverId}/skills/read-file":
    "readServerSkillFile",

  // Directory readiness
  "post /projects/{projectId}/servers/{serverId}/readiness-runs/claude":
    "startClaudeReadinessRun",
  "post /projects/{projectId}/servers/{serverId}/readiness-runs/openai":
    "startOpenAIReadinessRun",
  "post /projects/{projectId}/servers/{serverId}/readiness-runs/muse":
    "startMuseReadinessRun",
  "get /projects/{projectId}/readiness-runs": "listReadinessRuns",
  "get /projects/{projectId}/readiness-runs/{runId}": "getReadinessRun",
  "get /projects/{projectId}/readiness-runs/{runId}/report":
    "getReadinessReport",
  "post /projects/{projectId}/readiness-runs/{runId}/cancel":
    "cancelReadinessRun",
  "post /projects/{projectId}/readiness-runs/{runId}/resume":
    "resumeReadinessRun",

  // Directory submissions and the flows they rehearse
  "get /directory-flows": "listDirectoryFlows",
  "get /directory-flows/{flowId}": "getDirectoryFlow",
  "post /projects/{projectId}/directory-submissions":
    "createDirectorySubmission",
  "get /projects/{projectId}/directory-submissions": "listDirectorySubmissions",
  "get /projects/{projectId}/directory-submissions/{submissionId}":
    "getDirectorySubmission",
  "patch /projects/{projectId}/directory-submissions/{submissionId}":
    "updateDirectorySubmission",
  "delete /projects/{projectId}/directory-submissions/{submissionId}":
    "deleteDirectorySubmission",
  "post /projects/{projectId}/directory-submissions/{submissionId}/runs":
    "startDirectorySubmissionRun",
  "get /projects/{projectId}/directory-submissions/{submissionId}/results":
    "getDirectorySubmissionResults",
  "get /projects/{projectId}/directory-submissions/{submissionId}/handoff":
    "getDirectorySubmissionHandoff",
  "get /projects/{projectId}/directory-submissions/{submissionId}/findings":
    "listDirectorySubmissionFindings",
  "get /projects/{projectId}/directory-submissions/{submissionId}/findings/{checkId}":
    "getDirectorySubmissionFinding",
  "get /projects/{projectId}/directory-submissions/{submissionId}/export":
    "exportDirectorySubmission",
  "get /projects/{projectId}/directory-submissions/{submissionId}/events":
    "listDirectorySubmissionEvents",
  "post /projects/{projectId}/directory-submissions/{submissionId}/events":
    "recordDirectorySubmissionEvent",
  "get /projects/{projectId}/directory-submissions/{submissionId}/snapshots":
    "getDirectorySubmissionSnapshots",
  "post /projects/{projectId}/directory-submissions/{submissionId}/reviewer-attempts":
    "createDirectoryReviewerAttempt",
  "get /projects/{projectId}/directory-submissions/{submissionId}/reviewer-attempts":
    "listDirectoryReviewerAttempts",
  "get /projects/{projectId}/directory-submissions/{submissionId}/reviewer-attempts/{attemptId}":
    "getDirectoryReviewerAttempt",
  "post /projects/{projectId}/directory-submissions/{submissionId}/reviewer-attempts/{attemptId}/handoff": "createDirectoryReviewerHandoff",
  "post /projects/{projectId}/directory-submissions/{submissionId}/reviewer-attempts/{attemptId}/resume":
    "resumeDirectoryReviewerAttempt",
  "post /projects/{projectId}/directory-submissions/{submissionId}/reviewer-attempts/{attemptId}/cancel":
    "cancelDirectoryReviewerAttempt",
  "get /projects/{projectId}/directory-submissions/{submissionId}/test-plan":
    "getDirectorySubmissionTestPlan",
  "put /projects/{projectId}/directory-submissions/{submissionId}/test-plan":
    "saveDirectorySubmissionTestPlan",
  "get /projects/{projectId}/directory-submissions/{submissionId}/test-plan/draft":
    "draftDirectorySubmissionTestPlan",
  "get /projects/{projectId}/directory-submissions/{submissionId}/tool-tests":
    "getDirectorySubmissionToolTests",
  "get /projects/{projectId}/directory-submissions/{submissionId}/evals":
    "getDirectorySubmissionEvals",
  "patch /projects/{projectId}/directory-submissions/{submissionId}/evals":
    "setDirectorySubmissionEvals",
  "post /projects/{projectId}/directory-submissions/{submissionId}/evals/import":
    "importDirectorySubmissionTestCases",
  "get /projects/{projectId}/directory-submissions/{submissionId}/evals/export":
    "exportDirectorySubmissionTestCases",

  "get /projects/{projectId}/directory-submissions/{submissionId}/packs":
    "getPublishingPack",
  "post /projects/{projectId}/directory-submissions/{submissionId}/packs/generate":
    "generatePublishingPack",
  "patch /projects/{projectId}/directory-submissions/{submissionId}/packs":
    "updatePublishingPack",
  "post /projects/{projectId}/directory-submissions/{submissionId}/packs/verify-video":
    "verifyPublishingPackVideo",
  "post /projects/{projectId}/directory-submissions/{submissionId}/packs/revisions":
    "savePublishingPackRevision",
  "get /projects/{projectId}/directory-submissions/{submissionId}/packs/revisions":
    "listPublishingPackRevisions",
  "get /projects/{projectId}/directory-submissions/{submissionId}/packs/compare":
    "comparePublishingPack",
  "get /projects/{projectId}/directory-submissions/{submissionId}/packs/revisions/{number}/download":
    "downloadPublishingPack",

  // Persisted conformance runs
  "post /projects/{projectId}/servers/{serverId}/conformance-autofill": "autofillConformanceInputs",
  "post /projects/{projectId}/servers/{serverId}/conformance-runs":
    "startConformanceRun",
  "get /projects/{projectId}/conformance-runs": "listConformanceRuns",
  "get /projects/{projectId}/conformance-runs/{runId}": "getConformanceRun",
  "get /projects/{projectId}/conformance-runs/{runId}/report":
    "getConformanceReport",
  "get /projects/{projectId}/conformance-runs/{runId}/checks/{checkId}":
    "getConformanceCheck",

  // Clients
  "get /projects/{projectId}/clients": "listClients",
  "post /projects/{projectId}/clients": "createClient",
  "get /projects/{projectId}/clients/{client}": "getClient",
  "patch /projects/{projectId}/clients/{client}": "updateClient",
  "delete /projects/{projectId}/clients/{client}": "deleteClient",
  "post /projects/{projectId}/clients/{client}/servers": "setClientServers",
  "post /projects/{projectId}/clients/{client}/duplicate": "duplicateClient",

  // Project environments
  "get /projects/{projectId}/environments": "listEnvironments",
  "get /projects/{projectId}/environments/capabilities":
    "getEnvironmentCapabilities",
  "post /projects/{projectId}/environments": "createEnvironment",
  "post /projects/{projectId}/environments/ensure-adhoc":
    "ensureAdhocEnvironment",
  "post /projects/{projectId}/environments/{environmentId}/name":
    "nameEnvironment",
  "get /projects/{projectId}/environments/{environmentId}": "getEnvironment",
  "patch /projects/{projectId}/environments/{environmentId}":
    "updateEnvironment",
  "get /projects/{projectId}/environments/{environmentId}/resolve":
    "resolveEnvironment",
  "post /projects/{projectId}/environments/{environmentId}/archive":
    "archiveEnvironment",
  "post /projects/{projectId}/environments/{environmentId}/restore":
    "restoreEnvironment",

  // Agent Plugins (read-only)
  "get /projects/{projectId}/plugins": "listProjectPlugins",
  "get /plugin-versions/{pluginVersionId}": "getPluginVersion",

  // Cloud Skills (read-only)
  "get /projects/{projectId}/skills": "listProjectSkills",
  "get /projects/{projectId}/skills/{skillId}": "getProjectSkill",

  // Sandbox images
  "get /projects/{projectId}/images": "listImages",
  "post /projects/{projectId}/images": "createImage",
  "post /projects/{projectId}/images/validate": "validateImageBlueprint",
  "get /projects/{projectId}/images/{imageId}": "getImage",
  "patch /projects/{projectId}/images/{imageId}": "updateImage",
  "delete /projects/{projectId}/images/{imageId}": "deleteImage",
  "get /projects/{projectId}/images/{imageId}/builds": "listImageBuilds",
  "post /projects/{projectId}/images/{imageId}/build": "buildImage",
  "post /projects/{projectId}/images/{imageId}/promote": "promoteImage",
  "post /projects/{projectId}/images/{imageId}/use": "useImage",
  "post /projects/{projectId}/computer/reset": "resetComputer",

  // Eval suites and cases
  "get /projects/{projectId}/sessions": "listSessions",
  "get /projects/{projectId}/eval-suites": "listEvalSuites",
  "post /projects/{projectId}/eval-suites": "createEvalSuite",
  "post /projects/{projectId}/eval-suites/from-file": "syncFileOwnedEvalSuite",
  "get /projects/{projectId}/eval-suites/{suiteId}": "getEvalSuite",
  "get /projects/{projectId}/eval-suites/{suiteId}/run-disclosure":
    "getEvalRunDisclosure",
  "patch /projects/{projectId}/eval-suites/{suiteId}": "updateEvalSuite",
  "delete /projects/{projectId}/eval-suites/{suiteId}": "deleteEvalSuite",
  "patch /projects/{projectId}/eval-suites/{suiteId}/schedule":
    "setEvalSuiteSchedule",
  "get /projects/{projectId}/eval-suites/{suiteId}/runs": "listEvalSuiteRuns",
  "get /projects/{projectId}/eval-suites/{suiteId}/revisions":
    "listEvalSuiteRevisions",
  "get /projects/{projectId}/eval-suites/{suiteId}/stage-analytics":
    "listEvalSuiteStageAnalytics",
  "get /projects/{projectId}/eval-runs/{runId}/stage-analytics":
    "getEvalRunStageAnalytics",
  "get /projects/{projectId}/eval-runs/{runId}/gate": "getEvalRunGate",
  "get /projects/{projectId}/eval-runs/{runId}/route-facts":
    "getEvalRunRouteFacts",
  "get /projects/{projectId}/eval-runs/{runId}/server-facts":
    "getEvalRunServerFacts",
  "post /projects/{projectId}/eval-runs/{runId}/description-experiments":
    "proposeEvalDescriptionRewrite",
  "get /projects/{projectId}/eval-runs/{runId}/description-experiments":
    "listEvalDescriptionExperimentsForRun",
  "post /projects/{projectId}/eval-description-experiments/{experimentId}/start":
    "startEvalDescriptionExperiment",
  "get /projects/{projectId}/eval-description-experiments/{experimentId}":
    "getEvalDescriptionExperiment",
  "get /projects/{projectId}/eval-suites/{suiteId}/cases": "listEvalCases",
  "post /projects/{projectId}/eval-suites/{suiteId}/cases": "createEvalCase",
  "post /projects/{projectId}/eval-suites/{suiteId}/cases/batch":
    "createEvalCases",
  "post /projects/{projectId}/eval-suites/{suiteId}/cases/generate":
    "generateEvalCases",
  "post /projects/{projectId}/eval-suites/{suiteId}/cases/import":
    "importEvalCases",
  "get /projects/{projectId}/eval-suites/{suiteId}/cases/{caseId}":
    "getEvalCase",
  "patch /projects/{projectId}/eval-suites/{suiteId}/cases/{caseId}":
    "updateEvalCase",
  "delete /projects/{projectId}/eval-suites/{suiteId}/cases/{caseId}":
    "deleteEvalCase",

  // Eval runs
  "post /projects/{projectId}/eval-runs": "createEvalRun",
  "post /projects/{projectId}/eval-run-groups": "createEvalRunGroup",
  "post /projects/{projectId}/eval-suites/{suiteId}/environments":
    "attachEvalSuiteEnvironment",
  "get /projects/{projectId}/eval-runs/{runId}": "getEvalRun",
  "get /projects/{projectId}/eval-runs/{runId}/decision-summary":
    "getEvalRunDecisionSummary",
  "get /projects/{projectId}/eval-runs/{runId}/compare": "compareEvalRun",
  "post /projects/{projectId}/eval-runs/{runId}/cancel": "cancelEvalRun",
  "get /projects/{projectId}/eval-runs/{runId}/rerun-preview":
    "getEvalRunRerunPreview",
  "post /projects/{projectId}/eval-runs/{runId}/rerun": "rerunEvalRun",
  "post /projects/{projectId}/eval-runs/{runId}/gate-waivers":
    "createGateWaiver",
  "get /projects/{projectId}/eval-runs/{runId}/gate-waivers": "getGateWaiver",
  "delete /projects/{projectId}/eval-runs/{runId}/gate-waivers/{waiverId}":
    "revokeGateWaiver",
  "get /projects/{projectId}/eval-runs/{runId}/iterations":
    "listEvalRunIterations",
  "get /projects/{projectId}/eval-runs/{runId}/iterations/{iterationId}/trace":
    "getEvalIterationTrace",
  "get /projects/{projectId}/eval-runs/{runId}/iterations/{iterationId}/origin":
    "getEvalIterationOrigin",
  "post /projects/{projectId}/eval-benchmarks/plan": "planEvalBenchmark",
  "post /projects/{projectId}/eval-benchmarks/run": "runEvalBenchmark",
  "post /projects/{projectId}/eval-benchmarks/pin": "pinEvalBenchmarkJourney",
  "get /projects/{projectId}/eval-suites/{suiteId}/environments/{environmentId}/personas/{personaId}/accounts":
    "getEvalPersonaAccounts",
  "put /projects/{projectId}/eval-suites/{suiteId}/environments/{environmentId}/personas/{personaId}/accounts":
    "setEvalPersonaAccount",
  "get /projects/{projectId}/eval-coverage": "getEvalCoverage",
  "post /projects/{projectId}/eval-goals/decide": "decideEvalGoal",
  "post /projects/{projectId}/eval-goals/review": "reviewEvalGoals",
  "post /projects/{projectId}/eval-goals/explore": "exploreEvalGoals",
  "get /projects/{projectId}/eval-journeys": "listEvalJourneys",
  "post /projects/{projectId}/eval-journeys/estimate": "estimateEvalJourney",
  "post /projects/{projectId}/eval-journeys/run": "runEvalJourney",
  "post /projects/{projectId}/eval-journeys": "saveEvalJourney",
  "get /projects/{projectId}/eval-journeys/revisions/{revisionId}":
    "getEvalJourneyRevision",
  "get /projects/{projectId}/eval-suites/{suiteId}/cases/{caseId}/journey":
    "getEvalJourneyPin",
  "put /projects/{projectId}/eval-suites/{suiteId}/cases/{caseId}/journey":
    "adoptEvalJourney",
  "get /projects/{projectId}/eval-runs/{runId}/iterations/{iterationId}/steps":
    "getEvalRunSteps",


  // ── Studies ───────────────────────────────────────────────────────────────
  //
  // The canonical surface. The `/scenarios` and `/user-testing/scenarios`
  // rows below are their deprecated aliases, each still mapped to the
  // deprecated client method that calls it.
  "get /projects/{projectId}/studies": "listStudies",
  "get /projects/{projectId}/studies/{studyId}": "getStudy",
  "patch /projects/{projectId}/studies/{studyId}": "updateStudy",
  "get /projects/{projectId}/studies/{studyId}/sessions": "listStudySessions",
  "get /projects/{projectId}/studies/{studyId}/sessions/{sessionId}":
    "getStudySession",
  "get /projects/{projectId}/studies/{studyId}/metrics": "getStudyMetrics",
  "get /projects/{projectId}/studies/{studyId}/usage": "getStudyUsage",
  "get /projects/{projectId}/studies/{studyId}/findings": "listStudyFindings",
  "get /projects/{projectId}/studies/{studyId}/signals": "getStudySignals",
  "get /projects/{projectId}/studies/{studyId}/windows/{windowId}/insights":
    "getStudyInsights",
  "post /projects/{projectId}/studies/{studyId}/insights":
    "requestStudyInsights",
  "delete /projects/{projectId}/studies/{studyId}/insights":
    "cancelStudyInsights",
  "post /projects/{projectId}/studies/{studyId}/findings/{findingId}/dismiss":
    "dismissStudyFinding",
  "post /projects/{projectId}/studies/{studyId}/findings/{findingId}/undismiss":
    "undismissStudyFinding",
  "put /projects/{projectId}/studies/{studyId}/guest-execution":
    "setStudyGuestExecution",
  "post /projects/{projectId}/studies/{studyId}/rotate-link": "rotateStudyLink",
  "put /projects/{projectId}/studies/{studyId}/members": "upsertStudyMember",
  "delete /projects/{projectId}/studies/{studyId}/members/{memberIdOrEmail}":
    "removeStudyMember",
  "post /projects/{projectId}/studies/{studyId}/rebind": "rebindStudy",
  "put /projects/{projectId}/environments/{environmentId}/study":
    "publishStudy",
  "delete /projects/{projectId}/environments/{environmentId}/study":
    "unpublishStudy",
  // Scenarios and user testing: the DEPRECATED aliases of the studies rows
  // above. Each keeps its own client method, which calls its own old route.
  "get /projects/{projectId}/scenarios": "listScenarios",
  "get /projects/{projectId}/scenarios/{scenarioId}": "getScenario",

  // Goals (Swarms). Flag-gated beta, but the SDK carries them.
  "get /projects/{projectId}/goals": "listGoals",
  "get /projects/{projectId}/goals/{goalId}/runs": "listGoalRuns",
  "get /projects/{projectId}/goal-runs/{runId}": "getGoalRun",
  "get /projects/{projectId}/goal-runs/{runId}/sessions": "listGoalRunSessions",
  "post /projects/{projectId}/goals/{goalId}/runs": "launchGoalRun",
  "post /projects/{projectId}/goal-runs/{runId}/cancel": "cancelGoalRun",
  // Goals authoring — the create half of create -> run -> read.
  "get /projects/{projectId}/goals/{goalId}": "getGoal",
  "post /projects/{projectId}/goals": "createGoal",
  "patch /projects/{projectId}/goals/{goalId}": "updateGoal",
  "delete /projects/{projectId}/goals/{goalId}": "archiveGoal",
  "post /projects/{projectId}/goals/generate": "generateGoals",
  // The DEPRECATED `/journeys` aliases. Each keeps its own client method,
  // which calls its own old route — never the canonical one — so a caller on
  // the old SDK keeps receiving the old response shape.
  "get /projects/{projectId}/journeys": "listJourneys",
  "get /projects/{projectId}/journeys/{journeyId}/runs": "listJourneyRuns",
  "get /projects/{projectId}/journey-runs/{runId}": "getJourneyRun",
  "get /projects/{projectId}/journey-runs/{runId}/sessions":
    "listJourneyRunSessions",
  "post /projects/{projectId}/journeys/{journeyId}/runs": "launchJourneyRun",
  "post /projects/{projectId}/journey-runs/{runId}/cancel": "cancelJourneyRun",
  "get /projects/{projectId}/journeys/{journeyId}": "getJourney",
  "post /projects/{projectId}/journeys": "createJourney",
  "patch /projects/{projectId}/journeys/{journeyId}": "updateJourney",
  "delete /projects/{projectId}/journeys/{journeyId}": "archiveJourney",
  "post /projects/{projectId}/journeys/generate": "generateJourneys",
  "get /projects/{projectId}/personas": "listPersonas",
  "get /projects/{projectId}/personas/{personaId}": "getPersona",
  "post /projects/{projectId}/personas": "createPersona",
  "patch /projects/{projectId}/personas/{personaId}": "updatePersona",
  "delete /projects/{projectId}/personas/{personaId}": "deletePersona",
  "post /projects/{projectId}/personas/generate": "generatePersonas",

  // Project secrets. Write-only end to end: the two reads return metadata and
  // the three writes return metadata; no method on either side can produce a
  // value.
  "get /projects/{projectId}/secrets": "listSecrets",
  "get /projects/{projectId}/secrets/{secretId}": "getSecret",
  "post /projects/{projectId}/secrets": "createSecret",
  "patch /projects/{projectId}/secrets/{secretId}": "updateSecret",
  "delete /projects/{projectId}/secrets/{secretId}": "deleteSecret",
  "get /projects/{projectId}/swarms": "listSwarms",
  "get /projects/{projectId}/swarms/{swarmId}": "getSwarm",
  "post /projects/{projectId}/swarms": "createSwarm",
  "patch /projects/{projectId}/swarms/{swarmId}": "updateSwarm",
  "delete /projects/{projectId}/swarms/{swarmId}": "archiveSwarm",
  // The insights layer over runs. `get_swarms_overview` and the finding
  // operations KEPT their names; only the routes under them moved with the
  // noun, so the SDK method is the same on both spellings.
  "get /projects/{projectId}/goals-overview": "getSwarmOverview",
  "get /projects/{projectId}/goal-runs/{runId}/scorecard":
    "getGoalRunScorecard",
  "get /projects/{projectId}/goal-findings": "listSwarmFindings",
  "post /projects/{projectId}/goal-findings/{findingId}/dismiss":
    "dismissSwarmFinding",
  "post /projects/{projectId}/goal-findings/{findingId}/undismiss":
    "undismissSwarmFinding",
  "get /projects/{projectId}/journeys-overview": "getSwarmOverview",
  "get /projects/{projectId}/journey-runs/{runId}/scorecard":
    "getJourneyRunScorecard",
  "get /projects/{projectId}/journey-findings": "listSwarmFindings",
  "post /projects/{projectId}/journey-findings/{findingId}/dismiss":
    "dismissSwarmFinding",
  "post /projects/{projectId}/journey-findings/{findingId}/undismiss":
    "undismissSwarmFinding",
  // Evaluation reports (beta).
  "get /report-event-status": "getReportEventStatus",
  "post /projects/{projectId}/reports/{reportId}/event-subscriptions": "subscribeReportEvents",
  "post /projects/{projectId}/reports/{reportId}/event-subscriptions/unsubscribe": "unsubscribeReportEvents",
  "post /projects/{projectId}/reports": "createReport",
  "get /projects/{projectId}/reports": "listReports",
  "get /projects/{projectId}/reports/{reportId}": "getReport",
  "post /projects/{projectId}/reports/{reportId}/continue": "continueReport",
  "post /projects/{projectId}/eval-runs/{runId}/insights":
    "requestEvalRunInsights",
  "delete /projects/{projectId}/eval-runs/{runId}/insights":
    "cancelEvalRunInsights",
  "post /projects/{projectId}/eval-runs/{runId}/findings/build":
    "buildEvalRunFindings",
  "post /projects/{projectId}/eval-runs/{runId}/backtest": "backtestEvalRun",
  "post /projects/{projectId}/eval-runs/{runId}/judge/backtest":
    "backtestEvalRunJudge",
  "post /projects/{projectId}/eval-runs/{runId}/judge": "requestEvalRunJudge",
  "get /organizations/{organizationId}/eval-check-repos": "listEvalCheckRepos",
  "post /organizations/{organizationId}/eval-check-repos":
    "connectEvalCheckRepo",
  "get /projects/{projectId}/swarm-runs/{swarmRunId}/insights":
    "getSwarmRunInsights",
  "post /projects/{projectId}/swarm-runs/{swarmRunId}/insights":
    "requestSwarmRunInsights",
  "delete /projects/{projectId}/swarm-runs/{swarmRunId}/insights":
    "cancelSwarmRunInsights",
  // One swarm run, and its sessions across its goal runs.
  "get /projects/{projectId}/swarm-runs/{swarmRunId}": "getSwarmRun",
  "get /projects/{projectId}/swarm-runs/{swarmRunId}/sessions":
    "listSwarmRunSessions",
  "get /projects/{projectId}/tool-errors": "getToolErrors",
  // Launching, planning, stopping and resuming a whole swarm run.
  "post /projects/{projectId}/swarm-runs": "launchSwarmRun",
  "post /projects/{projectId}/swarm-runs/plan": "planSwarmRun",
  "post /projects/{projectId}/swarm-runs/{swarmRunId}/stop": "stopSwarmRun",
  "post /projects/{projectId}/swarm-runs/{swarmRunId}/resume":
    "resumeSwarmRun",
  "post /projects/{projectId}/swarm-runs/{swarmRunId}/judge":
    "requestSwarmRunJudge",
  // The DEPRECATED `/waves` aliases, each on its own client method calling
  // its own old route.
  "get /projects/{projectId}/waves/{waveId}/insights": "getWaveInsights",
  "post /projects/{projectId}/waves/{waveId}/insights": "requestWaveInsights",
  "delete /projects/{projectId}/waves/{waveId}/insights": "cancelWaveInsights",
  // The planning read that makes the static agent surfaces survivable.
  "get /projects/{projectId}/capabilities": "getCapabilities",
  // User testing — everything you do with a scenario once it exists.
  "get /projects/{projectId}/user-testing/scenarios/{scenarioId}":
    "getUserTestingScenario",
  "patch /projects/{projectId}/user-testing/scenarios/{scenarioId}":
    "updateUserTestingScenario",
  "get /projects/{projectId}/user-testing/scenarios/{scenarioId}/sessions":
    "listUserTestingSessions",
  "get /projects/{projectId}/user-testing/scenarios/{scenarioId}/sessions/{sessionId}":
    "getUserTestingSession",
  "get /projects/{projectId}/user-testing/scenarios/{scenarioId}/metrics":
    "getUserTestingMetrics",
  "get /projects/{projectId}/user-testing/scenarios/{scenarioId}/usage":
    "getUserTestingUsage",
  "get /projects/{projectId}/user-testing/scenarios/{scenarioId}/findings":
    "listUserTestingFindings",
  "get /projects/{projectId}/user-testing/scenarios/{scenarioId}/signals":
    "getUserTestingSignals",
  "get /projects/{projectId}/user-testing/scenarios/{scenarioId}/windows/{windowId}/insights":
    "getUserTestingInsights",
  "post /projects/{projectId}/user-testing/scenarios/{scenarioId}/insights":
    "requestUserTestingInsights",
  "delete /projects/{projectId}/user-testing/scenarios/{scenarioId}/insights":
    "cancelUserTestingInsights",
  "post /projects/{projectId}/user-testing/scenarios/{scenarioId}/findings/{findingId}/dismiss":
    "dismissUserTestingFinding",
  "post /projects/{projectId}/user-testing/scenarios/{scenarioId}/findings/{findingId}/undismiss":
    "undismissUserTestingFinding",
  "put /projects/{projectId}/user-testing/scenarios/{scenarioId}/guest-execution":
    "setUserTestingGuestExecution",
  "post /projects/{projectId}/user-testing/scenarios/{scenarioId}/rotate-link":
    "rotateUserTestingLink",
  "get /projects/{projectId}/shares/{resourceType}/{resourceId}":
    "getShareSettings",
  "patch /projects/{projectId}/shares/{resourceType}/{resourceId}":
    "setShareMode",
  "post /projects/{projectId}/shares/{resourceType}/{resourceId}/rotate-link":
    "rotateShareLink",
  "put /projects/{projectId}/user-testing/scenarios/{scenarioId}/members":
    "upsertUserTestingMember",
  "delete /projects/{projectId}/user-testing/scenarios/{scenarioId}/members/{memberIdOrEmail}":
    "removeUserTestingMember",
  "post /projects/{projectId}/user-testing/scenarios/{scenarioId}/rebind":
    "rebindUserTestingScenario",

  // Scenarios (user testing)
  "put /projects/{projectId}/environments/{environmentId}/scenario":
    "publishScenario",
  "delete /projects/{projectId}/environments/{environmentId}/scenario":
    "unpublishScenario",

  // MCP App widget render
  "post /projects/{projectId}/servers/{serverId}/widgets/render":
    "renderServerWidget",
  "post /projects/{projectId}/servers/{serverId}/widget-sessions":
    "createServerWidgetSession",
  "get /projects/{projectId}/servers/{serverId}/widget-sessions/{id}/snapshot":
    "getServerWidgetSessionSnapshot",
  "post /projects/{projectId}/servers/{serverId}/widget-sessions/{id}/action":
    "executeServerWidgetSessionAction",
  "post /projects/{projectId}/servers/{serverId}/widget-sessions/{id}/scripted-step":
    "executeServerWidgetSessionStep",
  "delete /projects/{projectId}/servers/{serverId}/widget-sessions/{id}":
    "closeServerWidgetSession",

  // Agent Playground
  "post /chat-sessions/messages": "sendChatMessage",
  "get /chat-sessions/turns/{turnId}/approvals": "getChatTurnApprovals",
  "post /chat-sessions/turns/{turnId}/approvals": "respondToChatTurnApproval",
  "get /chat-sessions/turns/{turnId}/inputs": "getChatTurnInputs",
  "post /chat-sessions/turns/{turnId}/inputs": "respondToChatTurnInput",
  "get /chat-sessions/{sessionId}": "getChatSession",
  "get /chat-sessions/{sessionId}/trace": "getChatSessionTrace",
  // Session exports
  "post /projects/{projectId}/session-exports": "requestSessionExport",
  "get /projects/{projectId}/session-exports/{exportId}": "getSessionExport",
  // Export destinations: an organization's own bucket for session exports.
  "get /organizations/{organizationId}/export-destinations":
    "listExportDestinations",
  "post /organizations/{organizationId}/export-destinations":
    "createExportDestination",
  "get /organizations/{organizationId}/export-destinations/{destinationId}":
    "getExportDestination",
  "patch /organizations/{organizationId}/export-destinations/{destinationId}":
    "updateExportDestination",
  "delete /organizations/{organizationId}/export-destinations/{destinationId}":
    "deleteExportDestination",
  "post /organizations/{organizationId}/export-destinations/{destinationId}/test":
    "testExportDestination",

  // Tunnels
  "post /projects/{projectId}/tunnels": "createTunnel",
  "post /projects/{projectId}/tunnels/{serverId}/close": "closeTunnel",
};

/**
 * Routes the SDK deliberately does NOT expose, and why.
 *
 * Each reason has to survive the question "why would a program not want to
 * call this?" — "we didn't get to it" is not an answer, it is a backlog item,
 * and it belongs in the map above with a method written for it.
 */
const EXCLUDED_FROM_SDK: Readonly<Record<string, string>> = {
  "get /projects/{projectId}/agent/jobs/{jobId}":
    "Durable headless-agent transport used by surface-core for Slack/Discord; the SDK does not expose the service-credential-only agent entry point.",
  "post /projects/{projectId}/agent/jobs/{jobId}/cancel":
    "Durable headless-agent cancellation companion to the service-credential-only agent endpoint; surface clients own its job lifecycle.",
  // The DEPRECATED `/hosts` aliases. Their canonical `/clients` twins are in
  // the map above and are what the SDK's contract covers. The SDK does still
  // reach these paths — `listHosts`…`duplicateHost` remain as executable
  // compatibility delegates on their old DTOs — but those methods are not the
  // client's coverage of a route, they are the client's memory of one. Mapping
  // the alias here to the deprecated method would make the deprecated surface
  // look like an equal second way in, which is the thing the rename is meant to
  // end.
  "get /projects/{projectId}/hosts":
    "Deprecated alias of `GET /clients`; the SDK's `listHosts` is a compatibility delegate, not this route's contract.",
  "post /projects/{projectId}/hosts":
    "Deprecated alias of `POST /clients`; see `GET /projects/{projectId}/hosts`.",
  "get /projects/{projectId}/hosts/{hostId}":
    "Deprecated alias of `GET /clients/{client}`; see `GET /projects/{projectId}/hosts`.",
  "patch /projects/{projectId}/hosts/{hostId}":
    "Deprecated alias of `PATCH /clients/{client}`, and deliberately weaker: it keeps the pre-rename tokenless contract, so it cannot express the compare-and-set write the canonical route requires.",
  "delete /projects/{projectId}/hosts/{hostId}":
    "Deprecated alias of `DELETE /clients/{client}`; see `GET /projects/{projectId}/hosts`.",
  "post /projects/{projectId}/hosts/{hostId}/servers":
    "Deprecated alias of `POST /clients/{client}/servers`, without the required config token.",
  "post /projects/{projectId}/hosts/{hostId}/duplicate":
    "Deprecated alias of `POST /clients/{client}/duplicate`; see `GET /projects/{projectId}/hosts`.",
  "post /projects/{projectId}/agent":
    "The headless agent turn. Reachable only with a chat-surface service credential (Slack/Discord), and it spends hosted-model credits per call — an SDK method would advertise a capability an sk_ key does not have.",
  "post /projects/{projectId}/model-leases":
    "Transport plumbing for the SDK's `mcpjam/*` model provider, which mints, renews and revokes leases inside its own `fetch`. The SDK DOES call this route — but a lease is only usable by something that then speaks the vendor wire protocol to `proxyBaseUrl`, tracks `expiresAt`, and re-mints on a budget denial, which is exactly what the provider exists to do. A client method would hand a caller a raw credential and no way to spend it.",
  "post /projects/{projectId}/model-leases/revoke":
    "The teardown half of the above; `releaseMcpjamModelLeases()` calls it. See `POST /projects/{projectId}/model-leases`.",
  "get /agent-ops":
    "The agent's own operation registry, serialized for the org-settings Capabilities page. It describes the tools THIS build offers its agent — an implementation detail whose shape changes with every tool added, not a contract to program against.",
  "get /harness/{harnessId}/builtin-tools":
    "Static published-package metadata about a harness's NATIVE tools, which are not callable through MCPJam. Display-only for the UI; an SDK method would imply they can be invoked.",
  "get /built-in-tools/{builtInToolId}/definitions":
    "The `browser_*` tool definitions as the MODEL is shown them, read by the Tools pane and the Raw request preview so neither has to keep a hand-written copy of schemas that are built at turn time. They describe an in-turn capability rather than anything an SDK caller can invoke, and their wording changes with the prompt engineering — an SDK method would publish that as a contract.",
  "get /harness/{harnessId}/capabilities":
    "Which runtime surfaces THIS build's harness adapter can pause on, read by the host editor so the approval switch reflects the transport actually installed. It moves with a server flag rather than a release, so an SDK method would publish a value no caller could pin.",
  "get /host-catalog":
    "Unauthenticated static host-compat metadata. The SDK already fetches it through `fetchHostCompatCatalog`, which needs no client and no credential — routing it through the authenticated client would be a step backwards.",
  "get /trace-exports/otlp":
    "OTLP/JSON bulk export whose pagination lives in RESPONSE HEADERS so the body stays a valid ExportTraceServiceRequest. The client's typed-JSON request path cannot express that; the endpoint is meant for an OTLP collector, not for a program holding a client.",
  "post /projects/{projectId}/proposed-actions/{actionId}/execute":
    "Executes an action a human approved in a chat surface. Reachable only with the bot's service credential, and its actionId is minted server-side per proposal — it has no meaning to an SDK caller.",
  "post /projects/{projectId}/servers/{serverId}/check-oauth":
    "An interactive OAuth probe for the Inspector UI's connect flow, whose result only makes sense to something that can then open a browser.",
  "post /projects/{projectId}/servers/{serverId}/oauth/import-tokens":
    "The deprecated alias of `PUT .../accounts/{account}`, which `uploadServerAccountTokens` calls. A second method for the same upload would only outlive the alias's sunset.",
  "post /projects/{projectId}/eval-ingest/capabilities":
    "Authenticated SDK reporting capability negotiation is owned by the reporter.",
  "post /projects/{projectId}/eval-ingest/pay-iteration":
    "Iteration payment is owned by the SDK payEvalIteration transport before callback execution.",
  "post /projects/{projectId}/eval-ingest/start-run":
    "Run identity is owned by the SDK's startEvalRun transport before execution; it is not a separate PlatformApiClient operation.",
  "post /projects/{projectId}/eval-ingest/runs/evaluations":
    "Advisory case-run persistence is owned by the SDK reporter, alongside report terminalization.",
  "post /projects/{projectId}/eval-ingest/report":
    "SDK eval-result INGESTION. Already covered by the SDK's reporter, which owns the payload shape end to end; a second, lower-level way to post the same body would let the two drift.",
  "post /projects/{projectId}/eval-ingest/runs/start":
    "Incremental-ingestion transport, driven by the SDK's reporter rather than by a caller assembling batches by hand.",
  "post /projects/{projectId}/eval-ingest/runs/iterations":
    "Incremental-ingestion transport; the reporter owns the batching.",
  "post /projects/{projectId}/eval-ingest/runs/finalize":
    "Incremental-ingestion transport; the reporter closes the run it opened.",
  "post /projects/{projectId}/eval-ingest/artifacts/upload-url":
    "Mints a short-lived artifact upload URL as part of the ingestion handshake. Useless outside it, and a standalone method would hand out signed URLs on request.",
  "post /projects/{projectId}/eval-ingest/artifacts":
    "Stores one artifact's raw bytes (widget evidence too large to report inline) for the SDK reporter, which owns when an artifact is needed; the storage id it returns only means something inside that report.",
  "post /projects/{projectId}/conformance-ingest/report":
    "SDK conformance-run INGESTION. Already covered by `reportConformanceRun`; a second, lower-level client method would let the two drift.",
  "post /projects/{projectId}/conformance-ingest/runs/start":
    "Incremental conformance ingestion, driven by the SDK reporter.",
  "post /projects/{projectId}/conformance-ingest/runs/reports":
    "Incremental conformance ingestion; one suite report per call.",
  "post /projects/{projectId}/conformance-ingest/runs/heartbeat":
    "Keeps a long-running uploaded conformance run from looking stale.",
  "post /projects/{projectId}/conformance-ingest/runs/finalize":
    "Closes the incremental conformance ingest the reporter opened.",
  "put /projects/{projectId}/shares/{resourceType}/{resourceId}/members":
    "Share member upsert stays REST-only for now.",
  "delete /projects/{projectId}/shares/{resourceType}/{resourceId}/members/{memberIdOrEmail}":
    "Share member removal stays REST-only for now.",
  "post /projects/{projectId}/otlp/v1/traces":
    "OTLP/HTTP trace receiver for an MCP server's OpenTelemetry exporter, authenticated by a producer credential rather than a user; exporters speak OTLP, not this client.",
  "get /projects/{projectId}/production/counts":
    "Production traffic review counts for the PT-1 pilot behind production-traffic-enabled; a client method follows the dashboard decision.",
  "get /projects/{projectId}/production/calls":
    "Production traffic call list with review reasons for the PT-1 pilot; its client method is designed with the dashboard and case creation.",
  "get /projects/{projectId}/production/credentials":
    "Lists a project's producer credentials for its admins during the PT-1 pilot; credential management stays REST-only until the settings UI.",
  "post /projects/{projectId}/production/credentials":
    "Issues a producer credential whose token is shown once; an admin action kept off the agent surfaces so no tool output ever carries the token.",
  "post /projects/{projectId}/production/credentials/{credentialId}/rotate":
    "Rotates a producer credential with an overlap window; like issuing, it returns a token once and stays an admin REST action.",
  "delete /projects/{projectId}/production/credentials/{credentialId}":
    "Revokes a producer credential so the next OTLP batch is refused; an exposure-reducing admin action with no SDK caller yet.",
  "put /projects/{projectId}/production/ingest":
    "Turns a project's production traffic ingest on or off for the PT-1 pilot; the project setting moves into the dashboard's settings later.",
};

describe("/api/v1 -> SDK coverage", () => {
  const routes = appInventory();
  const mapped = new Set(Object.keys(ROUTE_TO_SDK));
  const excluded = new Set(Object.keys(EXCLUDED_FROM_SDK));

  it("covers every route exactly once", () => {
    const unmapped = [...routes]
      .filter((route) => !mapped.has(route) && !excluded.has(route))
      .sort();
    expect(
      unmapped,
      `/api/v1 routes with no SDK client method — add one, or an EXCLUDED_FROM_SDK reason:\n  ${unmapped.join(
        "\n  ",
      )}`,
    ).toEqual([]);

    const both = [...mapped].filter((route) => excluded.has(route)).sort();
    expect(
      both,
      `Routes claimed by BOTH maps — the partition must be disjoint:\n  ${both.join(
        "\n  ",
      )}`,
    ).toEqual([]);
  });

  it("has no stale entries in either map", () => {
    const stale = [...mapped, ...excluded]
      .filter((route) => !routes.has(route))
      .sort();
    expect(
      stale,
      `Map entries for routes that no longer exist (renamed? removed?):\n  ${stale.join(
        "\n  ",
      )}`,
    ).toEqual([]);
  });

  it("names methods that actually exist on the SDK client", () => {
    // The point of the file. A map entry is a claim; this is the proof.
    // Walk the CHAIN, not just own properties. If `PlatformApiClient` ever
    // extends a base class, an inherited-but-perfectly-callable method would
    // read as missing and this ratchet would fail for a reason that has
    // nothing to do with coverage.
    const available = new Set<string>();
    for (
      let proto: object | null = PlatformApiClient.prototype;
      proto && proto !== Object.prototype;
      proto = Object.getPrototypeOf(proto)
    ) {
      for (const name of Object.getOwnPropertyNames(proto)) available.add(name);
    }
    const missing = Object.entries(ROUTE_TO_SDK)
      .filter(([, method]) => !available.has(method))
      .map(([route, method]) => `${route} -> ${method}()`)
      .sort();
    expect(
      missing,
      `ROUTE_TO_SDK names PlatformApiClient methods that do not exist:\n  ${missing.join(
        "\n  ",
      )}`,
    ).toEqual([]);
  });

  it("gives every exclusion a substantive reason", () => {
    for (const [route, reason] of Object.entries(EXCLUDED_FROM_SDK)) {
      expect(reason.length, `${route} needs a real reason`).toBeGreaterThan(40);
    }
    // One sentence copy-pasted across every entry is a derived map wearing a
    // literal's clothes, which defeats the purpose of writing it out.
    const reasons = Object.values(EXCLUDED_FROM_SDK);
    expect(new Set(reasons).size).toBeGreaterThan(reasons.length / 2);
  });
});

describe("authoring SDK requests", () => {
  it.each(["completed", "failed", "cancelled"])(
    "handles %s without committing unsuccessful jobs",
    async (status) => {
      const requests: Array<{ url: string; method: string }> = [];
      const client = new PlatformApiClient({
        baseUrl: "https://example.test/api/v1",
        getAuth: async () => "test-token",
        fetch: async (url, init) => {
          requests.push({ url: String(url), method: init?.method ?? "GET" });
          const data =
            requests.length === 1
              ? { jobId: "job" }
              : requests.length === 2
              ? { status, error: "Declared job error" }
              : { created: [] };
          return Response.json(data);
        },
      });
      const result = client.generateEvalCases({
        projectId: "p",
        suiteId: "s",
        body: {},
      });
      if (status === "completed")
        await expect(result).resolves.toEqual({ created: [] });
      else await expect(result).rejects.toThrow("Declared job error");
      expect(requests[1]).toEqual({
        method: "GET",
        url: "https://example.test/api/v1/projects/p/eval-suites/s/authoring/job",
      });
      if (status === "completed")
        expect(requests[2]).toEqual({
          method: "POST",
          url: "https://example.test/api/v1/projects/p/eval-suites/s/authoring/job/commit",
        });
      else expect(requests).toHaveLength(2);
    },
  );
});
