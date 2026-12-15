import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { PlatformApiClient } from "@mcpjam/sdk/platform";
import { createReportsServer, REPORT_STATUS, REPORT_WORKSPACE } from "@mcpjam/sdk/internal/report-plugin";

async function connect(pageOfReports?: (url: URL) => object) {
  const read = new PlatformApiClient({ baseUrl: "https://platform.test/api/v1", getAuth: () => "fixture",
    fetch: async (input) => {
      const u = new URL(String(input));
      const report = { projectId: "p", reportId: "r", productName: "CRM", serverId: "s", step: "report_review",
        latestVersion: 2, documentVersion: 1, updatedAt: 12, checkpoint: 3, waitingFor: null,
        document: { findings: [{ id: "F1", title: "Lookup", severity: "major", summary: "short", observed: "x".repeat(1000),
          fix: "private full report text" }] } };
      const response = u.pathname.endsWith("/projects") ? { items: [{ id: "p", name: "Project" }] }
        : u.pathname.endsWith("/reports") ? pageOfReports?.(u) ?? { items: [report] } : report;
      return Response.json(response);
    } });
  const server = createReportsServer({ version: "test", resolveClient: () => read, viewHtml: () => "<html>fixture</html>" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "report-test", version: "1" });
  await server.connect(a); await client.connect(b);
  return { client, close: async () => { await client.close(); await server.close(); } };
}
test("reports entrypoints and scoped reads have no general-purpose tools", async () => {
  const session = await connect();
  try {
    const { tools } = await session.client.listTools();
    const names = tools.map(t => t.name);
    for (const name of ["get_report_evidence", "get_report_summary", "load_report", "open_report", "search_reports", "start_report", "update_draft"]) assert.ok(names.includes(name));
    for (const name of ["connect", "probe", "call_tool", "continue_report"]) assert.ok(!names.includes(name));
    const full = tools.find(t => t.name === "load_report");
    assert.deepEqual(full?._meta?.ui, { visibility: ["app"] });
    const entry = await session.client.callTool({ name: "open_report", arguments: {} });
    assert.deepEqual(z.object({ projects: z.array(z.object({ id: z.string(), name: z.string() })) }).parse(entry.structuredContent).projects, [{ id: "p", name: "Project" }]);
    for (const uri of [REPORT_STATUS, REPORT_WORKSPACE]) {
      const result = await session.client.readResource({ uri });
      assert.equal(result.contents[0].mimeType, "text/html;profile=mcp-app");
    }
    const ref = { projectId: "p", reportId: "r", version: 1 };
    const e = await session.client.callTool({ name: "get_report_evidence", arguments: { ...ref, findingId: "F1" } });
    assert.equal(z.object({ observed: z.string() }).parse(e.structuredContent).observed.length, 800);
    assert.doesNotMatch(JSON.stringify(e), /private full report text/);
    const summary = await session.client.callTool({ name: "get_report_summary", arguments: ref });
    assert.doesNotMatch(JSON.stringify(summary), /private full report text/);
    for (const wrongRef of [{ ...ref, projectId: "other" }, { ...ref, version: 2 }]) {
      const wrong = await session.client.callTool({ name: "load_report", arguments: wrongRef });
      assert.equal(wrong.isError, true);
    }
  } finally { await session.close(); }
});

test("library search continues an empty page and keeps reports scoped", async () => {
  const queries: URLSearchParams[] = [];
  const old = {projectId:"p",reportId:"older",serverId:"s",productName:"Archived notes",step:"published",latestVersion:1,updatedAt:2};
  const session = await connect(u => {
    queries.push(u.searchParams);
    return u.searchParams.get("cursor") === "page+2" ? {items:[old,{...old,projectId:"other"}]} : {items:[],nextCursor:"page+2"};
  });
  try {
    const first = await session.client.callTool({name:"search_reports",arguments:{projectId:"p",query:"archive"}});
    assert.deepEqual(first.structuredContent,{reports:[],nextCursor:"page+2"});
    const second = await session.client.callTool({name:"search_reports",arguments:{projectId:"p",query:"archive",cursor:"page+2"}});
    assert.deepEqual(second.structuredContent,{reports:[old],nextCursor:null});
    assert.deepEqual(queries.map(q => [q.get("limit"),q.get("query"),q.get("cursor")]), [["20","archive",null],["20","archive","page+2"]]);
    const opened = await session.client.callTool({name:"open_report",arguments:{projectId:"p"}});
    assert.deepEqual(opened.structuredContent,{view:"library",projectId:"p",reports:[],nextCursor:"page+2"});
  } finally { await session.close(); }
});
