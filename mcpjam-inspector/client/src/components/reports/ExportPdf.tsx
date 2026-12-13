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
import { exportReportPdf, ReportRequestError } from "./report-api";
import type { ReportVersion } from "./report-version-api";

type ExportState =
  | { kind: "idle" }
  | { kind: "exporting" }
  | { kind: "exported"; url: string }
  | { kind: "failed"; error: ReportRequestError };

/** The reader keys this control by version so that switching versions resets the action. */
export function ExportPdf({
  projectId,
  version,
}: {
  projectId: string;
  version: ReportVersion;
}) {
  const [state, setState] = useState<ExportState>({ kind: "idle" });
  const url = useFreshArtifactUrl(
    version.pdfUrl ?? (state.kind === "exported" ? state.url : null),
  );
  async function start() {
    setState({ kind: "exporting" });
    try {
      const pdf = await exportReportPdf(projectId, version);
      setState({ kind: "exported", url: pdf });
    } catch (error) {
      setState({
        kind: "failed",
        error:
          error instanceof ReportRequestError
            ? error
            : new ReportRequestError("Export this version again.", 0),
      });
    }
  }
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
    <>
      <Button
        variant="outline"
        size="sm"
        onClick={() => void start()}
        disabled={exporting}
      >
        <FileDown aria-hidden />
        {exporting ? "Exporting the PDF" : "Export PDF"}
      </Button>
      {state.kind === "failed" && (
        <ExportPdfFailure error={state.error} onRetry={() => void start()} />
      )}
    </>
  );
}

function ExportPdfFailure({
  error,
  onRetry,
}: {
  error: ReportRequestError;
  onRetry: () => void;
}) {
  return (
    <Alert
      layout="detailed"
      tone="error"
      className="mt-2"
      data-testid="report-export-failure"
    >
      <CircleAlert data-slot="alert-icon" aria-hidden />
      <AlertTitle className="text-sm">Couldn't export the PDF</AlertTitle>
      <AlertDescription className="text-sm text-foreground">
        {error.message}
        {error.status === 0 || error.status === 429 || error.status >= 500 ? (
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
