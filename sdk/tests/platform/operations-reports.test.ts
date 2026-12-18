import { describe, expect, it, vi } from "vitest";
import {
  PlatformApiClient,
  continueReportOperation,
  createReportOperation,
  derivePermalinksFor,
  exportReportOperation,
  getReportOperation,
  listReportsOperation,
  type ContinueReportInput,
  type PlatformReport,
  type PlatformReportDraft,
} from "../../src/platform/index.js";

const PROJECT = {
  id: "project-1",
  name: "Acme",
  organizationId: "org-a",
  updatedAt: 2,
};
const server = (id: string, name: string, transportType = "http") => ({
  id,
  name,
  projectId: PROJECT.id,
  enabled: true,
  transportType,
  url: transportType === "http" ? `https://${id}.test/mcp` : undefined,
  useOAuth: false,
  hasClientSecret: false,
});
const SERVERS = [server("srv-1", "notes"), server("srv-2", "local", "stdio")];
const BASE = "/api/v1/projects/project-1";

const SUMMARY = {
  reportId: "report-1",
  projectId: PROJECT.id,
  serverId: "srv-1",
  productName: "Acme Notes",
  website: "https://acme-notes.example",
  step: "coverage" as const,
  stepStartedAt: 1,
  stepAttempt: 0,
  failure: null,
  latestVersion: null,
  createdBy: "user-1",
  createdAt: 1,
  updatedAt: 1,
};
const REPORT: PlatformReport = {
  ...SUMMARY,
  checkpoint: null,
  history: [{ step: "coverage", at: 1, by: "user-1" }],
  approvals: [],
  cancellation: null,
  inventory: null,
  coverageSpend: null,
  waitingFor: null,
  runsSettledAt: null,
  selection: null,
  launch: null,
  endRevisionId: null,
  versions: [],
  documentVersion: null,
  document: null,
};

/** A real client over a fetch that answers `routes` and records each call. */
function clientWith(routes: Record<string, unknown>) {
  const requests: Array<{ key: string; body?: unknown }> = [];
  const fetchMock = vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = new URL(String(input));
    const key = `${init?.method ?? "GET"} ${url.pathname}`;
    if (key === "GET /api/v1/projects")
      return Response.json({ items: [PROJECT] });
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    requests.push({ key: key + url.search, body });
    if (key in routes) return Response.json(routes[key]);
    throw new Error(`unexpected ${key}`);
  });
  const client = new PlatformApiClient({
    baseUrl: "https://api.test/api/v1",
    getAuth: () => "t",
    fetch: fetchMock as unknown as typeof fetch,
  });
  return { client, requests };
}
const signal = new AbortController().signal;
const ctx = (client: PlatformApiClient) => ({ client, signal });

