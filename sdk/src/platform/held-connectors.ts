import { z } from "zod";
import type { PlatformOperation } from "./operations.js";
import { resolveProjectOrThrow } from "./operation-support.js";
import { noPermalink } from "./permalinks.js";

const state = z.enum(["sent", "not_sent"]);
const leaseKey = {
  leaseId: z.string().min(1),
  generation: z.number().int().nonnegative(),
};
export const heldLeasesSchema = z.array(
  z.object({
    ...leaseKey,
    runId: z.string(),
    turnId: z.string(),
    heldAt: z.number(),
    needsHumanAt: z.number().optional(),
    sendKey: z.string().optional(),
    connectorCount: z.number().int().nonnegative(),
    connectors: z.array(
      z.object({
        serverId: z.string(),
        currentServerName: z.string().nullable(),
      })
    ),
  })
);
export const settleHeldSendSchema = z
  .object({
    ...leaseKey,
    sendKey: z.string().min(1),
    state,
    reason: z
      .string()
      .trim()
      .min(1)
      .max(500)
      .describe("What you checked in the chat. Recorded in the audit log."),
  })
  .strict();

export type HeldConnectorList = { leases: z.infer<typeof heldLeasesSchema> };
export type SettleHeldSendBody = z.infer<typeof settleHeldSendSchema>;
export type HeldSendResult = { state: SettleHeldSendBody["state"] };

const scope = z.object({
  project: z.string().trim().min(1).describe("Project name or ID."),
});
const settlement = settleHeldSendSchema.extend(scope.shape);

export const listHeldConnectorsOperation: PlatformOperation<
  z.infer<typeof scope>,
  HeldConnectorList
> = {
  name: "list_held_connectors",
  title: "List held connectors",
  description:
    "Project admins: list up to 100 held leases with server IDs and current names. A missing or moved server has a null name. Check the chat before settling a send. Only leases with a sendKey need settlement.",
  readOnly: true,
  permalink: noPermalink(
    "route-not-addressable",
    "No held-connectors/:leaseId page exists for a held lease."
  ),
  inputSchema: scope,
  async execute(input, context) {
    const { project } = await resolveProjectOrThrow(context, input.project);
    return context.client.listHeldConnectors(
      { projectId: project.id },
      { signal: context.signal }
    );
  },
};

export const settleHeldSendOperation: PlatformOperation<
  z.infer<typeof settlement>,
  HeldSendResult
> = {
  name: "settle_held_send",
  title: "Settle a held send",
  description:
    "Project admins: after checking the chat, record whether the held message was sent. Use the exact leaseId, generation and sendKey from list_held_connectors. Never guess or resend. This decision is audited and can release all connectors on the lease.",
  readOnly: false,
  risk: "destructive",
  permalink: noPermalink("mutation-only"),
  inputSchema: settlement,
  async execute({ project: selector, ...body }, context) {
    const { project } = await resolveProjectOrThrow(context, selector);
    return context.client.settleHeldSend(
      { projectId: project.id, body },
      { signal: context.signal }
    );
  },
};
