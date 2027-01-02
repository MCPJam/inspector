import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { PlatformApiClient } from "../../src/platform/client.js";
import { createReportsServer } from "../../src/internal/report-plugin.js";
import { z } from "zod";

const closes: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(closes.splice(0).map((fn) => fn()));
});
async function setup(olderReport = false) {
  const queries: [string | null, string | null][] = [];
  const writes: Record<string, unknown>[] = [];
  let allowed = true;
  let defaults = {
    projectId: "p",
    hostIds: ["h"],
    sessionsPerGoal: 2,
    judgeModel: "",
  };
  const c = new PlatformApiClient({
    baseUrl: "https://fixture.test/api/v1",
    getAuth: () => "fixture",
    fetch: async (input, init) => {
      const url = new URL(String(input));
      const path = url.pathname;
      if (path.endsWith("/report-preferences")) {
        if (init?.method === "PATCH") {
          const patch = JSON.parse(String(init.body));
          writes.push(patch);
          defaults = { ...defaults, ...patch };
        }
        return Response.json(defaults);
      }
      if (path.endsWith("/projects"))
        return Response.json({
          items: allowed ? [{ id: "p", name: "QA" }] : [],
        });
      if (!allowed)
        return Response.json({ message: "No project access" }, { status: 403 });
      if (path.endsWith("/hosts"))
        return Response.json({ items: [{ id: "h", name: "Inspector" }] });
      if (path.endsWith("/reports") && olderReport) {
        const cursor = url.searchParams.get("cursor");
        queries.push([url.searchParams.get("query"), cursor]);
        const row = {
          projectId: "p",
          reportId: "older",
          productName: "Historical CRM",
          latestVersion: 1,
        };
        return Response.json({
          items: cursor ? [row, row] : [{ ...row, projectId: "other" }],
          nextCursor: "older-only",
        });
      }
      if (path.endsWith("/reports"))
        return Response.json({
          items: [
            {
              projectId: "p",
              reportId: "r",
              productName: "CRM",
              latestVersion: 2,
              step: "report_review",
            },
            {
              projectId: "other",
              reportId: "secret",
              productName: "CRM",
              latestVersion: 1,
            },
          ],
        });
      return Response.json({
        projectId: "p",
        reportId: "r",
        productName: "CRM",
        latestVersion: 3,
        documentVersion: 2,
        step: "published",
        document: {
          findings: [
            {
              id: "f",
              title: "Lookup",
              severity: "Major",
              summary: "Short lookup finding",
              observed: "private evidence",
            },
          ],
        },
      });
    },
  });
  const server = createReportsServer({
    version: "test",
    viewHtml: () => "",
    resolveClient: () => c,
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "qa", version: "1" });
  await server.connect(a);
  await client.connect(b);
  closes.push(async () => {
    await client.close();
    await server.close();
  });
  return {
    client,
    writes,
    queries,
    call: (name: string, args: Record<string, unknown> = {}) =>
      client.callTool({ name, arguments: args }),
    revoke: () => {
      allowed = false;
    },
  };
}
describe("report settings and mentions", () => {
  it("advertises settings and scoped App-visible mentions", async () => {
    const f = await setup();
    const caps = f.client.getServerCapabilities();
    const ext = caps?.extensions ?? caps?.experimental;
    expect(ext?.["openai/settings"]).toEqual({
      readTool: "read_report_settings",
      updateTool: "update_report_settings",
    });
    expect(ext?.["openai/mentions"]).toEqual({
      searchTool: "search_report_mentions",
    });
    const tool = (await f.client.listTools()).tools.find(
      (t) => t.name === "search_report_mentions"
    );
    expect(tool?.annotations?.readOnlyHint).toBe(true);
    expect(tool?._meta?.ui).toEqual({ visibility: ["app"] });
  });
  it("keeps partial server-backed defaults separate from approvals", async () => {
    const f = await setup();
    const result = await f.call("read_report_settings");
    expect(result.structuredContent?.values).toEqual({
      project: "QA (p)",
      client_h: true,
      sessionsPerGoal: 2,
      judgeModel: "",
    });
    expect(
      (
        await f.call("update_report_settings", {
          set: { client_h: false, sessionsPerGoal: 4 },
        })
      ).structuredContent?.values
    ).toMatchObject({ client_h: false, sessionsPerGoal: 4 });
    expect(f.writes).toEqual([{ sessionsPerGoal: 4, hostIds: [] }]);
    expect(
      (await f.call("update_report_settings", { set: { testAccount: true } }))
        .isError
    ).toBe(true);
    expect(
      (
        await f.call("update_report_settings", {
          set: { project: "Forbidden (other)" },
        })
      ).isError
    ).toBe(true);
    expect(
      (
        await f.call("update_report_settings", {
          set: { client_outsider: true },
        })
      ).isError
    ).toBe(true);
    expect(f.writes).toHaveLength(1);
  });
  it("searches a later page once and returns only unique authorized matches", async () => {
    const f = await setup(true);
    const result = await f.call("search_report_mentions", {
      query: "Historical",
    });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent?.items).toEqual([
      {
        type: "resource_link",
        uri: "mcpjam-report://projects/p/reports/older/versions/1",
        name: "Historical CRM · QA · v1",
        mimeType: "application/json",
      },
    ]);
    expect(f.queries).toEqual([
      ["Historical", null],
      ["Historical", "older-only"],
    ]);
    expect(f.writes).toHaveLength(0);
  });
  it("returns authorized versioned resource links and rechecks access on read", async () => {
    const f = await setup();
    const result = await f.call("search_report_mentions", { query: "CRM" });
    const items = z
      .array(z.object({ uri: z.string(), name: z.string() }))
      .parse(result.structuredContent?.items);
    expect(items).toEqual([
      {
        uri: "mcpjam-report://projects/p/reports/r/versions/2",
        name: "CRM · QA · v2",
      },
    ]);
    const evidence = await f.client.readResource({ uri: items[0].uri });
    expect(JSON.stringify(evidence)).toContain("Lookup");
    expect(JSON.stringify(evidence)).not.toContain("private evidence");
    const citation = await f.call("get_report_evidence", {
      projectId: "p",
      reportId: "r",
      version: 2,
      findingId: "f",
    });
    const uri = "mcpjam-report://projects/p/reports/r/versions/2/findings/f";
    expect(citation.content).toContainEqual(
      expect.objectContaining({ type: "resource_link", uri })
    );
    const resolved = await f.client.readResource({ uri });
    expect(JSON.stringify(resolved)).toContain("private evidence");
    f.revoke();
    await expect(f.client.readResource({ uri })).rejects.toThrow();
    expect(
      (await f.call("search_report_mentions", { query: "CRM" }))
        .structuredContent?.items
    ).toEqual([]);
    await expect(
      f.client.readResource({ uri: items[0].uri })
    ).rejects.toThrow();
    expect(f.writes).toHaveLength(0);
  });
});
