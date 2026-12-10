/**
 * Export PDF on a published version. The first export prints the version on
 * the Inspector and stores the file on it; after that the version carries
 * the file, and the button is a link to it.
 */
import { useState } from "react";
import { CircleAlert, Download, FileDown } from "lucide-react";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@mcpjam/design-system/alert";
import { Button } from "@mcpjam/design-system/button";
import { useFreshArtifactUrl } from "@/lib/artifact-urls";
import {
  ReportExportError,
  exportReportPdf,
  reportVersionKey,
  type ReportVersion,
} from "./report-version-api";

type ExportState =
  | { kind: "idle" }
  | { kind: "exporting" }
  | { kind: "exported"; url: string }
  | { kind: "failed"; error: ReportExportError };

const IDLE: ExportState = { kind: "idle" };

/** The export of the version on screen; another version starts idle. */
export function useExportPdf(projectId: string, version: ReportVersion) {
  const key = reportVersionKey(version);
  const [held, setHeld] = useState<{ key: string; state: ExportState }>({
    key,
    state: IDLE,
  });
  const state = held.key === key ? held.state : IDLE;
  const start = async () => {
    setHeld({ key, state: { kind: "exporting" } });
    try {
      const pdf = await exportReportPdf(projectId, version);
      setHeld({ key, state: { kind: "exported", url: pdf.url } });
    } catch (error) {
      setHeld({
        key,
        state: {
          kind: "failed",
          error:
            error instanceof ReportExportError
              ? error
              : new ReportExportError("Try again.", true),
        },
      });
    }
  };
  return { state, start };
}

export function ExportPdfButton({
  version,
  state,
  onExport,
}: {
  version: ReportVersion;
  state: ExportState;
  onExport: () => void;
}) {
  const stored = state.kind === "exported" ? state.url : version.pdfUrl;
  const url = useFreshArtifactUrl(stored);
  if (url) {
    return (
      <Button asChild variant="outline" size="sm">
        <a href={url} target="_blank" rel="noreferrer">
          <Download aria-hidden />
          Download PDF
        </a>
      </Button>
    );
  }
  const exporting = state.kind === "exporting";
  return (
    <Button variant="outline" size="sm" onClick={onExport} disabled={exporting}>
      <FileDown aria-hidden />
      {exporting ? "Exporting the PDF" : "Export PDF"}
    </Button>
  );
}

export function ExportPdfFailure({
  error,
  onRetry,
}: {
  error: ReportExportError;
  onRetry: () => void;
}) {
  return (
    <Alert
      layout="detailed"
      tone="error"
      className="mb-8"
      data-testid="report-export-failure"
    >
      <CircleAlert data-slot="alert-icon" aria-hidden />
      <AlertTitle className="text-sm">Couldn't export the PDF</AlertTitle>
      <AlertDescription className="text-sm text-foreground">
        {error.message}
        {error.retryable ? (
          <Button
            variant="outline"
            size="sm"
            className="mt-2 w-fit"
            onClick={onRetry}
          >
            Try again
          </Button>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}
