/**
 * A report version as the Reports tab shows it: a version picker over the
 * eleven numbered sections, with each item linking to the run, session or
 * check it came from. The report page renders it for the draft at
 * checkpoint 3 and for published versions.
 */
import { Suspense, useState, type ReactNode } from "react";
import { CircleAlert, Info } from "lucide-react";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@mcpjam/design-system/alert";
import { Button } from "@mcpjam/design-system/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@mcpjam/design-system/select";
import { ErrorBoundary } from "@/components/ui/error-boundary";
import { reportDate } from "@/shared/evaluation-report-sections";
import {
  ReportVersionError,
  reportVersionKey,
  retryReportDocument,
  useReportDocument,
  useReportVersions,
  type ReportVersion,
} from "./report-version-api";
import { ReportSections } from "./ReportSections";

import { ExportPdf } from "./ExportPdf";

export function versionLabel(version: ReportVersion): string {
  return version.status === "draft"
    ? `Version ${version.version}, draft`
    : `Version ${version.version}`;
}

function versionNote(version: ReportVersion): string {
  return version.status === "published" && version.publishedAt !== null
    ? `Published ${reportDate(version.publishedAt)}`
    : `Drafted ${reportDate(version.createdAt)}, not published`;
}

export function ReportReader({
  reportId,
  projectId,
  toolbar,
  publishedOnly = false,
}: {
  publishedOnly?: boolean;
  reportId: string;
  projectId: string;
  /** Actions on the version being read, such as exporting it. */
  toolbar?: (version: ReportVersion) => ReactNode;
}) {
  const [cursors, setCursors] = useState<number[]>([]);
  const cursor = cursors.at(-1);
  const newest = useReportVersions(reportId);
  const earlier = useReportVersions(
    cursor === undefined ? null : reportId,
    cursor,
  );
  const versions = cursor === undefined ? newest : earlier;
  const oldest = versions?.at(-1);
  return (
    <>
      <ReportReaderView
        key={cursor ?? "newest"}
        versions={
          publishedOnly
            ? versions?.filter((row) => row.status === "published")
            : versions
        }
        newest={
          publishedOnly
            ? newest?.find((row) => row.status === "published")
            : newest?.[0]
        }
        projectId={projectId}
        toolbar={toolbar}
        onNewest={cursor === undefined ? undefined : () => setCursors([])}
      />
      {(cursor !== undefined || (oldest && oldest.version > 1)) && (
        <nav aria-label="Report version pages" className="mt-4 flex gap-2">
          {cursor !== undefined && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => setCursors((current) => current.slice(0, -1))}
            >
              Newer versions
            </Button>
          )}
          {oldest && oldest.version > 1 && (
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                setCursors((current) => [...current, oldest.version])
              }
            >
              Earlier versions
            </Button>
          )}
        </nav>
      )}
    </>
  );
}

/** The picker and the chosen version, from versions already read. */
export function ReportReaderView({
  versions,
  newest,
  onNewest,
  projectId,
  toolbar,
}: {
  /** Newest first; undefined while loading. */
  versions: ReportVersion[] | undefined;
  newest?: ReportVersion;
  onNewest?: () => void;
  projectId: string;
  toolbar?: (version: ReportVersion) => ReactNode;
}) {
  const [picked, setPicked] = useState<number | null>(null);
  if (versions === undefined) return <Loading />;
  const first = versions[0];
  if (!first) {
    return (
      <p className="text-sm text-muted-foreground">
        No version of this report has been written yet. The draft appears here
        when drafting finishes.
      </p>
    );
  }
  const current =
    versions.find((version) => version.version === picked) ?? first;
  const latest = newest ?? first;
  return (
    <div data-testid="report-reader">
      <div className="mb-8 flex flex-wrap items-center gap-3">
        <Select
          value={String(current.version)}
          onValueChange={(value) => setPicked(Number(value))}
        >
          <SelectTrigger aria-label="Version" className="w-auto min-w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {versions.map((version) => (
              <SelectItem key={version.version} value={String(version.version)}>
                {versionLabel(version)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <span className="text-sm text-muted-foreground">
          {versionNote(current)}
        </span>
        {(current.status === "published" || toolbar) && (
          <div className="ml-auto">
            {toolbar?.(current)}
            {current.status === "published" && (
              <ExportPdf
                key={reportVersionKey(current)}
                projectId={projectId}
                version={current}
              />
            )}
          </div>
        )}
      </div>
      {current.version !== latest.version ? (
        <Alert layout="detailed" tone="info" className="mb-8">
          <Info data-slot="alert-icon" aria-hidden />
          <AlertTitle className="text-sm">
            You're reading version {current.version}
          </AlertTitle>
          <AlertDescription className="text-sm text-foreground">
            {versionLabel(latest)} is the latest.
            <Button
              variant="outline"
              size="sm"
              className="mt-2 w-fit"
              onClick={onNewest ?? (() => setPicked(latest.version))}
            >
              Read version {latest.version}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      <ErrorBoundary
        key={reportVersionKey(current)}
        name="report-reader"
        fallback={({ error, reset }) => (
          <LoadFailure
            version={current}
            error={error}
            onRetry={() => {
              retryReportDocument(current);
              reset();
            }}
          />
        )}
      >
        <Suspense fallback={<Loading />}>
          <VersionDocument version={current} projectId={projectId} />
        </Suspense>
      </ErrorBoundary>
    </div>
  );
}

function VersionDocument({
  version,
  projectId,
}: {
  version: ReportVersion;
  projectId: string;
}) {
  const document = useReportDocument(version);
  return (
    <ReportSections
      document={document}
      projectId={projectId}
      version={version}
    />
  );
}

function Loading() {
  return (
    <p className="text-sm text-muted-foreground" role="status">
      Loading the report.
    </p>
  );
}

function LoadFailure({
  version,
  error,
  onRetry,
}: {
  version: ReportVersion;
  error: Error | null;
  onRetry: () => void;
}) {
  return (
    <Alert layout="detailed" tone="error" data-testid="report-load-failure">
      <CircleAlert data-slot="alert-icon" aria-hidden />
      <AlertTitle className="text-sm">
        Couldn't load version {version.version}
      </AlertTitle>
      <AlertDescription className="text-sm text-foreground">
        {error instanceof ReportVersionError
          ? error.message
          : "Check your connection, then try again."}
        <Button
          variant="outline"
          size="sm"
          className="mt-2 w-fit"
          onClick={onRetry}
        >
          Try again
        </Button>
      </AlertDescription>
    </Alert>
  );
}
