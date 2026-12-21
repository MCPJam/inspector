import { reportConsent } from "./report-plugin/consent.js";
import {
  registerReportSettings,
  reportExtensions,
} from "./report-plugin/settings.js";
import { registerReportMentions } from "./report-plugin/mentions.js";
import { registerReportReview } from "./report-plugin/review.js";
import { registerResearch } from "./report-plugin/research.js";
import { registerLaunch, reportWorkload } from "./report-plugin/launch.js";
import { registerPlanSave } from "./report-plugin/planning.js";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { PlatformApiClient } from "../platform/client.js";
import {
  registerReportEvents,
  reportWebhooksAvailable,
} from "./report-plugin/events.js";
import {
  findingEvidence,
  projectRef,
  readReport,
  reportId,
  reportRef,
  searchReports,
  summary,
} from "./report-plugin/read.js";

export const REPORT_WORKSPACE = "ui://mcpjam-reports/workspace.html";
export const REPORT_STATUS = "ui://mcpjam-reports/status.html";
const mimeType = "text/html;profile=mcp-app";
export const readOnly = {
  readOnlyHint: true,
  destructiveHint: false,
  openWorldHint: false,
};
export const appOnly = { ui: { visibility: ["app"] } };
export interface ReportServerOptions {
  version: string;
  confirmationKey?: string;
  jsonSchemaValidator?: NonNullable<
    ConstructorParameters<typeof McpServer>[1]
  >["jsonSchemaValidator"];
  resolveClient: (
    caller: string | undefined
  ) => PlatformApiClient | Promise<PlatformApiClient>;
  viewHtml: () => string | Promise<string>;
}
export function reportResult(data: Record<string, unknown>, text: string) {
  return {
    content: [{ type: "text" as const, text }],
    structuredContent: data,
  };
}
function ui(
  resourceUri: string,
  entrypoints?: { type: "global" | "thread" }[]
) {
  return {
    ui: { resourceUri },
    "ui/resourceUri": resourceUri,
    ...(entrypoints ? { "openai/ui": { entrypoints } } : {}),
  };
}

export function createReportsServer(options: ReportServerOptions) {
  const consent = reportConsent(options.confirmationKey);
  const server = new McpServer(
    { name: "MCPJam Reports", version: options.version },
    {
      jsonSchemaValidator: options.jsonSchemaValidator,
      capabilities: {
        extensions: reportExtensions,
        experimental: reportExtensions,
      },
      ...(consent.verifyState
        ? { requestState: { verify: consent.verifyState } }
        : {}),
    }
  );
  const client = () =>
    options.resolveClient(server.server.getClientVersion()?.name);
  for (const [uri, title, preferred] of [
    [REPORT_STATUS, "Report progress", "inline"],
    [REPORT_WORKSPACE, "Report workspace", "fullscreen"],
  ] as const) {
    const meta = {
      ui: { csp: { connectDomains: [], resourceDomains: [] } },
      "openai/ui": {
        availableDisplayModes: ["inline", "fullscreen"],
        preferredDisplayMode: preferred,
      },
    };
    server.registerResource(
      title,
      uri,
      { mimeType, _meta: meta },
      async () => ({
        contents: [
          { uri, mimeType, _meta: meta, text: await options.viewHtml() },
        ],
      })
    );
  }
  server.registerTool(
    "open_report",
    {
      title: "Reports",
      description: "Open your reports, or review one version in its project.",
      inputSchema: z.object({
        projectId: reportId.optional(),
        reportId: reportId.optional(),
        version: z.number().int().positive().optional(),
      }),
      _meta: ui(REPORT_WORKSPACE, [{ type: "global" }, { type: "thread" }]),
      annotations: readOnly,
    },
    async ({ projectId, reportId, version }) => {
      const c = await client();
      if (reportId || version !== undefined) {
        if (!projectId || !reportId)
          throw new Error("Choose a project and report to open this version.");
        const report = await readReport(c, { projectId, reportId, version });
        return reportResult(
          {
            view: "workspace",
            report: summary(report),
            version: report.documentVersion,
            pinnedVersion: version ?? null,
          },
          report.productName
        );
      }
      if (projectId)
        return reportResult(
          {
            view: "library",
            projectId,
            ...(await searchReports(c, projectId)),
          },
          "Reports in this project"
        );
      const page = await c.listProjects({});
      const projects = page.items.map(({ id, name }) => ({ id, name }));
      return reportResult(
        { view: "library", projects },
        "Choose a project to view its reports."
      );
    }
  );
  server.registerTool(
    "search_reports",
    {
      title: "Find reports",
      description:
        "Find reports by product name or exact ID in a project. Continue with nextCursor and the same search, even after an empty page.",
      inputSchema: projectRef.extend({
        query: z.string().max(120).optional(),
        cursor: z.string().min(1).max(8192).optional(),
      }),
      annotations: readOnly,
    },
    async ({ projectId, query, cursor }) => {
      const page = await searchReports(
        await client(),
        projectId,
        query,
        cursor
      );
      return reportResult(page, JSON.stringify(page));
    }
  );
  server.registerTool(
    "get_report_summary",
    {
      title: "Report progress",
      description: "Show progress and the current review checkpoint.",
      inputSchema: reportRef,
      annotations: readOnly,
      _meta: ui(REPORT_STATUS),
    },
    async (ref) => {
      const r = await readReport(await client(), ref);
      const data = {
        view: "status",
        report: summary(r),
        checkpoint: r.checkpoint,
        version: r.documentVersion,
        pinnedVersion: ref.version ?? null,
        planningRevision: r.planningRevision ?? 0,
        ...(r.planning?.step === "goals_review"
          ? { workload: reportWorkload(r.planning.goals) }
          : {}),
        findings: r.document?.findings.length ?? 0,
        waitingFor: r.waitingFor,
      };
      return reportResult(data, JSON.stringify(data));
    }
  );
  server.registerTool(
    "get_report_evidence",
    {
      title: "Read finding evidence",
      description: "Read one selected finding from an exact report version.",
      inputSchema: reportRef.extend({
        version: z.number().int().positive(),
        findingId: reportId,
      }),
      annotations: readOnly,
    },
    async ({ findingId, ...ref }) => {
      const evidence = findingEvidence(
        await readReport(await client(), ref),
        findingId
      );
      return {
        structuredContent: evidence,
        content: [
          { type: "text" as const, text: JSON.stringify(evidence) },
          {
            type: "resource_link" as const,
            uri: evidence.uri,
            name: evidence.title,
            mimeType: "application/json",
          },
        ],
      };
    }
  );
  server.registerTool(
    "load_report",
    {
      title: "Load report workspace",
      description: "Load an authorized version for its report editor.",
      inputSchema: reportRef,
      _meta: appOnly,
      annotations: readOnly,
    },
    async (ref) =>
      reportResult(
        { report: await readReport(await client(), ref) },
        "Report loaded."
      )
  );
  registerResearch(server, client, consent);
  registerPlanSave(server, client);
  registerLaunch(server, client, consent);
  registerReportReview(server, client, consent);
  registerReportSettings(server, client);
  registerReportMentions(server, client);
  return server;
}

/** A transport performs its availability check before attaching the server. */
export async function createReportsConnection(
  options: ReportServerOptions & {
    webhookCacheScope?: { baseUrl: string; token: string };
  }
) {
  const server = createReportsServer(options);
  const client = () =>
    options.resolveClient(server.server.getClientVersion()?.name);
  if (await reportWebhooksAvailable(client, options.webhookCacheScope))
    registerReportEvents(server, client);
  return server;
}
