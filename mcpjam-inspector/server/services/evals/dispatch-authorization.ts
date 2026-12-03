import type { TurnAuthorization } from "../turn-authorization.js";
import {
  requiresDetachedDispatchScope,
  type RunBearer,
} from "../../utils/run-bearer.js";

export function createEvalDispatchAuthorizer(
  turnAuthorization: TurnAuthorization | undefined,
  convexAuthToken: RunBearer,
  runId: string | null | undefined,
  iterationId: string | null | undefined,
): ((serverId?: string) => Promise<string>) | undefined {
  if (!turnAuthorization) return undefined;
  const detachedDispatch = requiresDetachedDispatchScope(convexAuthToken);
  return (serverId) => {
    if (detachedDispatch && (!runId || !iterationId)) {
      throw new Error("Detached Suite dispatch scope is unavailable.");
    }
    const scope = runId && iterationId
      ? {
          runId: String(runId),
          iterationId: String(iterationId),
          ...(serverId ? { serverId } : {}),
        }
      : undefined;
    return turnAuthorization.getAuthorization(scope);
  };
}
