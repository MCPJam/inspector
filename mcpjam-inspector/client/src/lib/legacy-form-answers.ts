import type { PluginFormOperation } from "@/shared/plugin-form-services";

/** The operation a legacy (rendezvous) form answer belongs to. */
export type LegacyFormOperation = Omit<PluginFormOperation, "expiresAt">;

/** What a legacy form answer applies to: an App or Settings call, or a chat's tool call. */
export type LegacyFormTarget = {
  operation?: LegacyFormOperation;
  toolCallId?: string;
};

/** When the answer for `target` is applied, or nothing if it isn't this owner's. */
type Owner = (target: LegacyFormTarget) => Promise<unknown> | undefined;
const owners = new Set<Owner>();

/**
 * A legacy form answer is written to its rendezvous row, and the operation
 * that asked uses it only afterwards: an App or Settings call returns, or a
 * chat's tool call resolves. The code running the operation registers here so
 * the answer's outcome waits for that. Returns the unregister function.
 */
export function ownLegacyFormAnswers(owner: Owner): () => void {
  owners.add(owner);
  return () => {
    owners.delete(owner);
  };
}

/**
 * Settles with nothing once the answer sent for `target` is applied, else
 * with the error that stopped it. Undefined when nothing here runs it.
 */
export function legacyFormAnswerApplied(
  target: LegacyFormTarget,
): Promise<unknown> | undefined {
  for (const owner of owners) {
    const applied = owner(target);
    if (applied) return applied;
  }
  return undefined;
}

export function sameLegacyFormOperation(
  a: LegacyFormOperation,
  b: LegacyFormOperation,
) {
  return (
    a.projectId === b.projectId &&
    a.workspaceId === b.workspaceId &&
    a.instanceId === b.instanceId &&
    a.generation === b.generation &&
    a.serverId === b.serverId &&
    a.invocationId === b.invocationId
  );
}
