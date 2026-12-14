import { z } from "zod";
import type { PlatformApiClient } from "../../platform/client.js";
import type {
  PlatformReport,
  PlatformReportSummary,
} from "../../platform/report-types.js";

export const reportId = z.string().trim().min(1).max(160);
export const projectRef = z.object({ projectId: reportId });
export const reportRef = projectRef.extend({
  reportId,
  version: z.number().int().positive().optional(),
});
export type ReportRef = z.infer<typeof reportRef>;
export type ReportsReader = Pick<
  PlatformApiClient,
  "listProjects" | "getReport" | "listReports"
>;

export function summary(report: PlatformReportSummary) {
  const {
    projectId,
    reportId,
    serverId,
    productName,
    step,
    latestVersion,
    updatedAt,
  } = report;
  return {
    projectId,
    reportId,
    serverId,
    productName,
    step,
    latestVersion,
    updatedAt,
  };
}

export async function readReport(
  client: ReportsReader,
  ref: ReportRef
): Promise<PlatformReport> {
  const report = await client.getReport(ref);
  if (
    report.projectId !== ref.projectId ||
    report.reportId !== ref.reportId ||
    (ref.version !== undefined && report.documentVersion !== ref.version)
  ) {
    throw new Error(
      "This report version is unavailable in the selected project. Refresh the report list."
    );
  }
  return report;
}

export async function searchReports(
  client: ReportsReader,
  projectId: string,
  query?: string,
  cursor?: string
) {
  const page = await client.listReports({
    projectId,
    limit: 20,
    query,
    cursor,
  });
  // Earlier gateways ignore the search parameter. Keep their existing scoped
  // reads useful during rollout and never expose another project's summaries.
  const text = (query ?? "").trim().toLowerCase();
  const reports = page.items
    .filter(
      (r) =>
        r.projectId === projectId &&
        (!text ||
          r.productName.toLowerCase().includes(text) ||
          r.reportId === query?.trim())
    )
    .map(summary);
  return { reports, nextCursor: page.nextCursor ?? null };
}

export function reportResourceUri(
  projectId: string,
  reportId: string,
  version?: number | null,
  findingId?: string
) {
  const base = `mcpjam-report://projects/${encodeURIComponent(projectId)}/reports/${encodeURIComponent(reportId)}`;
  return version
    ? `${base}/versions/${version}${findingId ? "/findings/" + encodeURIComponent(findingId) : ""}`
    : base;
}

export function findingEvidence(report: PlatformReport, findingId: string) {
  const finding = report.document?.findings.find((f) => f.id === findingId);
  if (!finding || !report.documentVersion)
    throw new Error(
      "This finding is unavailable in this version. Refresh the report."
    );
  return {
    projectId: report.projectId,
    reportId: report.reportId,
    version: report.documentVersion,
    uri: reportResourceUri(
      report.projectId,
      report.reportId,
      report.documentVersion,
      finding.id
    ),
    findingId: finding.id,
    title: finding.title.slice(0, 240),
    severity: finding.severity,
    summary: finding.summary.slice(0, 800),
    observed: finding.observed.slice(0, 800),
  };
}
