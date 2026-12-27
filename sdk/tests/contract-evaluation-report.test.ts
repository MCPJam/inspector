import { describe, expect, it } from "vitest";
import {
  EVALUATION_REPORT_ACTIONS,
  EVALUATION_REPORT_CHECKPOINTS,
  EVALUATION_REPORT_CONTRACT_VERSION,
  EVALUATION_REPORT_STEPS,
  EVALUATION_REPORT_TEMPLATE_SCHEMA_VERSION,
  EVALUATION_REPORT_VERDICT_SAMPLE_SIZE,
  evaluationReportActionAllowed,
  evaluationReportRunStatus,
  isEvaluationReportCheckpoint,
} from "../src/contract/evaluation-report-vocabulary.js";
import {
  evaluationReportSchema,
  type EvaluationReport,
  type EvaluationReportJudge,
  type EvaluationReportRun,
} from "../src/contract/evaluation-report.js";
import {
  evaluationReportFeatureTested,
  evaluationReportPublishBlockers,
  evaluationReportRevisionChanged,
} from "../src/contract/evaluation-report-rules.js";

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
  judgeResult: EvaluationReportJudge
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

function acmeNotesReport(): EvaluationReport {
  const client = (id: string, name: string) => ({
    id,
    name,
    icon: "generic" as const,
    modelLabel: "Test model",
    model: "test-model",
    version: "1.0.0",
    protocolVersion: "2025-11-25",
    links: [
      { kind: "environment" as const, id: `environment_${id}` },
      { kind: "client" as const, id: `host_${id}` },
    ],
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
        })
      ),
      run(
        "run-4",
        "case-search",
        "client-b",
        "judge_error",
        judge({ score: null, status: "error", errorCode: "judge_timeout" })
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
    rerun: null,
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
function acmeNotesDraft(): EvaluationReport {
  const draft = acmeNotesReport();
  const review = present(draft.review);
  review.checkpoints.pop();
  review.verdictSample = review.verdictSample.map((row) => ({
    ...row,
    agrees: null,
  }));
  review.severities = [];
  draft.findings[1].severity = null;
  return draft;
}

/**
 * What a swarm-only draft fills: results per client and goal, and verdicts.
 * Every section drafting fills later is empty or null.
 */
function minimalSwarmDraft(): EvaluationReport {
  return {
    schemaVersion: 6,
    contractVersion: 1,
    report: {
      organization: "Acme Notes",
      serverName: "Acme Notes MCP",
      serverUrl: "https://mcp.acme-notes.example/mcp",
      website: "https://acme-notes.example",
      measured: "",
      coverage: "",
      instruments: [],
      workflowTypes: [],
      links: [{ kind: "swarm_run", id: "swarm_run_1" }],
    },
    clients: [
      {
        id: "client-a",
        name: "Test Client A",
        icon: "generic",
        modelLabel: "Test model",
        model: "test-model",
        version: null,
        protocolVersion: null,
        links: [{ kind: "environment", id: "environment_1" }],
      },
    ],
    tools: [],
    personas: [],
    cases: [
      {
        id: "goal_1",
        title: "Create a meeting note",
        personaId: null,
        goal: "Create a note for today's stand-up",
        prompt: null,
        expectedOutcome: null,
        forbiddenTools: [],
        requiresWrite: true,
        links: [{ kind: "goal", id: "goal_1" }],
      },
    ],
    runs: [
      { ...run("session_1", "goal_1", "client-a", "pass", judge()), tools: [] },
    ],
    findings: [],
    conformance: [],
    methodology: {
      serverAuthentication: [],
      environment: [],
      workflow: [],
      execution: [],
      clientMode: "",
      swarmSettings: [],
      evaluationSettings: [],
      limitations: [],
      judgeModel: "test-judge-model",
    },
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

function issues(value: unknown): string[] {
  const result = evaluationReportSchema.safeParse(value);
  if (result.success) return [];
  return result.error.issues.map(
    (issue) => `${issue.path.join(".")}: ${issue.message}`
  );
}

/** Parses a changed copy of the published report. */
function issuesAfter(change: (report: EvaluationReport) => void): string[] {
  const report = acmeNotesReport();
  change(report);
  return issues(report);
}

function present<T>(section: T | null): T {
  if (section === null) throw new Error("The fixture fills this section.");
  return section;
}

function firstToolErrorGroup(report: EvaluationReport) {
  return present(report.toolErrors).groups[0];
}

const at = (path: string) => expect.stringMatching(new RegExp(`^${path}:`));

describe("evaluation report contract", () => {
  it("accepts a published report and a draft at checkpoint 3", () => {
    const report = acmeNotesReport();
    expect(evaluationReportSchema.parse(report)).toEqual(report);
    expect(issues(acmeNotesDraft())).toEqual([]);
  });

  it("accepts a swarm-only draft with only results and verdicts", () => {
    const draft = minimalSwarmDraft();
    expect(evaluationReportSchema.parse(draft)).toEqual(draft);
    expect(evaluationReportPublishBlockers(draft)).toEqual([]);
  });

  it("keeps the template's re-run section when there is one", () => {
    const rerun = {
      suitePath: "evidence/suite.json",
      setupPrompt: "Create a folder named mcpjam-test.",
      environment: "MCPJam hosted",
      exportContents: "",
      companionContents: "",
      writePreparation: "isolate" as const,
    };
    expect(issuesAfter((r) => (r.rerun = rerun))).toEqual([]);
    expect(
      issuesAfter((r) => (r.rerun = { ...rerun, suitePath: "/etc/x.json" }))
    ).toContainEqual(at("rerun.suitePath"));
  });

  it("pins the template schema and the contract version", () => {
    expect(EVALUATION_REPORT_TEMPLATE_SCHEMA_VERSION).toBe(6);
    expect(EVALUATION_REPORT_CONTRACT_VERSION).toBe(1);
    expect(issues({ ...acmeNotesReport(), schemaVersion: 5 })).toContainEqual(
      at("schemaVersion")
    );
    expect(issues({ ...acmeNotesReport(), contractVersion: 2 })).toContainEqual(
      at("contractVersion")
    );
  });

  it("rejects fields the contract doesn't name, at every level", () => {
    expect(issues({ ...acmeNotesReport(), extra: true })).not.toEqual([]);
    const nested = acmeNotesReport();
    Object.assign(nested.runs[0], { extra: true });
    Object.assign(nested.review.checkpoints[0], { email: "x@acme.example" });
    expect(issues(nested).length).toBeGreaterThanOrEqual(2);
  });

  it("covers swarm runs only", () => {
    const report = acmeNotesReport();
    Object.assign(report.runs[0], { kind: "evaluation" });
    Object.assign(report.exclusions[0], { kind: "evaluation" });
    expect(issues(report)).toEqual(
      expect.arrayContaining([at("runs.0.kind"), at("exclusions.0.kind")])
    );
  });

  it("keeps the template's string rules", () => {
    expect(
      issuesAfter((r) => {
        r.report.serverUrl = "stdio://acme";
      })
    ).toContainEqual(at("report.serverUrl"));
    expect(
      issuesAfter((r) => {
        r.report.workflowTypes = ["Two\nlines"];
      })
    ).toContainEqual(at("report.workflowTypes.0"));
    expect(
      issuesAfter((r) => {
        r.exclusions[0].reason = "  ";
      })
    ).toContainEqual(at("exclusions.0.reason"));
    expect(
      issuesAfter((r) => {
        r.runs[0].judge.score = 1.5;
      })
    ).toContainEqual(at("runs.0.judge.score"));
  });

  describe("run status and the judge", () => {
    const notGraded = judge({ score: null, status: "not_requested" });
    const judgeError = judge({ score: null, status: "error", errorCode: "x" });
    const notCompleted = judge({
      score: null,
      status: "not_applicable",
      reason: "not_completed",
    });
    it.each([
      ["pass", judge(), true],
      ["pass", judge({ score: 0.5 }), false],
      ["fail", judge({ score: 0.2 }), true],
      ["fail", judge(), true],
      ["pass", notGraded, false],
      ["fail", judgeError, false],
      ["not_graded", notGraded, true],
      ["not_graded", notCompleted, true],
      ["not_graded", judge(), false],
      ["not_graded", judgeError, false],
      ["judge_error", judgeError, true],
      ["judge_error", notGraded, false],
      ["error", notCompleted, true],
      ["error", judge(), true],
    ] as const)("%s with judge %o: %s", (status, judgeResult, ok) => {
      const result = issuesAfter((r) => {
        r.runs[0] = run(
          "run-1",
          "case-create",
          "client-a",
          status,
          judgeResult
        );
        present(r.review).verdictSample = r.runs
          .filter((x) => x.status === "pass" || x.status === "fail")
          .map((x) => ({ runId: x.id, agrees: true, note: null }));
      });
      if (ok) expect(result).toEqual([]);
      else expect(result).toContainEqual(at("runs.0.status"));
    });

    it("ties the score, error code and reason to the judge's status", () => {
      const cases: [Partial<EvaluationReportJudge>, string][] = [
        [{ status: "not_requested" }, "score"],
        [{ score: null }, "score"],
        [{ errorCode: "x" }, "errorCode"],
        [{ status: "error", score: null }, "errorCode"],
        [{ status: "not_applicable", score: null }, "reason"],
        [{ status: "skipped", score: null }, "reason"],
      ];
      for (const [overrides, field] of cases) {
        expect(
          issuesAfter((r) => {
            r.runs[0].judge = judge(overrides);
          })
        ).toContainEqual(at(`runs.0.judge.${field}`));
      }
    });

    it("maps the judge's statuses to run statuses", () => {
      expect(
        evaluationReportRunStatus(false, { status: "scored", passed: true })
      ).toBe("pass");
      expect(
        evaluationReportRunStatus(false, { status: "scored", passed: false })
      ).toBe("fail");
      expect(evaluationReportRunStatus(false, { status: "error" })).toBe(
        "judge_error"
      );
      for (const status of [
        "running",
        "queued",
        "not_requested",
        "skipped",
        "not_applicable",
      ] as const) {
        expect(evaluationReportRunStatus(false, { status })).toBe("not_graded");
      }
      expect(
        evaluationReportRunStatus(true, { status: "scored", passed: true })
      ).toBe("error");
    });
  });

  describe("references", () => {
    it("resolves cases, clients and personas", () => {
      expect(
        issuesAfter((r) => {
          r.runs[0].caseId = "case-missing";
          r.runs[1].clientId = "client-missing";
          r.cases[0].personaId = "persona-missing";
        })
      ).toEqual(
        expect.arrayContaining([
          at("runs.0.caseId"),
          at("runs.1.clientId"),
          at("cases.0.personaId"),
        ])
      );
    });

    it("refuses repeated IDs and a session both counted and excluded", () => {
      expect(
        issuesAfter((r) => {
          r.runs[1].id = "run-1";
          r.exclusions[0].runId = "run-3";
        })
      ).toEqual(expect.arrayContaining([at("runs.1"), at("runs.2.id")]));
    });

    it("links tool errors to clients and sessions, excluded ones included", () => {
      expect(
        issuesAfter((r) => {
          firstToolErrorGroup(r).example.runId = "run-5";
        })
      ).toEqual([]);
      expect(
        issuesAfter((r) => {
          const group = firstToolErrorGroup(r);
          group.clientId = "client-missing";
          group.example.runId = "run-missing";
        })
      ).toEqual(
        expect.arrayContaining([
          at("toolErrors.groups.0.clientId"),
          at("toolErrors.groups.0.example.runId"),
        ])
      );
      expect(
        issuesAfter((r) => {
          r.toolErrors = null;
        })
      ).toEqual([]);
    });
  });

  describe("coverage", () => {
    it("needs a known source for every feature, a hand-added one included", () => {
      expect(
        issuesAfter((r) => {
          present(r.coverage).features[1].sourceIds = [];
        })
      ).toContainEqual(at("coverage.features.1.sourceIds"));
      expect(
        issuesAfter((r) => {
          present(r.coverage).features[0].sourceIds = ["source-missing"];
          present(r.coverage).features[0].caseIds = [
            "case-create",
            "case-missing",
          ];
        })
      ).toEqual(
        expect.arrayContaining([
          at("coverage.features.0.sourceIds.0"),
          at("coverage.features.0.caseIds.1"),
        ])
      );
    });

    it("dates a source exactly when it was read", () => {
      expect(
        issuesAfter((r) => {
          present(r.coverage).sources[0].readAt = null;
          present(r.coverage).sources[1].readAt = T;
        })
      ).toEqual(
        expect.arrayContaining([
          at("coverage.sources.0.readAt"),
          at("coverage.sources.1.readAt"),
        ])
      );
    });

    it("marks a feature tested exactly when a counted session ran its goal", () => {
      expect(
        issuesAfter((r) => {
          present(r.coverage).features[1].tested = true;
        })
      ).toContainEqual(at("coverage.features.1.tested"));
      expect(
        issuesAfter((r) => {
          present(r.coverage).features[1].caseIds = ["case-search"];
          present(r.coverage).features[1].tested = true;
        })
      ).toEqual([]);
      expect(
        evaluationReportFeatureTested(
          ["case-search"],
          [{ caseId: "case-create" }]
        )
      ).toBe(false);
    });
  });

  describe("revisions", () => {
    it("flags a change when the turns saw another revision", () => {
      const changed = issuesAfter((r) => {
        present(r.revisions).clients[1].seen = [revision(4)];
        present(r.revisions).end = revision(4);
      });
      expect(changed).toContainEqual(at("revisions.changed"));
      expect(
        issuesAfter((r) => {
          present(r.revisions).clients[1].seen = [revision(4)];
          present(r.revisions).end = revision(4);
          present(r.revisions).changed = true;
        })
      ).toEqual([]);
    });

    it("keeps the end revision null only when no session captured one", () => {
      expect(
        issuesAfter((r) => {
          present(r.revisions).end = null;
        })
      ).toContainEqual(at("revisions.end"));
      expect(
        issuesAfter((r) => {
          present(r.revisions).end = revision(9);
        })
      ).toContainEqual(at("revisions.end"));
      expect(
        issuesAfter((r) => {
          present(r.revisions).clients = present(r.revisions).clients.map(
            (row) => ({
              ...row,
              seen: [],
            })
          );
          present(r.revisions).end = null;
        })
      ).toEqual([]);
      expect(
        issuesAfter((r) => {
          present(r.revisions).clients[0].clientId = "client-missing";
        })
      ).toContainEqual(at("revisions.clients.0.clientId"));
    });

    it("counts the launch revision when one was captured", () => {
      const seen = [revision(4)];
      expect(
        evaluationReportRevisionChanged({ launch: null, clients: [{ seen }] })
      ).toBe(false);
      expect(
        evaluationReportRevisionChanged({
          launch: revision(3),
          clients: [{ seen }],
        })
      ).toBe(true);
    });
  });

  describe("seeding", () => {
    it("lists records for counted and excluded sessions only", () => {
      expect(
        issuesAfter((r) => {
          r.seeding.sessions.push({
            runId: "run-5",
            prefix: null,
            records: [],
          });
        })
      ).toEqual([]);
      expect(
        issuesAfter((r) => {
          r.seeding.sessions[0].runId = "run-missing";
        })
      ).toContainEqual(at("seeding.sessions.0.runId"));
    });

    it("records the test-account answer as yes or no", () => {
      const report = acmeNotesReport();
      Object.assign(report.seeding, { testAccount: "unknown" });
      expect(issues(report)).toContainEqual(at("seeding.testAccount"));
    });
  });

  describe("review record", () => {
    it("needs checkpoints 1 and 2 first, in order", () => {
      for (const order of [
        ["goals_review"],
        ["inventory_review"],
        ["goals_review", "inventory_review"],
        ["inventory_review", "goals_review", "goals_review"],
      ] as const) {
        expect(
          issuesAfter((r) => {
            present(r.review).checkpoints = order.map((checkpoint) => ({
              checkpoint,
              approvedBy: reviewer,
              approvedAt: T,
              changes: [],
            }));
          })
        ).toContainEqual(at("review.checkpoints"));
      }
    });

    it("samples every judged session, up to ten", () => {
      for (const sample of [
        [],
        [{ runId: "run-1", agrees: true, note: null }],
      ]) {
        expect(
          issuesAfter((r) => {
            present(r.review).verdictSample = sample;
          })
        ).toContainEqual(at("review.verdictSample"));
      }
    });

    it("samples judged, counted sessions, at most ten", () => {
      expect(
        issuesAfter((r) => {
          present(r.review).verdictSample = [
            { runId: "run-3", agrees: null, note: null },
          ];
        })
      ).toContainEqual(at("review.verdictSample.0.runId"));
      expect(
        issuesAfter((r) => {
          present(r.review).verdictSample = Array.from(
            { length: EVALUATION_REPORT_VERDICT_SAMPLE_SIZE + 1 },
            () => ({ runId: "run-1", agrees: true, note: null })
          );
        })
      ).toContainEqual(at("review.verdictSample"));
    });

    it("matches a reviewer's exclusion to an exclusion with its category", () => {
      expect(
        issuesAfter((r) => {
          present(r.review).exclusions = [
            {
              runId: "run-5",
              category: "test_setup",
              decidedBy: reviewer,
              decidedAt: T,
            },
          ];
        })
      ).toContainEqual(at("review.exclusions.0"));
      expect(
        issuesAfter((r) => {
          r.exclusions[0].category = "test_setup";
          present(r.review).exclusions = [
            {
              runId: "run-5",
              category: "test_setup",
              decidedBy: reviewer,
              decidedAt: T,
            },
          ];
        })
      ).toEqual([]);
    });

    it("lets only a reviewer set Critical, and keeps severities in step", () => {
      expect(
        issuesAfter((r) => {
          r.findings[0].severity = "Critical";
        })
      ).toContainEqual(at("findings.0.severity"));
      expect(
        issuesAfter((r) => {
          r.findings[0].severity = "Critical";
          present(r.review).severities.push({
            findingId: "finding-1",
            severity: "Critical",
            setBy: reviewer,
            setAt: T,
          });
        })
      ).toEqual([]);
      expect(
        issuesAfter((r) => {
          r.findings[1].severity = "Low";
        })
      ).toContainEqual(at("review.severities.0"));
    });

    it("still needs a reviewer for Critical when a draft has no review record", () => {
      const draft = minimalSwarmDraft();
      draft.findings = [{ ...acmeNotesReport().findings[0], severity: null }];
      expect(issues(draft)).toEqual([]);
      expect(evaluationReportPublishBlockers(draft)).toEqual([
        { code: "severity_missing", findingId: "finding-1" },
      ]);
      draft.findings[0].severity = "Critical";
      expect(issues(draft)).toContainEqual(at("findings.0.severity"));
    });

    it("lists what blocks publishing a draft", () => {
      expect(evaluationReportPublishBlockers(acmeNotesReport())).toEqual([]);
      const draft = acmeNotesDraft();
      expect(evaluationReportPublishBlockers(draft)).toEqual([
        { code: "severity_missing", findingId: "finding-2" },
        { code: "sample_unanswered", runId: "run-1" },
        { code: "sample_unanswered", runId: "run-2" },
      ]);
      draft.review.verdictSample = draft.review.verdictSample.map((row) => ({
        ...row,
        agrees: false,
      }));
      expect(evaluationReportPublishBlockers(draft)).toContainEqual({
        code: "sample_disagreements",
        disagreements: 2,
      });
    });
  });

  describe("notes on missing data", () => {
    it("names what drafting still waited for at the cut-off", () => {
      expect(
        issuesAfter((r) => {
          r.notes = [{ code: "drafted_at_cutoff", waitingFor: [] }];
        })
      ).toContainEqual(at("notes.0.waitingFor"));
      expect(
        issuesAfter((r) => {
          r.notes = [
            { code: "drafted_at_cutoff", waitingFor: ["judge", "judge"] },
          ];
        })
      ).toContainEqual(at("notes.0.waitingFor.1"));
    });

    it("says why insights were skipped, once", () => {
      const skipped = {
        code: "insights_skipped" as const,
        reason: "auto_limit_reached",
        message: null,
      };
      expect(
        issuesAfter((r) => {
          r.notes = [skipped];
        })
      ).toEqual([]);
      expect(
        issuesAfter((r) => {
          r.notes = [skipped, skipped];
        })
      ).toContainEqual(at("notes.1"));
    });
  });

  it("names the steps and which of them are checkpoints", () => {
    expect(
      EVALUATION_REPORT_STEPS.filter(isEvaluationReportCheckpoint)
    ).toEqual([...EVALUATION_REPORT_CHECKPOINTS]);
  });

  it("names the steps each action answers", () => {
    const answers = Object.fromEntries(
      EVALUATION_REPORT_ACTIONS.map((action) => [
        action,
        EVALUATION_REPORT_STEPS.filter((step) =>
          evaluationReportActionAllowed(action, step)
        ),
      ])
    );
    expect(answers).toEqual({
      approve: [...EVALUATION_REPORT_CHECKPOINTS],
      save: ["inventory_review", "goals_review"],
      retry: ["launching"],
      redraft: ["report_review", "published"],
      cancel: EVALUATION_REPORT_STEPS.filter((step) => step !== "published"),
    });
  });
});
