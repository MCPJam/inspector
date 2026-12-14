/**
 * Checkpoint 1: the inventory editor in the centre and its approval on the
 * right. Reviewers may save the inventory before approving it.
 */
import { PlanningControls, usePlanningDraft } from "./PlanningControls";
import { CheckpointCard } from "./CheckpointCard";
import { InventoryEditor } from "./InventoryEditor";
import { ReportFrame, type ReportPageProps } from "./ReportFrame";
import {
  initialInventoryDraft,
  inventoryBlocker,
  inventoryInput,
  inventoryReducer,
  inventoryRows,
  summarizeInventory,
} from "./inventory-draft";
import { continueReport, type ReportView } from "./report-api";
import { countOf } from "./report-format";
import { FeatureTable, Prose, SectionHeading } from "./report-parts";
import { COVERAGE_SECTION } from "./report-status";

export const inventoryApproved = (report: ReportView) =>
  report.approvals.some((approval) => approval.step === "inventory_review");

/** The inventory approved at checkpoint 1. */
export function ApprovedInventory({ report }: { report: ReportView }) {
  const rows = inventoryRows(report.inventory?.features ?? []);
  const onMcp = rows.filter((row) => row.surfaces.includes("mcp")).length;
  return (
    <section className="space-y-3" data-testid="approved-inventory">
      <SectionHeading n={COVERAGE_SECTION} title="Coverage" status="Written" />
      <Prose>
        {countOf(rows.length, "feature")} approved at checkpoint 1, {onMcp} on
        the MCP server.
      </Prose>
      <FeatureTable features={rows} />
    </section>
  );
}

export function InventoryCheckpoint(props: ReportPageProps) {
  const { report, projectId } = props;
  const editor = usePlanningDraft(report, initialInventoryDraft);
  const draft = editor.draft;
  const summary = summarizeInventory(draft);
  const needsSurfaces =
    summary.noSurface.length > 0 || draft.rows.some((row) => row.addedByHand);
  return (
    <ReportFrame
      {...props}
      center={
        <fieldset disabled={editor.saving || editor.comparing}>
          <InventoryEditor
            report={editor.basis}
            draft={draft}
            dispatch={(action) =>
              editor.change(inventoryReducer(draft, action))
            }
          />
        </fieldset>
      }
      activity={
        <CheckpointCard
          number={1}
          title="Review the inventory"
          todos={[
            ...(summary.flagged.length > 0
              ? [
                  {
                    label: `Keep or remove ${countOf(summary.flagged.length, "feature")} from pages the search didn't read`,
                    done: summary.pending === 0,
                  },
                ]
              : []),
            {
              label: "Keep at least one feature",
              done: summary.kept.length > 0,
            },
            ...(needsSurfaces
              ? [
                  {
                    label: "Tick UI, API or MCP for each feature",
                    done: summary.noSurface.length === 0,
                  },
                ]
              : []),
          ]}
          approveLabel="Approve inventory"
          approvingLabel="Approving"
          blockedReason={
            editor.stale ||
            editor.saving ||
            (editor.dirty && report.planningRevision !== undefined)
              ? "Save and review your changes before approving."
              : inventoryBlocker(summary)
          }
          failureTitle="Couldn't approve the inventory. Check the features and try again."
          onApprove={() =>
            continueReport(projectId, report.reportId, {
              step: "inventory_review",
              action: "approve",
              ...(editor.basis.planning
                ? { expectedPlanningRevision: editor.revision }
                : { inventory: { features: inventoryInput(draft) } }),
            })
          }
        >
          <PlanningControls
            {...editor}
            blocked={
              summary.pending || summary.noSurface.length
                ? inventoryBlocker(summary)
                : undefined
            }
            onSave={() =>
              editor.save({ inventory: { features: inventoryInput(draft) } })
            }
          />
          <p>
            {countOf(summary.kept.length, "feature")}, {summary.onMcp} on the
            MCP server. Personas and goals are drafted from this list.
          </p>
        </CheckpointCard>
      }
    />
  );
}
