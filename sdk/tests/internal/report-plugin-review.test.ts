import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { PlatformApiClient } from "../../src/platform/client.js";
import { createReportsServer } from "../../src/internal/report-plugin.js";

const sessions: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(sessions.splice(0).map((close) => close()));
});
async function fixture() {
  let latest = 2,
    step = "report_review",
    authorized = true,
    pdfVersion = 1;
  const writes: Record<string, unknown>[] = [];
  const platform = new PlatformApiClient({
    baseUrl: "https://fixture.test/api/v1",
    getAuth: () => "test",
    fetch: async (input, init) => {
      const url = new URL(String(input));
      if (!authorized)
        return Response.json({ message: "No project access" }, { status: 403 });
      if (url.pathname.endsWith("/me"))
        return Response.json({ id: "reviewer" });
      const requested = Number(url.searchParams.get("version") ?? latest);
      const req =
        init?.method === "POST" ? JSON.parse(String(init.body)) : null;
      if (req) writes.push(req);
      if (url.pathname.endsWith("/export"))
        return Response.json({
          reportId: "r",
          version: pdfVersion,
          fileName: "CRM.pdf",
          url: "https://download.test/private",
          reused: true,
        });
      if (req?.action === "approve") step = "published";
      if (req?.action === "redraft") latest++;
      return Response.json({
        projectId: "p",
        reportId: "r",
        productName: "CRM",
        step,
        latestVersion: latest,
        documentVersion: requested,
        document: { findings: [] },
        versions: [
          { version: 1, status: "published" },
          {
            version: latest,
            status: step === "published" ? "published" : "draft",
          },
        ],
      });
    },
  });
  const server = createReportsServer({
    version: "test",
    confirmationKey: "b".repeat(32),
    resolveClient: () => platform,
    viewHtml: () => "",
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "review-qa", version: "1" });
  await server.connect(a);
  await client.connect(b);
  sessions.push(async () => {
    await client.close();
    await server.close();
  });
  const call = (name: string, args: Record<string, unknown>) =>
    client.callTool({ name, arguments: args });
  return {
    call,
    writes,
    advance: () => {
      latest++;
    },
    revoke: () => {
      authorized = false;
    },
    wrongPdf: () => {
      pdfVersion = 12;
    },
  };
}
const ref = { projectId: "p", reportId: "r", version: 2 };
describe("versioned Report App decisions", () => {
  it("accepts only the reviewed current version and exact review answers", async () => {
    const f = await fixture();
    const values = {
      ...ref,
      review: { verdicts: [{ runId: "sample", agrees: true }] },
    };
    const prepared = await f.call("prepare_report_action", {
      action: "publish_report",
      values,
    });
    const receipt = prepared._meta?.["mcpjam/reportConfirmation"];
    expect(
      (
        await f.call("publish_report", {
          ...values,
          receipt,
          review: { verdicts: [{ runId: "sample", agrees: false }] },
        })
      ).isError
    ).toBe(true);
    expect(
      (await f.call("publish_report", { ...values, receipt })).structuredContent
        ?.committed
    ).toBe(true);
    expect(f.writes).toEqual([
      {
        step: "report_review",
        action: "approve",
        version: 2,
        review: values.review,
      },
    ]);
    expect(
      (await f.call("publish_report", { ...values, receipt })).isError
    ).toBe(true);
  });
  it("refuses an approved old draft when another reviewer redrafts", async () => {
    const f = await fixture();
    const grant = await f.call("prepare_report_action", {
      action: "redraft_report",
      values: ref,
    });
    f.advance();
    expect(
      (
        await f.call("redraft_report", {
          ...ref,
          receipt: grant._meta?.["mcpjam/reportConfirmation"],
        })
      ).isError
    ).toBe(true);
    expect(f.writes).toEqual([]);
  });
  it("exports only an authorized published version and keeps its URL out of model text", async () => {
    const f = await fixture();
    expect((await f.call("export_report_pdf", ref)).isError).toBe(true);
    const out = await f.call("export_report_pdf", { ...ref, version: 1 });
    expect(out._meta?.["mcpjam/reportDownload"]).toBe(
      "https://download.test/private"
    );
    expect(JSON.stringify([out.content, out.structuredContent])).not.toContain(
      "download.test"
    );
    f.wrongPdf();
    expect(
      (await f.call("export_report_pdf", { ...ref, version: 1 })).isError
    ).toBe(true);
    f.revoke();
    expect(
      (await f.call("export_report_pdf", { ...ref, version: 1 })).isError
    ).toBe(true);
    expect(f.writes).toEqual([{ version: 1 }, { version: 1 }]);
  });
});
