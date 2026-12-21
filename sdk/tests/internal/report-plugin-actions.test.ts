import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { PlatformApiClient } from "../../src/platform/client.js";
import { createReportsServer } from "../../src/internal/report-plugin.js";

const close: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(close.splice(0).map((f) => f()));
});
async function harness() {
  let actor = "member",
    revision = 2,
    step = "inventory_review";
  const writes: Record<string, unknown>[] = [];
  const platform = new PlatformApiClient({
    baseUrl: "https://platform.test/api/v1",
    getAuth: () => "qa",
    fetch: async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith("/me")) return Response.json({ id: actor });
      if (path.endsWith("/personas"))
        return Response.json({
          items: [
            { projectId: "p", id: "p1", name: "Marketing", role: "Marketer" },
          ],
        });
      if (path.endsWith("/goals"))
        return Response.json({
          items: [
            {
              projectId: "p",
              id: "g1",
              name: "Search",
              goal: "Find records",
              personaId: "p1",
            },
          ],
        });
      if (path.endsWith("/servers"))
        return Response.json({
          items: [
            {
              id: "s",
              projectId: "p",
              name: "CRM",
              enabled: true,
              url: "https://example.test/mcp",
            },
          ],
        });
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        writes.push(body);
        if (body.action === "save") revision++;
        if (body.action === "approve") step = "generation";
      }
      return Response.json({
        projectId: "p",
        reportId: "r",
        productName: "CRM",
        serverId: "s",
        step,
        latestVersion: null,
        updatedAt: 1,
        documentVersion: null,
        document: null,
        planningRevision: revision,
        planning:
          step === "goals_review"
            ? {
                step: "goals_review",
                goals: {
                  personaIds: ["p1"],
                  goalIds: ["g1"],
                  hostIds: ["client"],
                  sessionsPerGoal: 2,
                },
              }
            : {
                step: "inventory_review",
                inventory: { features: [{ name: "Export" }] },
              },
      });
    },
  });
  const server = createReportsServer({
    version: "test",
    confirmationKey: "t".repeat(32),
    viewHtml: () => "<html></html>",
    resolveClient: () => platform,
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "report-qa", version: "1" });
  await server.connect(a);
  await client.connect(b);
  close.push(async () => {
    await client.close();
    await server.close();
  });
  const call = (name: string, args: Record<string, unknown>) =>
    client.callTool({ name, arguments: args });
  return {
    call,
    writes,
    actor: (id: string) => {
      actor = id;
    },
    atGoals: () => {
      step = "goals_review";
    },
    revision: (v: number) => {
      revision = v;
    },
  };
}
const ref = { projectId: "p", reportId: "r", expectedPlanningRevision: 2 };
describe("report planning and human decisions", () => {
  it("opening research is free and a boolean cannot start it", async () => {
    const h = await harness();
    const req = {
      projectId: "p",
      serverId: "s",
      productName: "CRM",
      website: "https://example.test",
    };
    expect((await h.call("start_report", req)).structuredContent?.view).toBe(
      "start"
    );
    const denied = await h.call("begin_report", {
      ...req,
      idempotencyKey: "first",
      confirmed: true,
    });
    expect(denied.structuredContent?.committed).not.toBe(true);
    expect(h.writes).toHaveLength(0);
  });
  it("keeps the approval in App metadata and binds actor, action and inputs", async () => {
    const h = await harness();
    const grant = await h.call("prepare_report_action", {
      action: "approve_inventory",
      values: ref,
    });
    const receipt = grant._meta?.["mcpjam/reportConfirmation"];
    expect(typeof receipt).toBe("string");
    expect(
      JSON.stringify([grant.structuredContent, grant.content])
    ).not.toContain(String(receipt));
    h.actor("other");
    expect(
      (await h.call("approve_inventory", { ...ref, receipt })).isError
    ).toBe(true);
    h.actor("member");
    h.revision(3);
    expect(
      (await h.call("approve_inventory", { ...ref, receipt })).isError
    ).toBe(true);
    expect(h.writes).toHaveLength(0);
    h.revision(2);
    expect(
      (await h.call("approve_inventory", { ...ref, receipt })).structuredContent
        ?.committed
    ).toBe(true);
    expect(h.writes[0]).toEqual({
      step: "inventory_review",
      action: "approve",
      expectedPlanningRevision: 2,
    });
    expect(
      (await h.call("approve_inventory", { ...ref, receipt })).isError
    ).toBe(true);
    expect(h.writes).toHaveLength(1);
  });
  it("requires an exact human approval for paid launch and forwards no caller scope", async () => {
    const h = await harness();
    h.atGoals();
    const values = { ...ref, testAccount: false };
    const grant = await h.call("prepare_report_action", {
      action: "approve_and_run",
      values,
    });
    const receipt = grant._meta?.["mcpjam/reportConfirmation"];
    expect(
      (
        await h.call("approve_and_run", {
          ...values,
          testAccount: true,
          receipt,
        })
      ).isError
    ).toBe(true);
    expect(h.writes).toHaveLength(0);
    expect(
      (await h.call("approve_and_run", { ...values, receipt }))
        .structuredContent?.committed
    ).toBe(true);
    expect(h.writes[0]).toEqual({
      step: "goals_review",
      action: "approve",
      expectedPlanningRevision: 2,
      testAccount: false,
    });
  });
  it("lets chat replace a specific persona while preserving clients and session settings", async () => {
    const h = await harness();
    h.atGoals();
    const page = await h.call("get_report_plan", {
      projectId: "p",
      reportId: "r",
    });
    expect(page.structuredContent?.items).toContainEqual(
      expect.objectContaining({ kind: "persona", id: "p1", name: "Marketing" })
    );
    const draft = {
      draftId: "admin",
      featureIds: [],
      persona: { name: "Salesforce administrator", role: "Administrator" },
      goal: { goal: "Review export permissions" },
    };
    const input = {
      ...ref,
      step: "goals_review",
      edits: { removePersonaIds: ["p1"], upsertDrafts: [draft] },
    };
    expect((await h.call("update_draft", input)).isError).not.toBe(true);
    expect(h.writes[0]).toEqual({
      step: "goals_review",
      action: "save",
      expectedPlanningRevision: 2,
      planning: {
        goals: {
          personaIds: [],
          goalIds: [],
          drafts: [draft],
          hostIds: ["client"],
          sessionsPerGoal: 2,
        },
      },
    });
    expect((await h.call("update_draft", input)).isError).toBe(true);
    expect(h.writes).toHaveLength(1);
  });
  it("saves inventory without approval and rejects consent fields", async () => {
    const h = await harness();
    const planning = {
      inventory: {
        features: [
          {
            name: "Export",
            surface: "api",
            sources: [{ url: "https://example.test/features" }],
          },
        ],
      },
    };
    expect(
      (
        await h.call("update_draft", {
          ...ref,
          step: "inventory_review",
          planning,
        })
      ).structuredContent?.planningRevision
    ).toBe(3);
    expect(h.writes[0].action).toBe("save");
    expect(
      (
        await h.call("update_draft", {
          ...ref,
          step: "inventory_review",
          planning,
          testAccount: true,
        })
      ).isError
    ).toBe(true);
    expect(h.writes).toHaveLength(1);
  });
});
