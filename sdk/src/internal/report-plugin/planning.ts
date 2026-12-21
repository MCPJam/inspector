import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { reportPlanningInputSchema } from "../../platform/report-operations.js";
import {
  applyPlanEdits,
  planEdits,
  registerChatPlanning,
} from "./chat-planning.js";
import { reportWorkload } from "./launch.js";
import { reportResult } from "../report-plugin.js";
import {
  checkpoint,
  mutation,
  status,
  type ReportClientResolver,
} from "./research.js";

export function registerPlanSave(
  server: McpServer,
  resolve: ReportClientResolver
) {
  registerChatPlanning(server, resolve);
  server.registerTool(
    "update_draft",
    {
      title: "Save report planning edits",
      description:
        "Save the proposed inventory or persona, goal and run scope at the expected planning revision. Use edits for incremental feature, persona and goal changes; leave unrelated entries and run settings untouched. No approval, charge or run follows a save.",
      inputSchema: checkpoint
        .extend({
          step: z.enum(["inventory_review", "goals_review"]),
          planning: reportPlanningInputSchema.optional(),
          edits: planEdits.optional(),
        })
        .strict(),
      annotations: mutation,
    },
    async (args) => {
      const { planning: replacement, edits, ...ref } = args;
      if (!!edits === !!replacement)
        throw new Error(
          "Provide one replacement plan or incremental goal edits for this checkpoint."
        );
      const c = await resolve();
      const planning = edits
        ? await applyPlanEdits(c, ref, edits)
        : replacement;
      if (
        !planning ||
        (ref.step === "inventory_review") !== "inventory" in planning
      )
        throw new Error("Submit a plan for the current review step.");
      const r = await c.continueReport({ ...ref, planning, action: "save" });
      return reportResult(
        {
          ...status(r),
          ...(r.planning?.step === "goals_review"
            ? { workload: reportWorkload(r.planning.goals) }
            : {}),
          featureCount:
            r.planning?.step === "inventory_review"
              ? r.planning.inventory.features.length
              : 0,
        },
        "Planning changes saved. Approval is separate."
      );
    }
  );
}
