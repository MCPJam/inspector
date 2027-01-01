/**
 * A fictional evaluation report ("Acme Notes") for the report reader, the
 * section models and the print document. Judge and client models use
 * obviously fake values.
 */
import {
  EVALUATION_REPORT_CHECKPOINTS,
  type EvaluationReport,
  type EvaluationReportJudge,
  type EvaluationReportRun,
} from "@mcpjam/sdk/contract";

// A fictional product. Judge and client models use obviously fake values.
const T = 1_765_360_000_000;
const reviewer = { userId: "user_reviewer", name: "Test Reviewer" };
const revision = (n: number) => ({
  id: `revision_${n}`,
  revisionNumber: n,
  capturedAt: T + n,
});

function judge(overrides: Partial<EvaluationReportJudge> = {}) {
  return {
    score: 0.9,
    threshold: 0.7,
    assessment: "The note exists with the agreed title.",
    source: "Goal judge",
    status: "scored",
    model: "test-judge-model",
    reason: null,
    errorCode: null,
    gradedAt: T,
    ...overrides,
  } satisfies EvaluationReportJudge;
}

function run(
  id: string,
  caseId: string,
  clientId: string,
  status: EvaluationReportRun["status"],
  judgeResult: EvaluationReportJudge,
): EvaluationReportRun {
  return {
    id,
    kind: "swarm",
    caseId,
    clientId,
    status,
    tools: [{ name: "create_note", calls: 1, errors: [] }],
    usageAvailable: true,
    latencySeconds: 12.5,
    inputTokens: 1200,
    outputTokens: 300,
    judge: judgeResult,
    analysis: { behavior: "Direct", outcome: "Completed", sentiment: null },
    links: [
      { kind: "session", id: `session_${id}` },
      { kind: "goal_run", id: `goal_run_${caseId}` },
    ],
  };
}

