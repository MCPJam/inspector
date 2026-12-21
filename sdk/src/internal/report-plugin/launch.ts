import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { PlatformReportPlanningGoals } from "../../platform/report-types.js";
import { appOnly, readOnly, reportResult } from "../report-plugin.js";
import { readReport, reportRef } from "./read.js";
import {
  checkpoint,
  approvalReceipt,
  mutation,
  status,
  type ReportClientResolver,
} from "./research.js";
import type { ReportConsent } from "./consent.js";

export function reportWorkload(scope: PlatformReportPlanningGoals) {
  const goals = scope.goalIds.length + (scope.drafts?.length ?? 0);
  const clients = (scope.hostIds ?? scope.environmentIds ?? []).length;
  return {
    goals,
    clients,
    sessionsPerGoal: scope.sessionsPerGoal,
    sessions: goals * clients * scope.sessionsPerGoal,
    conformanceRuns: 1,
    estimatedCredits: null,
  };
}
export function registerLaunch(
  server: McpServer,
  resolve: ReportClientResolver,
  consent: ReportConsent
) {
  server.registerTool(
    "load_report_planning_choices",
    {
      title: "Choose personas, goals and clients",
      inputSchema: reportRef,
      annotations: readOnly,
      _meta: appOnly,
    },
    async (ref) => {
      const c = await resolve();
      const report = await readReport(c, ref);
      if (report.step !== "goals_review")
        throw new Error("Open a report waiting for persona and goal review.");
      const project = { projectId: ref.projectId };
      const [personas, goals, hosts, environments, models] = await Promise.all([
        c.listPersonas(project),
        c.listGoals(project),
        c.listHosts(project),
        c.listEnvironments(project),
        c.listModels(),
      ]);
      return reportResult(
        {
          personas: personas.items
            .filter((p) => p.projectId === ref.projectId)
            .map(({ id, name, role }) => ({ id, name, role })),
          goals: goals.items
            .filter((g) => g.projectId === ref.projectId)
            .map(({ id, name, goal, personaId }) => ({
              id,
              name,
              goal,
              personaId,
            })),
          hosts: hosts.items.map(({ id, name }) => ({ id, name })),
          environments: environments.items
            .filter((e) => e.projectId === ref.projectId)
            .map(({ id, name }) => ({ id, name })),
          models: models.items.map(({ id, name }) => ({
            id,
            name: name ?? id,
          })),
        },
        "Planning choices loaded."
      );
    }
  );
  server.registerTool(
    "approve_and_run",
    {
      title: "Approve and run evaluation",
      inputSchema: checkpoint
        .extend({
          testAccount: z.boolean(),
          receipt: approvalReceipt,
        })
        .strict(),
      _meta: appOnly,
      annotations: { ...mutation, openWorldHint: true },
    },
    async ({ receipt, ...values }, ctx) => {
      const c = await resolve();
      const r = await readReport(c, values);
      if (
        r.step !== "goals_review" ||
        r.planning?.step !== "goals_review" ||
        r.planningRevision !== values.expectedPlanningRevision
      ) {
        throw new Error(
          "The scope changed. Review the latest saved plan before launching."
        );
      }
      const work = reportWorkload(r.planning.goals);
      if (!work.goals || !work.clients)
        throw new Error("Save at least one goal and client before launching.");
      const risk = values.testAccount
        ? "The connected account is a test account."
        : "The connected account is live. These sessions can make real changes.";
      return consent.ask(
        server,
        ctx,
        (await c.getMe()).id,
        "approve_and_run",
        values,
        `Approve ${work.sessions} paid swarm session${work.sessions === 1 ? "" : "s"} and a separate conformance run for ${r.productName}? ${risk} The credit price is unknown.`,
        receipt,
        async () => {
          const result = await c.continueReport({
            ...values,
            step: "goals_review",
            action: "approve",
          });
          return reportResult(
            {
              ...status(result),
              committed: true,
              launch: {
                swarmId: result.launch?.swarmId,
                conformanceRunId: result.launch?.conformanceRunId,
              },
            },
            "Evaluation run authorized."
          );
        }
      );
    }
  );
}
