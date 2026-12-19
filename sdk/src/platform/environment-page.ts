/**
 * The page an environment's evals open, as the environment operations take it.
 *
 * Kept beside the operations rather than inside them so create and update
 * parse one schema, and so the probe that guards it lives next to the field.
 */
import { z } from "zod";
import type { PlatformApiClient } from "./client.js";
import { operationInputError } from "./resource-selectors.js";

export const environmentPageInput = z
  .object({
    startUrl: z
      .string()
      .trim()
      .min(1)
      .max(2048)
      .describe(
        "The https:// address every eval iteration's browser opens before its first turn. Must be a public page: no private or local hosts, and no username or password in the address."
      ),
    approvedTools: z
      .array(
        z
          .string()
          .regex(
            /^webmcp:.+/,
            "Write each approved tool as webmcp: followed by the name the site gives it"
          )
      )
      .max(64)
      .optional()
      .describe(
        "Page tools a run may call, each written webmcp:<the name the site gives the tool>, such as webmcp:search."
      ),
    allowInteraction: z
      .boolean()
      .optional()
      .describe(
        "Whether the agent may click and type on the page. Omit to leave it off."
      ),
  })
  .describe(
    "A public web page for this environment's evals. Each iteration opens it before the first turn, so the agent is offered the page's WebMCP tools from its first step."
  );

/**
 * The deployment must accept `page` on environments. An older one rejects the
 * unknown field with a validator error that names nothing, so ask first.
 */
export async function assertEnvironmentPageSupported(
  client: PlatformApiClient,
  projectId: string,
  signal: AbortSignal | undefined
): Promise<void> {
  const capabilities = await client.getEnvironmentCapabilities(
    { projectId },
    { signal }
  );
  if (capabilities.environmentPage !== true) {
    throw operationInputError(
      "This MCPJam deployment can't store a page on an environment yet. Upgrade the platform, or omit page."
    );
  }
}
