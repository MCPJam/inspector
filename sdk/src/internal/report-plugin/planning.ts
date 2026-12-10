import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { reportPlanningInputSchema } from "../../platform/report-operations.js";
import { reportWorkload } from "./launch.js";
import { reportResult } from "../report-plugin.js";
import { checkpoint, mutation, status, type ReportClientResolver } from "./research.js";

export function registerPlanSave(server: McpServer, resolve: ReportClientResolver) {
  server.registerTool(
    "update_draft",
    {
      title: "Save report planning edits",
      description:
        "Save the proposed inventory or persona, goal and run scope at the expected planning revision. No approval, charge or run follows a save.",
      inputSchema: checkpoint
        .extend({
          step: z.enum(["inventory_review", "goals_review"]),
          planning: reportPlanningInputSchema,
        })
        .strict(),
      annotations: mutation,
    },
    async (args) => {
      if ((args.step === "inventory_review") !== "inventory" in args.planning)
        throw new Error("Submit a plan for the current review step.");
      const r = await (await resolve()).continueReport({ ...args, action: "save" });
      return reportResult(
        {
          ...status(r),
          ...(r.planning?.step === "goals_review" ? { workload: reportWorkload(r.planning.goals) } : {}),
          featureCount: r.planning?.step === "inventory_review" ? r.planning.inventory.features.length : 0,
        },
        "Planning changes saved. Approval is separate."
      );
    }
  );
}
