import type { PluginFormOperation } from "@/shared/plugin-form-services";

/** The operation a legacy (rendezvous) form answer belongs to. */
export type LegacyFormOperation = Omit<PluginFormOperation, "expiresAt">;

/** When the answer for `operation` is applied, or nothing if it isn't this owner's. */
type Owner = (operation: LegacyFormOperation) => Promise<unknown> | undefined;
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
 * Settles with nothing once the answer sent for `operation` is applied, else
 * with the error that stopped it. Undefined when nothing here runs it.
 */
export function legacyFormAnswerApplied(
  operation: LegacyFormOperation | undefined,
): Promise<unknown> | undefined {
  if (!operation) return undefined;
  for (const owner of owners) {
    const applied = owner(operation);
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
