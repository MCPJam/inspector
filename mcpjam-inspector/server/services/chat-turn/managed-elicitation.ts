import {
  resolveManagedElicitation,
  resolveManagedElicitationOwner,
} from "../../routes/mcp/elicitation.js";
import type { UIMessageChunk } from "ai";
import { logger } from "../../utils/logger.js";
import { HostedElicitationBridge } from "../../routes/web/hosted-elicitation.js";
import {
  LOCAL_PLAYGROUND_ELICITATION_DATA_PART_TYPE,
  type LocalPlaygroundElicitationEvent,
} from "../../../shared/local-playground-elicitation.js";
import type { TurnResources } from "./resources.js";

type ManagedElicitationOptions = Omit<
  Parameters<typeof resolveManagedElicitation>[0],
  "owner"
> & {
  rawBody: Record<string, unknown>;
  hostedChatSessionId: unknown;
};

export function resolveTurnElicitationBridges(
  resources: TurnResources,
  options: {
    hosted: boolean;
    enabled: boolean;
    hostedOptions: ConstructorParameters<typeof HostedElicitationBridge>[0];
    clientCapabilities?: Record<string, unknown>;
    abortSignal?: AbortSignal;
    rawBody: Record<string, unknown>;
    hostedChatSessionId: unknown;
  },
) {
  const hosted =
    options.hosted && options.enabled
      ? new HostedElicitationBridge(options.hostedOptions)
      : undefined;
  resources.own(async () => {
    await hosted?.dispose();
  });
  const local = resolveAndOwnManagedElicitation(resources, {
    hosted: options.hosted,
    clientCapabilities: options.clientCapabilities,
    hostedCallback: hosted?.callback,
    abortSignal: options.abortSignal,
    rawBody: options.rawBody,
    hostedChatSessionId: options.hostedChatSessionId,
  });
  return { hosted, local };
}

export function resolveAndOwnManagedElicitation(
  resources: TurnResources,
  options: ManagedElicitationOptions,
) {
  const { rawBody, hostedChatSessionId, ...managedOptions } = options;
  let writer: { write: (chunk: UIMessageChunk) => void } | undefined;
  const managedElicitation = resolveManagedElicitation({
    ...managedOptions,
    owner: resolveManagedElicitationOwner(rawBody, hostedChatSessionId),
    emitEvent: (event: LocalPlaygroundElicitationEvent) => {
      if (!writer) {
        if (event.kind === "request") {
          throw new Error("The local elicitation stream is not ready");
        }
        logger.warn("Local elicitation terminal event had no stream writer", {
          kind: event.kind,
        });
        return;
      }
      try {
        const chunk = {
          type: LOCAL_PLAYGROUND_ELICITATION_DATA_PART_TYPE,
          data: event,
          transient: true,
        } satisfies UIMessageChunk;
        writer.write(chunk);
      } catch (error) {
        if (event.kind === "request") throw error;
        logger.warn("Could not write local elicitation terminal event", {
          kind: event.kind,
          error,
        });
      }
    },
  });
  if (managedElicitation.dispose) resources.own(managedElicitation.dispose);
  return {
    ...managedElicitation,
    attachStreamWriter: (streamWriter: { write: (chunk: UIMessageChunk) => void }) => {
      writer = streamWriter;
    },
  };
}
