import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { PlatformApiClient } from "../../platform/client.js";
import {
  appOnly,
  readOnly,
  REPORT_WORKSPACE,
  reportResult,
} from "../report-plugin.js";
import { projectRef, reportId, readReport, summary } from "./read.js";
import type { ReportConsent } from "./consent.js";

export type ReportClientResolver = () =>
  PlatformApiClient | Promise<PlatformApiClient>;
const web = z.url({ protocol: /^https?$/ }).max(2048);
const entry = projectRef.extend({
  serverId: reportId,
  productName: z.string().trim().min(1).max(120),
  website: web,
});
const start = entry.extend({
  idempotencyKey: z.string().trim().min(1).max(200),
});
export const checkpoint = projectRef.extend({
  reportId,
  expectedPlanningRevision: z.number().int().nonnegative(),
});
export const approvalReceipt = z.string().max(2048).optional();
export const mutation = {
  readOnlyHint: false,
  destructiveHint: false,
  openWorldHint: false,
};
export const status = (
  r: Awaited<ReturnType<PlatformApiClient["getReport"]>>
) => ({
  view: "status",
  report: summary(r),
  planningRevision: r.planningRevision ?? 0,
  version: r.documentVersion,
});
async function allowedServer(
  c: PlatformApiClient,
  args: z.infer<typeof entry>
) {
  const page = await c.listProjectServers({ projectId: args.projectId });
  if (
    !page.items.some(
      (s) =>
        s.id === args.serverId &&
        s.projectId === args.projectId &&
        s.enabled &&
        s.url
    )
  ) {
    throw new Error(
      "Choose an enabled, cloud-reachable server saved in this project."
    );
  }
}
export function registerResearch(
  server: McpServer,
  resolve: ReportClientResolver,
  consent: ReportConsent
) {
  server.registerTool(
    "list_report_targets",
    {
      title: "Choose a report server",
      inputSchema: projectRef,
      _meta: appOnly,
      annotations: readOnly,
    },
    async ({ projectId }) => {
      const c = await resolve();
      const page = await c.listProjectServers({ projectId });
      return reportResult(
        {
          servers: page.items
            .filter((s) => s.projectId === projectId && s.enabled && s.url)
            .map(({ id, name }) => ({ id, name })),
        },
        "Choose a saved server."
      );
    }
  );
  server.registerTool(
    "start_report",
    {
      title: "Plan coverage research",
      description:
        "Open research consent for a saved cloud-reachable server. Opening the form spends no credits.",
      inputSchema: entry,
      annotations: readOnly,
      _meta: {
        ui: { resourceUri: REPORT_WORKSPACE },
        "ui/resourceUri": REPORT_WORKSPACE,
      },
    },
    async (args) => {
      await allowedServer(await resolve(), args);
      return reportResult(
        {
          view: "start",
          start: { ...args, idempotencyKey: crypto.randomUUID() },
        },
        "Review coverage research and possible credit use."
      );
    }
  );
  server.registerTool(
    "prepare_report_action",
    {
      title: "Review report action",
      annotations: readOnly,
      _meta: appOnly,
      inputSchema: z.strictObject({
        action: z.enum([
          "begin_report",
          "approve_inventory",
          "approve_and_run",
          "publish_report",
          "redraft_report",
          "recover_report",
        ]),
        values: z.record(z.string(), z.unknown()),
      }),
    },
    async ({ action, values }, ctx) =>
      consent.prepare(
        server,
        ctx,
        (await (await resolve()).getMe()).id,
        action,
        values
      )
  );
  server.registerTool(
    "begin_report",
    {
      title: "Start coverage research",
      inputSchema: start.extend({ receipt: approvalReceipt }),
      _meta: appOnly,
      annotations: mutation,
    },
    async ({ receipt, ...args }, ctx) => {
      const c = await resolve();
      await allowedServer(c, args);
      return consent.ask(
        server,
        ctx,
        (await c.getMe()).id,
        "begin_report",
        args,
        `Start coverage research for ${args.productName} at ${args.website}? This can use credits.`,
        receipt,
        async () => {
          const r = await c.createReport(args);
          return reportResult(
            { ...status(r), committed: true },
            "Coverage research started."
          );
        }
      );
    }
  );
  server.registerTool(
    "approve_inventory",
    {
      title: "Approve inventory",
      inputSchema: checkpoint.extend({ receipt: approvalReceipt }),
      _meta: appOnly,
      annotations: mutation,
    },
    async ({ receipt, ...args }, ctx) => {
      const c = await resolve();
      const r = await readReport(c, args);
      if (
        r.step !== "inventory_review" ||
        r.planning?.step !== "inventory_review" ||
        r.planningRevision !== args.expectedPlanningRevision
      ) {
        throw new Error(
          "Save and review the current inventory before approving it."
        );
      }
      return consent.ask(
        server,
        ctx,
        (await c.getMe()).id,
        "approve_inventory",
        args,
        `Approve ${r.planning.inventory.features.length} sourced features for ${r.productName} and generate goals?`,
        receipt,
        async () => {
          const updated = await c.continueReport({
            ...args,
            step: "inventory_review",
            action: "approve",
          });
          return reportResult(
            { ...status(updated), committed: true },
            "Inventory approved."
          );
        }
      );
    }
  );
}
