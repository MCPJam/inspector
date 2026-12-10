/**
 * Exports a published report version as a PDF. An export stores its file on
 * the version, so every later export of that version returns the same bytes
 * instead of printing it again.
 */
import type { ConvexHttpClient } from "convex/browser";
import {
  evaluationReportSchema,
  type EvaluationReport,
} from "@mcpjam/sdk/contract";
import { redactedReadRefusalError } from "../../routes/v1/convex-read-errors.js";
import { ErrorCode, WebRouteError } from "../../routes/web/errors.js";
import { CHROMIUM_INSTALL_HINT } from "../../utils/widget-render-core.js";
import { renderEvaluationReportPdf } from "./render.js";
import {
  readReportProject,
  readReportVersions,
  storeVersionPdf,
  type StoredReportVersion,
} from "./report-versions.js";

const DOCUMENT_TIMEOUT_MS = 30_000;

export type ReportPdf = {
  reportId: string;
  version: number;
  /** A name to save the file as. */
  fileName: string;
  /** A signed link to the stored PDF. */
  url: string;
  /** True when an earlier export had already stored this file. */
  reused: boolean;
};

export const REPORT_NOT_FOUND =
  "No report with that ID in this project. List the project's reports to find it.";

const refuse = (status: 404 | 409 | 422, code: ErrorCode, message: string) =>
  new WebRouteError(status, code, message);

/** The scoping read of the caller's report ID. */
async function requireReportInProject(
  convex: ConvexHttpClient,
  projectId: string,
  reportId: string,
): Promise<void> {
  let owner: string | null;
  try {
    owner = await readReportProject(convex, reportId);
  } catch (error) {
    // Production masks a membership refusal to "Server Error": it answers
    // the same 404 as an unknown ID rather than a 500 (MJ-021).
    throw redactedReadRefusalError(error, REPORT_NOT_FOUND) ?? error;
  }
  if (owner !== projectId) {
    throw refuse(404, ErrorCode.NOT_FOUND, REPORT_NOT_FOUND);
  }
}

/** The version asked for, or else the newest published one. */
function pickVersion(
  versions: StoredReportVersion[],
  wanted: number | undefined,
): StoredReportVersion {
  const version =
    wanted === undefined
      ? versions
          .filter((row) => row.status === "published")
          .sort((a, b) => b.version - a.version)[0]
      : versions.find((row) => row.version === wanted);
  if (!version) {
    throw wanted === undefined
      ? refuse(
          409,
          ErrorCode.CONFLICT,
          "This report has no published version to export. Publish the draft at checkpoint 3, then export it.",
        )
      : refuse(
          404,
          ErrorCode.NOT_FOUND,
          `This report has no version ${wanted}. Read the report to see its versions.`,
        );
  }
  if (version.status !== "published") {
    throw refuse(
      409,
      ErrorCode.CONFLICT,
      `Version ${version.version} is a draft, and only a published version can be exported. Publish it at checkpoint 3, then export it.`,
    );
  }
  return version;
}

async function readDocument(url: string): Promise<EvaluationReport> {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(DOCUMENT_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`The version's document answered ${response.status}`);
  }
  const parsed = evaluationReportSchema.safeParse(await response.json());
  if (!parsed.success) {
    throw refuse(
      409,
      ErrorCode.CONFLICT,
      "This Inspector can't print this version's report format. Update the Inspector, then export it again.",
    );
  }
  return parsed.data;
}

export async function exportReportPdf(
  convex: ConvexHttpClient,
  request: { projectId: string; reportId: string; version?: number },
): Promise<ReportPdf> {
  const { projectId, reportId } = request;
  await requireReportInProject(convex, projectId, reportId);
  const version = pickVersion(
    await readReportVersions(convex, reportId),
    request.version,
  );
  const answer = (stored: StoredReportVersion, reused: boolean) => {
    if (!stored.pdfUrl) {
      throw new Error("The backend stored the PDF but returned no link");
    }
    return {
      reportId,
      version: stored.version,
      fileName: `evaluation-report-v${stored.version}.pdf`,
      url: stored.pdfUrl,
      reused,
    };
  };
  if (version.pdfUrl) return answer(version, true);

  const document = await readDocument(version.documentUrl);
  const pdf = await renderEvaluationReportPdf(document, {
    version: version.version,
    publishedAt: version.publishedAt ?? version.createdAt,
  });
  if (!pdf) {
    // 422, as the widget render answers it: a standing fact about this
    // install, which a retry won't change.
    throw refuse(
      422,
      ErrorCode.FEATURE_NOT_SUPPORTED,
      `This Inspector has no Chromium to print the PDF with. Run ${CHROMIUM_INSTALL_HINT} where the Inspector runs, then export it again.`,
    );
  }
  return answer(await storeVersionPdf(convex, version, pdf), false);
}
