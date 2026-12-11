/**
 * The approval copy of the agent's evaluation report proposals
 * (`agent-op-registry`). Each line names the report or server a click acts
 * on and what the click does there.
 */
import type {
  ProposedActionSeverity,
  ProposedActionTarget,
} from "@mcpjam/sdk/public-api";

function named(
  input: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = input[key];
  return typeof value === "string" && value.trim() ? value : undefined;
}

export function describeReportCreate(input: Record<string, unknown>) {
  const server = named(input, "server") ?? "(unnamed)";
  const product = named(input, "productName");
  return product
    ? `Start an evaluation report of ${product} on server ${server}`
    : `Start an evaluation report on server ${server}`;
}

/** What answering the report's step does, by the step and action named. */
export function describeReportContinue(input: Record<string, unknown>) {
  const report = `report ${named(input, "report") ?? "(unnamed)"}`;
  switch (input.action) {
    case "save":
      return `Save planning edits to ${report}`;
    case "approve":
      if (input.step === "inventory_review") {
        return `Approve the feature inventory of ${report}`;
      }
      if (input.step === "goals_review") {
        return `Approve the goals of ${report} and launch its swarm and conformance runs`;
      }
      return `Approve and publish ${report}`;
    case "retry":
      return `Launch the runs of ${report} again`;
    case "redraft":
      return `Draft the next version of ${report}`;
    case "cancel":
      return `Cancel ${report}`;
    default:
      return `Continue ${report}`;
  }
}

/** Saving a plan and cancelling leave paid work untouched. */
export function reportContinueSeverity(
  input: Record<string, unknown>,
): ProposedActionSeverity {
  return input.action === "cancel" || input.action === "save" ? "none" : "spend";
}

export function reportServerTarget(
  input: Record<string, unknown>,
): ProposedActionTarget | undefined {
  const server = named(input, "server");
  return server ? { type: "server", selector: server } : undefined;
}

export function reportTarget(
  input: Record<string, unknown>,
): ProposedActionTarget | undefined {
  const report = named(input, "report");
  return report ? { type: "report", selector: report } : undefined;
}
