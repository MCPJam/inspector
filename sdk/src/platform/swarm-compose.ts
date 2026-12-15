import { z } from "zod";
import type { PlatformApiClient } from "./client.js";
import { operationInputError } from "./resource-selectors.js";

const selector = z.string().trim().min(1);

export const swarmComposeInput = z
  .strictObject({
    client: selector.optional().describe("Client name or ID."),
    host: selector.optional().describe("Deprecated alias for client."),
    server: selector.optional().describe("One project server name or ID."),
    servers: z
      .array(selector)
      .min(1)
      .optional()
      .describe("Project server names or IDs."),
    serverGroup: selector
      .optional()
      .describe("Existing group ID instead of server names."),
    model: selector.optional(),
    models: z
      .array(selector)
      .min(1)
      .optional()
      .describe("One environment per distinct model, up to 10."),
  })
  .describe(
    "Choose a client and servers instead of environmentIds. Omit models to use the client's default."
  );

// Ensure stores arbitrary model IDs. Check every override before a Swarm
// can start its first session with an unusable sibling target.
export async function validateSwarmModels(
  client: PlatformApiClient,
  choices: { modelId?: string }[],
  signal?: AbortSignal
) {
  if (!choices.some(({ modelId }) => modelId)) return;
  const { items } = await client.listModels({ signal });
  for (const { modelId } of choices) {
    if (modelId && !items.some((model) => model.id === modelId)) {
      throw operationInputError(
        `Model "${modelId}" is unavailable. Choose a hosted model ID from list_models.`
      );
    }
  }
}

export function validateQuickServers(input: {
  server?: string;
  servers?: string[];
  serverGroup?: string;
  pluginVersionIds?: string[];
  serverSelection?: { mode: "none" };
}) {
  const selected =
    input.server?.trim() || input.servers?.length || input.serverGroup?.trim();
  if (input.serverSelection && selected) {
    throw operationInputError(
      "Choose either no servers or a server selection, not both."
    );
  }
  if (!selected && !input.serverSelection && !input.pluginVersionIds?.length) {
    throw operationInputError(
      'Name the servers with `server` or `servers`, pass a `serverGroup` ID, pin a plugin version, or explicitly set serverSelection: { mode: "none" }.'
    );
  }
}
