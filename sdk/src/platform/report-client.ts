/**
 * The evaluation report methods of `PlatformApiClient`, kept out of
 * `client.ts` like the tool errors read: the client extends this class and
 * implements `request`.
 */
import type { PlatformPage } from "./types.js";
import { ToolErrorsClient } from "./tool-errors-client.js";
import {
  reportsPath,
  type PlatformReport,
  type PlatformReportContinueBody,
  type PlatformReportCreateBody,
  type PlatformReportExportBody,
  type PlatformReportPdf,
  type PlatformReportSummary,
} from "./report-types.js";

type RequestOptions = { signal?: AbortSignal };

export abstract class ReportClient extends ToolErrorsClient {
  /** Start a report on a saved server. It begins at the coverage step. */
  createReport(
    params: { projectId: string } & PlatformReportCreateBody,
    options?: RequestOptions
  ): Promise<PlatformReport> {
    const { projectId, serverId, productName, website, idempotencyKey } =
      params;
    return this.request(
      "POST",
      reportsPath(projectId),
      { body: { serverId, productName, website, idempotencyKey } },
      options
    );
  }

  /** A report with one version's document: `version`, else the latest. */
  getReport(
    params: { projectId: string; reportId: string; version?: number },
    options?: RequestOptions
  ): Promise<PlatformReport> {
    const path = reportsPath(
      params.projectId,
      `/${encodeURIComponent(params.reportId)}`
    );
    return this.request(
      "GET",
      path,
      { query: { version: params.version } },
      options
    );
  }

  /** One page of the project's reports, newest first. Continue with the same project, server and query. */
  listReports(
    params: { projectId: string; serverId?: string; limit?: number; cursor?: string; query?: string },
    options?: RequestOptions
  ): Promise<PlatformPage<PlatformReportSummary>> {
    const { projectId, serverId, limit, cursor, query } = params;
    return this.request(
      "GET",
      reportsPath(projectId),
      { query: { serverId, limit, cursor, query } },
      options
    );
  }

  /**
   * Answer the step the report is at: approve a checkpoint with its edits,
   * retry a failed launch, re-draft or cancel. Approving checkpoint 2 returns
   * after the launch.
   */
  continueReport(
    params: {
      projectId: string;
      reportId: string;
    } & PlatformReportContinueBody,
    options?: RequestOptions
  ): Promise<PlatformReport> {
    const { projectId, reportId, step, action, version, inventory, goals, review } =
      params;
    return this.request(
      "POST",
      reportsPath(projectId, `/${encodeURIComponent(reportId)}/continue`),
      { body: { step, action, version, inventory, goals, review } },
      options
    );
  }

  /**
   * A published version as a PDF: `version`, else the newest published one.
   * The first export prints it and stores the file on the version; later
   * exports return that file.
   */
  exportReport(
    params: { projectId: string; reportId: string } & PlatformReportExportBody,
    options?: RequestOptions
  ): Promise<PlatformReportPdf> {
    const { projectId, reportId, version } = params;
    return this.request(
      "POST",
      reportsPath(projectId, `/${encodeURIComponent(reportId)}/export`),
      { body: { version } },
      options
    );
  }
}
