import { randomUUID } from "node:crypto";
import { z } from "zod";
import { TOOL_POLICY_DECISION_REASONS } from "@mcpjam/sdk/contract";
import { logger } from "../../utils/logger.js";
import type { WebClientService } from "./backend-connector-resolver.js";
import { refusalCode } from "./backend-refusal.js";
import type { WebActor } from "./hosted-web-client-environment.js";
import { frontDeskNames, type FrontDesk } from "./front-desk.js";
import type { TurnOwner } from "./hold-service.js";

const id = z.string().min(1);
export const grantHold = z.object({
  connectorId: id,
  serverId: id,
  approval: z.object({
    answer: z.enum(["person", "deny"]),
    requireToolApproval: z.boolean(),
    policy: z
      .object({
        mode: z.enum(["default", "readOnly"]),
        known: z.array(z.string()),
        unknownTool: z.enum(["allow", "deny"]),
        denied: z.record(
          z.string(),
          z.object({
            reason: z.enum(TOOL_POLICY_DECISION_REASONS),
            classification: z.enum(["readOnly", "destructive", "unknown"]),
          }),
        ),
      })
      .optional(),
  }),
});
const status = z.enum(frontDeskNames.status);
const answer = z.discriminatedUnion("outcome", [
  z.object({
    outcome: z.literal("granted"),
    lease: z.object({
      leaseId: id,
      generation: z.number().int().positive(),
      webAccountId: id,
      expiresAt: z.number(),
      holds: z.array(grantHold),
      runnerId: id.optional(),
      poolRevision: id.optional(),
    }),
  }),
  z.object({
    outcome: z.literal("wait"),
    reason: z.enum(frontDeskNames.wait),
    holding: z
      .object({ status, since: z.number(), runId: id.optional() })
      .optional(),
  }),
  z.object({
    outcome: z.literal("unsupported"),
    reason: z.enum(frontDeskNames.unsupported),
  }),
  z.object({ outcome: z.literal("ended"), leaseId: id, status }),
]);
const chat = z.object({
  conversationUrl: z.string().optional(),
  model: z.string().optional(),
  modelPinned: z.literal(true).optional(),
  effort: z.string().optional(),
  repliesBefore: z.number().optional(),
  chatStart: z.enum(["new", "continued", "reopen_failed"]).optional(),
});
const entry = chat.extend({
  leaseId: id,
  sendKey: id,
  state: z.enum(frontDeskNames.send),
  at: z.number(),
});
const ok = z.object({ ok: z.literal(true) });
const context = z.object({
  organizationId: id.optional(),
  actorUserId: id,
  enabled: z.boolean(),
});

/** Each refusal code said once, not on every hosted turn. */
const refusalsLogged = new Set<string>();

/**
 * The project's front desk switch for the actor. A backend that refuses the
 * read, one without the front desk among them, has it off: the turn runs
 * on connector windows, as it did before the front desk.
 */
async function frontDeskContext(
  service: WebClientService,
  projectId: string,
  actor: WebActor,
) {
  try {
    return context.parse(
      await service.read({ action: "frontDeskContext", projectId, ...actor }),
    );
  } catch (error) {
    const code = refusalCode(error);
    if (code === undefined) throw error;
    if (!refusalsLogged.has(code)) {
      refusalsLogged.add(code);
      logger.warn(
        "[web-clients] the backend refused the front desk read; hosted web turns run without it",
        { code },
      );
    }
    return undefined;
  }
}

/**
 * One binding per turn. A generation is never looked up again by lease id.
 * `calls` reads the turn's own calls as the actor the desk names.
 */
export async function hostedDesk(
  service: WebClientService,
  projectId: string,
  actor: WebActor,
  calls: (owner: TurnOwner) => FrontDesk["calls"],
): Promise<FrontDesk | undefined> {
  const read = await frontDeskContext(service, projectId, actor);
  if (!read?.enabled) return;
  const { organizationId, actorUserId } = read;
  if (!organizationId) throw new Error("Missing organization for this turn.");
  const identity = { organizationId, actorUserId, attemptId: randomUUID() };
  let bound:
    | {
        leaseId: string;
        generation: number;
        turnId: string;
        released?: "closed" | "resetting";
      }
    | undefined;
  function ref(leaseId: string) {
    if (!bound || leaseId !== bound.leaseId)
      throw new Error("The lease does not belong to this turn.");
    return { leaseId, generation: bound.generation };
  }
  /** The bound lease is over, so a later try asks for a new one. */
  function ended(leaseId: string, status: "closed" | "resetting") {
    if (bound?.leaseId !== leaseId || bound.released) return;
    bound.released = status;
    identity.attemptId = randomUUID();
  }
  const desk: FrontDesk = {
    identity,
    async request(request) {
      if (bound?.released) {
        const { leaseId, turnId, released } = bound;
        // A new lease has an empty journal. Never let a retry forget a send.
        const prior = await desk.journal.read({ leaseId, sendKey: turnId });
        if (
          prior &&
          (prior.leaseId !== leaseId ||
            prior.sendKey !== turnId ||
            prior.state !== "not_sent")
        )
          return { outcome: "ended", leaseId, status: released };
      }
      const result = answer.parse(
        await service.apply({ action: "requestLease", request }),
      );
      if (result.outcome === "granted") {
        const { leaseId, generation } = result.lease;
        if (
          bound &&
          !bound.released &&
          (bound.leaseId !== leaseId || bound.generation !== generation)
        )
          throw new Error("The turn changed leases.");
        bound = { leaseId, generation, turnId: request.turnId };
      }
      return result;
    },
    async renew(leaseId) {
      return ok
        .extend({ expiresAt: z.number() })
        .parse(await service.apply({ action: "renewLease", ...ref(leaseId) }));
    },
    async release(leaseId) {
      const result = z
        .union([
          ok.extend({ status }),
          z.object({ ok: z.literal(false), reason: z.string() }),
        ])
        .parse(
          await service.apply({ action: "releaseLease", ...ref(leaseId) }),
        );
      if (
        result.ok &&
        (result.status === "closed" || result.status === "resetting")
      ) {
        ended(leaseId, result.status);
        return "released";
      }
      if (!result.ok && result.reason === "unsettled_send") return "sending";
      if (!result.ok && result.reason === "open_call") return "forwarded";
      throw new Error("The lease release could not be confirmed.");
    },
    calls: calls({ projectId, actorUserId }),
    journal: {
      async read({ leaseId, sendKey }) {
        return (
          entry.nullable().parse(
            await service.read({
              action: "readSend",
              ...ref(leaseId),
              sendKey,
            }),
          ) ?? undefined
        );
      },
      async claim(row) {
        const result = ok.extend({ claimed: z.boolean() }).parse(
          await service.apply({
            action: "claimSend",
            ...ref(row.leaseId),
            sendKey: row.sendKey,
            ...chat.parse(row),
          }),
        );
        return result.claimed;
      },
      async settle({ leaseId, sendKey }, change) {
        const result = ok.extend({ entry }).parse(
          await service.apply({
            action: "settleSend",
            ...ref(leaseId),
            sendKey,
            ...change,
          }),
        );
        if (
          result.entry.leaseId !== leaseId ||
          result.entry.sendKey !== sendKey ||
          result.entry.state !== change.state
        )
          throw new Error("The send settlement could not be confirmed.");
        // The front desk closes a lease whose send it settles not_sent.
        if (change.state === "not_sent") ended(leaseId, "closed");
      },
    },
  };
  return desk;
}
