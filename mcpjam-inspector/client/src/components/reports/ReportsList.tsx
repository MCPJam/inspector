/** The Reports tab's landing page: the project's reports grouped by server, newest first. */
import { useMemo, useState } from "react";
import { FileText, Plus } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { Skeleton } from "@mcpjam/design-system/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@mcpjam/design-system/table";
import { LandingPageHeader } from "@/components/shared/landing-page-header";
import { EmptyState } from "@/components/ui/empty-state";
import { SearchInput } from "@/components/ui/search-input";
import { JourneyHostLogoMark } from "@/components/swarms/journey-host-logo";
import type { RemoteServer } from "@/hooks/useProjects";
import { useAppNavigate } from "@/lib/app-navigation";
import { formatDate } from "@/lib/utils";
import { NewReportDialog } from "./NewReportDialog";
import { ReportStatusBadge } from "./ReportStatusBadge";
import {
  useProjectServers,
  useReportClients,
  useReportList,
  useReportPeople,
  type ReportClient,
  type ReportSummary,
} from "./report-api";
import { formatWhen, reportStatus, reportStatusDetail } from "./report-status";

const DESCRIPTION =
  "A report reads your product's website, runs a swarm and a conformance run on one server, and writes up what clients could and couldn't do.";

/** One report as its row shows it, with names resolved. */
type ListRow = {
  report: ReportSummary;
  starter?: string;
  clients: ReportClient[];
};

type ServerGroup = {
  serverId: string;
  name: string;
  url?: string;
  rows: ListRow[];
};

/** Reports grouped by server; groups and reports newest first. */
export function groupReportsByServer(
  rows: readonly ListRow[],
  servers: readonly RemoteServer[] | undefined,
): ServerGroup[] {
  const groups = new Map<string, ServerGroup>();
  for (const row of [...rows].sort(
    (a, b) => b.report.createdAt - a.report.createdAt,
  )) {
    let group = groups.get(row.report.serverId);
    if (!group) {
      const server = servers?.find(
        (candidate) => candidate._id === row.report.serverId,
      );
      group = {
        serverId: row.report.serverId,
        name: server?.name ?? "Removed server",
        url: server?.url,
        rows: [],
      };
      groups.set(row.report.serverId, group);
    }
    group.rows.push(row);
  }
  return [...groups.values()];
}

