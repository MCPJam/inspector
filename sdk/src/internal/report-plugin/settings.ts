import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { PlatformApiClient } from "../../platform/client.js";
import type { PlatformReportPreferences } from "../../platform/report-types.js";
import { appOnly, readOnly } from "../report-plugin.js";
import { mutation, type ReportClientResolver } from "./research.js";

export const reportExtensions = {
  "openai/settings": {
    readTool: "read_report_settings",
    updateTool: "update_report_settings",
  },
  "openai/mentions": { searchTool: "search_report_mentions" },
};
const choice = (row: { name: string; id: string }) => `${row.name} (${row.id})`;
const unset = "Choose for each report";
const primitive = z.union([z.string(), z.boolean(), z.number()]);
const valuesSchema = z.record(z.string(), primitive);
const record = z.record(z.string(), z.unknown());
type Setting = {
  type: "string" | "boolean" | "integer";
  title: string;
  enum?: string[];
  minimum?: number;
  maximum?: number;
};
async function settings(
  c: PlatformApiClient,
  saved: PlatformReportPreferences
) {
  const projects = (await c.listProjects({})).items;
  const project = projects.find((p) => p.id === saved.projectId);
  const hosts = project
    ? (await c.listHosts({ projectId: project.id })).items
    : [];
  const props: Record<string, Setting> = {
    project: {
      type: "string",
      title: "Default project",
      enum: [unset, ...projects.map(choice)],
    },
    sessionsPerGoal: {
      type: "integer",
      title: "Sessions per goal and client",
      minimum: 1,
      maximum: 5,
    },
    judgeModel: { type: "string", title: "Judge model ID (optional)" },
  };
  const values: Record<string, string | boolean | number> = {
    project: project ? choice(project) : unset,
    sessionsPerGoal: saved.sessionsPerGoal ?? 1,
    judgeModel: saved.judgeModel ?? "",
  };
  for (const h of hosts) {
    const key = "client_" + h.id;
    props[key] = { type: "boolean", title: h.name };
    values[key] = saved.hostIds.includes(h.id);
  }
  const group = (title: string, keys: string[]) => ({
    kind: "group",
    title,
    items: keys.map((property) => ({ kind: "property", property })),
  });
  const layout = [
    group("Report defaults", ["project", "sessionsPerGoal", "judgeModel"]),
    ...(hosts.length
      ? [
          group(
            "Clients in the default project",
            hosts.map((h) => "client_" + h.id)
          ),
        ]
      : []),
  ];
  return {
    projects,
    hosts,
    data: { schema: { type: "object", properties: props }, values, layout },
  };
}
export function registerReportSettings(
  server: McpServer,
  resolve: ReportClientResolver
) {
  server.registerTool(
    "load_report_defaults",
    {
      title: "Load planning defaults",
      _meta: appOnly,
      annotations: readOnly,
      inputSchema: z.strictObject({}),
    },
    async () => {
      const defaults = await (await resolve()).getReportPreferences();
      return { content: [], structuredContent: { defaults } };
    }
  );
  server.registerTool(
    "read_report_settings",
    {
      title: "Report defaults",
      _meta: appOnly,
      annotations: readOnly,
      inputSchema: z.strictObject({}),
      outputSchema: z.object({
        schema: record,
        values: valuesSchema,
        layout: z.array(record),
      }),
    },
    async () => {
      const c = await resolve();
      const state = await settings(c, await c.getReportPreferences());
      return { content: [], structuredContent: state.data };
    }
  );
  server.registerTool(
    "update_report_settings",
    {
      title: "Save report defaults",
      _meta: appOnly,
      annotations: mutation,
      inputSchema: z.strictObject({ set: valuesSchema }),
      outputSchema: z.object({ values: valuesSchema }),
    },
    async ({ set }) => {
      const c = await resolve();
      const saved = await c.getReportPreferences();
      const current = await settings(c, saved);
      if (
        !Object.keys(set).length ||
        Object.keys(set).some(
          (k) => !Object.hasOwn(current.data.schema.properties, k)
        )
      )
        throw new Error(
          "Choose a current report default. Refresh the settings to see your available projects and clients."
        );
      const patch: Partial<PlatformReportPreferences> = {};
      if (set.project !== undefined) {
        const p = current.projects.find((p) => choice(p) === set.project);
        if (!p && set.project !== unset)
          throw new Error("Choose a project you can access.");
        patch.projectId = p?.id ?? null;
      }
      if (set.sessionsPerGoal !== undefined)
        patch.sessionsPerGoal = z
          .int()
          .min(1)
          .max(5)
          .parse(set.sessionsPerGoal);
      if (set.judgeModel !== undefined)
        patch.judgeModel =
          z.string().trim().max(200).parse(set.judgeModel) || null;
      const hostKeys = Object.keys(set).filter((k) => k.startsWith("client_"));
      if (hostKeys.length) {
        if (
          patch.projectId !== undefined &&
          patch.projectId !== saved.projectId
        )
          throw new Error(
            "Save the new project first, then select its clients."
          );
        const ids = new Set(saved.hostIds);
        for (const key of hostKeys) {
          if (z.boolean().parse(set[key])) ids.add(key.slice(7));
          else ids.delete(key.slice(7));
        }
        patch.hostIds = [...ids];
      }
      const updated = await settings(c, await c.updateReportPreferences(patch));
      return {
        content: [],
        structuredContent: { values: updated.data.values },
      };
    }
  );
}
