import { use } from "react";
import { getFunctionName, makeFunctionReference } from "convex/server";
import {
  evaluationReportSchema,
  type EvaluationReport,
} from "@mcpjam/sdk/contract";
import { fetchArtifact } from "@/lib/artifact-urls";
import { useArtifactQuery } from "@/lib/artifact-query";

export type ReportVersion = {
  reportId: string;
  version: number;
  status: "draft" | "published";
  createdAt: number;
  publishedAt: number | null;
  /** The document's SHA-256, set when the version is published. */
  sha256: string | null;
  /** A signed artifact link to the version's JSON. */
  documentUrl: string | null;
  pdfUrl: string | null;
};

export const listReportVersions = makeFunctionReference<
  "query",
  { reportId: string; beforeVersion?: number },
  ReportVersion[]
>("reports:listVersions");

/** Newest first; `undefined` while loading. */
export function useReportVersions(
  reportId: string | null,
  beforeVersion?: number,
): ReportVersion[] | undefined {
  return useArtifactQuery<ReportVersion[]>(
    getFunctionName(listReportVersions),
    reportId === null
      ? "skip"
      : { reportId, ...(beforeVersion !== undefined && { beforeVersion }) },
  );
}

/** A version that can't be shown; the message says why and what to do. */
export class ReportVersionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReportVersionError";
  }
}

const UNREADABLE =
  "It isn't in a report format this page can read. Reload the page to get the latest MCPJam, then try again.";

async function loadDocument(url: string | null): Promise<EvaluationReport> {
  if (!url)
    throw new ReportVersionError(
      "The report file is unavailable. Reload the page to check again.",
    );
  const response = await fetchArtifact(url);
  if (!response.ok) {
    throw new ReportVersionError("MCPJam didn't return the file. Try again.");
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new ReportVersionError(UNREADABLE);
  }
  const parsed = evaluationReportSchema.safeParse(body);
  if (!parsed.success) throw new ReportVersionError(UNREADABLE);
  return parsed.data;
}

/**
 * Reads by version. A version's file never changes once written; publishing
 * is a new key, so a draft that is published is read again. A failed read
 * stays until `retryReportDocument`, so a failure isn't fetched again on
 * every render. The signed link isn't part of the key: it changes when it's
 * refreshed.
 */
const documents = new Map<string, Promise<EvaluationReport>>();

/** Which read of a document a version names. */
export function reportVersionKey(version: ReportVersion): string {
  return `${version.reportId}:${version.version}:${version.status}:${version.sha256 ?? ""}`;
}

/**
 * One version's document, read once and checked against the contract. It
 * suspends while loading and throws when the version can't be shown, so
 * render it inside Suspense and an error boundary.
 */
export function useReportDocument(version: ReportVersion): EvaluationReport {
  const key = reportVersionKey(version);
  let pending = documents.get(key);
  if (!pending) {
    if (documents.size >= 12) {
      const oldest = documents.keys().next();
      if (!oldest.done) documents.delete(oldest.value);
    }
    pending = loadDocument(version.documentUrl);
    documents.set(key, pending);
  }
  return use(pending);
}

/** Forgets a failed read, so the next render reads the version again. */
export function retryReportDocument(version: ReportVersion): void {
  documents.delete(reportVersionKey(version));
}
