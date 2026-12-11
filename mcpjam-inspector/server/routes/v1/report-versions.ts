import type { ConvexHttpClient } from "convex/browser";
import { makeFunctionReference } from "convex/server";
import { evaluationReportSchema } from "@mcpjam/sdk/contract";
import type {
  PlatformReport,
  PlatformReportVersion,
} from "@mcpjam/sdk/platform";
import { ErrorCode, WebRouteError } from "../web/errors.js";
import { translateConvexWriteError } from "./convex-errors.js";
import { redactedReadRefusalError } from "./convex-read-errors.js";
import type { ReportView } from "./report-launch.js";

export const REPORT_NOT_FOUND =
  "This report was not found in this project. Check the report ID and try again.";

const getReport = makeFunctionReference<
  "query",
  { reportId: string },
  ReportView | null
>("reports:get");

export type StoredReportVersion = PlatformReportVersion & {
  reportId: string;
  documentUrl: string | null;
  pdfUrl: string | null;
};

const listVersions = makeFunctionReference<
  "query",
  { reportId: string; beforeVersion?: number; urlEpoch: number },
  StoredReportVersion[]
>("reports:listVersions");

function readError(error: unknown) {
  return (
    redactedReadRefusalError(error, REPORT_NOT_FOUND) ??
    translateConvexWriteError(error, { resource: "Report" })
  );
}

/** Check membership and project scope before resolving any artifact URLs. */
export async function readReportForProject(
  convex: ConvexHttpClient,
  projectId: string,
  reportId: string,
): Promise<ReportView> {
  let view: ReportView | null;
  try {
    view = await convex.query(getReport, { reportId });
  } catch (error) {
    throw readError(error);
  }
  if (!view || view.projectId !== projectId) {
    throw new WebRouteError(404, ErrorCode.NOT_FOUND, REPORT_NOT_FOUND);
  }
  return view;
}

/** Newest first. The exclusive cursor stays stable when a newer draft appears. */
export async function listStoredReportVersions(
  convex: ConvexHttpClient,
  reportId: string,
  beforeVersion?: number,
): Promise<StoredReportVersion[]> {
  try {
    return await convex.query(listVersions, {
      reportId,
      ...(beforeVersion === undefined ? {} : { beforeVersion }),
      // A query cached longer than a signing interval can carry expired URLs.
      urlEpoch: Math.floor(Date.now() / 3_600_000),
    });
  } catch (error) {
    throw readError(error);
  }
}

export async function* storedReportVersionPages(
  convex: ConvexHttpClient,
  reportId: string,
) {
  let beforeVersion: number | undefined;
  for (;;) {
    const page = await listStoredReportVersions(
      convex,
      reportId,
      beforeVersion,
    );
    if (!page.length) return;
    yield page;
    const last = page[page.length - 1].version;
    if (page.length < 100 || last === 1) return;
    beforeVersion = last;
  }
}

export async function readFrozenReportDocument(
  version: StoredReportVersion,
  signal?: AbortSignal,
) {
  if (!version.documentUrl) {
    throw new WebRouteError(
      409,
      ErrorCode.CONFLICT,
      "The saved report file is missing. Re-draft the report to create a new version.",
    );
  }
  // Only the URL minted by the authorized query above is fetched. Do not
  // forward the caller's credentials or follow redirects with a signed link.
  let body: unknown;
  try {
    const timeout = AbortSignal.timeout(30_000);
    const response = await fetch(version.documentUrl, {
      redirect: "error",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!response.ok) throw new Error("Artifact read failed");
    body = await response.json();
  } catch {
    throw new WebRouteError(
      502,
      ErrorCode.SERVER_UNREACHABLE,
      "The saved report file could not be read. Try reading the version again.",
    );
  }
  const parsed = evaluationReportSchema.safeParse(body);
  if (!parsed.success) {
    throw new WebRouteError(
      409,
      ErrorCode.CONFLICT,
      "This version uses a report format this Inspector cannot read. Update the Inspector and try again.",
    );
  }
  return parsed.data;
}

/** The API lists metadata oldest first and returns only the selected document. */
export async function withReportDocument(
  convex: ConvexHttpClient,
  view: ReportView,
  version?: number,
  signal?: AbortSignal,
): Promise<PlatformReport> {
  const versions: PlatformReportVersion[] = [];
  let selected: StoredReportVersion | undefined;
  for await (const page of storedReportVersionPages(convex, view.reportId)) {
    for (const row of page) {
      const { version: number, status, createdAt, publishedAt, sha256 } = row;
      versions.push({
        version: number,
        status,
        createdAt,
        publishedAt,
        sha256,
      });
      if (!selected && (version === undefined || number === version))
        selected = row;
    }
  }
  if (version !== undefined && !selected) {
    throw new WebRouteError(
      404,
      ErrorCode.NOT_FOUND,
      `This report has no version ${version}. Read it without a version to see the versions it has.`,
    );
  }
  return {
    ...view,
    versions: versions.reverse(),
    documentVersion: selected?.version ?? null,
    document: selected
      ? await readFrozenReportDocument(selected, signal)
      : null,
  };
}
