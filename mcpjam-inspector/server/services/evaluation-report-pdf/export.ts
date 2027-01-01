import type { ConvexHttpClient } from "convex/browser";
import type { PlatformReportPdf } from "@mcpjam/sdk/platform";
import { ErrorCode, WebRouteError } from "../../routes/web/errors.js";
import {
  listStoredReportVersions,
  readFrozenReportDocument,
  readReportForProject,
  storedReportVersionPages,
  type StoredReportVersion,
} from "../../routes/v1/report-versions.js";
import { CHROMIUM_INSTALL_HINT } from "../../utils/browser-rendering-setup.js";
import { renderEvaluationReportPdf } from "./render.js";
import { storeVersionPdf } from "./store.js";

/** An older publication remains exportable while a newer version is in review. */
async function publishedVersion(
  convex: ConvexHttpClient,
  reportId: string,
  wanted?: number,
): Promise<StoredReportVersion> {
  if (wanted === undefined) {
    for await (const page of storedReportVersionPages(convex, reportId)) {
      const published = page.find((row) => row.status === "published");
      if (published) return published;
    }
    throw new WebRouteError(
      409,
      ErrorCode.CONFLICT,
      "Publish a version at checkpoint 3 before exporting this report.",
    );
  }
  const [row] = await listStoredReportVersions(convex, reportId, wanted + 1);
  if (row?.version !== wanted) {
    throw new WebRouteError(
      404,
      ErrorCode.NOT_FOUND,
      `This report has no version ${wanted}. Read the report to see its versions.`,
    );
  }
  if (row.status !== "published") {
    throw new WebRouteError(
      409,
      ErrorCode.CONFLICT,
      `Version ${wanted} is a draft. Publish it at checkpoint 3 before exporting it.`,
    );
  }
  return row;
}

function pdfResult(
  row: StoredReportVersion,
  reused: boolean,
): PlatformReportPdf {
  if (!row.pdfUrl) throw new Error("The published version has no PDF link");
  return {
    reportId: row.reportId,
    version: row.version,
    fileName: `evaluation-report-v${row.version}.pdf`,
    url: row.pdfUrl,
    reused,
  };
}

export async function exportReportPdf(
  convex: ConvexHttpClient,
  bearerToken: string,
  request: { projectId: string; reportId: string; version?: number },
): Promise<PlatformReportPdf> {
  await readReportForProject(convex, request.projectId, request.reportId);
  const version = await publishedVersion(
    convex,
    request.reportId,
    request.version,
  );
  if (version.pdfUrl) return pdfResult(version, true);

  const document = await readFrozenReportDocument(version);
  const pdf = await renderEvaluationReportPdf(document, {
    version: version.version,
    publishedAt: version.publishedAt ?? version.createdAt,
  });
  if (!pdf) {
    throw new WebRouteError(
      422,
      ErrorCode.FEATURE_NOT_SUPPORTED,
      `Install Chromium on the Inspector server with ${CHROMIUM_INSTALL_HINT}, then export the PDF again.`,
    );
  }
  const { stored, reused } = await storeVersionPdf(
    convex,
    bearerToken,
    version,
    pdf,
  );
  return pdfResult(stored, reused);
}
