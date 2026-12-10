import type { ConvexHttpClient } from "convex/browser";
import { makeFunctionReference } from "convex/server";
import { BlobUploadError, uploadBlob } from "@/shared/blob-upload";
import { ErrorCode, WebRouteError } from "../../routes/web/errors.js";
import { convexErrorData } from "../../routes/v1/convex-errors.js";
import {
  listStoredReportVersions,
  type StoredReportVersion,
} from "../../routes/v1/report-versions.js";

const attachPdf = makeFunctionReference<
  "mutation",
  { reportId: string; version: number; storageId: string },
  StoredReportVersion
>("reports:attachPdf");

export async function storeVersionPdf(
  convex: ConvexHttpClient,
  bearerToken: string,
  version: StoredReportVersion,
  pdf: Uint8Array,
): Promise<{ stored: StoredReportVersion; reused: boolean }> {
  const siteUrl = process.env.CONVEX_HTTP_URL;
  if (!siteUrl) throw new Error("CONVEX_HTTP_URL is not set");
  const key = { reportId: version.reportId, version: version.version };
  try {
    const storageId = await uploadBlob({
      siteUrl,
      bearerToken,
      scope: { purpose: "report-pdf", ...key },
      body: new Blob([Uint8Array.from(pdf)], { type: "application/pdf" }),
      contentType: "application/pdf",
      signal: AbortSignal.timeout(60_000),
    });
    const stored = await convex.mutation(attachPdf, { ...key, storageId });
    return { stored, reused: false };
  } catch (error) {
    // A simultaneous export can win before the byte upload or before attach.
    // Only the PDF already attached to this exact published version may win.
    if (
      (error instanceof BlobUploadError && error.status === 403) ||
      convexErrorData(error)?.code === "CONFLICT"
    ) {
      const [winner] = await listStoredReportVersions(
        convex,
        key.reportId,
        key.version + 1,
      );
      if (winner?.version === key.version && winner.pdfUrl) {
        return { stored: winner, reused: true };
      }
    }
    if (error instanceof BlobUploadError && error.status === 429) {
      const limited = new WebRouteError(
        429,
        ErrorCode.RATE_LIMITED,
        error.message,
      );
      if (error.retryAfterSeconds !== null) {
        limited.withHeaders({ "Retry-After": String(error.retryAfterSeconds) });
      }
      throw limited;
    }
    throw error;
  }
}