export function acmeNotesReport(): EvaluationReport {
  const client = (id: string, name: string) => ({
    id,
    name,
    icon: "generic" as const,
    modelLabel: "Test model",
    model: "test-model",
    version: "1.0.0",
    protocolVersion: "2025-11-25",
    links: [{ kind: "client" as const, id: `host_${id}` }],
  });
  return {
    schemaVersion: 6,
    contractVersion: 1,
    report: {
      organization: "Acme Notes",
      serverName: "Acme Notes MCP",
      serverUrl: "https://mcp.acme-notes.example/mcp",
      website: "https://acme-notes.example",
      measured: "10 December 2026",
      coverage: "4 sessions across 2 clients",
      instruments: [{ name: "Inspector", version: null }],
      workflowTypes: ["Note taking"],
      links: [
        { kind: "server", id: "server_1" },
        { kind: "swarm_run", id: "swarm_run_1" },
        { kind: "conformance_run", id: "conformance_run_1" },
      ],
    },
    clients: [
      client("client-a", "Test Client A"),
      client("client-b", "Test Client B"),
    ],
    tools: ["create_note", "search_notes"],
    personas: [
      {
        id: "persona-writer",
        name: "Team writer",
        role: "Writes meeting notes",
        context: "Uses Acme Notes every day.",
        links: [{ kind: "persona", id: "persona_1" }],
      },
    ],
    cases: [
      {
        id: "case-create",
        title: "Create a meeting note",
        personaId: "persona-writer",
        goal: "Create a note for today's stand-up",
        prompt: "Write up today's stand-up as a note.",
        expectedOutcome: "A note titled Stand-up exists.",
        forbiddenTools: [],
        requiresWrite: true,
        links: [{ kind: "goal", id: "goal_1" }],
      },
      {
        id: "case-search",
        title: "Find last week's notes",
        personaId: null,
        goal: "Find notes from last week",
        prompt: "What did we write last week?",
        expectedOutcome: "The agent lists last week's notes.",
        forbiddenTools: ["delete_note"],
        requiresWrite: false,
        links: [{ kind: "goal", id: "goal_2" }],
      },
    ],
    runs: [
      run("run-1", "case-create", "client-a", "pass", judge()),
      run("run-2", "case-create", "client-b", "fail", judge({ score: 0.4 })),
      run(
        "run-3",
        "case-search",
        "client-a",
        "not_graded",
        judge({
          score: null,
          status: "not_requested",
          model: null,
          gradedAt: null,
        }),
      ),
      run(
        "run-4",
        "case-search",
        "client-b",
        "judge_error",
        judge({ score: null, status: "error", errorCode: "judge_timeout" }),
      ),
    ],
    findings: [
      {
        id: "finding-1",
        stage: "call",
        title: "Agents leave out the folder",
        severity: "High",
        summary: "create_note fails without a folder.",
        impact: "Notes aren't saved on the first try.",
        observed: "2 failed calls in 1 session.",
        fix: "Default the folder to the user's inbox.",
        verification: ["Create a note without a folder."],
        attribution: "server",
        links: [
          { kind: "finding", id: "finding_1" },
          { kind: "session", id: "session_run-2" },
        ],
      },
      {
        id: "finding-2",
        stage: "value",
        title: "Search misses older notes",
        severity: "Medium",
        summary: "search_notes returns the last 7 days only.",
        impact: "Agents report notes as missing.",
        observed: "1 session.",
        fix: "Document the date range or add a parameter.",
        verification: [],
        attribution: "server",
        links: [{ kind: "finding", id: "finding_2" }],
      },
    ],
    conformance: [
      {
        id: "conformance-1",
        name: "MCP conformance",
        protocolVersion: "2025-11-25",
        checks: [
          {
            id: "initialize-handshake",
            title: "Initialize handshake",
            status: "pass",
            description: "The server answers initialize.",
            result: "Passed",
          },
        ],
        availableCheckIds: ["initialize-handshake"],
        links: [{ kind: "conformance_run", id: "conformance_run_1" }],
      },
    ],
    methodology: {
      serverAuthentication: [{ label: "Method", value: "OAuth" }],
      environment: [],
      workflow: [],
      execution: [{ label: "Sessions per goal", value: "1" }],
      clientMode: "Hosted clients",
      swarmSettings: [],
      evaluationSettings: [{ label: "Judge model", value: "test-judge-model" }],
      limitations: [],
      judgeModel: "test-judge-model",
    },
    rerun: {
      suitePath: null,
      setupPrompt: "",
      environment: "MCPJam hosted",
      exportContents: "",
      companionContents: "",
      writePreparation: "isolate",
    },
    exclusions: [
      {
        runId: "run-5",
        kind: "swarm",
        category: "execution_infrastructure",
        reason: "The session was interrupted.",
        evidence: "The client stopped after its first turn.",
        links: [{ kind: "session", id: "session_run-5" }],
      },
    ],
    coverage: {
      outcome: "partial",
      note: "One page couldn't be read.",
      sources: [
        {
          id: "source-1",
          url: "https://acme-notes.example/features",
          title: "Features",
          status: "read",
          origin: "website",
          readAt: T,
        },
        {
          id: "source-2",
          url: "https://acme-notes.example/help/api",
          title: null,
          status: "unreadable",
          origin: "search",
          readAt: null,
        },
        {
          id: "source-3",
          url: "https://acme-notes.example/blog/sharing",
          title: "Sharing notes",
          status: "not_read",
          origin: "hand",
          readAt: null,
        },
      ],
      features: [
        {
          id: "feature-create",
          name: "Create notes",
          surface: "mcp",
          description: "",
          origin: "search",
          sourceIds: ["source-1"],
          caseIds: ["case-create"],
          tested: true,
        },
        {
          id: "feature-share",
          name: "Share notes",
          surface: "ui",
          description: "Share a note by link.",
          origin: "hand",
          sourceIds: ["source-3"],
          caseIds: [],
          tested: false,
        },
      ],
    },
    toolErrors: {
      groups: [
        {
          clientId: "client-b",
          tool: "create_note",
          stoppedAt: "tool",
          cause: "agent_arguments",
          basis: "stored_schema",
          calls: 2,
          sessions: 1,
          recovered: 1,
          argumentPaths: ["folderId"],
          example: { runId: "run-2", error: "folderId is required" },
        },
      ],
      groupsOmitted: 0,
      countsExact: true,
      coverage: {
        sessionsRead: 5,
        sessionsUnreadable: 0,
        failedCalls: 2,
        unknownToolCalls: 0,
        complete: true,
      },
    },
    revisions: {
      launch: revision(3),
      end: revision(3),
      changed: false,
      clients: [
        { clientId: "client-a", seen: [revision(3)] },
        { clientId: "client-b", seen: [] },
      ],
    },
    seeding: {
      testAccount: "yes",
      sessions: [
        {
          runId: "run-1",
          prefix: "mcpjam-run-1",
          records: [
            {
              id: "note_123",
              tool: "create_note",
              label: "mcpjam-run-1 Stand-up",
              origin: "tool_result",
            },
          ],
        },
      ],
    },
    review: {
      checkpoints: EVALUATION_REPORT_CHECKPOINTS.map((checkpoint, i) => ({
        checkpoint,
        approvedBy: reviewer,
        approvedAt: T + i,
        changes: i === 0 ? ["Added Share notes with its help page"] : [],
      })),
      verdictSample: [
        { runId: "run-1", agrees: true, note: null },
        { runId: "run-2", agrees: true, note: null },
      ],
      flaggedSessions: [
        { runId: "run-2", reason: "Renamed a note it didn't create." },
      ],
      exclusions: [],
      severities: [
        {
          findingId: "finding-2",
          severity: "Medium",
          setBy: reviewer,
          setAt: T,
        },
      ],
    },
    notes: [{ code: "drafted_at_cutoff", waitingFor: ["analysis"] }],
  };
}

/** The report at checkpoint 3, before the reviewer answers. */
export function acmeNotesDraft(): EvaluationReport {
  const draft = acmeNotesReport();
  const { review } = draft;
  if (review) {
    review.checkpoints.pop();
    review.verdictSample = review.verdictSample.map((row) => ({
      ...row,
      agrees: null,
    }));
    review.severities = [];
  }
  draft.findings[1].severity = null;
  return draft;
}

export function approvalBlockedReport() {
  const report = acmeNotesSwarmDraft();
  report.runs = report.runs.filter((run) => run.clientId === "client-a");
  const blocked = report.runs[1]!;
  blocked.judge = {
    ...blocked.judge,
    status: "not_applicable",
    reason: "notRun",
    assessment: "",
  };
  return report;
}

/**
 * A draft built from the swarm alone: results and verdicts, with every
 * section drafting fills later left empty or out.
 */
export function acmeNotesSwarmDraft(): EvaluationReport {
  const report = acmeNotesReport();
  return {
    ...report,
    report: {
      ...report.report,
      measured: "",
      coverage: "",
      instruments: [],
      workflowTypes: [],
    },
    clients: report.clients.map((client) => ({
      ...client,
      version: null,
      protocolVersion: null,
    })),
    tools: [],
    personas: [],
    cases: report.cases.map((goal) => ({
      ...goal,
      personaId: null,
      prompt: null,
      expectedOutcome: null,
    })),
    runs: report.runs.map((run) => ({ ...run, tools: [] })),
    findings: [],
    conformance: [],
    rerun: null,
    exclusions: [],
    coverage: null,
    toolErrors: null,
    revisions: null,
    seeding: { testAccount: "no", sessions: [] },
    review: null,
    notes: [],
  };
}