describe("report operations", () => {
  it("create_report starts a report on a live server", async () => {
    const { client, requests } = clientWith({
      [`GET ${BASE}/servers`]: { items: SERVERS },
      [`POST ${BASE}/reports`]: REPORT,
    });
    const result = await createReportOperation.execute(
      {
        server: "notes",
        productName: "Acme Notes",
        website: "https://acme-notes.example",
      },
      ctx(client)
    );
    expect(requests.at(-1)).toEqual({
      key: `POST ${BASE}/reports`,
      body: {
        serverId: "srv-1",
        productName: "Acme Notes",
        website: "https://acme-notes.example",
      },
    });
    expect(result).toEqual({
      project: { id: "project-1", name: "Acme", organizationId: "org-a" },
      server: { id: "srv-1", name: "notes" },
      report: REPORT,
    });
  });

  it("create_report refuses a stdio server and a website that isn't a web page", async () => {
    const { client, requests } = clientWith({
      [`GET ${BASE}/servers`]: { items: SERVERS },
    });
    await expect(
      createReportOperation.execute(
        {
          server: "local",
          productName: "Acme Notes",
          website: "https://acme-notes.example",
        },
        ctx(client)
      )
    ).rejects.toThrow(/stdio/);
    expect(requests.map((r) => r.key)).toEqual([`GET ${BASE}/servers`]);
    for (const website of ["acme-notes.example", "ftp://acme-notes.example"]) {
      const parsed = createReportOperation.inputSchema.safeParse({
        server: "notes",
        productName: "Acme Notes",
        website,
      });
      expect(parsed.success, website).toBe(false);
    }
  });

  it("get_report reads one version's document", async () => {
    const { client, requests } = clientWith({
      [`GET ${BASE}/reports/report-1`]: REPORT,
    });
    const result = await getReportOperation.execute(
      { report: "report-1", version: 2 },
      ctx(client)
    );
    expect(requests.map((r) => r.key)).toEqual([
      `GET ${BASE}/reports/report-1?version=2`,
    ]);
    expect(result.report).toEqual(REPORT);
  });

  it("list_reports lists one server's reports from the page", async () => {
    const { client, requests } = clientWith({
      [`GET ${BASE}/servers`]: { items: SERVERS },
      [`GET ${BASE}/reports`]: { items: [SUMMARY] },
    });
    const result = await listReportsOperation.execute(
      { server: "notes", limit: 5 },
      ctx(client)
    );
    expect(requests.at(-1)?.key).toBe(
      `GET ${BASE}/reports?serverId=srv-1&limit=5`
    );
    expect(result.reports).toEqual([SUMMARY]);
  });

  it("preserves the continuation for an empty filtered page", async () => {
    const { client, requests } = clientWith({
      [`GET ${BASE}/reports`]: { items: [], nextCursor: "page+2" },
    });
    const result = await listReportsOperation.execute(
      { query: "archive", cursor: "page+1", limit: 20 },
      ctx(client)
    );
    expect(requests.at(-1)?.key).toBe(
      `GET ${BASE}/reports?limit=20&cursor=page%2B1&query=archive`
    );
    expect(result).toMatchObject({ reports: [], nextCursor: "page+2" });
  });

  it("links each report to its page in the Reports tab", async () => {
    const { client } = clientWith({
      [`GET ${BASE}/servers`]: { items: SERVERS },
      [`GET ${BASE}/reports`]: { items: [SUMMARY] },
    });
    const input = { server: "notes", limit: 5 };
    const result = await listReportsOperation.execute(input, ctx(client));
    const errors: unknown[] = [];
    const links = derivePermalinksFor(
      listReportsOperation,
      result,
      input,
      { appOrigin: "https://app.mcpjam.com" },
      (error) => errors.push(error)
    );
    expect(errors).toEqual([]);
    expect(links).toMatchObject([
      {
        path: "/reports/report-1?project=project-1",
        url: "https://app.mcpjam.com/reports/report-1?project=project-1",
        label: "Open report",
        resource: { type: "evaluation_report", id: "report-1" },
      },
    ]);
  });

  it("get_report returns coverage sources, spend and the outstanding run work", async () => {
    const running: PlatformReport = {
      ...REPORT,
      step: "running",
      sources: [
        {
          sourceId: "source-1",
          url: "https://acme-notes.example/help",
          title: "Help",
          status: "read",
          origin: "website",
          readAt: 2,
        },
      ],
      coverageSpend: { searches: 1, pageReads: 1, costUsd: 0.02 },
      waitingFor: ["judge", "analysis"],
      runsSettledAt: 3,
      latestVersion: 1,
    };
    const { client } = clientWith({
      [`GET ${BASE}/reports/report-1`]: running,
    });
    const result = await getReportOperation.execute(
      { report: "report-1" },
      ctx(client)
    );
    expect(result.report).toEqual(running);
  });

  it("continue_report sends the step, the action and that checkpoint's edits", async () => {
    const { client, requests } = clientWith({
      [`POST ${BASE}/reports/report-1/continue`]: REPORT,
    });
    const goals = {
      goalIds: ["goal-1"],
      environmentIds: ["env-1"],
      sessionsPerGoal: 2,
      testAccount: true,
    };
    const result = await continueReportOperation.execute(
      { report: "report-1", step: "goals_review", action: "approve", goals },
      ctx(client)
    );
    expect(requests).toEqual([
      {
        key: `POST ${BASE}/reports/report-1/continue`,
        body: {
          step: "goals_review",
          action: "approve",
          goals: { ...goals, personaIds: [] },
        },
      },
    ]);
    expect(result.report).toEqual(REPORT);
  });

  it("saves a partial plan without consent and approves only the selected revision", async () => {
    const { client, requests } = clientWith({
      [`POST ${BASE}/reports/report-1/continue`]: REPORT,
    });
    const scope = {
      personaIds: [],
      goalIds: [],
      hostIds: [],
      sessionsPerGoal: 2,
    };
    const save = {
      report: "report-1",
      step: "goals_review",
      action: "save",
      expectedPlanningRevision: 0,
      planning: { goals: scope },
    } as const;
    await continueReportOperation.execute(
      continueReportOperation.inputSchema.parse(save),
      ctx(client)
    );
    expect(requests[0]?.body).toEqual({
      step: save.step,
      action: "save",
      expectedPlanningRevision: 0,
      planning: { goals: scope },
    });
    expect(
      continueReportOperation.inputSchema.safeParse({
        ...save,
        planning: { goals: { ...scope, testAccount: true } },
      }).success
    ).toBe(false);
    await expect(
      continueReportOperation.execute(
        { ...save, expectedPlanningRevision: undefined },
        ctx(client)
      )
    ).rejects.toThrow(/revision/);
    const approve = {
      report: save.report,
      step: save.step,
      action: "approve",
      expectedPlanningRevision: 1,
    } as const;
    await expect(
      continueReportOperation.execute(approve, ctx(client))
    ).rejects.toThrow(/testAccount/);
    await continueReportOperation.execute(
      { ...approve, testAccount: false },
      ctx(client)
    );
    expect(requests[1]?.body).toEqual({
      step: approve.step,
      action: "approve",
      expectedPlanningRevision: 1,
      testAccount: false,
    });
  });

  it("continue_report accepts project hosts or environments, exactly one", async () => {
    const answer = {
      report: "report-1",
      step: "goals_review",
      action: "approve",
    } as const;
    const settings = {
      goalIds: ["goal-1"],
      sessionsPerGoal: 1,
      testAccount: true,
    };
    const { client, requests } = clientWith({
      [`POST ${BASE}/reports/report-1/continue`]: REPORT,
    });
    const goals = { ...settings, hostIds: ["host-1"] };
    const input = continueReportOperation.inputSchema.parse({
      ...answer,
      goals,
    });
    await continueReportOperation.execute(input, ctx(client));
    expect(requests[0]?.body).toMatchObject({
      goals: { ...goals, personaIds: [] },
    });
    for (const selectors of [
      {},
      { hostIds: [] },
      { hostIds: ["host-1"], environmentIds: ["env-1"] },
    ]) {
      expect(
        continueReportOperation.inputSchema.safeParse({
          ...answer,
          goals: { ...settings, ...selectors },
        }).success
      ).toBe(false);
    }
  });

  const DRAFT: PlatformReportDraft = {
    draftId: "d1",
    featureIds: ["search-notes"],
    persona: { name: "Priya", role: "Support lead", notes: "" },
    goal: { goal: "Find last week's notes about the launch." },
    noMcpTool: false,
  };
  const draftsOf = (count: number) =>
    Array.from({ length: count }, (_, at) => ({ ...DRAFT, draftId: `d${at}` }));
  /** Approving goals_review with these existing goals and drafts. */
  const approveGoals = (goalIds: string[], drafts?: unknown[]) => ({
    report: "report-1",
    step: "goals_review",
    action: "approve",
    goals: {
      goalIds,
      ...(drafts ? { drafts } : {}),
      environmentIds: ["env-1"],
      sessionsPerGoal: 1,
      testAccount: true,
    },
  });

  it("continue_report sends get_report's drafts back as returned, with no existing goals", async () => {
    // Generated notes can be empty, or up to 2,000 characters.
    const drafts: PlatformReportDraft[] = [
      DRAFT,
      {
        ...DRAFT,
        draftId: "d2",
        persona: { ...DRAFT.persona, notes: "n".repeat(2_000) },
        noMcpTool: true,
      },
    ];
    const proposals = {
      goals: [],
      personas: [],
      drafts,
      uncoveredFeatureIds: [],
      outcomeReason: null,
      writtenAt: 3,
    };
    const { client, requests } = clientWith({
      [`GET ${BASE}/reports/report-1`]: {
        ...REPORT,
        step: "goals_review",
        checkpoint: 2,
        proposals,
      },
      [`POST ${BASE}/reports/report-1/continue`]: REPORT,
    });
    const { report } = await getReportOperation.execute(
      { report: "report-1" },
      ctx(client)
    );
    expect(report.proposals).toEqual(proposals);

    const input = continueReportOperation.inputSchema.parse(
      approveGoals([], report.proposals?.drafts)
    );
    await continueReportOperation.execute(input, ctx(client));
    expect(requests.at(-1)?.body).toEqual({
      step: "goals_review",
      action: "approve",
      goals: { ...approveGoals([], drafts).goals, personaIds: [] },
    });
  });

  it("continue_report takes 1 to 50 goals and drafts in all", () => {
    const { inputSchema } = continueReportOperation;
    const goalIds = (count: number) =>
      Array.from({ length: count }, (_, at) => `goal-${at}`);
    const accepted = [
      approveGoals(goalIds(1)),
      approveGoals([], draftsOf(1)),
      approveGoals(goalIds(25), draftsOf(25)),
      approveGoals(goalIds(50)),
      approveGoals([], draftsOf(50)),
      approveGoals([], [{ ...DRAFT, persona: { personaId: "persona-1" } }]),
    ];
    for (const input of accepted) {
      expect(inputSchema.safeParse(input).error).toBeUndefined();
    }
    for (const input of [
      approveGoals([]),
      approveGoals([], []),
      approveGoals(goalIds(30), draftsOf(21)),
    ]) {
      expect(
        inputSchema.safeParse(input).error?.issues.map(({ message }) => message)
      ).toEqual(["Choose 1 to 50 goals to run, drafts included."]);
    }
    const longNotes = { ...DRAFT.persona, notes: "n".repeat(2_001) };
    expect(
      inputSchema.safeParse(
        approveGoals([], [{ ...DRAFT, persona: longNotes }])
      ).success
    ).toBe(false);
  });

  it("continue_report refuses what doesn't fit the step before any call", async () => {
    const inventory = {
      features: [
        {
          name: "Create notes",
          surface: "mcp" as const,
          sources: [{ url: "https://acme-notes.example/features" }],
        },
      ],
    };
    const refused: [Partial<ContinueReportInput>, RegExp][] = [
      [{ step: "goals_review", action: "retry" }, /launching/],
      [{ step: "running", action: "approve" }, /Only a checkpoint/],
      [{ step: "launching", action: "retry", version: 2 }, /version/],
      [{ step: "coverage", action: "redraft" }, /re-drafted/],
      [{ step: "published", action: "cancel" }, /published report/],
      [{ step: "goals_review", action: "approve", inventory }, /`inventory`/],
      [{ step: "inventory_review", action: "approve" }, /takes `inventory`/],
      [{ step: "published", action: "redraft", inventory }, /`inventory`/],
    ];
    const { client, requests } = clientWith({});
    for (const [input, message] of refused) {
      await expect(
        continueReportOperation.execute(
          { report: "report-1", ...input } as ContinueReportInput,
          ctx(client)
        )
      ).rejects.toThrow(message);
    }
    expect(requests).toEqual([]);
  });

  it("continue_report re-drafts with review answers and cancels with none", async () => {
    const { client, requests } = clientWith({
      [`POST ${BASE}/reports/report-1/continue`]: REPORT,
    });
    const review = {
      exclusions: [
        {
          runId: "run-2",
          category: "test_setup" as const,
          reason: "Renamed a note it didn't create.",
        },
      ],
    };
    await continueReportOperation.execute(
      {
        report: "report-1",
        step: "published",
        action: "redraft",
        version: 2,
        review,
      },
      ctx(client)
    );
    await continueReportOperation.execute(
      { report: "report-1", step: "failed", action: "cancel" },
      ctx(client)
    );
    expect(requests.map((r) => r.body)).toEqual([
      { step: "published", action: "redraft", version: 2, review },
      { step: "failed", action: "cancel" },
    ]);
  });

  it("export_report asks for a version, or else the newest published one", async () => {
    const pdf = {
      reportId: "report-1",
      version: 2,
      fileName: "evaluation-report-v2.pdf",
      url: "https://files.test/report-1-v2.pdf",
      reused: false,
    };
    const { client, requests } = clientWith({
      [`POST ${BASE}/reports/report-1/export`]: pdf,
    });
    const result = await exportReportOperation.execute(
      { report: "report-1", version: 2 },
      ctx(client)
    );
    await exportReportOperation.execute({ report: "report-1" }, ctx(client));
    expect(requests).toEqual([
      { key: `POST ${BASE}/reports/report-1/export`, body: { version: 2 } },
      { key: `POST ${BASE}/reports/report-1/export`, body: {} },
    ]);
    expect(result).toEqual({
      project: { id: "project-1", name: "Acme", organizationId: "org-a" },
      pdf,
    });
    const parsed = exportReportOperation.inputSchema.safeParse({
      report: "report-1",
      version: 0,
    });
    expect(parsed.success).toBe(false);
  });
});
