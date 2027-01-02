import { z } from "zod";
import { isPersistRetryHandle } from "../../shared/persist-receipt.js";
import { logger } from "../utils/logger.js";
import type { PersistChatOutcome } from "../utils/chat-ingestion.js";
import type { InterruptedTurnOwner } from "./completed-turn-persistence.js";
import {
  getServiceCredential,
  INSPECTOR_SERVICE_TOKEN_HEADER,
} from "./service-credential.js";

export type InterruptedTurnLease = { laneId: string; leaseId: string };

const commitDisposition = z.enum(["committed", "unknown"]);
const receipt = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("saved"), version: z.number() }),
  z.object({ outcome: z.literal("duplicate"), version: z.number() }),
  z.object({
    outcome: z.literal("skipped"),
    version: z.number().optional(),
    commitDisposition: commitDisposition.optional(),
  }),
  z.object({
    outcome: z.literal("conflict"),
    currentVersion: z.number().optional(),
    commitDisposition: commitDisposition.optional(),
  }),
  z.object({
    outcome: z.literal("failed"),
    failureKind: z.enum([
      "timeout",
      "http_error",
      "protocol_error",
      "exception",
    ]),
    status: z.number().optional(),
    commitDisposition: z
      .union([commitDisposition, z.literal("not-committed")])
      .optional(),
    retryHandle: z.string().refine(isPersistRetryHandle).optional(),
  }),
]);

async function call(
  request:
    | { operation: "read"; owner: InterruptedTurnOwner }
    | {
        operation: "write";
        owner: InterruptedTurnOwner;
        receipt: z.infer<typeof receipt>;
        lease?: InterruptedTurnLease;
      },
): Promise<PersistChatOutcome | true | undefined> {
  const convexUrl = process.env.CONVEX_HTTP_URL;
  const serviceToken = getServiceCredential();
  if (!convexUrl || !serviceToken) return;
  try {
    const response = await fetch(
      `${convexUrl}/internal/v1/interrupted-chat-save`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          [INSPECTOR_SERVICE_TOKEN_HEADER]: serviceToken,
        },
        body: JSON.stringify(request),
        redirect: "error",
        signal: AbortSignal.timeout(3_000),
      },
    );
    if (response.status === 204) return request.operation === "write" ? true : undefined;
    if (!response.ok) throw new Error(`Backend returned ${response.status}`);
    if (request.operation === "write") throw new Error("Unexpected receipt write response");
    const result = receipt.parse(await response.json());
    return result.outcome === "failed" && result.retryHandle
      ? { ...result, retryProjectId: request.owner.projectId }
      : result;
  } catch (error) {
    logger.warn(
      "[chat-session-persistence] Hosted interrupted receipt unavailable",
      {
        operation: request.operation,
        errorName: error instanceof Error ? error.name : typeof error,
      },
    );
  }
}

export async function readHostedInterruptedSave(owner: InterruptedTurnOwner) {
  const result = await call({ operation: "read", owner });
  return result === true ? undefined : result;
}

export async function writeHostedInterruptedSave(
  owner: InterruptedTurnOwner,
  outcome: PersistChatOutcome,
  lease?: InterruptedTurnLease,
): Promise<boolean> {
  if (outcome.outcome === "not-attempted") return true;
  return (
    (await call({
      operation: "write",
      owner,
      receipt: receipt.parse(outcome),
      lease,
    })) === true
  );
}
