/**
 * The agent parity map: for every backend function the app calls, whether
 * agents can do the same, and if not, why.
 *
 * The rule: anything you can do in the product, agents can do too, through
 * REST, the SDK, MCP and the CLI, except what is not worth exposing, which
 * gets a recorded reason here. Reads count as well as writes, because an agent
 * needs the reads to check what a write did.
 *
 * Most functions need no entry: a function a v1 route file names is
 * reachable, and the route → client method → operation → MCP/CLI links are
 * each checked by their own tests (`sdk-coverage.test.ts`, the SDK's
 * `client-method-operation-coverage.test.ts`, and the MCP and CLI binding
 * tests). `agent-parity.test.ts` fails when the app names a function that
 * none of this accounts for.
 *
 * What this cannot see. It works at the level of function NAMES:
 * - Arguments. A route that calls the right function the wrong way (the eval
 *   insights route once requested the legacy analysis where the app requests
 *   `mode: "findings"`) reads as reachable.
 * - Compositions. When the app chains calls (build findings, wait, then
 *   analyze), each call can be reachable while the sequence is not obvious to
 *   an agent. Say so in the operations' descriptions.
 * - Features the Inspector server serves itself, outside the v1 routes.
 * - REST-only routes. A function a v1 route names counts as reachable even
 *   when the SDK leaves that route out (`EXCLUDED_FROM_SDK` in
 *   `sdk-coverage.test.ts`), so MCP and the CLI cannot call it.
 * A passing test does not mean agents can do everything the app does.
 *
 * The repo is public: reasons here are one line, with no internal detail.
 */

/**
 * Strings shaped `prefix:name` that are not backend functions. An entry
 * exempts every string with that prefix, a whole backend module if one is
 * ever named the same, so each says what the strings are.
 */
export const NOT_BACKEND_PREFIXES: Readonly<Record<string, string>> = {
  about: "`about:blank`, a browser URL",
  auditevents: "WorkOS audit log action names",
  check: "eval step picker check ids",
  connection: "server facts row keys",
  discovery: "server facts row keys",
  draft: "new test case sentinel ids, never stored",
  judge: "suite grading model keys",
  lc: "canvas builder option strings",
  match: "suite grading model keys",
  mode: "tool choice picker values",
  node: "Node built-in module specifiers in test fixtures",
  preset: "host capability catalog preset ids",
  read: "OAuth scope names",
  route: "case scorecard and case spine keys",
  scenario: "raw data export section keys",
  style: "eval helper fallback labels",
  swarm: "raw data export section keys",
  toolCalls: "suite grading model keys",
  vite: "Vite runtime event names",
  widget: "eval step picker widget check ids",
};

// These routes have no UI caller, so the app scan alone cannot guard them.
export const HELD_CONNECTOR_OPERATIONS = {
  "webClientTurns:heldLeases": "list_held_connectors",
  "webClientTurns:settleHeldSend": "settle_held_send",
};

/**
 * App calls whose capability agents reach through a DIFFERENT function: the
 * backend function → the operation that covers it.
 */
export const COVERED: Readonly<Record<string, string>> = {
  "testSuites:estimateSuiteRunCredits": "estimate_eval_journey",
  "testSuites:getTestIterationGoalJudge": "list_eval_run_iterations",
};

/**
 * App calls agents should not have: a function, or `module:*` for a whole
 * module → a one-line reason.
 */
