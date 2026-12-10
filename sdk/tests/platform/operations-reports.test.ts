import { describe, expect, it, vi } from "vitest";
import {
  PlatformApiClient,
  continueReportOperation,
  createReportOperation,
  exportReportOperation,
  getReportOperation,
  listReportsOperation,
  type ContinueReportInput,
  type PlatformReport,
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
      { report: "report-1", step: "published", action: "redraft", review },
      ctx(client)
    );
    await continueReportOperation.execute(
      { report: "report-1", step: "failed", action: "cancel" },
      ctx(client)
    );
    expect(requests.map((r) => r.body)).toEqual([
      { step: "published", action: "redraft", review },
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
