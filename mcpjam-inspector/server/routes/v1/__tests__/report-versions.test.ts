import { ConvexHttpClient } from "convex/browser";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EvaluationReport } from "@mcpjam/sdk/contract";
import type { ReportView } from "../report-launch.js";
import {
  readFrozenReportDocument,
  withReportDocument,
  type StoredReportVersion,
} from "../report-versions.js";

const snapshot: EvaluationReport = {
  schemaVersion: 6,
  contractVersion: 1,
  report: {
    organization: "Notes",
    serverName: "Notes",
    serverUrl: "https://example.com/mcp",
    website: "https://example.com",
    measured: "",
    coverage: "",
    instruments: [],
    workflowTypes: [],
    links: [],
  },
  clients: [
    {
      id: "host",
      name: "Client",
      icon: "generic",
      modelLabel: "",
      model: "",
      version: null,
      protocolVersion: null,
      links: [],
    },
  ],
  tools: [],
  personas: [],
  cases: [
    {
      id: "goal",
      title: "Read notes",
      personaId: null,
      goal: "Read a note",
      prompt: null,
      expectedOutcome: null,
      forbiddenTools: [],
      requiresWrite: false,
      links: [],
    },
  ],
  runs: [],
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
    judgeModel: null,
  },
  rerun: null,
  exclusions: [],
  coverage: null,
  toolErrors: null,
  revisions: null,
  seeding: { testAccount: "yes", sessions: [] },
  review: null,
  notes: [],
};

function stored(version: number): StoredReportVersion {
  return {
    reportId: "report-1",
    version,
    status: "published",
    createdAt: version,
    publishedAt: version,
    sha256: null,
    documentUrl: `https://example.com/web/artifact?t=version-${version}`,
    pdfUrl: null,
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("frozen report versions", () => {
  const view = { reportId: "report-1" } as ReportView;

  it.each([undefined, 1])(
    "reads the selected document across descending pages (%s)",
    async (version) => {
      const convex = new ConvexHttpClient("https://reports.convex.cloud");
      const query = vi
        .spyOn(convex, "query")
        .mockResolvedValueOnce(
          Array.from({ length: 100 }, (_, i) => stored(101 - i)),
        )
        .mockResolvedValueOnce([stored(1)]);
      const read = vi.fn(async () => Response.json(snapshot));
      vi.stubGlobal("fetch", read);
      const target = version ?? 101;
      const result = await withReportDocument(convex, view, version);
      expect(query.mock.calls[1]?.[1]).toMatchObject({
        beforeVersion: 2,
        reportId: view.reportId,
      });
      expect(read).toHaveBeenCalledOnce();
      expect(read).toHaveBeenCalledWith(
        stored(target).documentUrl,
        expect.objectContaining({ redirect: "error" }),
      );
      expect(result.documentVersion).toBe(target);
      expect(result.document).toEqual(snapshot);
      expect(result.versions).toHaveLength(101);
      expect(result.versions.map((v) => v.version)).toEqual(
        Array.from({ length: 101 }, (_, i) => i + 1),
      );
      expect(result.versions[0]).not.toHaveProperty("documentUrl");
    },
  );

  it("refuses missing and unreadable files", async () => {
    await expect(
      readFrozenReportDocument({ ...stored(1), documentUrl: null }),
    ).rejects.toMatchObject({ status: 409 });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ malformed: true })),
    );
    await expect(readFrozenReportDocument(stored(1))).rejects.toMatchObject({
      status: 409,
    });
  });
});