export const NOT_EXPOSED: Readonly<Record<string, string>> = {
  "servers:setAccountSharing":
    "Only a project admin in Inspector can consent to sharing a sign-in or allowing local token delivery.",
  "conformanceTaskProgress:load":
    "Only the owner can restore a checkpoint from an active Tasks run started in Inspector.",
  "conformanceTaskProgress:save":
    "Only the owner can checkpoint an active Inspector Tasks run for browser recovery.",
  "testSuites:getJourneyPin":
    "Signed-in Preview selection for the Benchmark dialog. Agents read explicit pins.",
  "testSuites:addJourney":
    "Signed-in Preview authoring transaction. Agents retain the scoped adoption contract.",
  "testSuites:listEvalScenarios":
    "Private member-only Evals Preview authoring index; B1 scenario revisions are deliberately unavailable to delegated API actors.",
  "testSuites:getEvalScenarioRevision":
    "Private member-only Evals Preview authoring read; includes private plans which are deliberately unavailable to delegated API actors.",
  "testSuites:saveEvalScenarioRevision":
    "Private member-only Evals Preview authoring save; does not launch or adopt revisions into suites.",
  "testSuites:getTestIterationImportOrigin":
    "Private member-only source-session provenance in Evals Preview. Public API has its own project-scoped origin read.",
  "conformancePosts:*":
    "Personal hosted trigger settings. Agents provide their own POST input.",
  "conformancePostsNode:*":
    "Stores the signed-in user's POST credentials. Agents provide their own POST input.",
  "serverSkills:manualSkillReport":
    "Signed-in Preview run history for manual and Journey skills; this panel does not start a run.",
  "serverSkills:getEvalSkillEvidence":
    "Member-only drill-down into saved Journey evidence. Agent launch approval does not grant access to stored file history.",
  "featureAvailability:getProjectEvalsPreview":
    "Follows the active project in Inspector. Agents discover organization flags through /v1/me/features, and preview handlers check access to the target project.",
  "serverSkills:listEvalServerSkillVersions":
    "Shows exact versions in the signed-in Evaluate Skills picker; shared server skill confirmation requires a user session.",
  "climbs:findingReason":
    "Only a member in Preview sees the observation. Agents receive the objective, not private review context.",
  "climbs:experimentLaunchEnabled":
    "The member UI checks whether to offer Preview starts. Launch enforces the same project flags.",
  "climbs:journeySourceEligibility":
    "Gates the signed-in Journey Preview action. Starting a Climb checks the saved source independently.",
  "testSuites:findSuiteRunByIdempotencyKey":
    "Recovers a signed-in member’s Journey from its original launch key. Agent launches check replay internally.",
  "climbRounds:setDecision": "Only a member overrules a round.",
  "reviewQueue:similarSessions": "Only a reviewer compares sessions from their own notes after revealing outcomes.",
  "evalRunStarts:reviewBenchmarkApproval": "Only the member sees full case and environment details. Hosted status returns a bounded selection instead.",
  "evalRunStarts:decideBenchmarkApproval": "Only a member may grant or decline spending in Inspector.",
  "evalRunStarts:withdrawBenchmarkApproval": "Only a member may withdraw spending approval in Inspector.",
  "reviewFindings:decide": "Only a member decides which findings are real.",
  "reviewFindings:undo": "Only a member decides which findings are real.",
  "reviewFindings:getResolution": "Only members can inspect private verification evidence.",
  "reviewFindings:proposeFindingEvaluator":
    "Agents get the same draft through proposeHostedFindingEvaluator, which rechecks history access on every request.",
  "reviewFindings:verifyFix": "Only a member can confirm a fix after reviewing traces.",
  "testSuites:addFindingCheck": "Only a member can link an assertion to a private finding.",
  "eventSubscriptions:get":
    "Playground rechecks permission before sending a live event to an open chat. Background runs check the same subscription before dispatch.",
  "eventSubscriptions:access":
    "Gates the signed-in Events UI and supplies the allowlist for its inbox token; Events operations enforce access independently",
  "harnessApprovalCancellation:stoppedTurnBlocksSend":
    "Shows the signed-in owner whether they can send from a stopped Playground chat; the execution endpoint enforces its own admission",
  "harnessApprovalCancellation:stoppedTurnInOtherChat":
    "Warns the signed-in owner in a new Playground chat that a write they stopped elsewhere has an unknown result; agent turns do not open chats beside a stopped one",
  "harnessApprovalCancellation:confirmStoppedTurnsChecked":
    "Records the person's own acknowledgement of that warning; the stopped chats stay fenced",
  "chatSessions:recordBrowserArtifacts":
    "Writes the person's own Playground decisions onto their saved turn as they happen; agents read them with get_chat_session_trace",
  "chatSessionAppActivity:record":
    "Saves what an App did in the person's own Playground chat, from their browser, for trace export; agents read it in exported traces",
  "projectAccessRequests:requestProjectAccess":
    "A person asks from the screen a project link shows when they lack access; agents work in projects they already belong to",
  "projectAccessRequests:getProjectAccessRequest":
    "Feeds the page an owner opens from the request email or bell to approve it; agents do not decide access requests",
  "projectAccessRequests:decideProjectAccessRequest":
    "Grants a person access to a project and can add them to the organization; owners decide in the app or from the email",
  "directChatHistory/multiModelGroups:actOnCurrentMultiModelGroup":
    "Group rename, pin, and archive are flag-gated Sessions rail actions. The public API works with individual sessions",
  "chatSessionPromote:findSimilarPlaygroundPrompt":
    "Drives the Playground's repeat-prompt tip; agents save a prompt as a test case directly instead of being nudged",
  "serverFeatureEvidence:getForServer":
    "Feeds the server canvas page, behind the server-canvas flag; an agent route follows if agents need the same saved evidence",
  "organizations:getDesktopDomains":
    "Preview of an admin-only desktop network setting. Agent access will follow.",
  "organizations:setDesktopDomains":
    "Preview of an admin-only desktop network setting. Agent access will follow.",
  "credentials:getCredentialExportPolicy":
    "Organization security setting; agents see its effect when a credential delivery is refused",
  "credentials:setCredentialExportPolicy":
    "Organization security setting that controls where credentials can go; only admins change it, in the app",
  "webClients:*":
    "Claude web and ChatGPT web accounts, behind the web-clients-enabled flag; their v1 routes follow with the web account API",
  "webClientSuites:*":
    "A suite's Claude web and ChatGPT web account choices, behind the web-clients-enabled flag; their v1 routes follow with the web account API",
  "webClientReconnect:*":
    "Runs waiting for a Claude web or ChatGPT web sign-in, behind the web-clients-enabled flag; their v1 routes follow with the web account API",
  "workOrganizations:getSignupCompanyStep":
    "Onboarding and settings UI; agent routes later",
  "workOrganizations:resolveSignupCompany":
    "Onboarding and settings UI; agent routes later",
  "workOrganizations:completeCompanyStep":
    "Onboarding and settings UI; agent routes later",
  "projectAccessRequests:listForOrganization":
    "Onboarding and settings UI; agent routes later",
  "customJudgePreviewAuth:listCustomJudgePreviewIterations":
    "Past iterations to try a custom judge draft on, behind the evaluator-library flag; a v1 route follows with custom judge authoring",
  "customJudgePreview:previewCustomJudge":
    "Tries an unsaved custom judge draft on a past iteration, behind the evaluator-library flag; a v1 route follows with custom judge authoring",
  "goalCompletion:judgeEvidenceSummary":
    "The grade disclosure is app-only until verified evidence is available through the public API",
  "goalCompletionAction:judgeEvidenceText":
    "On-demand trace replay for the grade viewer, pending a public verified evidence read",
  "swarmJudge:requestSwarmSessionAutomaticJudge":
    "Automatic grading is a persisted run-policy side effect, not an operation agents initiate from a session view",
  "swarmJudge:requestSwarmSessionJudge":
    "Re-grades a session that already has a verdict, which stays in the app for now; agents grade sessions without one with request_swarm_run_judge",
  "billing:sendOwnerCreditRequest":
    "Only a signed-in member can email owners to request credits or an upgrade; scoped credentials cannot send these requests",
  "billing:createOrganizationCheckoutSession":
    "The upgrade page's embedded card form; an agent upgrade route that returns a Stripe link for a person to confirm follows with agent billing",
  "billing/planChange:previewOrganizationPlanChange":
    "The prorated charge shown before a plan change; a v1 route follows with agent billing",
  "swarmJudge:getSwarmSessionJudgeEligibility":
    "Feeds the Inspector session grading controls; the agent interface has no per-session grading UI",
};

/**
 * The length of `backlog.json`: app calls from before this check existed,
 * each one undecided. Follow-up tasks per feature family expose an entry or
 * move it into `COVERED` or `NOT_EXPOSED`, then delete it here and lower this
 * number. It never goes up.
 */
export const BACKLOG_MAX = 311;
