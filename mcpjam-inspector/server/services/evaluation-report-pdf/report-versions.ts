/**
 * The backend reads and writes a PDF export makes, all as the caller.
 *
 * The backend's drafting PR (B2) owns the version functions and hasn't
 * published their names yet. This module is the only place that names them:
 * `reports:listVersions` (the reader's list, with each version's signed
 * document link and its PDF once stored), `reports:generatePdfUploadUrl` and
 * `reports:attachPdf`, which stores a version's PDF once and returns the
 * version with it. `storeVersionPdf` is the one call that writes.
 */
import type { ConvexHttpClient } from "convex/browser";
import { makeFunctionReference } from "convex/server";

export type StoredReportVersion = {
  reportId: string;
  version: number;
  status: "draft" | "published";
  createdAt: number;
  publishedAt: number | null;
  /** Signed link to the version's JSON. */
  documentUrl: string;
  /** Signed link to the version's PDF, once an export stored one. */
  pdfUrl: string | null;
};

const getReport = makeFunctionReference<
  "query",
  { reportId: string },
  { projectId: string } | null
>("reports:get");

const listVersions = makeFunctionReference<
  "query",
  { reportId: string },
  StoredReportVersion[]
>("reports:listVersions");

const generatePdfUploadUrl = makeFunctionReference<
  "mutation",
  { reportId: string; version: number },
  string
>("reports:generatePdfUploadUrl");

const attachPdf = makeFunctionReference<
  "mutation",
  { reportId: string; version: number; storageId: string },
  StoredReportVersion
>("reports:attachPdf");

const UPLOAD_TIMEOUT_MS = 60_000;

/** The report's project, or null when there is no such report. */
export async function readReportProject(
  convex: ConvexHttpClient,
  reportId: string,
): Promise<string | null> {
  return (await convex.query(getReport, { reportId }))?.projectId ?? null;
}

/** The report's versions, newest first. */
export function readReportVersions(
  convex: ConvexHttpClient,
  reportId: string,
): Promise<StoredReportVersion[]> {
  return convex.query(listVersions, { reportId });
}

/**
 * Stores `pdf` on the version and returns the version with its link. The
 * write is once only: if another export stored a file first, the backend
 * keeps that one and returns it.
 */
export async function storeVersionPdf(
  convex: ConvexHttpClient,
  version: StoredReportVersion,
  pdf: Uint8Array,
): Promise<StoredReportVersion> {
  const key = { reportId: version.reportId, version: version.version };
  const uploadUrl = await convex.mutation(generatePdfUploadUrl, key);
  const response = await fetch(uploadUrl, {
    method: "POST",
    headers: { "content-type": "application/pdf" },
    body: new Blob([Uint8Array.from(pdf)], { type: "application/pdf" }),
    signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`PDF upload answered ${response.status}`);
  }
  const { storageId } = (await response.json()) as { storageId?: unknown };
  if (typeof storageId !== "string") {
    throw new Error("PDF upload returned no storage ID");
  }
  return convex.mutation(attachPdf, { ...key, storageId });
}
