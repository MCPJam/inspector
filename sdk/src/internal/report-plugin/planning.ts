import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { reportResult } from "../report-plugin.js";
import {
  checkpoint,
  inventoryPlan,
  mutation,
  status,
  type ReportClientResolver,
} from "./research.js";

export function registerPlanSave(server: McpServer, resolve: ReportClientResolver) {
  server.registerTool(
    "update_draft",
    {
      title: "Save report planning edits",
      description:
        "Save the complete proposed inventory at the expected planning revision. No approval, charge or run follows a save.",
      inputSchema: checkpoint
        .extend({
          step: z.literal("inventory_review"),
          planning: inventoryPlan,
        })
        .strict(),
      annotations: mutation,
    },
    async (args) => {
      const r = await (await resolve()).continueReport({ ...args, action: "save" });
      return reportResult(
        {
          ...status(r),
          featureCount:
            r.planning?.step === "inventory_review" ? r.planning.inventory.features.length : 0,
        },
        "Planning changes saved. The inventory still needs approval."
      );
    }
  );
}
