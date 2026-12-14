import { randomUUID } from "node:crypto";
import type { ConvexHttpClient } from "convex/browser";
import { makeFunctionReference } from "convex/server";
import type { LocalHarnessExecutionTarget } from "../../utils/harness/local/targets.js";
import { readLocalInstanceIdentity, signProxiedRequest } from "../../utils/harness/local/instance-key.js";

const readIteration = makeFunctionReference<
  "query", { iterationId: string }, { hostConfigId?: string } | null
>("testSuites:getTestIteration");

type LocalBinding = {
  iterationId: string;
  executionAttemptId: string;
  machineId: string;
  runtimeId: string;
  workspaceGrantId: string;
  keyId: string;
  proof: string;
};
const bindTarget = makeFunctionReference<"mutation", LocalBinding>(
  "harnessLocalInstance:bindEvalTarget",
);

/** Resolve the admitted row once per native iteration, before provisioning or dispatch. */
export async function admitNativeEvalIteration(args: {
  convexClient: ConvexHttpClient;
  iterationId?: string;
  executionAttemptId?: string;
  hostConfigId?: string;
  localTarget?: Pick<LocalHarnessExecutionTarget, "machineId" | "runtimeId" | "workspaceGrantId">;
}): Promise<string> {
  const { iterationId, executionAttemptId, localTarget } = args;
  if (!iterationId || !executionAttemptId) {
    throw new Error("The Eval could not start its client. Start a new Eval run.");
  }
  const hostConfigId = args.hostConfigId ??
    (await args.convexClient.query(readIteration, { iterationId }))?.hostConfigId;
  if (!hostConfigId) {
    throw new Error("The Eval client configuration is unavailable. Start a new Eval run.");
  }
  if (localTarget) {
    const { machineId, runtimeId, workspaceGrantId } = localTarget;
    const identity = await readLocalInstanceIdentity();
    if (!identity.keyId || identity.machineId !== machineId) {
      throw new Error("The selected local computer is unavailable. Reconnect it and start a new Eval run.");
    }
    const keyId = identity.keyId;
    const proof = await signProxiedRequest({
      method: "POST",
      path: "/eval/harness/local-target",
      jti: JSON.stringify([iterationId, executionAttemptId, machineId, runtimeId, workspaceGrantId, keyId]),
      nonce: randomUUID(),
    });
    await args.convexClient.mutation(bindTarget, {
      iterationId, executionAttemptId, machineId, runtimeId, workspaceGrantId, keyId, proof,
    });
  }
  return hostConfigId;
}
