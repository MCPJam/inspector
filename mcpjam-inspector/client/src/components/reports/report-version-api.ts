/**
 * The reader's backend calls, in one place: a report's versions, one
 * version's frozen document, and exporting a version as a PDF.
 *
 * `reports:listVersions` belongs to the drafting PR in the backend and isn't
 * in the backend interface sheet yet. This module is the only place that
 * names it.
 */
import { use } from "react";
import { getFunctionName, makeFunctionReference } from "convex/server";
import {
  evaluationReportSchema,
  type EvaluationReport,
} from "@mcpjam/sdk/contract";
import {
  fetchArtifact,
  registerArtifactUrls,
  useArtifactQuery,
} from "@/lib/artifact-urls";
import { authFetch } from "@/lib/session-token";

export type ReportVersion = {
  reportId: string;
  version: number;
  status: "draft" | "published";
  createdAt: number;
  publishedAt: number | null;
  /** The document's SHA-256, set when the version is published. */
  sha256: string | null;
  /** A signed artifact link to the version's JSON. */
  documentUrl: string;
  /** A signed artifact link to the version's PDF, once it was exported. */
  pdfUrl: string | null;
};

export const listReportVersions = makeFunctionReference<
  "query",
  { reportId: string },
  ReportVersion[]
>("reports:listVersions");

/** Newest first; `undefined` while loading. */
export function useReportVersions(
  reportId: string,
): ReportVersion[] | undefined {
  return useArtifactQuery<ReportVersion[]>(
    getFunctionName(listReportVersions),
    { reportId },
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

async function loadDocument(url: string): Promise<EvaluationReport> {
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
  return `${version.reportId}:${version.version}:${version.status}`;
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
    pending = loadDocument(version.documentUrl);
    documents.set(key, pending);
  }
  return use(pending);
}

/** Forgets a failed read, so the next render reads the version again. */
export function retryReportDocument(version: ReportVersion): void {
  documents.delete(reportVersionKey(version));
}

// ── Export ─────────────────────────────────────────────────────────────────

export const REPORT_EXPORT_ROUTE =
  "/api/v1/projects/:projectId/reports/:reportId/export";

export type ExportedPdf = {
  reportId: string;
  version: number;
  fileName: string;
  /** A signed artifact link to the stored PDF. */
  url: string;
  reused: boolean;
};

/** An export that failed; the message says why and what to do. */
export class ReportExportError extends Error {
  constructor(
    message: string,
    /** Whether trying again can help: no answer, or the server failed. */
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = "ReportExportError";
  }
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

function field(body: unknown, key: string): unknown {
  return typeof body === "object" && body !== null
    ? (body as Record<string, unknown>)[key]
    : undefined;
}

/**
 * Prints a published version to PDF on the Inspector, which stores it on the
 * version, or returns the file an earlier export stored.
 */
export async function exportReportPdf(
  projectId: string,
  version: Pick<ReportVersion, "reportId" | "version">,
): Promise<ExportedPdf> {
  const path = REPORT_EXPORT_ROUTE.replace(
    ":projectId",
    encodeURIComponent(projectId),
  ).replace(":reportId", encodeURIComponent(version.reportId));
  let response: Response;
  try {
    response = await authFetch(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ version: version.version }),
    });
  } catch {
    throw new ReportExportError("Check your connection, then try again.", true);
  }
  const body = await readJson(response);
  const message = field(body, "message");
  if (!response.ok) {
    throw new ReportExportError(
      typeof message === "string" && message.trim()
        ? message
        : "The Inspector didn't say why. Try again, and check that it's still running.",
      response.status >= 500,
    );
  }
  if (typeof field(body, "url") !== "string") {
    throw new ReportExportError(
      "The Inspector didn't return the file. Try again.",
      true,
    );
  }
  registerArtifactUrls(body);
  return body as ExportedPdf;
}
