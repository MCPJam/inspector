/**
 * One report. A checkpoint step gets its own view (checkpoint 1 and 2 keep
 * their edits until they are approved); every other step shows what the
 * report is doing in the centre and on the right, inside the same frame.
 */
import { FileText } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { Skeleton } from "@mcpjam/design-system/skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { useAppNavigate } from "@/lib/app-navigation";
import { GoalsCheckpoint } from "./GoalsCheckpoint";
import {
  ApprovedInventory,
  InventoryCheckpoint,
  inventoryApproved,
} from "./InventoryCheckpoint";
import { ReportFrame, type ReportPageProps } from "./ReportFrame";
import { SearchProgress } from "./SearchProgress";
import {
  useProjectServers,
  useReport,
  useReportPeople,
  type ReportView,
} from "./report-api";
import { Prose, ReportSlot, SectionHeading } from "./report-parts";
import { NowCard } from "./report-rails";
import { PERSONAS_SECTION } from "./report-status";

/** What the centre shows for the steps without a checkpoint. */
function StepCenter({ report }: { report: ReportView }) {
  switch (report.step) {
    case "coverage":
      return <SearchProgress report={report} />;
    case "generation":
      return (
        <div className="space-y-10">
          <section className="space-y-3">
            <SectionHeading
              n={PERSONAS_SECTION}
              title="Personas and goals"
              status="Writing"
            />
            <Prose>
              MCPJam is matching the project's goals to the features on the MCP
              server and drafting goals for the features none of them cover.
              Checkpoint 2 opens when they're ready.
            </Prose>
          </section>
          <ApprovedInventory report={report} />
        </div>
      );
    case "launching":
    case "running":
    case "drafting":
      // Slot: I4 puts the runs and what the report waits for here.
      return (
        <ReportSlot slot="runs" title="Swarm and conformance runs">
          Run progress isn't shown on this page yet. The report moves on by
          itself when the runs and their analysis finish.
        </ReportSlot>
      );
    case "report_review":
      // Slot: I4 shows the draft here through <ReportSections>.
      return (
        <ReportSlot slot="checkpoint-3" title="The draft">
          The draft can't be read on this page yet.
        </ReportSlot>
      );
    case "published":
      // Slot: I5 puts the reader here: the version picker and <ReportSections>.
      return (
        <ReportSlot slot="reader" title="The published report">
          The published report can't be read on this page yet.
        </ReportSlot>
      );
    default:
      return inventoryApproved(report) ? (
        <ApprovedInventory report={report} />
      ) : null;
  }
}

function ReportBody(props: ReportPageProps) {
  if (props.report.step === "inventory_review") {
    return <InventoryCheckpoint key={props.report.reportId} {...props} />;
  }
  if (props.report.step === "goals_review") {
    return <GoalsCheckpoint key={props.report.reportId} {...props} />;
  }
  return (
    <ReportFrame
      {...props}
      center={<StepCenter report={props.report} />}
      activity={
        <NowCard
          report={props.report}
          projectId={props.projectId}
          people={props.people}
        />
      }
    />
  );
}

export function ReportPage({
  reportId,
  projectId,
}: {
  reportId: string;
  projectId: string;
}) {
  const report = useReport(reportId);
  const servers = useProjectServers(projectId);
  const people = useReportPeople(projectId);
  const navigate = useAppNavigate();
  if (report === undefined) {
    return (
      <div
        className="flex flex-col gap-3 p-6"
        role="status"
        aria-label="Loading report"
      >
        <Skeleton className="h-8 w-80" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }
  if (report === null) {
    return (
      <EmptyState
        icon={FileText}
        title="Report not found"
        description="It may have been removed, or it belongs to another project."
      >
        <Button variant="outline" onClick={() => navigate("/reports")}>
          Back to reports
        </Button>
      </EmptyState>
    );
  }
  return (
    <ReportBody
      report={report}
      projectId={projectId}
      people={people}
      server={servers?.find((candidate) => candidate._id === report.serverId)}
    />
  );
}
