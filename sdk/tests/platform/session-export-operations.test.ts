import { describe, expect, it, vi } from "vitest";
import {
  PlatformApiClient,
  getSessionExportOperation,
  requestSessionExportOperation,
} from "../../src/platform/index.js";

const PROJECT = {
  id: "project-1",
  name: "Checkout",
  organizationId: "org-1",
  updatedAt: 1,
};

const READY = {
  exportId: "exp-1",
  status: "ready",
  selection: { kind: "swarmRun", swarmRunId: "sr-1" },
  sessionCount: 2,
  exportedCount: 2,
  skippedCount: 0,
  skipped: [],
  totalBytes: 10,
  parts: [
    {
      index: 0,
      url: "https://files.test/p0",
      bytes: 10,
      sessionCount: 2,
      expiresAt: 5,
    },
  ],
  error: null,
  createdAt: 1,
  readyAt: 2,
  expiresAt: 3,
};

/** A real client over a fetch that records each request. */
function recordingClient() {
  const requests: Array<{
    key: string;
    query: Record<string, string>;
    body: unknown;
  }> = [];
  const fetchMock = vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/projects")) {
      return Response.json({ items: [PROJECT] });
    }
    requests.push({
      key: `${init?.method ?? "GET"} ${url.pathname}`,
      query: Object.fromEntries(url.searchParams),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    return Response.json(
      init?.method === "POST" ? { ...READY, reused: true } : READY
    );
  });
  const client = new PlatformApiClient({
    baseUrl: "https://api.test/api/v1",
    getAuth: () => "t",
    fetch: fetchMock as unknown as typeof fetch,
  });
  return { client, requests };
}

describe("session export operations", () => {
  it("requests an export of the named selection on the resolved project", async () => {
    const { client, requests } = recordingClient();
    const result = await requestSessionExportOperation.execute(
      { project: "Checkout", sessionIds: ["s1", "s2"], waitSeconds: 25 },
      { client }
    );

    expect(requests).toEqual([
      {
        key: "POST /api/v1/projects/project-1/session-exports",
        query: {},
        body: { sessionIds: ["s1", "s2"], waitSeconds: 25 },
      },
    ]);
    expect(result.project.id).toBe("project-1");
    expect(result.sessionExport.reused).toBe(true);
    expect(result.sessionExport.parts?.[0]?.url).toBe("https://files.test/p0");
  });

  it("refuses no selection, or two, before any request", async () => {
    const { client, requests } = recordingClient();
    for (const input of [
      { project: "Checkout" },
      { project: "Checkout", swarmRunId: "sr-1", evalRunId: "run-1" },
    ]) {
      await expect(
        requestSessionExportOperation.execute(input, { client })
      ).rejects.toMatchObject({
        code: "VALIDATION_ERROR",
        message: "Name exactly one of swarmRunId, evalRunId or sessionIds.",
      });
    }
    expect(requests).toEqual([]);
  });

  it("reads an export, forwarding waitSeconds as a query", async () => {
    const { client, requests } = recordingClient();
    const result = await getSessionExportOperation.execute(
      { project: "Checkout", exportId: "exp-1", waitSeconds: 10 },
      { client }
    );

    expect(requests).toEqual([
      {
        key: "GET /api/v1/projects/project-1/session-exports/exp-1",
        query: { waitSeconds: "10" },
        body: undefined,
      },
    ]);
    expect(result.sessionExport.status).toBe("ready");
  });

  it("caps waitSeconds at 25 in the input schema", () => {
    const parse = (waitSeconds: number) =>
      getSessionExportOperation.inputSchema.safeParse({
        exportId: "exp-1",
        waitSeconds,
      }).success;
    expect(parse(25)).toBe(true);
    expect(parse(26)).toBe(false);
    expect(parse(1.5)).toBe(false);
    expect(
      requestSessionExportOperation.inputSchema.safeParse({
        sessionIds: Array.from({ length: 501 }, (_, index) => `s${index}`),
      }).success
    ).toBe(false);
  });
});
