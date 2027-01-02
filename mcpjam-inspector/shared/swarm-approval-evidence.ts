import { z } from "zod";

export const swarmApprovalEvidence = z.object({
  reusedApproval: z.literal(true).optional().catch(undefined),
  appApprovalReusesOmitted: z.number().int().positive().optional().catch(undefined),
  appApprovalReuses: z.array(z.object({
    widgetId: z.string().max(256).optional(),
    invocationId: z.string().uuid(),
    serverId: z.string().max(256),
    toolName: z.string().max(256),
  })).max(64).optional().catch(undefined),
});

export type SwarmApprovalEvidence = z.infer<typeof swarmApprovalEvidence>;
