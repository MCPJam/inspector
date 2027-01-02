import { ResourceTemplate, type McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { appOnly, readOnly } from "../report-plugin.js";
import {
  findingEvidence,
  readReport,
  reportId,
  reportRef,
  reportResourceUri,
  searchReports,
  summary,
} from "./read.js";
import type { ReportClientResolver } from "./research.js";

const base = "mcpjam-report://projects/{projectId}/reports/{reportId}";
export function registerReportMentions(
  server: McpServer,
  resolve: ReportClientResolver
) {
  for (const [label, pattern] of [
    ["Report progress", base],
    ["Report version", base + "/versions/{version}"],
    ["Finding evidence", base + "/versions/{version}/findings/{findingId}"],
  ] as const) {
    server.registerResource(
      label,
      new ResourceTemplate(pattern, { list: undefined }),
      { mimeType: "application/json" },
      async (uri, variables) => {
        const ref = reportRef.parse({
          ...variables,
          ...(variables.version !== undefined
            ? { version: Number(variables.version) }
            : {}),
        });
        const r = await readReport(await resolve(), ref);
        if (variables.findingId !== undefined) {
          return {
            contents: [
              {
                uri: uri.href,
                mimeType: "application/json",
                text: JSON.stringify(
                  findingEvidence(r, reportId.parse(variables.findingId))
                ),
              },
            ],
          };
        }
        return {
          contents: [
            {
              uri: uri.href,
              mimeType: "application/json",
              text: JSON.stringify({
                report: summary(r),
                version: r.documentVersion,
                ...(ref.version
                  ? {
                      findings: r.document?.findings.slice(0, 5).map((f) => ({
                        id: f.id,
                        title: f.title.slice(0, 160),
                        severity: f.severity,
                      })),
                    }
                  : { checkpoint: r.checkpoint }),
              }),
            },
          ],
        };
      }
    );
  }
  const item = z.object({
    type: z.literal("resource_link"),
    uri: z.string(),
    name: z.string(),
    mimeType: z.literal("application/json"),
  });
  server.registerTool(
    "search_report_mentions",
    {
      title: "Mention a report",
      _meta: appOnly,
      annotations: readOnly,
      inputSchema: z.strictObject({ query: z.string().max(120) }),
      outputSchema: z.object({ items: z.array(item) }),
    },
    async ({ query }) => {
      const c = await resolve();
      const projects = (await c.listProjects({})).items;
      const items: z.infer<typeof item>[] = [];
      // Give each project a first page before following cursors. The composer accepts 20 results.
      const pending: {
        project: (typeof projects)[number];
        cursor?: string;
        seen: Set<string>;
      }[] = projects.map((project) => ({
        project,
        seen: new Set<string>(),
      }));
      const seenUris = new Set<string>();
      while (pending.length && items.length < 20) {
        const batch = pending.splice(0, 4);
        const pages = await Promise.all(
          batch.map(({ project, cursor }) =>
            searchReports(c, project.id, query, cursor)
          )
        );
        pages.forEach(({ reports, nextCursor }, j) => {
          const state = batch[j];
          for (const r of reports) {
            if (items.length === 20) break;
            const uri = reportResourceUri(
              r.projectId,
              r.reportId,
              r.latestVersion
            );
            if (seenUris.has(uri)) continue;
            seenUris.add(uri);
            items.push({
              type: "resource_link",
              uri,
              name: `${r.productName} · ${state.project.name}${r.latestVersion ? ` · v${r.latestVersion}` : ""}`,
              mimeType: "application/json",
            });
          }
          if (nextCursor && !state.seen.has(nextCursor)) {
            state.seen.add(nextCursor);
            pending.push({ ...state, cursor: nextCursor });
          }
        });
      }
      return { content: [], structuredContent: { items } };
    }
  );
}