function matches(group: ServerGroup, row: ListRow, query: string) {
  if (!query) return true;
  const { report } = row;
  return [
    group.name,
    group.url,
    report.productName,
    report.website,
    row.starter,
    reportStatus(report).label,
    formatDate(new Date(report.createdAt), "MMM d, yyyy"),
    ...row.clients.map((client) => client.name),
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase()
    .includes(query);
}

const BEFORE_CHECKPOINT_2 = new Set([
  "coverage",
  "inventory_review",
  "generation",
  "goals_review",
]);

function ClientLogos({ row }: { row: ListRow }) {
  if (row.clients.length === 0) {
    return (
      <span className="text-xs text-muted-foreground">
        {BEFORE_CHECKPOINT_2.has(row.report.step)
          ? "Chosen at checkpoint 2"
          : "None"}
      </span>
    );
  }
  return (
    <span
      className="flex items-center gap-1.5"
      aria-label={row.clients.map((client) => client.name).join(", ")}
    >
      {row.clients.map((client) => (
        <JourneyHostLogoMark
          key={client.environmentId}
          label={client.name}
          hostStyle={client.hostStyle}
        />
      ))}
    </span>
  );
}

function ReportRow({ row }: { row: ListRow }) {
  const { report } = row;
  const navigate = useAppNavigate();
  const open = () => navigate(`/reports/${report.reportId}`);
  const detail = reportStatusDetail(report);
  const started = formatDate(new Date(report.createdAt), "HH:mm");
  return (
    <TableRow
      className="cursor-pointer"
      tabIndex={0}
      onClick={open}
      onKeyDown={(event) =>
        event.target === event.currentTarget && event.key === "Enter" && open()
      }
      data-testid={`report-row-${report.reportId}`}
    >
      <TableCell className="pl-4 align-top whitespace-normal">
        <div className="font-medium text-foreground">
          {formatDate(new Date(report.createdAt), "MMM d, yyyy")}
        </div>
        <div className="text-xs text-muted-foreground">
          {row.starter
            ? `Started by ${row.starter} at ${started}`
            : `Started at ${started}`}
        </div>
      </TableCell>
      <TableCell className="align-top">
        <div className="flex flex-col items-start gap-1">
          <ReportStatusBadge status={reportStatus(report)} />
          {detail ? (
            <span className="text-xs text-muted-foreground">{detail}</span>
          ) : null}
        </div>
      </TableCell>
      <TableCell className="align-top text-sm">
        {report.latestVersion ? (
          `Version ${report.latestVersion}`
        ) : (
          <span className="text-xs text-muted-foreground">Not published</span>
        )}
      </TableCell>
      <TableCell className="align-top">
        <ClientLogos row={row} />
      </TableCell>
      <TableCell className="pr-4 text-right align-top text-sm text-muted-foreground">
        {formatWhen(report.updatedAt)}
      </TableCell>
    </TableRow>
  );
}

function ServerGroupRows({ group }: { group: ServerGroup }) {
  return (
    <>
      <TableRow
        className="bg-muted/40 hover:bg-muted/40"
        data-testid={`report-group-${group.serverId}`}
      >
        <TableCell colSpan={5} className="py-2.5 pl-4">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="text-sm font-semibold text-foreground">
              {group.name}
            </span>
            {group.url ? (
              <span className="font-mono text-xs text-muted-foreground">
                {group.url}
              </span>
            ) : null}
            <span className="text-xs text-muted-foreground">
              {group.rows.length === 1
                ? "1 report"
                : `${group.rows.length} reports`}
            </span>
          </div>
        </TableCell>
      </TableRow>
      {group.rows.map((row) => (
        <ReportRow key={row.report.reportId} row={row} />
      ))}
    </>
  );
}

export function ReportsList({ projectId }: { projectId: string }) {
  const reports = useReportList(projectId);
  const servers = useProjectServers(projectId);
  const people = useReportPeople(projectId);
  const clientsOf = useReportClients(
    projectId,
    Boolean(reports?.some((report) => report.environmentIds?.length)),
  );
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  // A new key per opening gives the dialog empty fields and a new idempotency key.
  const [dialogKey, setDialogKey] = useState(0);
  const startCreating = () => {
    setDialogKey((key) => key + 1);
    setCreating(true);
  };
  const groups = useMemo(
    () =>
      groupReportsByServer(
        (reports ?? []).map((report) => ({
          report,
          starter: people.nameOf(report.createdBy),
          clients: clientsOf(report.environmentIds ?? []),
        })),
        servers,
      ),
    [reports, servers, people, clientsOf],
  );
  const needle = query.trim().toLowerCase();
  const shown = groups
    .map((group) => ({
      ...group,
      rows: group.rows.filter((row) => matches(group, row, needle)),
    }))
    .filter((group) => group.rows.length > 0);

  const newReport = (
    <Button onClick={startCreating} data-testid="new-report">
      <Plus className="size-4" />
      New report
    </Button>
  );
  const empty = reports !== undefined && reports.length === 0;

  return (
    <div className="flex min-w-0 flex-col" data-testid="reports-list">
      <LandingPageHeader
        title="Reports"
        description={DESCRIPTION}
        actions={reports && reports.length > 0 ? newReport : null}
      />
      {reports === undefined ? (
        <div
          className="flex flex-col gap-2 px-4 py-5 sm:px-6"
          role="status"
          aria-label="Loading reports"
        >
          <Skeleton className="h-8 w-72" />
          <Skeleton className="h-40 w-full" />
        </div>
      ) : empty ? (
        <EmptyState
          icon={FileText}
          title="No reports yet"
          description="Start one for a server in this project. You review the work at three checkpoints: the feature inventory, the personas and goals, and the draft. Nothing is published until you approve the draft."
          helperText="Reports are in beta."
          className="h-[calc(100svh-180px)]"
        >
          {newReport}
        </EmptyState>
      ) : (
        <div className="space-y-4 px-4 py-5 sm:px-6">
          <SearchInput
            value={query}
            onValueChange={setQuery}
            placeholder="Search reports"
            aria-label="Search reports"
            clearable
            className="w-full max-w-72"
          />
          <div className="overflow-x-auto rounded-lg border border-border">
            <Table>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className="w-[26%] pl-4">Report</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="w-[12%]">Version</TableHead>
                  <TableHead className="w-[14%]">Clients</TableHead>
                  <TableHead className="w-[10%] pr-4 text-right">
                    Updated
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {shown.map((group) => (
                  <ServerGroupRows key={group.serverId} group={group} />
                ))}
                {shown.length === 0 ? (
                  <TableRow className="hover:bg-transparent">
                    <TableCell
                      colSpan={5}
                      className="py-8 text-center text-sm text-muted-foreground"
                    >
                      No reports match “{query.trim()}”.
                    </TableCell>
                  </TableRow>
                ) : null}
              </TableBody>
            </Table>
          </div>
        </div>
      )}
      <NewReportDialog
        key={dialogKey}
        open={creating}
        onOpenChange={setCreating}
        projectId={projectId}
        servers={servers}
      />
    </div>
  );
}
