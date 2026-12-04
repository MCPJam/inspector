import {
  resolveManagedElicitation,
  resolveManagedElicitationOwner,
} from "../../routes/mcp/elicitation.js";
import type { TurnResources } from "./resources.js";

type ManagedElicitationOptions = Omit<
  Parameters<typeof resolveManagedElicitation>[0],
  "owner"
> & {
  rawBody: Record<string, unknown>;
  hostedChatSessionId: unknown;
};

export function resolveAndOwnManagedElicitation(
  resources: TurnResources,
  options: ManagedElicitationOptions,
) {
  const { rawBody, hostedChatSessionId, ...managedOptions } = options;
  const managedElicitation = resolveManagedElicitation({
    ...managedOptions,
    owner: resolveManagedElicitationOwner(rawBody, hostedChatSessionId),
  });
  if (managedElicitation.dispose) resources.own(managedElicitation.dispose);
  return managedElicitation;
}
